// 案件ごとのお金の流れ（client / server 共用）

export const PAYMENT_KEYS = ['client_to_vendor', 'vendor_to_assemble', 'assemble_to_agent', 'assemble_to_maker'] as const;
export type PaymentKey = (typeof PAYMENT_KEYS)[number];

export const PAYMENTS: Record<
  PaymentKey,
  {
    /** 一覧に出す短い名前 */
    short: string;
    /** 説明（だれからだれへ） */
    label: string;
    /** applications の列。ベンダー → Assemble は請求予定（billing_schedules.paid_on）に持つ */
    column: 'client_paid_vendor_on' | 'assemble_paid_agent_on' | 'assemble_paid_maker_on' | null;
  }
> = {
  client_to_vendor: { short: '客→ベ', label: 'お客様 → ベンダー', column: 'client_paid_vendor_on' },
  vendor_to_assemble: { short: 'ベ→A', label: 'ベンダー → Assemble', column: null },
  assemble_to_agent: { short: 'A→申', label: 'Assemble → 申請会社', column: 'assemble_paid_agent_on' },
  assemble_to_maker: { short: 'A→メ', label: 'Assemble → メーカー', column: 'assemble_paid_maker_on' },
};

/** 一覧に渡す、案件の入金のようす（日付。まだなら null） */
export type CasePayments = Record<PaymentKey, string | null> & {
  /** ベンダー → Assemble を入れる請求予定（まだ無ければ null） */
  scheduleId: string | null;
  agentCompany: string | null;
};

export function isPaymentKey(v: unknown): v is PaymentKey {
  return typeof v === 'string' && (PAYMENT_KEYS as readonly string[]).includes(v);
}
