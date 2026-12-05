'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { FileText, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { InvoiceDialog } from './InvoiceDialog';

type Kind = 'fee' | 'vendor_to_client';

const KINDS: Record<Kind, { button: string; name: string }> = {
  fee: { button: 'フィーの請求書（Assemble → ベンダー）', name: 'フィーの請求書' },
  vendor_to_client: { button: 'お客様への請求書（ベンダー → お客様）', name: 'お客様への請求書' },
};

type Target = { id: string; name: string };
type Result = Target & { state: 'ok' | 'fail' | 'skip'; text: string };

/** API の下書き（lib/billing/defaultInvoice.ts の InvoiceDraftView） */
type Draft = {
  issuer_name: string;
  missing_settings: string[];
  settings_label: string;
  settings_href: string;
  amount_hint: string;
  bill_to_name: string;
  bill_to_address: string | null;
  items: Array<{ label: string; amount: number | null }>;
  warnings: string[];
  existing: { invoice_no: string; total: number } | null;
};

type Step = { kind: Kind; queue: Target[]; index: number; results: Result[]; draft: Draft | null };

const yen = (n: number) => `${Number(n).toLocaleString()}円`;

/**
 * 一覧で選んだ案件の請求書を作る。
 * - 1件ずつ確かめる: 案件ごとに宛名・品目・金額・発行日を直してから作る（とばすこともできる）
 * - まとめて作る: ふだんの中身・今日の日付で、順に作る（作ってある案件は作り直さない）
 */
