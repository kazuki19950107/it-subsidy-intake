import 'server-only';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { InvoiceError } from './invoiceService';
import { invoiceDraft, issueTargetInvoice, previewTargetInvoice, type InvoiceTarget } from './defaultInvoice';

// 一覧から 1 件ずつ請求書を作る API（案件 ID・交付申請番号のどちらでも同じ動き）
//   GET  ?kind=fee            … 画面で直すための下書き
//   POST {kind}               … ふだんの中身で作る（作ってあれば作り直さない）
//   POST {kind, 宛名・品目…}  … 直した中身で作る（?preview=1 ならプレビューの PDF）

const kindSchema = z.enum(['fee', 'vendor_to_client']);

const bodySchema = z.object({
  kind: kindSchema,
  bill_to_name: z.string().max(200).optional(),
  bill_to_address: z.string().max(300).nullable().optional(),
  issued_on: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  items: z
    .array(z.object({ label: z.string().max(200), amount: z.number().int().min(0) }))
    .min(1)
    .max(10)
    .optional(),
  note: z.string().max(1000).nullable().optional(),
});

function fail(e: unknown) {
  if (e instanceof InvoiceError) return NextResponse.json({ error: e.message }, { status: 400 });
  return NextResponse.json({ error: (e as Error).message }, { status: 500 });
}

export async function handleDraft(req: NextRequest, target: InvoiceTarget) {
  const kind = kindSchema.safeParse(req.nextUrl.searchParams.get('kind'));
  if (!kind.success) return NextResponse.json({ error: '請求書の種類を選んでください' }, { status: 400 });
  try {
    return NextResponse.json(await invoiceDraft(target, kind.data));
  } catch (e) {
    return fail(e);
  }
}

export async function handleIssue(req: NextRequest, target: InvoiceTarget) {
  const parsed = bodySchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: '入れた内容を確かめてください（金額は0以上の整数）' }, { status: 400 });
  const b = parsed.data;
  const edited = b.bill_to_name !== undefined && b.items !== undefined && b.issued_on !== undefined;
  const input = edited
    ? { bill_to_name: b.bill_to_name!, bill_to_address: b.bill_to_address ?? null, issued_on: b.issued_on!, items: b.items!, note: b.note ?? null }
    : undefined;
  try {
    if (req.nextUrl.searchParams.get('preview') === '1') {
      if (!input) return NextResponse.json({ error: '中身がありません' }, { status: 400 });
      const pdf = await previewTargetInvoice(target, b.kind, input);
      return new NextResponse(new Uint8Array(pdf), { headers: { 'Content-Type': 'application/pdf' } });
    }
    const result = await issueTargetInvoice(target, b.kind, { type: 'staff' }, input);
    return NextResponse.json({ ...result, invoice: { id: result.id } });
  } catch (e) {
    return fail(e);
  }
}
