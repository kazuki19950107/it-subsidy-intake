'use client';

import { useMemo, useState } from 'react';
import { useSavedState } from '@/lib/hooks/useSavedState';
import Link from 'next/link';
import { Search, X, AlertTriangle, KeyRound, ChevronDown, FileText } from 'lucide-react';
import { PaymentCell, paidCount } from '@/components/admin/PaymentCell';
import { BulkInvoiceBar } from '@/components/admin/BulkInvoiceBar';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { PortalSyncButton } from '@/components/admin/PortalSyncButton';
import type { PortalCaseWithVendor } from '@/lib/portal/queries';
import { formatJpDate } from '@/lib/utils/dateCheck';
import { useTableSort, type SortColumns } from '@/lib/hooks/useTableSort';
import { SortButton } from '@/components/ui/SortableHead';
import { MultiSelect, type MultiSelectOption } from '@/components/ui/MultiSelect';

/** ツールが分からない案件をえらぶための値 */
const NO_TOOL = '__none__';

/** 値ごとの件数つきの選択肢。並べ方は compare で決める */
function optionsOf(values: (string | null)[][], compare?: (a: string, b: string) => number): MultiSelectOption[] {
  const counts = new Map<string, number>();
  for (const vs of values) for (const v of new Set(vs)) if (v) counts.set(v, (counts.get(v) ?? 0) + 1);
  return Array.from(counts.entries())
    .sort((a, b) => (compare ? compare(a[0], b[0]) : a[0].localeCompare(b[0], 'ja')))
    .map(([v, n]) => ({ value: v, label: v, count: n }));
}

/** 「第3次」「3次」などの数字で並べる（数字が無いものは後ろ） */
function roundNum(s: string): number {
  const m = s.match(/(\d+)/);
  return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER;
}

const COLUMNS: SortColumns<PortalCaseWithVendor> = {
  no: (c) => c.application_no,
  name: (c) => c.applicant_name,
  pref: (c) => c.prefecture,
  year: (c) => `${c.fiscal_year ?? ''} ${c.round ?? ''}`.trim() || null,
  status: (c) => c.status,
  updated: (c) => c.status_updated_on,
  granted: (c) => c.granted_on,
  paid: (c) => paidCount(c.payments),
  handler: (c) => c.handler_name,
  linked: (c) => c.application?.company_name || c.application?.applicant_name || null,
};

type VendorSummary = {
  id: string;
  name: string;
  lastRun: {
    status: string;
    started_at: string;
    finished_at: string | null;
    rows_count: number | null;
    error: string | null;
  } | null;
};

function statusVariant(s: string | null): 'default' | 'muted' | 'success' | 'warning' | 'destructive' | 'secondary' {
  if (!s) return 'muted';
  if (/不採択|破棄|辞退|取下/.test(s)) return 'destructive';
  if (/未報告|要訂正|不備|差し戻し|未完了/.test(s)) return 'warning';
  if (/報告済|完了|承認済|交付決定/.test(s)) return 'success';
  if (/審査中|申請中|入力中|待ち/.test(s)) return 'secondary';
  return 'default';
}

/** 検索の欄で交付済の日を探せるように、いろいろな書き方にする（2026-12-02・2026/12/02・2026年12月2日・12月2日・12/02） */
function grantedSearchTexts(d: string | null): string[] {
  if (!d) return [];
  const [y, m, day] = d.split('-');
  const mm = String(Number(m));
  const dd = String(Number(day));
  return [d, `${y}/${m}/${day}`, `${y}/${mm}/${dd}`, `${y}年${mm}月${dd}日`, `${mm}月${dd}日`, `${m}/${day}`, `${mm}/${dd}`];
}

function activeOf(sel: string[], opts: MultiSelectOption[]): string[] {
  return Array.isArray(sel) ? sel.filter((v) => opts.some((o) => o.value === v)) : [];
}

