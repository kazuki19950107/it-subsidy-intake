'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { FileText, X } from 'lucide-react';
import { Button } from '@/components/ui/button';

type Kind = 'fee' | 'vendor_to_client';

const KINDS: Record<Kind, { button: string; name: string }> = {
  fee: { button: 'フィーの請求書（Assemble → ベンダー）', name: 'フィーの請求書' },
  vendor_to_client: { button: 'お客様への請求書（ベンダー → お客様）', name: 'お客様への請求書' },
};

type Result = { id: string; name: string; ok: boolean; text: string };

/** 一覧で選んだ案件の請求書を、1 件ずつ順に作る（ふだんの中身・今日の日付） */
export function BulkInvoiceBar({
  selected,
  onClear,
  endpointFor = (id) => `/api/admin/applications/${id}/invoice`,
}: {
  selected: Array<{ id: string; name: string }>;
  onClear: () => void;
  /** 1 件分の請求書を作る API（案件一覧は案件 ID、ポータル案件は交付申請番号） */
  endpointFor?: (id: string) => string;
}) {
  const router = useRouter();
  const [running, setRunning] = useState<{ kind: Kind; done: number } | null>(null);
  const [results, setResults] = useState<{ kind: Kind; list: Result[] } | null>(null);

  const run = async (kind: Kind) => {
    if (
      !confirm(
        `選んだ ${selected.length} 件の${KINDS[kind].name}を、今日の日付で作ります。\nすでに作ってある案件は作り直しません。よろしいですか？`,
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
        if (!res.ok) list.push({ ...c, ok: false, text: b.error ?? '作れませんでした' });
        else if (b.status === 'exists') list.push({ ...c, ok: true, text: `作成済み ${b.invoice_no}（${Number(b.total).toLocaleString()}円）` });
        else list.push({ ...c, ok: true, text: `作りました ${b.invoice_no}（${Number(b.total).toLocaleString()}円）` });
      } catch (e) {
        list.push({ ...c, ok: false, text: (e as Error).message });
      }
      setRunning({ kind, done: list.length });
    }
    setRunning(null);
    setResults({ kind, list });
    router.refresh();
  };

  if (selected.length === 0 && !results) return null;
  return (
    <div className="rounded-md border border-teal/40 bg-teal-light/40 p-3 space-y-2">
      {selected.length > 0 && (
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-sm font-semibold text-ink">{selected.length} 件を選んでいます</span>
          <span className="text-xs text-mute">請求書を作る:</span>
          {(Object.keys(KINDS) as Kind[]).map((k) => (
            <Button key={k} size="sm" variant="outline" disabled={!!running} onClick={() => run(k)}>
              <FileText className="w-4 h-4 mr-1" />
              {KINDS[k].button}
            </Button>
          ))}
          <button type="button" className="text-xs text-mute hover:underline ml-auto" disabled={!!running} onClick={onClear}>
            選ぶのをやめる
          </button>
        </div>
      )}
      {running && (
        <div className="text-sm text-ink">
          {KINDS[running.kind].name}を作っています… {running.done} / {selected.length} 件
        </div>
      )}
      {results && (
        <div className="space-y-1">
          <div className="flex items-center justify-between">
            <span className="text-sm font-semibold text-ink">
              {KINDS[results.kind].name}: {results.list.filter((r) => r.ok).length} 件できました
              {results.list.some((r) => !r.ok) && <span className="text-accent">・{results.list.filter((r) => !r.ok).length} 件は作れませんでした</span>}
            </span>
            <button type="button" aria-label="結果を閉じる" onClick={() => setResults(null)} className="text-mute hover:text-ink">
              <X className="w-4 h-4" />
            </button>
          </div>
          <ul className="text-xs space-y-0.5">
            {results.list.map((r) => (
              <li key={r.id} className={r.ok ? 'text-charcoal' : 'text-accent'}>
                {r.name}: {r.text}
              </li>
            ))}
          </ul>
          <p className="text-[11px] text-mute">
            できた請求書は、一覧の「請求書」から開けます。紐付いた案件は、案件の詳細（お客様への請求書）と「売上・請求」（フィーの請求書）からも開けて、そこで中身を直して「作り直す」こともできます。
          </p>
        </div>
      )}
    </div>
  );
}
