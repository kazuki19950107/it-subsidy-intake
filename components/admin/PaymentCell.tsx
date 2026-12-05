'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { PAYMENTS, PAYMENT_KEYS, shortYen, type CasePayments, type PaymentKey } from '@/lib/cases/payments';

function today(): string {
  return new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
}

/** 1 つの入金（押すと日付を入れる・直す・消す小さな枠が開く） */
function PaymentChip({ k, payments }: { k: PaymentKey; payments: CasePayments }) {
  const router = useRouter();
  const def = PAYMENTS[k];
  const value = payments[k];
  const no = payments.applicationNo;
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(value ?? today());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  const save = async (d: string | null) => {
    if (!no) return;
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch(`/api/admin/payments/${encodeURIComponent(no)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: k, date: d }),
      });
      const b = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(b.error ?? '保存できませんでした');
      setOpen(false);
      router.refresh();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const amount = payments.payouts?.[k];
  const who =
    (k === 'assemble_to_agent' && payments.agentCompany ? `${def.label}（${payments.agentCompany}）` : def.label) +
    (amount != null ? ` ${amount.toLocaleString()}円` : '');
  const title = !no
    ? `${who}: 交付申請番号がまだ無いので入れられません`
    : value
      ? `${who}: ${value.replace(/-/g, '/')} に入金済み`
      : `${who}: まだ`;

  return (
    <div className="relative" ref={box}>
      <button
        type="button"
        disabled={!no}
        title={title}
        onClick={() => {
          setDate(value ?? today());
          setErr(null);
          setOpen((o) => !o);
        }}
        className={`w-full text-left rounded px-1.5 py-0.5 text-[11px] whitespace-nowrap border ${
          value
            ? 'bg-teal-light border-teal/40 text-ink'
            : !no
              ? 'border-transparent text-mute/60 cursor-not-allowed'
              : 'border-rule text-mute hover:border-teal'
        }`}
      >
        <span className="inline-block w-9">{def.short}</span>
        {amount != null && <span className="tabular-nums mr-1 text-ink">{shortYen(amount)}</span>}
        {value ? <span className="tabular-nums">✓ {value.slice(5).replace('-', '/')}</span> : !no ? '－' : 'まだ'}
      </button>
      {open && (
        <div className="absolute z-20 right-0 mt-1 w-56 rounded-md border border-rule bg-white p-2 shadow-lg space-y-2">
          <div className="text-xs font-semibold text-ink">{who}</div>
          <input
            type="date"
            className="h-8 w-full rounded border border-rule px-2 text-sm"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            aria-label="入金日"
          />
          <div className="flex gap-1">
            <button
              type="button"
              disabled={busy || !date}
              onClick={() => save(date)}
              className="flex-1 rounded bg-teal text-white text-xs py-1 disabled:opacity-50"
            >
              {value ? '日付を直す' : '入金済みにする'}
            </button>
            {value && (
              <button
                type="button"
                disabled={busy}
                onClick={() => save(null)}
                className="rounded border border-rule text-xs px-2 py-1 text-mute hover:bg-off-white"
              >
                まだに戻す
              </button>
            )}
          </div>
          {err && <div className="text-[11px] text-accent">{err}</div>}
        </div>
      )}
    </div>
  );
}

/** プラン（BU・LU など）。紐付いた案件は表示だけ、紐付いていない案件は選べる */
function PlanPicker({ payments, options, candidates }: { payments: CasePayments; options: Array<{ id: string; code: string }>; candidates: string[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const no = payments.applicationNo;
  if (payments.planLocked && payments.plan) {
    return (
      <div className="text-[11px] text-mute" title="紐付いた案件のツールで決まります（案件の詳細で直せます）">
        プラン <span className="font-semibold text-ink">{payments.plan.code}</span>
      </div>
    );
  }
  if (!no || options.length === 0) return null;
  const save = async (toolId: string) => {
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch(`/api/admin/payments/${encodeURIComponent(no)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tool_id: toolId || null }),
      });
      const b = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(b.error ?? '保存できませんでした');
      router.refresh();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const undecided = !payments.plan && candidates.length > 1;
  return (
    <div className="flex items-center gap-1 text-[11px]">
      <span className={undecided ? 'text-accent' : 'text-mute'}>プラン</span>
      <select
        aria-label="プラン"
        disabled={busy}
        value={payments.plan?.id ?? ''}
        onChange={(e) => save(e.target.value)}
        className={`h-6 rounded border px-1 text-[11px] bg-white ${undecided ? 'border-accent text-accent' : 'border-rule text-ink'}`}
        title={undecided ? `${candidates.join('・')} のどれか選んでください（払う額とフィーが変わります）` : 'プラン（払う額とフィーが変わります）'}
      >
        <option value="">{undecided ? `${candidates.join('/')}?` : '－'}</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.code}
          </option>
        ))}
      </select>
      {err && <span className="text-accent">{err}</span>}
    </div>
  );
}

/** 一覧の「入金」の欄（プランと、4 つのお金の流れ） */
export function PaymentCell({
  payments,
  planOptions = [],
  planCandidates = [],
}: {
  payments: CasePayments;
  /** 選べるプラン（ポータル案件の一覧で渡す） */
  planOptions?: Array<{ id: string; code: string }>;
  planCandidates?: string[];
}) {
  return (
    <div className="space-y-0.5 min-w-[170px]">
      <PlanPicker payments={payments} options={planOptions} candidates={planCandidates} />
      <div className="grid grid-cols-2 gap-0.5">
        {PAYMENT_KEYS.map((k) => (
          <PaymentChip key={k} k={k} payments={payments} />
        ))}
      </div>
    </div>
  );
}

/** 入金がいくつ終わっているか（並べ替え用） */
export function paidCount(p: CasePayments | undefined): number | null {
  if (!p) return null;
  return PAYMENT_KEYS.filter((k) => p[k]).length;
}
