import { NextRequest } from 'next/server';
import { handleDraft, handleIssue } from '@/lib/billing/invoiceRoute';

// 案件一覧から請求書を作る（案件ごと）
export const maxDuration = 60;
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return handleDraft(req, { applicationId: (await params).id });
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return handleIssue(req, { applicationId: (await params).id });
}
