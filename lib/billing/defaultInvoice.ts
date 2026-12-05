import 'server-only';
import { createServiceRoleClient } from '@/lib/supabase/server';
import { jstToday, type Actor } from '@/lib/cases/service';
import { computeFee } from '@/lib/cases/fee';
import { detailFromRaw } from '@/lib/portal/applyDetail';
import { matchToolMaster, type PortalDetail } from '@/lib/portal/detail';
import { itemsFromPortal } from '@/lib/vendorDocs/template';
import { clientParty, createVendorInvoice, loadVendorCaseContext, vendorIssuer, type VendorCaseContext } from '@/lib/vendorDocs/service';
import { createInvoice, getInvoiceSettings, InvoiceError, issueInvoice, selfIssuer } from './invoiceService';
import type { Application, BillingSchedule, PortalCase, Tool, VendorContact } from '@/lib/supabase/types';

// 一覧で選んだ案件の請求書を、ふだんの中身（宛先・品目・金額）のまま今日の日付で作る。
// すでに作ってある案件は作り直さない（作り直すときは案件ごとの画面から）

export type InvoiceKind = 'fee' | 'vendor_to_client';

export type DefaultInvoiceResult = { status: 'created' | 'exists'; invoice_no: string; total: number };

async function existingInvoice(kind: InvoiceKind, by: { applicationId?: string | null; portalNo?: string | null }) {
  const supabase = createServiceRoleClient();
  const or = [by.applicationId ? `application_id.eq.${by.applicationId}` : null, by.portalNo ? `portal_application_no.eq.${by.portalNo}` : null]
    .filter(Boolean)
    .join(',');
  if (!or) return null;
  const { data } = await supabase
    .from('invoices')
    .select('invoice_no, total')
    .or(or)
    .eq('kind', kind)
    .is('voided_at', null)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  return data as { invoice_no: string; total: number } | null;
}

// ───────────── ポータル案件（交付申請番号）から ─────────────

type PortalSource = { row: PortalCase; detail: PortalDetail | null; vendor: VendorContact | null };

/** 交付申請番号のポータル案件（詳細を読めている取得元を優先）と、その取得元のベンダー */
async function loadPortalSource(no: string): Promise<PortalSource> {
  const supabase = createServiceRoleClient();
  const { data } = await supabase.from('portal_cases').select('*').eq('application_no', no).order('last_seen_at', { ascending: false });
  const rows = (data ?? []) as PortalCase[];
  const row = rows.find((r) => detailFromRaw(r.raw)) ?? rows[0];
  if (!row) throw new InvoiceError('ポータル案件が見つかりません');
  const { data: v } = await supabase.from('vendor_contacts').select('*').eq('id', row.vendor_contact_id).maybeSingle();
  return { row, detail: detailFromRaw(row.raw), vendor: (v as VendorContact | null) ?? null };
}

function roundLabel(src: PortalSource): string {
  return src.detail?.round != null ? `${src.detail.round}次` : (src.row.round ?? '');
}

/** フィーの請求書（ポータルの補助金申請額 × ツールの率）。宛先は取得元のベンダー */
async function portalFeeInvoice(no: string, applicationId: string | null, actor: Actor): Promise<DefaultInvoiceResult> {
  void actor;
  const supabase = createServiceRoleClient();
  const src = await loadPortalSource(no);
  if (!src.detail) throw new InvoiceError('ポータルの詳細（ツール・金額）がまだ読めていません');
  const { data: toolRows } = await supabase.from('tools').select('*').eq('active', true).order('sort_order');
  const tool = matchToolMaster(src.detail.tools, (toolRows ?? []) as Tool[]);
  if (!tool) throw new InvoiceError('ツールがツールマスタにありません（設定の「ツール」に足すとフィーが計算できます）');
  const amount = computeFee(tool, src.detail.subsidy_requested);
  if (!amount) throw new InvoiceError('補助金申請額が分からないので、フィーを計算できません');
  if (!src.vendor) throw new InvoiceError('取得元のベンダーが見つかりません');
  const settings = await getInvoiceSettings();
  const company = src.detail.company_name || src.row.applicant_name || '';
  const detail = [company, roundLabel(src), tool.name || tool.code].filter(Boolean).join(' ');
  const invoice = await issueInvoice({
    kind: 'fee',
    issuer: await selfIssuer(),
    applicationId,
    portalNo: no,
    scheduleId: null,
    transactionOn: src.row.granted_on ?? jstToday(),
    input: {
      bill_to_name: `${src.vendor.legal_name || src.vendor.name} 御中`,
      bill_to_address: src.vendor.address ?? null,
      issued_on: jstToday(),
      items: [{ label: `${settings.item_label}（${detail}）`, amount }],
      note: null,
    },
  });
  return { status: 'created', invoice_no: invoice.invoice_no, total: invoice.total };
}

