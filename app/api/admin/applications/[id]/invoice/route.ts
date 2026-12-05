import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { InvoiceError } from '@/lib/billing/invoiceService';
import { issueDefaultInvoice } from '@/lib/billing/defaultInvoice';

// 一覧でまとめて請求書を作るときに、1 件ずつ呼ぶ（ふだんの中身・今日の日付で作る）
export const maxDuration = 60;
export const dynamic = 'force-dynamic';

const schema = z.object({ kind: z.enum(['fee', 'vendor_to_client']) });

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const parsed = schema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: '請求書の種類を選んでください' }, { status: 400 });
  try {
    const result = await issueDefaultInvoice(id, parsed.data.kind, { type: 'staff' });
    return NextResponse.json(result);
  } catch (e) {
    if (e instanceof InvoiceError) return NextResponse.json({ error: e.message }, { status: 400 });
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
