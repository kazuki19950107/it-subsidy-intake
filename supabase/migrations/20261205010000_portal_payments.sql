-- 入金日を「交付申請番号ごと」に記録する（ポータル案件の一覧・案件一覧の両方から読む）。
-- 紐付いていないポータル案件にも入れられるように、案件（applications）ではなく番号で持つ

create table if not exists case_payments (
  application_no text primary key,                 -- 交付申請番号
  client_paid_vendor_on date,                      -- お客様 → ベンダー
  vendor_paid_assemble_on date,                    -- ベンダー → Assemble（フィー）
  assemble_paid_agent_on date,                     -- Assemble → 申請会社
  assemble_paid_maker_on date,                     -- Assemble → メーカー
  updated_at timestamptz not null default now()
);
alter table case_payments enable row level security;

-- 20261205000000 で案件に足した入金日の列は使わない（まだ空）。申請会社（agent_company）は案件に残す
alter table applications drop column if exists client_paid_vendor_on;
alter table applications drop column if exists assemble_paid_agent_on;
alter table applications drop column if exists assemble_paid_maker_on;

-- ポータル案件が「交付済」になった日（同期で初めて交付済を見たときの状態の更新日）。
-- このあと効果報告などに状態が変わっても残す
alter table portal_cases add column if not exists granted_on date;
update portal_cases set granted_on = status_updated_on
  where granted_on is null and status like '%交付済%' and status_updated_on is not null;

-- 紐付いていないポータル案件の請求書も作れるように、案件の代わりに交付申請番号でも持てるようにする
alter table invoices alter column application_id drop not null;
alter table invoices add column if not exists portal_application_no text;
create index if not exists idx_invoices_portal_no on invoices(portal_application_no, created_at desc);
