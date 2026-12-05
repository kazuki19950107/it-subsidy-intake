import 'server-only';
import { createServiceRoleClient } from '@/lib/supabase/server';
import { jstToday, type Actor } from '@/lib/cases/service';
import { computeFee } from '@/lib/cases/fee';
import { detailFromRaw } from '@/lib/portal/applyDetail';
import { type PortalDetail } from '@/lib/portal/detail';
import { resolvePlan } from '@/lib/cases/plan';
import { itemsFromPortal } from '@/lib/vendorDocs/template';
import {
  clientParty,
  createVendorInvoice,
  loadVendorCaseContext,
  previewVendorInvoice,
  vendorIssuer,
  type VendorCaseContext,
} from '@/lib/vendorDocs/service';
import { missingSettings } from './invoice';
import {
  createInvoice,
  InvoiceError,
  issueInvoice,
  previewFeeInvoicePdf,
  previewPdf,
  selfIssuer,
  type InvoiceInput,
  type InvoiceRecord,
  type Issuer,
} from './invoiceService';
import type { Application, BillingSchedule, PortalCase, Tool, VendorContact } from '@/lib/supabase/types';

// 一覧で選んだ案件の請求書。ふだんの中身（宛名・品目・金額）を組み立て、
// そのまま作る（まとめて作る）か、画面で直してから作る。

export type InvoiceKind = 'fee' | 'vendor_to_client';

/** 案件（当システムの申請）か、ポータル案件（交付申請番号） */
export type InvoiceTarget = { applicationId: string } | { portalNo: string };

export type DefaultInvoiceResult = { status: 'created' | 'exists'; id: string; invoice_no: string; total: number };

type DraftItem = { label: string; amount: number | null };

/** 請求書の下書き（画面に出す中身と、作る・プレビューする方法） */
type Draft = {
  issuer: Issuer;
  /** 発行元の設定を直す画面 */
  settingsHref: string;
  billTo: string;
  address: string | null;
  items: DraftItem[];
  /** 自動で埋められなかったところ（手で入れれば作れる） */
  warnings: string[];
  preview: (input: InvoiceInput) => Promise<Buffer>;
  issue: (input: InvoiceInput, actor: Actor) => Promise<InvoiceRecord>;
};

/** 画面に返す下書き */
export type InvoiceDraftView = {
  kind: InvoiceKind;
  issuer_name: string;
  missing_settings: string[];
  settings_label: string;
  settings_href: string;
  amount_hint: string;
  bill_to_name: string;
  bill_to_address: string | null;
  items: DraftItem[];
  warnings: string[];
  /** すでに作ってある請求書（作ると無効になり、作り直しになる） */
  existing: { invoice_no: string; total: number } | null;
};

async function existingInvoice(kind: InvoiceKind, by: { applicationId: string | null; portalNo: string | null }) {
  const supabase = createServiceRoleClient();
  const or = [by.applicationId ? `application_id.eq.${by.applicationId}` : null, by.portalNo ? `portal_application_no.eq.${by.portalNo}` : null]
    .filter(Boolean)
    .join(',');
  if (!or) return null;
  const { data } = await supabase
    .from('invoices')
    .select('id, invoice_no, total')
    .or(or)
    .eq('kind', kind)
    .is('voided_at', null)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  return data as { id: string; invoice_no: string; total: number } | null;
}

function joinAddress(postal: string | null | undefined, address: string | null | undefined): string | null {
  return [postal ? `〒${postal}` : null, address].filter(Boolean).join(' ') || null;
}

