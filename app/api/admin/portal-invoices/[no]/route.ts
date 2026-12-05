import { NextRequest, NextResponse } from 'next/server';
import { handleDraft, handleIssue } from '@/lib/billing/invoiceRoute';
import { normalizeApplicationNo } from '@/lib/portal/normalize';

// ポータル案件の一覧から請求書を作る（交付申請番号ごと）。紐付いた案件があれば案件として作る
export const maxDuration = 60;
export const dynamic = 'force-dynamic';

async function target(params: Promise<{ no: string }>) {
  const no = normalizeApplicationNo(decodeURIComponent((await params).no));
  return no ? { portalNo: no } : null;
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ no: string }> }) {
  const t = await target(params);
  if (!t) return NextResponse.json({ error: '交付申請番号がありません' }, { status: 400 });
  return handleDraft(req, t);
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ no: string }> }) {
  const t = await target(params);
  if (!t) return NextResponse.json({ error: '交付申請番号がありません' }, { status: 400 });
  return handleIssue(req, t);
}
