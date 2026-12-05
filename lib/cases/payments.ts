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

/** 一覧に渡す、案件の入金のようす（日付。まだなら null） */
export type CasePayments = Record<PaymentKey, string | null> & {
  /** 交付申請番号（無い案件は入金日を入れられない） */
  applicationNo: string | null;
  agentCompany: string | null;
};

export type CasePaymentRow = { application_no: string } & Partial<Record<PaymentColumn, string | null>>;

/** case_payments の行から一覧用の形に */
export function toCasePayments(applicationNo: string | null, row: CasePaymentRow | null | undefined, agentCompany: string | null = null): CasePayments {
  return {
    client_to_vendor: row?.client_paid_vendor_on ?? null,
    vendor_to_assemble: row?.vendor_paid_assemble_on ?? null,
    assemble_to_agent: row?.assemble_paid_agent_on ?? null,
    assemble_to_maker: row?.assemble_paid_maker_on ?? null,
    applicationNo,
    agentCompany,
  };
}

export const CASE_PAYMENT_COLUMNS = 'application_no, client_paid_vendor_on, vendor_paid_assemble_on, assemble_paid_agent_on, assemble_paid_maker_on';
