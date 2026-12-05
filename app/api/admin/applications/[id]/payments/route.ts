import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createServiceRoleClient } from '@/lib/supabase/server';
import { addHistory } from '@/lib/cases/service';
import { syncBillingChecks } from '@/lib/billing/invoiceService';
import { PAYMENTS, PAYMENT_KEYS } from '@/lib/cases/payments';
import type { BillingSchedule } from '@/lib/supabase/types';

// 案件の入金日を入れる・消す（一覧の「入金」の欄から）
const schema = z.object({
  key: z.enum(PAYMENT_KEYS),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
});

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const parsed = schema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: '入力内容に誤りがあります' }, { status: 400 });
  const { key, date } = parsed.data;
  const def = PAYMENTS[key];
  const supabase = createServiceRoleClient();
  const actor = { type: 'staff' as const };

  if (!def.column) {
    // ベンダー → Assemble は請求予定の入金日（売上・請求の画面と同じ）
    const { data: row } = await supabase.from('billing_schedules').select('*').eq('application_id', id).maybeSingle();
    const before = row as BillingSchedule | null;
    if (!before) {
      return NextResponse.json({ error: '請求予定がまだありません（請求タイミングに達すると作られます）' }, { status: 400 });
    }
    const { data, error } = await supabase
      .from('billing_schedules')
      .update({ paid_on: date, updated_at: new Date().toISOString() })
      .eq('id', before.id)
      .select()
      .single();
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    await addHistory(id, '入金日', before.paid_on, date, actor);
    await syncBillingChecks(id, before, data as BillingSchedule, actor);
    return NextResponse.json({ ok: true });
  }

  const { data: app } = await supabase.from('applications').select(`id, ${def.column}`).eq('id', id).maybeSingle();
  if (!app) return NextResponse.json({ error: 'not found' }, { status: 404 });
  const prev = (app as unknown as Record<string, string | null>)[def.column] ?? null;
  const { error } = await supabase.from('applications').update({ [def.column]: date }).eq('id', id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  await addHistory(id, `入金（${def.label}）`, prev, date, actor);
  return NextResponse.json({ ok: true });
}
