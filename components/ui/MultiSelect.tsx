'use client';

import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Check } from 'lucide-react';
import { cn } from '@/lib/utils/cn';

export type MultiSelectOption = { value: string; label: string; count?: number };

/**
 * 複数えらべる絞り込み。何もえらばないときは「すべて」。
 * ボタンを押すとチェックの一覧が開き、外を押すと閉じる。
 */
export function MultiSelect({
  label,
  options,
  value,
  onChange,
  className,
}: {
  label: string;
  options: MultiSelectOption[];
  value: string[];
  onChange: (v: string[]) => void;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  // 一覧から消えた値（前に保存した条件など）は数えない
  const selected = value.filter((v) => options.some((o) => o.value === v));
  const summary =
    selected.length === 0
      ? 'すべて'
      : selected.length === 1
        ? (options.find((o) => o.value === selected[0])?.label ?? selected[0])
        : `${selected.length}件えらぶ`;

  const toggle = (v: string) =>
    onChange(selected.includes(v) ? selected.filter((x) => x !== v) : [...selected, v]);

  return (
    <div ref={ref} className={cn('relative', className)}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label={`${label}で絞り込み`}
        className={cn(
          'h-11 w-full rounded-md border bg-white px-3 text-base text-left flex items-center gap-1 focus:outline-none focus:ring-2 focus:ring-teal',
          selected.length > 0 ? 'border-teal text-ink' : 'border-rule text-charcoal',
        )}
      >
        <span className="truncate flex-1">
          {label}: {summary}
        </span>
        <ChevronDown className={cn('w-4 h-4 text-mute shrink-0 transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="absolute z-20 mt-1 w-full min-w-[14rem] max-h-80 overflow-auto rounded-md border border-rule bg-white shadow-lg py-1">
          {selected.length > 0 && (
            <button
              type="button"
              onClick={() => onChange([])}
              className="w-full text-left px-3 py-2 text-xs text-teal hover:bg-off-white"
            >
              えらんだのを全部はずす
            </button>
          )}
          {options.length === 0 ? (
            <div className="px-3 py-2 text-xs text-mute">えらべるものがありません</div>
          ) : (
            options.map((o) => {
              const on = selected.includes(o.value);
              return (
                <button
                  key={o.value}
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={on}
                  onClick={() => toggle(o.value)}
                  className="w-full text-left px-3 py-2 text-sm flex items-center gap-2 hover:bg-off-white"
                >
                  <span
                    className={cn(
                      'w-4 h-4 rounded-sm border-2 flex items-center justify-center shrink-0',
                      on ? 'bg-teal border-teal text-white' : 'border-rule',
                    )}
                  >
                    {on && <Check className="w-3 h-3" />}
                  </span>
                  <span className="flex-1 break-all">{o.label}</span>
                  {o.count !== undefined && <span className="text-xs text-mute">{o.count}</span>}
                </button>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