export function PortalCasesClient({
  cases,
  vendors,
  planOptions = [],
}: {
  cases: PortalCaseWithVendor[];
  vendors: VendorSummary[];
  /** 選べるプラン（有効なツールの頭文字） */
  planOptions?: Array<{ id: string; code: string }>;
}) {
  // 検索・絞り込みはこのブラウザに保存し、次に開いたときも同じ条件で表示する
  const [q, setQ] = useSavedState('portal.q', '');
  // 年度・募集回・ステータス・ツール・取得元は複数えらべる（何もえらばないと全部）
  const [years, setYears] = useSavedState<string[]>('portal.years', []);
  const [rounds, setRounds] = useSavedState<string[]>('portal.rounds', []);
  const [statuses, setStatuses] = useSavedState<string[]>('portal.statuses', []);
  const [tools, setTools] = useSavedState<string[]>('portal.tools', []);
  const [vendorIds, setVendorIds] = useSavedState<string[]>('portal.vendors', []);
  const [linkedOnly, setLinkedOnly] = useSavedState('portal.linkedOnly', false);
  // 交付済の日の範囲（YYYY-MM-DD。空ならその側は絞らない）
  const [grantedFrom, setGrantedFrom] = useSavedState('portal.grantedFrom', '');
  const [grantedTo, setGrantedTo] = useSavedState('portal.grantedTo', '');

  const yearOptions = useMemo(() => optionsOf(cases.map((c) => [c.fiscal_year]), (a, b) => b.localeCompare(a)), [cases]);
  const roundOptions = useMemo(
    () => optionsOf(cases.map((c) => [c.round]), (a, b) => roundNum(a) - roundNum(b) || a.localeCompare(b, 'ja')),
    [cases],
  );
  const statusOptions = useMemo(() => optionsOf(cases.map((c) => [c.status])), [cases]);
  const toolOptions = useMemo(() => {
    const opts = optionsOf(cases.map((c) => c.tool_names));
    const unknown = cases.filter((c) => c.tool_names.length === 0).length;
    return unknown > 0 ? [...opts, { value: NO_TOOL, label: 'ツールが分からない', count: unknown }] : opts;
  }, [cases]);
  const vendorOptions = useMemo(
    () =>
      vendors.map((v) => ({
        value: v.id,
        label: v.name,
        count: cases.filter((c) => c.source_vendor_ids.includes(v.id)).length,
      })),
    [cases, vendors],
  );
  // 前に保存した条件のうち、今の一覧に無い値は無視する（何も当たらなくなるのを防ぐ）
  const fYears = useMemo(() => activeOf(years, yearOptions), [years, yearOptions]);
  const fRounds = useMemo(() => activeOf(rounds, roundOptions), [rounds, roundOptions]);
  const fStatuses = useMemo(() => activeOf(statuses, statusOptions), [statuses, statusOptions]);
  const fTools = useMemo(() => activeOf(tools, toolOptions), [tools, toolOptions]);
  const fVendors = useMemo(() => activeOf(vendorIds, vendorOptions), [vendorIds, vendorOptions]);
  const anyFilter =
    !!q || linkedOnly || !!grantedFrom || !!grantedTo || fYears.length + fRounds.length + fStatuses.length + fTools.length + fVendors.length > 0;

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return cases.filter((c) => {
      if (fYears.length > 0 && !fYears.includes(c.fiscal_year ?? '')) return false;
      if (fRounds.length > 0 && !fRounds.includes(c.round ?? '')) return false;
      if (fStatuses.length > 0 && !fStatuses.includes(c.status ?? '')) return false;
      if (fVendors.length > 0 && !c.source_vendor_ids.some((id) => fVendors.includes(id))) return false;
      if (fTools.length > 0) {
        const hit =
          c.tool_names.some((t) => fTools.includes(t)) || (c.tool_names.length === 0 && fTools.includes(NO_TOOL));
        if (!hit) return false;
      }
      if (linkedOnly && !c.application) return false;
      if (grantedFrom || grantedTo) {
        if (!c.granted_on) return false;
        if (grantedFrom && c.granted_on < grantedFrom) return false;
        if (grantedTo && c.granted_on > grantedTo) return false;
      }
      if (!needle) return true;
      return [
        c.application_no,
        c.applicant_name,
        c.prefecture,
        c.round,
        c.application_type,
        c.status,
        c.handler_name,
        c.fiscal_year,
        ...c.tool_names,
        c.application?.company_name,
        c.application?.applicant_name,
        ...grantedSearchTexts(c.granted_on),
      ]
        .filter(Boolean)
        .some((f) => String(f).toLowerCase().includes(needle));
    });
  }, [cases, q, linkedOnly, grantedFrom, grantedTo, fYears, fRounds, fStatuses, fTools, fVendors]);
  const { sorted, sort, toggle } = useTableSort('portal', filtered, COLUMNS, { firstDir: { updated: 'desc', year: 'desc', granted: 'desc' } });
  // 請求書をまとめて作るために選んだ案件（交付申請番号）。絞り込みで見えないものは対象にしない
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const selected = sorted.filter((c) => picked.has(c.application_no)).map((c) => ({ id: c.application_no, name: c.applicant_name ?? c.application_no }));
  const allPicked = sorted.length > 0 && sorted.every((c) => picked.has(c.application_no));
  const togglePick = (no: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(no)) next.delete(no);
      else next.add(no);
      return next;
    });
  const [vendorsOpen, setVendorsOpen] = useSavedState('portal.vendorsOpen', false);
  // 失敗した・同期中・まだ同期していない会社は、たたんでいても出す（押す必要があるため）
  const needsAttention = vendors.filter((v) => !v.lastRun || v.lastRun.status !== 'success');
  const vendorSummary = useMemo(() => {
    const failed = vendors.filter((v) => v.lastRun?.status === 'error').length;
    const running = vendors.filter((v) => v.lastRun?.status === 'running').length;
    const never = vendors.filter((v) => !v.lastRun).length;
    const okDates = vendors
      .filter((v) => v.lastRun?.status === 'success')
      .map((v) => v.lastRun!.finished_at ?? v.lastRun!.started_at)
      .sort();
    const last = okDates.length > 0 ? `（最終 ${formatJpDate(okDates[okDates.length - 1])}）` : '';
    if (failed + running + never === 0) return `すべて取得できています${last}`;
    return [
      failed > 0 ? `失敗 ${failed}社` : null,
      running > 0 ? `同期中 ${running}社` : null,
      never > 0 ? `未同期 ${never}社` : null,
      `取得済み ${vendors.length - failed - running - never}社${last}`,
    ]
      .filter(Boolean)
      .join('・');
  }, [vendors]);
  const head = (key: string, label: string) => <SortButton label={label} sortKey={key} sort={sort} onSort={toggle} />;

  return (
    <div className="space-y-4">
      {/* 同期コントロール。ふだんはたたみ、失敗・同期中の会社だけは常に出す */}
      <div className="bg-white rounded-md border border-rule p-3 space-y-2">
        <button
          type="button"
          onClick={() => setVendorsOpen((o) => !o)}
          aria-expanded={vendorsOpen}
          className="w-full flex flex-wrap items-center gap-x-2 gap-y-1 text-left"
        >
          <span className="text-xs font-semibold text-charcoal flex items-center gap-1">
            <KeyRound className="w-3.5 h-3.5" />
            ポータルに接続できるベンダー（{vendors.length}社）
          </span>
          <span className="text-xs text-mute">{vendorSummary}</span>
          <ChevronDown
            className={`w-4 h-4 text-mute ml-auto transition-transform ${vendorsOpen ? 'rotate-180' : ''}`}
          />
        </button>
        {vendors.length === 0 ? (
          <p className="text-xs text-mute">
            ログインIDとパスワードが登録されたベンダーがありません。
            <Link href="/admin/vendors" className="text-teal hover:underline ml-1">
              ベンダー管理
            </Link>
            で登録してください。
          </p>
        ) : (
          (vendorsOpen || needsAttention.length > 0) && (
            <ul className="divide-y divide-rule/60">
              {(vendorsOpen ? vendors : needsAttention).map((v) => (
                <VendorRow key={v.id} v={v} />
              ))}
            </ul>
          )
        )}
        {!vendorsOpen && needsAttention.length > 0 && (
          <button type="button" onClick={() => setVendorsOpen(true)} className="text-xs text-teal hover:underline">
            ほかの {vendors.length - needsAttention.length}社も表示
          </button>
        )}
      </div>

      {/* 検索・絞り込み */}
      <div className="flex flex-col sm:flex-row gap-2">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-mute absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="申請番号・申請者名・都道府県・担当事業者・ツール名・交付済の日（例: 12/02）で検索"
            className="pl-9 pr-9"
            aria-label="ポータル案件を検索"
          />
          {q && (
            <button
              type="button"
              onClick={() => setQ('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded text-mute hover:text-ink"
              aria-label="検索をクリア"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {yearOptions.length > 0 && (
          <MultiSelect label="年度" options={yearOptions} value={fYears} onChange={setYears} className="w-full sm:w-44" />
        )}
        {roundOptions.length > 0 && (
          <MultiSelect label="募集回" options={roundOptions} value={fRounds} onChange={setRounds} className="w-full sm:w-44" />
        )}
        <MultiSelect label="ステータス" options={statusOptions} value={fStatuses} onChange={setStatuses} className="w-full sm:w-56" />
        <MultiSelect label="ツール" options={toolOptions} value={fTools} onChange={setTools} className="w-full sm:w-56" />
        {vendors.length > 1 && (
          <MultiSelect label="取得元" options={vendorOptions} value={fVendors} onChange={setVendorIds} className="w-full sm:w-52" />
        )}
        <label className="flex items-center gap-2 text-sm text-charcoal whitespace-nowrap">
          <input
            type="checkbox"
            checked={linkedOnly}
            onChange={(e) => setLinkedOnly(e.target.checked)}
            className="accent-teal"
          />
          紐づき済みのみ
        </label>
        <div className="flex items-center gap-1 text-sm text-charcoal whitespace-nowrap">
          <span className="text-xs text-mute">交付済の日</span>
          <input
            type="date"
            value={grantedFrom}
            onChange={(e) => setGrantedFrom(e.target.value)}
            className="h-9 rounded-md border border-rule bg-white px-2 text-sm"
            aria-label="交付済の日（この日から）"
          />
          <span className="text-mute">〜</span>
          <input
            type="date"
            value={grantedTo}
            onChange={(e) => setGrantedTo(e.target.value)}
            className="h-9 rounded-md border border-rule bg-white px-2 text-sm"
            aria-label="交付済の日（この日まで）"
          />
          {(grantedFrom || grantedTo) && (
            <button
              type="button"
              onClick={() => {
                setGrantedFrom('');
                setGrantedTo('');
              }}
              className="p-1 rounded text-mute hover:text-ink"
              aria-label="交付済の日の絞り込みをはずす"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>
      {anyFilter && (
        <div className="text-xs text-mute flex items-center gap-2">
          <span>
            全{cases.length}件中 <span className="font-semibold text-ink">{filtered.length}件</span> を表示
          </span>
          <button
            type="button"
            onClick={() => {
              setQ('');
              setYears([]);
              setRounds([]);
              setStatuses([]);
              setTools([]);
              setVendorIds([]);
              setLinkedOnly(false);
              setGrantedFrom('');
              setGrantedTo('');
            }}
            className="text-teal hover:underline"
          >
            条件を全部はずす
          </button>
        </div>
      )}

      <div className="bg-white rounded-md border border-rule">
        {cases.length === 0 ? (
          <div className="text-center py-16 text-mute">
            まだ取り込んでいません。上の「今すぐ同期」を押してください。
          </div>
        ) : filtered.length === 0 ? (
          <div className="text-center py-16 text-mute">条件に一致する案件はありません。</div>
        ) : (
          <>
            <div className="hidden md:block">
              <div className="p-3 pb-0 empty:hidden">
                <BulkInvoiceBar
                  selected={selected}
                  onClear={() => setPicked(new Set())}
                  endpointFor={(no) => `/api/admin/portal-invoices/${encodeURIComponent(no)}`}
                />
              </div>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-8">
                      <input
                        type="checkbox"
                        aria-label="表示している案件を全部選ぶ"
                        title="表示している案件を全部選ぶ（請求書をまとめて作るとき）"
                        checked={allPicked}
                        onChange={() => setPicked(allPicked ? new Set() : new Set(sorted.map((c) => c.application_no)))}
                      />
                    </TableHead>
                    <TableHead>{head('no', '交付申請番号')}</TableHead>
                    <TableHead>{head('name', '申請者名')}</TableHead>
                    <TableHead>{head('pref', '都道府県')}</TableHead>
                    <TableHead>{head('year', '年度 / 募集回')}</TableHead>
                    <TableHead>{head('status', 'ステータス')}</TableHead>
                    <TableHead>{head('updated', '更新日')}</TableHead>
                    <TableHead>{head('granted', '交付済の日')}</TableHead>
                    <TableHead>{head('paid', '入金・請求書')}</TableHead>
                    <TableHead>{head('handler', '担当事業者')}</TableHead>
                    <TableHead>{head('linked', '当システムの申請')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {sorted.map((c) => (
                    <TableRow key={c.id}>
                      <TableCell>
                        <input
                          type="checkbox"
                          aria-label={`${c.applicant_name ?? c.application_no}を選ぶ`}
                          checked={picked.has(c.application_no)}
                          onChange={() => togglePick(c.application_no)}
                        />
                      </TableCell>
                      <TableCell className="font-mono text-xs">{c.application_no}</TableCell>
                      <TableCell>
                        <div className="font-medium">{c.applicant_name ?? '-'}</div>
                        {c.application_type && (
                          <div className="text-[11px] text-mute">{c.application_type}</div>
                        )}
                        {c.tool_names.length > 0 && (
                          <div className="text-[11px] text-mute">ツール: {c.tool_names.join('・')}</div>
                        )}
                      </TableCell>
                      <TableCell className="text-sm">{c.prefecture ?? '-'}</TableCell>
                      <TableCell className="text-sm">
                        <div>{c.fiscal_year ?? '-'}</div>
                        <div className="text-[11px] text-mute">{c.round ?? '-'}</div>
                      </TableCell>
                      <TableCell>
                        <Badge variant={statusVariant(c.status)}>{c.status ?? '-'}</Badge>
                      </TableCell>
                      <TableCell className="text-xs text-mute">
                        {c.status_updated_on ? formatJpDate(c.status_updated_on) : '-'}
                      </TableCell>
                      <TableCell className="text-xs whitespace-nowrap">
                        {c.granted_on ? <span className="text-ok">{formatJpDate(c.granted_on)}</span> : <span className="text-mute">-</span>}
                      </TableCell>
                      <TableCell>
                        <PaymentCell payments={c.payments} planOptions={planOptions} planCandidates={c.plan_candidates} />
                        <InvoiceLinks invoices={c.invoices} />
                      </TableCell>
                      <TableCell className="text-sm">
                        <div>{c.handler_name ?? '-'}</div>
                        {c.source_vendor_names.length > 1 && (
                          <div className="text-[11px] text-mute">
                            取得元: {c.source_vendor_names.join('・')}
                          </div>
                        )}
                      </TableCell>
                      <TableCell>
                        {c.application ? (
                          <Link
                            href={`/admin/dashboard/${c.application.id}`}
                            className="text-teal hover:underline text-sm"
                          >
                            {c.application.company_name || c.application.applicant_name || '（未入力）'}
                          </Link>
                        ) : (
                          <span className="text-xs text-mute">未紐づけ</span>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>

            <ul className="md:hidden divide-y divide-rule/60">
              {sorted.map((c) => (
                <li key={c.id} className="p-3 space-y-1">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-semibold text-sm truncate">{c.applicant_name ?? '-'}</div>
                      <div className="font-mono text-[11px] text-mute">{c.application_no}</div>
                    </div>
                    <Badge variant={statusVariant(c.status)}>{c.status ?? '-'}</Badge>
                  </div>
                  <div className="text-xs text-mute">
                    {[c.fiscal_year, c.prefecture, c.round, c.handler_name].filter(Boolean).join('・')}
                    {c.status_updated_on && ` ・ ${formatJpDate(c.status_updated_on)}`}
                  </div>
                  {c.granted_on && <div className="text-xs text-ok">交付済 {formatJpDate(c.granted_on)}</div>}
                  {c.tool_names.length > 0 && (
                    <div className="text-xs text-mute">ツール: {c.tool_names.join('・')}</div>
                  )}
                  {c.application ? (
                    <Link
                      href={`/admin/dashboard/${c.application.id}`}
                      className="text-xs text-teal hover:underline"
                    >
                      申請: {c.application.company_name || c.application.applicant_name || '（未入力）'} →
                    </Link>
                  ) : (
                    <div className="text-xs text-mute">未紐づけ</div>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}

/** 作ってある請求書へのリンク（PDF） */
function InvoiceLinks({ invoices }: { invoices: PortalCaseWithVendor['invoices'] }) {
  const list = [
    invoices.vendor ? { ...invoices.vendor, label: 'お客様あて' } : null,
    invoices.fee ? { ...invoices.fee, label: 'フィー' } : null,
  ].filter((x): x is { id: string; invoice_no: string; label: string } => !!x);
  if (list.length === 0) return null;
  return (
    <div className="mt-0.5 flex flex-col gap-0.5">
      {list.map((i) => (
        <a
          key={i.id}
          href={`/api/admin/invoices/${i.id}/pdf`}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-[10px] text-teal hover:underline whitespace-nowrap"
          title={i.invoice_no}
        >
          <FileText className="w-3 h-3" />
          請求書（{i.label}）
        </a>
      ))}
    </div>
  );
}

/** ベンダー 1 社分の行（前回の結果と「今すぐ同期」） */
function VendorRow({ v }: { v: VendorSummary }) {
  return (
    <li className="py-2 flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
      <div className="flex-1 min-w-0">
        <div className="text-sm font-medium truncate">{v.name}</div>
        <div className="text-xs text-mute">
          {v.lastRun ? (
            v.lastRun.status === 'success' ? (
              <>
                前回 {formatJpDate(v.lastRun.finished_at ?? v.lastRun.started_at)} に {v.lastRun.rows_count ?? 0}件取得
                {v.lastRun.error && (
                  <span className="text-warn inline-flex items-center gap-1 ml-2">
                    <AlertTriangle className="w-3 h-3" />
                    {v.lastRun.error}
                  </span>
                )}
              </>
            ) : v.lastRun.status === 'running' ? (
              <>同期中（{formatJpDate(v.lastRun.started_at)} 開始）</>
            ) : (
              <span className="text-accent inline-flex items-center gap-1" title={v.lastRun.error ?? undefined}>
                <AlertTriangle className="w-3 h-3" />
                {/* 2 行目以降は調査用の診断なので、画面には 1 行目だけ出す（マウスを乗せると全部） */}
                前回失敗: {v.lastRun.error?.split('\n')[0] ?? '原因不明'}
              </span>
            )
          ) : (
            'まだ同期していません'
          )}
        </div>
      </div>
      <PortalSyncButton vendorId={v.id} vendorName={v.name} label="今すぐ同期" />
    </li>
  );
}
