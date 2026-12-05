-- ツールごとの「Assemble が払う額」（メーカーへ・申請会社へ）と、案件ごとのプラン（BU / LU など）
-- BU と LU はどちらも BUGROCKS。フィーの率と払う額だけが違うので、ポータルのツール名だけではどちらか決まらない。
-- 紐付いた案件は案件のツール、紐付いていないポータル案件は case_payments.tool_id（一覧で選ぶ）で決める。

alter table tools add column if not exists maker_payout bigint;
alter table tools add column if not exists agent_payout bigint;

alter table case_payments add column if not exists tool_id uuid references tools(id) on delete set null;

-- いまの取り決め（設定の「ツール」で直せる）
update tools set name = 'BUGROCKS', maker_payout = 150000, agent_payout = 150000 where code = 'BU';
update tools set name = 'BUGROCKS', maker_payout = 50000, agent_payout = 50000 where code = 'LU';
