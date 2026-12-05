import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { InvoiceError } from '@/lib/billing/invoiceService';
import { issuePortalInvoice } from '@/lib/billing/defaultInvoice';
import { normalizeApplicationNo } from '@/lib/portal/normalize';

// ポータル案件の一覧でまとめて請求書を作るときに、1 件ずつ呼ぶ（交付申請番号ごと・今日の日付）
export const maxDuration = 60;
export const dynamic = 'force-dynamic';

const schema = z.object({ kind: z.enum(['fee', 'vendor_to_client']) });

export async function POST(req: NextRequest, { params }: { params: Promise<{ no: string }> }) {
  const no = normalizeApplicationNo(decodeURIComponent((await params).no));
  if (!no) return NextResponse.json({ error: '交付申請番号がありません' }, { status: 400 });
  const parsed = schema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: '請求書の種類を選んでください' }, { status: 400 });
  try {
    return NextResponse.json(await issuePortalInvoice(no, parsed.data.kind, { type: 'staff' }));
  } catch (e) {
    if (e instanceof InvoiceError) return NextResponse.json({ error: e.message }, { status: 400 });
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