function amountHint(issuer: Issuer): string {
  const rate = Math.round(issuer.settings.tax_rate * 100);
  return issuer.settings.tax_mode === 'inclusive' ? `税込で入れる・消費税${rate}%を含む` : `税別で入れる・消費税${rate}%を上乗せ`;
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

/**
 * ポータルの補助金申請額 × プラン（ツールマスタ）の率。分からないときは理由を warnings に入れる。
 * プランは、紐付いた案件のツール → 一覧で選んだプラン → ポータルのツール名で 1 つに決まるもの、の順に決める
 */
async function portalFee(src: PortalSource, appToolId: string | null = null): Promise<{ amount: number | null; toolName: string; warnings: string[] }> {
  const supabase = createServiceRoleClient();
  const [{ data: toolRows }, { data: pay }] = await Promise.all([
    supabase.from('tools').select('*').order('sort_order'),
    supabase.from('case_payments').select('tool_id').eq('application_no', src.row.application_no).maybeSingle(),
  ]);
  const plan = resolvePlan({
    appToolId,
    chosenToolId: (pay?.tool_id as string | null | undefined) ?? null,
    portalTools: src.detail?.tools,
    masters: (toolRows ?? []) as Tool[],
  });
  const tool = plan.tool;
  if (!tool) {
    if (!src.detail) return { amount: null, toolName: '', warnings: ['ポータルの詳細（ツール・金額）がまだ読めていないので、金額を入れてください'] };
    if (plan.ambiguous.length > 1) {
      const codes = plan.ambiguous.map((t) => t.code).join('・');
      return {
        amount: null,
        toolName: plan.ambiguous[0].name,
        warnings: [`プラン（${codes}）が決まっていないので、金額を入れてください（一覧の「入金」の欄でプランを選ぶと自動で計算できます）`],
      };
    }
    return {
      amount: null,
      toolName: src.detail.tools[0]?.name ?? '',
      warnings: ['ツールがツールマスタに無いので、金額を入れてください（設定の「ツール」に足すと自動で計算できます）'],
    };
  }
  const amount = computeFee(tool, src.detail?.subsidy_requested);
  const warnings = amount ? [] : ['補助金申請額が分からないので、金額を入れてください'];
  return { amount: amount || null, toolName: tool.name || tool.code, warnings };
}

/** フィーの請求書（紐付いていないポータル案件）。宛名は取得元のベンダー */
async function portalFeeDraft(no: string): Promise<Draft> {
  const src = await loadPortalSource(no);
  const issuer = await selfIssuer();
  const fee = await portalFee(src);
  const warnings = [...fee.warnings];
  if (!src.vendor) warnings.push('取得元のベンダーが分からないので、宛名を入れてください');
  const company = src.detail?.company_name || src.row.applicant_name || '';
  const detail = [company, roundLabel(src), fee.toolName].filter(Boolean).join(' ');
  const transactionOn = src.row.granted_on ?? jstToday();
  return {
    issuer,
    settingsHref: '/admin/settings#invoice',
    billTo: src.vendor ? `${src.vendor.legal_name || src.vendor.name} 御中` : '',
    address: src.vendor ? joinAddress(src.vendor.postal, src.vendor.address) : null,
    items: [{ label: `${issuer.settings.item_label}（${detail}）`, amount: fee.amount }],
    warnings,
    preview: (input) => previewPdf(issuer, transactionOn, input),
    issue: (input) => issueInvoice({ kind: 'fee', issuer, applicationId: null, portalNo: no, scheduleId: null, transactionOn, input }),
  };
}

/** お客様への請求書（紐付いていないポータル案件）。発行元は取得元のベンダー */
async function portalVendorDraft(no: string): Promise<Draft> {
  const src = await loadPortalSource(no);
  if (!src.vendor) throw new InvoiceError('取得元のベンダーが見つかりません');
  const vendor = src.vendor;
  const issuer = vendorIssuer(vendor);
  const items = itemsFromPortal(src.detail);
  const warnings = items.length === 0 ? ['ポータルのツールと金額がまだ読めていないので、品目と金額を入れてください'] : [];
  // 宛名はポータルの申請内容から（案件が無いので、一覧の申請者名で補う）
  const ctx = {
    app: { company_name: src.row.applicant_name, applicant_name: null, address: null, representative_name: null } as unknown as Application,
    vendor,
    detail: src.detail,
    items,
  } as VendorCaseContext;
  const party = clientParty(ctx);
  return {
    issuer,
    settingsHref: `/admin/vendors?docs=${vendor.id}`,
    billTo: party.company_name ? `${party.company_name} 御中` : '',
    address: joinAddress(party.postal, party.address),
    items,
    warnings,
    preview: (input) => previewPdf(issuer, input.issued_on, input),
    issue: (input) =>
      issueInvoice({ kind: 'vendor_to_client', issuer, applicationId: null, portalNo: no, scheduleId: null, transactionOn: input.issued_on, input }),
  };
}

// ───────────── 案件（当システムの申請）から ─────────────

/** Assemble → ベンダーのフィーの請求書（売上・請求の「請求書を作る」と同じ中身） */
async function feeDraft(applicationId: string): Promise<Draft> {
  const supabase = createServiceRoleClient();
  const { data: s } = await supabase.from('billing_schedules').select('*').eq('application_id', applicationId).maybeSingle();
  const schedule = s as BillingSchedule | null;
  const { data: a } = await supabase
    .from('applications')
    .select(
      'company_name, applicant_name, address, round, portal_application_no, tool_id, tool:tools(code, name), vendor:vendor_contacts(name, legal_name, postal, address)',
    )
    .eq('id', applicationId)
    .maybeSingle();
  const app = a as unknown as {
    company_name: string | null;
    applicant_name: string | null;
    address: string | null;
    round: number | null;
    portal_application_no: string | null;
    tool_id: string | null;
    tool: { code: string; name: string } | null;
    vendor: { name: string; legal_name: string | null; postal: string | null; address: string | null } | null;
  } | null;
  if (!app) throw new InvoiceError('案件が見つかりません');
  const issuer = await selfIssuer();
  const warnings: string[] = [];

  // 金額は請求予定の金額。無ければポータルの補助金申請額 × ツールの率
  let amount = schedule?.amount ?? null;
  let toolName = app.tool?.name ?? app.tool?.code ?? '';
  let transactionOn = schedule?.occurred_on ?? jstToday();
  if (!amount) {
    if (app.portal_application_no) {
      const src = await loadPortalSource(app.portal_application_no).catch(() => null);
      if (src) {
        const fee = await portalFee(src, app.tool_id);
        amount = fee.amount;
        toolName = toolName || fee.toolName;
        if (!schedule) transactionOn = src.row.granted_on ?? transactionOn;
        warnings.push(...fee.warnings);
      } else warnings.push('ポータル案件が見つからないので、金額を入れてください');
    } else warnings.push('請求予定の金額もポータルの申請額も無いので、金額を入れてください');
  }

  const company = app.company_name || app.applicant_name || '';
  const vendorName = app.vendor ? app.vendor.legal_name || app.vendor.name : null;
  const detail = [company, app.round != null ? `${app.round}次` : '', toolName].filter(Boolean).join(' ');
  return {
    issuer,
    settingsHref: '/admin/settings#invoice',
    // 宛先はふつう案件のベンダー。ベンダーが無いときはお客様
    billTo: `${vendorName ?? company} 御中`,
    address: vendorName ? joinAddress(app.vendor?.postal, app.vendor?.address) : app.address,
    items: [{ label: `${issuer.settings.item_label}（${detail}）`, amount }],
    warnings,
    preview: (input) => (schedule ? previewFeeInvoicePdf(schedule.id, input) : previewPdf(issuer, transactionOn, input)),
    issue: (input, actor) =>
      schedule
        ? createInvoice(schedule.id, input, actor)
        : issueInvoice({ kind: 'fee', issuer, applicationId, portalNo: app.portal_application_no, scheduleId: null, transactionOn, input }),
  };
}

/** ベンダー → お客様の請求書（案件の詳細の「請求書を作る」と同じ中身） */
async function vendorDraft(applicationId: string): Promise<Draft> {
  const ctx = await loadVendorCaseContext(applicationId);
  if (!ctx.vendor) throw new InvoiceError('案件にベンダーが設定されていません（案件の情報でベンダーを選んでください）');
  const party = clientParty(ctx);
  return {
    issuer: vendorIssuer(ctx.vendor),
    settingsHref: `/admin/vendors?docs=${ctx.vendor.id}`,
    billTo: party.company_name ? `${party.company_name} 御中` : '',
    address: joinAddress(party.postal, party.address),
    items: ctx.items,
    warnings: ctx.items.length === 0 ? ['ポータルのツールと金額がまだ読めていないので、品目と金額を入れてください'] : [],
    preview: (input) => previewVendorInvoice(applicationId, input),
    issue: (input, actor) => createVendorInvoice(applicationId, input, actor),
  };
}

// ───────────── 外から使う ─────────────

/** 交付申請番号に紐付いた案件があれば、案件として扱う */
async function resolve(target: InvoiceTarget): Promise<{ applicationId: string | null; portalNo: string | null }> {
  const supabase = createServiceRoleClient();
  if ('applicationId' in target) {
    const { data } = await supabase.from('applications').select('portal_application_no').eq('id', target.applicationId).maybeSingle();
    return { applicationId: target.applicationId, portalNo: (data?.portal_application_no as string | null) ?? null };
  }
  const { data: app } = await supabase.from('applications').select('id').eq('portal_application_no', target.portalNo).maybeSingle();
  return { applicationId: (app?.id as string | undefined) ?? null, portalNo: target.portalNo };
}

async function buildDraft(t: { applicationId: string | null; portalNo: string | null }, kind: InvoiceKind): Promise<Draft> {
  if (t.applicationId) return kind === 'fee' ? feeDraft(t.applicationId) : vendorDraft(t.applicationId);
  if (!t.portalNo) throw new InvoiceError('案件が見つかりません');
  return kind === 'fee' ? portalFeeDraft(t.portalNo) : portalVendorDraft(t.portalNo);
}

/** 画面で直すための下書き */
export async function invoiceDraft(target: InvoiceTarget, kind: InvoiceKind): Promise<InvoiceDraftView> {
  const t = await resolve(target);
  const [draft, existing] = await Promise.all([buildDraft(t, kind), existingInvoice(kind, t)]);
  return {
    kind,
    issuer_name: draft.issuer.settings.issuer_name,
    missing_settings: missingSettings(draft.issuer.settings),
    settings_label: draft.issuer.missingHint,
    settings_href: draft.settingsHref,
    amount_hint: amountHint(draft.issuer),
    bill_to_name: draft.billTo,
    bill_to_address: draft.address,
    items: draft.items,
    warnings: draft.warnings,
    existing: existing ? { invoice_no: existing.invoice_no, total: existing.total } : null,
  };
}

/** 画面で直した中身のプレビュー */
export async function previewTargetInvoice(target: InvoiceTarget, kind: InvoiceKind, input: InvoiceInput): Promise<Buffer> {
  return (await buildDraft(await resolve(target), kind)).preview(input);
}

/**
 * 請求書を作る。
 * - input あり: 画面で直した中身で作る（前に作ったものは無効にして作り直す）
 * - input なし: ふだんの中身・今日の日付で作る。すでに作ってあれば作り直さない
 */
export async function issueTargetInvoice(
  target: InvoiceTarget,
  kind: InvoiceKind,
  actor: Actor,
  input?: InvoiceInput,
): Promise<DefaultInvoiceResult> {
  const t = await resolve(target);
  if (!input) {
    const existing = await existingInvoice(kind, t);
    if (existing) return { status: 'exists', ...existing };
  }
  const draft = await buildDraft(t, kind);
  if (!input) {
    if (draft.warnings.length) throw new InvoiceError(`${draft.warnings[0]}（「1件ずつ確かめる」で作れます）`);
    if (!draft.billTo.trim()) throw new InvoiceError('宛名が分かりません（「1件ずつ確かめる」で作れます）');
    input = {
      bill_to_name: draft.billTo,
      bill_to_address: draft.address,
      issued_on: jstToday(),
      items: draft.items.map((i) => ({ label: i.label, amount: i.amount ?? 0 })),
      note: null,
    };
  }
  if (!input.bill_to_name.trim()) throw new InvoiceError('宛名を入れてください');
  const invoice = await draft.issue(input, actor);
  return { status: 'created', id: invoice.id, invoice_no: invoice.invoice_no, total: invoice.total };
}