export function BulkInvoiceBar({
  selected,
  onClear,
  endpointFor = (id) => `/api/admin/applications/${id}/invoice`,
}: {
  selected: Target[];
  onClear: () => void;
  /** 1 件分の請求書の API（案件一覧は案件 ID、ポータル案件は交付申請番号） */
  endpointFor?: (id: string) => string;
}) {
  const router = useRouter();
  const [checkEach, setCheckEach] = useState(true);
  const [running, setRunning] = useState<{ kind: Kind; done: number } | null>(null);
  const [step, setStep] = useState<Step | null>(null);
  const [results, setResults] = useState<{ kind: Kind; list: Result[] } | null>(null);
  const busy = !!running || !!step;

  const finish = (kind: Kind, list: Result[]) => {
    setStep(null);
    setRunning(null);
    if (list.length) setResults({ kind, list });
    router.refresh();
  };

  // 1件ずつ: index 件目の下書きを読んで画面を出す。読めなければ記録して次へ
  const goStep = async (kind: Kind, queue: Target[], index: number, list: Result[]) => {
    if (index >= queue.length) return finish(kind, list);
    const c = queue[index];
    setStep({ kind, queue, index, results: list, draft: null });
    try {
      const res = await fetch(`${endpointFor(c.id)}?kind=${kind}`, { cache: 'no-store' });
      const b = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(b.error ?? '中身を読めませんでした');
      setStep({ kind, queue, index, results: list, draft: b as Draft });
    } catch (e) {
      void goStep(kind, queue, index + 1, [...list, { ...c, state: 'fail', text: (e as Error).message }]);
    }
  };

  const runAll = async (kind: Kind) => {
    if (
      !confirm(
        `選んだ ${selected.length} 件の${KINDS[kind].name}を、ふだんの中身・今日の日付で作ります。\nすでに作ってある案件は作り直しません。よろしいですか？`,
      )
    )
      return;
    const list: Result[] = [];
    setResults(null);
    setRunning({ kind, done: 0 });
    for (const c of selected) {
      try {
        const res = await fetch(endpointFor(c.id), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ kind }),
        });
        const b = await res.json().catch(() => ({}));
        if (!res.ok) list.push({ ...c, state: 'fail', text: b.error ?? '作れませんでした' });
        else if (b.status === 'exists') list.push({ ...c, state: 'ok', text: `作成済み ${b.invoice_no}（${yen(b.total)}）` });
        else list.push({ ...c, state: 'ok', text: `作りました ${b.invoice_no}（${yen(b.total)}）` });
      } catch (e) {
        list.push({ ...c, state: 'fail', text: (e as Error).message });
      }
      setRunning({ kind, done: list.length });
    }
    finish(kind, list);
  };

  const start = (kind: Kind) => {
    if (checkEach) {
      setResults(null);
      void goStep(kind, [...selected], 0, []);
    } else void runAll(kind);
  };

  const current = step ? step.queue[step.index] : null;
  const count = (s: Result['state']) => results?.list.filter((r) => r.state === s).length ?? 0;

  if (selected.length === 0 && !results && !step) return null;
  return (
    <div className="rounded-md border border-teal/40 bg-teal-light/40 p-3 space-y-2">
      {selected.length > 0 && (
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-sm font-semibold text-ink">{selected.length} 件を選んでいます</span>
          <span className="text-xs text-mute">請求書を作る:</span>
          {(Object.keys(KINDS) as Kind[]).map((k) => (
            <Button key={k} size="sm" variant="outline" disabled={busy} onClick={() => start(k)}>
              <FileText className="w-4 h-4 mr-1" />
              {KINDS[k].button}
            </Button>
          ))}
          <label className="flex items-center gap-1 text-xs text-ink">
            <input type="checkbox" className="accent-teal" checked={checkEach} disabled={busy} onChange={(e) => setCheckEach(e.target.checked)} />
            1件ずつ宛名・金額を確かめて作る
          </label>
          <button type="button" className="text-xs text-mute hover:underline ml-auto" disabled={busy} onClick={onClear}>
            選ぶのをやめる
          </button>
        </div>
      )}
      {running && (
        <div className="text-sm text-ink">
          {KINDS[running.kind].name}を作っています… {running.done} / {selected.length} 件
        </div>
      )}
      {step && !step.draft && (
        <div className="text-sm text-ink">
          {KINDS[step.kind].name}の中身を読んでいます… {step.index + 1} / {step.queue.length} 件目
        </div>
      )}
      {step && step.draft && current && (
        <InvoiceDialog
          key={`${step.kind}-${current.id}`}
          endpoint={endpointFor(current.id)}
          extraBody={{ kind: step.kind }}
          title={`${KINDS[step.kind].name}: ${current.name}`}
          progress={`${step.index + 1} / ${step.queue.length} 件目`}
          issuerName={step.draft.issuer_name}
          initial={{ billTo: step.draft.bill_to_name, address: step.draft.bill_to_address, items: step.draft.items }}
          replacing={step.draft.existing ? `${step.draft.existing.invoice_no}・${yen(step.draft.existing.total)}` : null}
          missingSettings={step.draft.missing_settings}
          settingsHref={step.draft.settings_href}
          settingsLabel={step.draft.settings_label}
          amountHint={step.draft.amount_hint}
          warnings={step.draft.warnings}
          open
          onClose={() => finish(step.kind, step.results)}
          onSkip={() => void goStep(step.kind, step.queue, step.index + 1, [...step.results, { ...current, state: 'skip', text: 'とばしました' }])}
          onCreated={(r) =>
            void goStep(step.kind, step.queue, step.index + 1, [
              ...step.results,
              { ...current, state: 'ok', text: `作りました ${r.invoice_no}（${yen(r.total)}）` },
            ])
          }
        />
      )}
      {results && (
        <div className="space-y-1">
          <div className="flex items-center justify-between">
            <span className="text-sm font-semibold text-ink">
              {KINDS[results.kind].name}: {count('ok')} 件できました
              {count('skip') > 0 && <span className="text-mute">・{count('skip')} 件とばしました</span>}
              {count('fail') > 0 && <span className="text-accent">・{count('fail')} 件は作れませんでした</span>}
            </span>
            <button type="button" aria-label="結果を閉じる" onClick={() => setResults(null)} className="text-mute hover:text-ink">
              <X className="w-4 h-4" />
            </button>
          </div>
          <ul className="text-xs space-y-0.5">
            {results.list.map((r) => (
              <li key={r.id} className={r.state === 'fail' ? 'text-accent' : r.state === 'skip' ? 'text-mute' : 'text-charcoal'}>
                {r.name}: {r.text}
              </li>
            ))}
          </ul>
          <p className="text-[11px] text-mute">
            できた請求書は、一覧の「請求書」から開けます。中身を直したいときは、もう一度選んで「1件ずつ確かめて作る」で作り直せます（前の請求書は無効になります）。
          </p>
        </div>
      )}
    </div>
  );
}
