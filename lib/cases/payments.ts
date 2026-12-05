// 案件ごとのお金の流れ（client / server 共用）。入金日は交付申請番号ごとに case_payments に持つ

export const PAYMENT_KEYS = ['client_to_vendor', 'vendor_to_assemble', 'assemble_to_agent', 'assemble_to_maker'] as const;
export type PaymentKey = (typeof PAYMENT_KEYS)[number];

export type PaymentColumn =
  | 'client_paid_vendor_on'
  | 'vendor_paid_assemble_on'
  | 'assemble_paid_agent_on'
  | 'assemble_paid_maker_on';

export const PAYMENTS: Record<PaymentKey, { short: string; label: string; column: PaymentColumn }> = {
  client_to_vendor: { short: '客→ベ', label: 'お客様 → ベンダー', column: 'client_paid_vendor_on' },
  vendor_to_assemble: { short: 'ベ→A', label: 'ベンダー → Assemble', column: 'vendor_paid_assemble_on' },
  assemble_to_agent: { short: 'A→申', label: 'Assemble → 申請会社', column: 'assemble_paid_agent_on' },
  assemble_to_maker: { short: 'A→メ', label: 'Assemble → メーカー', column: 'assemble_paid_maker_on' },
};

/** プラン（ツールマスタ）。BU と LU はどちらも BUGROCKS で、フィーの率と Assemble が払う額が違う */
export type PlanTool = { id: string; code: string; maker_payout?: number | string | null; agent_payout?: number | string | null };

/** 一覧に渡す、案件の入金のようす（日付。まだなら null） */
export type CasePayments = Record<PaymentKey, string | null> & {
  /** 交付申請番号（無い案件は入金日を入れられない） */
  applicationNo: string | null;
  agentCompany: string | null;
  /** プラン。決まっていなければ null */
  plan: { id: string; code: string } | null;
  /** 紐付いた案件のツールで決まっている（ここでは変えず、案件の詳細で直す） */
  planLocked: boolean;
  /** Assemble が払う額（A→申・A→メ）。プランが決まっていて、設定に額があるとき */
  payouts: Partial<Record<PaymentKey, number>>;
};

export type CasePaymentRow = { application_no: string; tool_id?: string | null } & Partial<Record<PaymentColumn, string | null>>;

function money(v: number | string | null | undefined): number | undefined {
  if (v == null || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

/** case_payments の行から一覧用の形に */
export function toCasePayments(
  applicationNo: string | null,
  row: CasePaymentRow | null | undefined,
  agentCompany: string | null = null,
  plan: { tool: PlanTool | null; locked: boolean } = { tool: null, locked: false },
): CasePayments {
  const t = plan.tool;
  const payouts: Partial<Record<PaymentKey, number>> = {};
  const maker = money(t?.maker_payout);
  const agent = money(t?.agent_payout);
  if (maker != null) payouts.assemble_to_maker = maker;
  if (agent != null) payouts.assemble_to_agent = agent;
  return {
    client_to_vendor: row?.client_paid_vendor_on ?? null,
    vendor_to_assemble: row?.vendor_paid_assemble_on ?? null,
    assemble_to_agent: row?.assemble_paid_agent_on ?? null,
    assemble_to_maker: row?.assemble_paid_maker_on ?? null,
    applicationNo,
    agentCompany,
    plan: t ? { id: t.id, code: t.code } : null,
    planLocked: plan.locked && !!t,
    payouts,
  };
}

/** 一覧に出す短い金額（150000 → 15万、123456 → 123,456） */
export function shortYen(n: number): string {
  return n >= 10000 && n % 10000 === 0 ? `${n / 10000}万` : n.toLocaleString('ja-JP');
}

export const CASE_PAYMENT_COLUMNS =
  'application_no, tool_id, client_paid_vendor_on, vendor_paid_assemble_on, assemble_paid_agent_on, assemble_paid_maker_on';
