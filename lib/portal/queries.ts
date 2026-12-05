import 'server-only';
import { createServiceRoleClient } from '@/lib/supabase/server';
import type { Application, PortalCase, Tool } from '@/lib/supabase/types';
import { namesLikelyMatch } from './match';
import { matchToolMaster, type PortalTool } from './detail';
import { mergeToolNameVariants } from './toolNames';
import { CASE_PAYMENT_COLUMNS, toCasePayments, type CasePaymentRow, type CasePayments } from '@/lib/cases/payments';
import { resolvePlan } from '@/lib/cases/plan';

export type PortalCaseWithVendor = PortalCase & {
  vendor_name: string;
  /** 検索した申請年度（例: 2025年度）。取り込み時の raw から読む */
  fiscal_year: string | null;
  /** 同じ交付申請番号を取得できたベンダー（複数アカウントに同じ案件が出ることがある） */
  source_vendor_ids: string[];
  source_vendor_names: string[];
  /**
   * 入っているツール。ツールマスタに当たるものはマスタの名前、当たらないものはポータルのツール名。
   * ポータルの詳細を読んだ案件と、紐づいた申請にツールが入っている案件だけ分かる（紐づいていない案件の詳細は同期で少しずつ読む）
   */
  tool_names: string[];
  /** 交付申請番号が一致する当システムの申請 */
  application: Pick<Application, 'id' | 'company_name' | 'applicant_name' | 'status'> | null;
  /** 交付済になった日（取得元が複数あれば早いほう） */
  granted_on: string | null;
  /** 入金のようす（交付申請番号ごとの記録）とプラン・払う額 */
  payments: CasePayments;
  /** プランが決まっていないときの候補（例: BUGROCKS → BU・LU） */
  plan_candidates: string[];
  /** 作ってある請求書（無効にしたものは除く・種類ごとに新しいもの） */
  invoices: { fee: { id: string; invoice_no: string } | null; vendor: { id: string; invoice_no: string } | null };
};

// 一覧では raw（詳細の本文などで大きい）を読まず、必要な年度だけ取り出す
const LIST_COLUMNS =
  'id, vendor_contact_id, application_no, applicant_name, prefecture, round, application_type, status, status_updated_on, granted_on, handler_name, first_seen_at, last_seen_at, fy:raw->>fiscal_year, ptools:raw->detail->tools';

type ListRow = Omit<PortalCase, 'raw'> & { fy: string | null; ptools?: unknown };

function fiscalYearOf(c: ListRow): string | null {
  return typeof c.fy === 'string' && c.fy !== '' ? c.fy : null;
}

function toCase(c: ListRow): PortalCase {
  const { fy: _fy, ptools: _pt, ...rest } = c;
  void _fy;
  void _pt;
  return { ...rest, raw: null };
}

/** 案件に入っているツールの名前（マスタに当たればマスタの名前） */
function toolNamesOf(row: ListRow, appToolId: string | null | undefined, masters: Tool[]): string[] {
  const names = new Set<string>();
  const portalTools = Array.isArray(row.ptools) ? (row.ptools as PortalTool[]) : [];
  for (const t of portalTools) {
    if (!t || typeof t.name !== 'string' || !t.name) continue;
    const hit = matchToolMaster([t], masters);
    names.add(hit ? hit.name : t.name);
  }
  if (appToolId) {
    const m = masters.find((x) => x.id === appToolId);
    if (m) names.add(m.name);
  }
  return Array.from(names);
}

/** 交付申請番号（または紐付いた案件）の請求書のうち、その種類でいちばん新しいもの（rows は新しい順） */
function pickInvoice(
  rows: Array<{ id: string; kind: string; invoice_no: string; application_id: string | null; portal_application_no: string | null }>,
  kind: string,
  no: string,
  appId: string | null,
): { id: string; invoice_no: string } | null {
  const hit = rows.find((r) => r.kind === kind && (r.portal_application_no === no || (appId != null && r.application_id === appId)));
  return hit ? { id: hit.id, invoice_no: hit.invoice_no } : null;
}