/** お客様への請求書（ポータルの IT ツールごとの小計）。発行元は取得元のベンダー */
async function portalVendorInvoice(no: string, actor: Actor): Promise<DefaultInvoiceResult> {
  void actor;
  const src = await loadPortalSource(no);
  if (!src.vendor) throw new InvoiceError('取得元のベンダーが見つかりません');
  const items = itemsFromPortal(src.detail);
  if (items.length === 0) throw new InvoiceError('ポータルのツールと金額がまだ読めていません');
  // 宛名はポータルの申請内容から（案件が無いので、一覧の申請者名で補う）
  const ctx = {
    app: { company_name: src.row.applicant_name, applicant_name: null, address: null, representative_name: null } as unknown as Application,
    vendor: src.vendor,
    detail: src.detail,
    items,
  } as VendorCaseContext;
  const party = clientParty(ctx);
  const invoice = await issueInvoice({
    kind: 'vendor_to_client',
    issuer: vendorIssuer(src.vendor),
    applicationId: null,
    portalNo: no,
    scheduleId: null,
    transactionOn: jstToday(),
    input: {
      bill_to_name: `${party.company_name ?? ''} 御中`,
      bill_to_address: [party.postal ? `〒${party.postal}` : null, party.address].filter(Boolean).join(' ') || null,
      issued_on: jstToday(),
      items,
      note: null,
    },
  });
  return { status: 'created', invoice_no: invoice.invoice_no, total: invoice.total };
}

// ───────────── 案件（当システムの申請）から ─────────────

/** Assemble → ベンダーのフィーの請求書（売上・請求の「請求書を作る」と同じ中身） */
async function feeInvoice(applicationId: string, actor: Actor): Promise<DefaultInvoiceResult> {
  const supabase = createServiceRoleClient();
  const { data: s } = await supabase.from('billing_schedules').select('*').eq('application_id', applicationId).maybeSingle();
  const schedule = s as BillingSchedule | null;
  const { data: a } = await supabase
    .from('applications')
    .select('company_name, applicant_name, address, round, portal_application_no, tool:tools(code, name), vendor:vendor_contacts(name, legal_name, address)')
    .eq('id', applicationId)
    .maybeSingle();
  const app = a as unknown as {
    company_name: string | null;
    applicant_name: string | null;
    address: string | null;
    round: number | null;
    portal_application_no: string | null;
    tool: { code: string; name: string } | null;
    vendor: { name: string; legal_name: string | null; address: string | null } | null;
  } | null;
  if (!app) throw new InvoiceError('案件が見つかりません');
  // 請求予定（金額あり）が無ければ、ポータルの補助金申請額 × ツールの率で作る
  if (!schedule?.amount) {
    if (app.portal_application_no) return portalFeeInvoice(app.portal_application_no, applicationId, actor);
    throw new InvoiceError(schedule ? '請求予定の金額が入っていません（売上・請求で入れてください）' : '請求予定がまだありません（請求タイミングに達すると作られます）');
  }
  const settings = await getInvoiceSettings();
  const company = app.company_name || app.applicant_name || '';
  const vendorName = app.vendor ? app.vendor.legal_name || app.vendor.name : null;
  const detail = [company, app.round != null ? `${app.round}次` : '', app.tool?.name ?? app.tool?.code ?? ''].filter(Boolean).join(' ');
  const invoice = await createInvoice(
    schedule.id,
    {
      // 宛先はふつう案件のベンダー。ベンダーが無いときはお客様
      bill_to_name: `${vendorName ?? company} 御中`,
      bill_to_address: (vendorName ? app.vendor?.address : app.address) ?? null,
      issued_on: jstToday(),
      items: [{ label: `${settings.item_label}（${detail}）`, amount: schedule.amount }],
      note: null,
    },
    actor,
  );
  return { status: 'created', invoice_no: invoice.invoice_no, total: invoice.total };
}

/** ベンダー → お客様の請求書（案件の詳細の「請求書を作る」と同じ中身） */
async function vendorInvoice(applicationId: string, actor: Actor): Promise<DefaultInvoiceResult> {
  const ctx = await loadVendorCaseContext(applicationId);
  if (!ctx.vendor) throw new InvoiceError('ベンダーが設定されていません');
  if (ctx.items.length === 0) throw new InvoiceError('ポータルのツールと金額がまだ読めていません');
  const party = clientParty(ctx);
  const invoice = await createVendorInvoice(
    applicationId,
    {
      bill_to_name: `${party.company_name ?? ''} 御中`,
      bill_to_address: [party.postal ? `〒${party.postal}` : null, party.address].filter(Boolean).join(' ') || null,
      issued_on: jstToday(),
      items: ctx.items,
      note: null,
    },
    actor,
  );
  return { status: 'created', invoice_no: invoice.invoice_no, total: invoice.total };
}

/** 案件一覧から（案件 ID） */
export async function issueDefaultInvoice(applicationId: string, kind: InvoiceKind, actor: Actor): Promise<DefaultInvoiceResult> {
  const supabase = createServiceRoleClient();
  const { data } = await supabase.from('applications').select('portal_application_no').eq('id', applicationId).maybeSingle();
  const existing = await existingInvoice(kind, { applicationId, portalNo: (data?.portal_application_no as string | null) ?? null });
  if (existing) return { status: 'exists', ...existing };
  return kind === 'fee' ? feeInvoice(applicationId, actor) : vendorInvoice(applicationId, actor);
}

/** ポータル案件の一覧から（交付申請番号）。紐付いた案件があれば、案件一覧と同じ作り方 */
export async function issuePortalInvoice(no: string, kind: InvoiceKind, actor: Actor): Promise<DefaultInvoiceResult> {
  const supabase = createServiceRoleClient();
  const { data: app } = await supabase.from('applications').select('id').eq('portal_application_no', no).maybeSingle();
  if (app) return issueDefaultInvoice(app.id as string, kind, actor);
  const existing = await existingInvoice(kind, { portalNo: no });
  if (existing) return { status: 'exists', ...existing };
  return kind === 'fee' ? portalFeeInvoice(no, null, actor) : portalVendorInvoice(no, actor);
}
