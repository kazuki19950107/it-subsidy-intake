import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createServiceRoleClient } from '@/lib/supabase/server';
import { addHistory } from '@/lib/cases/service';
import { syncBillingChecks } from '@/lib/billing/invoiceService';
import { normalizeApplicationNo } from '@/lib/portal/normalize';
import { PAYMENTS, PAYMENT_KEYS } from '@/lib/cases/payments';
import type { BillingSchedule } from '@/lib/supabase/types';

// 入金日を入れる・消す（交付申請番号ごと。ポータル案件の一覧と案件一覧の「入金」の欄から）
const schema = z.object({
  key: z.enum(PAYMENT_KEYS),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
});

// プラン（BU・LU など）を選ぶ。紐付いていないポータル案件だけ（紐付いた案件は案件のツールで決まる）
const planSchema = z.object({ tool_id: z.string().uuid().nullable() });

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ no: string }> }) {
  const no = normalizeApplicationNo(decodeURIComponent((await params).no));
  if (!no) return NextResponse.json({ error: '交付申請番号がありません' }, { status: 400 });
  const body = await req.json().catch(() => ({}));
  const supabase = createServiceRoleClient();

  const plan = planSchema.safeParse(body);
  if (plan.success) {
    const { data: linked } = await supabase.from('applications').select('id').eq('portal_application_no', no).maybeSingle();
    if (linked) return NextResponse.json({ error: '紐付いた案件のプランは、案件の詳細の「ツール」で直してください' }, { status: 400 });
    const { error } = await supabase
      .from('case_payments')
      .upsert({ application_no: no, tool_id: plan.data.tool_id, updated_at: new Date().toISOString() }, { onConflict: 'application_no' });
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true });
  }

  const parsed = schema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: '入力内容に誤りがあります' }, { status: 400 });
  const { key, date } = parsed.data;
  const def = PAYMENTS[key];

  const { data: prevRow } = await supabase.from('case_payments').select(def.column).eq('application_no', no).maybeSingle();
  const prev = ((prevRow as Record<string, string | null> | null) ?? {})[def.column] ?? null;
  const { error } = await supabase
    .from('case_payments')
    .upsert({ application_no: no, [def.column]: date, updated_at: new Date().toISOString() }, { onConflict: 'application_no' });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  // 紐付いた案件があれば、変更履歴に残す。ベンダー → Assemble は「売上・請求」の入金日にも入れる
  const { data: app } = await supabase.from('applications').select('id').eq('portal_application_no', no).maybeSingle();
  if (app) {
    const actor = { type: 'staff' as const };
    const appId = app.id as string;
    await addHistory(appId, `入金（${def.label}）`, prev, date, actor);
    if (key === 'vendor_to_assemble') {
      const { data: s } = await supabase.from('billing_schedules').select('*').eq('application_id', appId).maybeSingle();
      const before = s as BillingSchedule | null;
      if (before && (before.paid_on ?? null) !== date) {
        const { data: after } = await supabase
          .from('billing_schedules')
          .update({ paid_on: date, updated_at: new Date().toISOString() })
          .eq('id', before.id)
          .select()
          .single();
        if (after) await syncBillingChecks(appId, before, after as BillingSchedule, actor);
      }
    }
  }
  return NextResponse.json({ ok: true });
}