/** ポータル案件の全件（ベンダー名と紐づく申請つき） */
export async function listPortalCases(): Promise<PortalCaseWithVendor[]> {
  const supabase = createServiceRoleClient();
  const [{ data: cases }, { data: vendors }, { data: apps }, { data: toolRows }, { data: payRows }, { data: invoiceRows }] = await Promise.all([
    supabase
      .from('portal_cases')
      .select(LIST_COLUMNS)
      .order('status_updated_on', { ascending: false, nullsFirst: false })
      .order('application_no', { ascending: true }),
    supabase.from('vendor_contacts').select('id, name'),
    supabase
      .from('applications')
      .select('id, company_name, applicant_name, status, portal_application_no, tool_id, agent_company')
      .not('portal_application_no', 'is', null),
    supabase.from('tools').select('*').order('sort_order', { ascending: true }),
    supabase.from('case_payments').select(CASE_PAYMENT_COLUMNS),
    supabase
      .from('invoices')
      .select('id, kind, invoice_no, application_id, portal_application_no, created_at')
      .is('voided_at', null)
      .order('created_at', { ascending: false }),
  ]);
  const payByNo = new Map(((payRows ?? []) as CasePaymentRow[]).map((p) => [p.application_no, p]));
  type InvRow = { id: string; kind: string; invoice_no: string; application_id: string | null; portal_application_no: string | null };
  const invRows = (invoiceRows ?? []) as InvRow[];
  const masters = (toolRows ?? []) as Tool[];
  const vendorName = new Map((vendors ?? []).map((v) => [v.id as string, v.name as string]));
  const appByNo = new Map(
    ((apps ?? []) as Array<Pick<Application, 'id' | 'company_name' | 'applicant_name' | 'status' | 'portal_application_no' | 'tool_id' | 'agent_company'>>).map(
      (a) => [a.portal_application_no as string, a],
    ),
  );
  // 交付申請番号でまとめる。複数ベンダーで取得できた案件は最後に見た方の内容を採用し、取得元は全部残す
  const byNo = new Map<string, PortalCaseWithVendor>();
  const ptoolsByNo = new Map<string, PortalTool[]>();
  for (const row of (cases ?? []) as unknown as ListRow[]) {
    const c = toCase(row);
    if (Array.isArray(row.ptools) && row.ptools.length && !ptoolsByNo.has(c.application_no)) ptoolsByNo.set(c.application_no, row.ptools as PortalTool[]);
    const vName = vendorName.get(c.vendor_contact_id) ?? '不明';
    const existing = byNo.get(c.application_no);
    const a = appByNo.get(c.application_no) ?? null;
    const toolNames = toolNamesOf(row, a?.tool_id, masters);
    if (existing) {
      for (const n of toolNames) if (!existing.tool_names.includes(n)) existing.tool_names.push(n);
      if (c.granted_on && (!existing.granted_on || c.granted_on < existing.granted_on)) existing.granted_on = c.granted_on;
      if (!existing.source_vendor_ids.includes(c.vendor_contact_id)) {
        existing.source_vendor_ids.push(c.vendor_contact_id);
        existing.source_vendor_names.push(vName);
      }
      if (c.last_seen_at > existing.last_seen_at) {
        Object.assign(existing, c, {
          vendor_name: vName,
          fiscal_year: fiscalYearOf(row) ?? existing.fiscal_year,
          source_vendor_ids: existing.source_vendor_ids,
          source_vendor_names: existing.source_vendor_names,
          tool_names: existing.tool_names,
          application: existing.application,
          granted_on: existing.granted_on,
          payments: existing.payments,
          invoices: existing.invoices,
        });
      }
      continue;
    }
    byNo.set(c.application_no, {
      ...c,
      vendor_name: vName,
      fiscal_year: fiscalYearOf(row),
      source_vendor_ids: [c.vendor_contact_id],
      source_vendor_names: [vName],
      tool_names: toolNames,
      application: a
        ? { id: a.id, company_name: a.company_name, applicant_name: a.applicant_name, status: a.status }
        : null,
      granted_on: c.granted_on ?? null,
      payments: toCasePayments(c.application_no, payByNo.get(c.application_no), a?.agent_company ?? null),
      plan_candidates: [],
      invoices: {
        fee: pickInvoice(invRows, 'fee', c.application_no, a?.id ?? null),
        vendor: pickInvoice(invRows, 'vendor_to_client', c.application_no, a?.id ?? null),
      },
    });
  }
  const list = Array.from(byNo.values());
  // プラン（BU・LU など）と、Assemble が払う額
  for (const c of list) {
    const a = appByNo.get(c.application_no) ?? null;
    const pay = payByNo.get(c.application_no);
    const plan = resolvePlan({ appToolId: a?.tool_id, chosenToolId: pay?.tool_id, portalTools: ptoolsByNo.get(c.application_no), masters });
    c.payments = toCasePayments(c.application_no, pay, a?.agent_company ?? null, { tool: plan.tool, locked: plan.locked });
    c.plan_candidates = plan.ambiguous.map((t) => t.code);
  }
  mergeToolNameVariants(list);
  return list;
}

/** 申請詳細用: 一致する案件と、名前が似ている候補 */
export async function portalInfoForApplication(app: Application): Promise<{
  matched: PortalCase | null;
  candidates: PortalCase[];
}> {
  const supabase = createServiceRoleClient();
  // 候補探しには raw は要らないので軽く読み、紐付いた1件だけ raw（申請内容）も読む
  const { data } = await supabase.from('portal_cases').select(LIST_COLUMNS);
  const all = ((data ?? []) as unknown as ListRow[]).map(toCase);

  const matchedLite = app.portal_application_no
    ? // 同じ番号が複数ベンダーにある場合は申請のベンダー分を優先
      (all.find(
        (c) => c.application_no === app.portal_application_no && c.vendor_contact_id === app.vendor_contact_id,
      ) ??
      all.find((c) => c.application_no === app.portal_application_no) ??
      null)
    : null;
  let matched: PortalCase | null = matchedLite;
  if (matchedLite) {
    const { data: r } = await supabase.from('portal_cases').select('raw').eq('id', matchedLite.id).maybeSingle();
    matched = { ...matchedLite, raw: (r?.raw as PortalCase['raw']) ?? null };
  }

  const names = [app.company_name, app.applicant_name].filter(Boolean) as string[];
  const seen = new Set<string>();
  const candidates = all
    .filter((c) => names.some((n) => namesLikelyMatch(n, c.applicant_name)))
    .filter((c) => {
      if (seen.has(c.application_no)) return false;
      seen.add(c.application_no);
      return true;
    })
    .slice(0, 8);

  return { matched, candidates };
}
