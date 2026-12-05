-- 請求書の発行元に「代表者」を載せる（例: 代表取締役 山田 太郎）。空なら載せない
alter table invoice_settings add column if not exists issuer_representative text not null default '';
