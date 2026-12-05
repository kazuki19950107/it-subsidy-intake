-- 案件ごとのお金の流れ（入金日）と、申請を手伝う会社
-- ・お客様 → ベンダー: client_paid_vendor_on
-- ・ベンダー → Assemble: 今ある billing_schedules.paid_on を使う
-- ・Assemble → 申請会社: assemble_paid_agent_on（相手は agent_company）
-- ・Assemble → メーカー: assemble_paid_maker_on

alter table applications add column if not exists agent_company text;             -- 申請を手伝う会社（Assemble が支払う相手）
alter table applications add column if not exists client_paid_vendor_on date;
alter table applications add column if not exists assemble_paid_agent_on date;
alter table applications add column if not exists assemble_paid_maker_on date;
