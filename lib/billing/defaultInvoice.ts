import 'server-only';
import { createServiceRoleClient } from '@/lib/supabase/server';
import { jstToday, type Actor } from '@/lib/cases/service';
import { clientParty, createVendorInvoice, loadVendorCaseContext } from '@/lib/vendorDocs/service';
import { createInvoice, getInvoiceSettings, InvoiceError } from './invoiceService';
import type { BillingSchedule } from '@/lib/supabase/types';

// 一覧で選んだ案件の請求書を、ふだんの中身（宛先・品目・金額）のまま今日の日付で作る。
// すでに作ってある案件は作り直さない（作り直すときは案件ごとの画面から）

export type InvoiceKind = 'fee' | 'vendor_to_client';

export type DefaultInvoiceResult =
  | { status: 'created'; invoice_no: string; total: number }
  | { status: 'exists'; invoice_no: string; total: number };

async function existingInvoice(applicationId: string, kind: InvoiceKind) {
  const supabase = createServiceRoleClient();
  const { data } = await supabase
    .from('invoices')
    .select('invoice_no, total')
    .eq('application_id', applicationId)
    .eq('kind', kind)
    .is('voided_at', null)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  return data as { invoice_no: string; total: number } | null;
}

/** Assemble → ベンダーのフィーの請求書（売上・請求の「請求書を作る」と同じ中身） */
async function feeInvoice(applicationId: string, actor: Actor): Promise<DefaultInvoiceResult> {
  const supabase = createServiceRoleClient();
  const { data: s } = await supabase.from('billing_schedules').select('*').eq('application_id', applicationId).maybeSingle();
  const schedule = s as BillingSchedule | null;
  if (!schedule) throw new InvoiceError('請求予定がまだありません（請求タイミングに達すると作られます）');
  if (!schedule.amount) throw new InvoiceError('請求予定の金額が入っていません（売上・請求で入れてください）');
  const { data: a } = await supabase
    .from('applications')
    .select('company_name, applicant_name, address, round, tool:tools(code, name), vendor:vendor_contacts(name, legal_name, address)')
    .eq('id', applicationId)
    .maybeSingle();
  const app = a as unknown as {
    company_name: string | null;
    applicant_name: string | null;
    address: string | null;
    round: number | null;
    tool: { code: string; name: string } | null;
    vendor: { name: string; legal_name: string | null; address: string | null } | null;
  } | null;
  if (!app) throw new InvoiceError('案件が見つかりません');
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

export async function issueDefaultInvoice(applicationId: string, kind: InvoiceKind, actor: Actor): Promise<DefaultInvoiceResult> {
  const existing = await existingInvoice(applicationId, kind);
  if (existing) return { status: 'exists', ...existing };
  return kind === 'fee' ? feeInvoice(applicationId, actor) : vendorInvoice(applicationId, actor);
}
