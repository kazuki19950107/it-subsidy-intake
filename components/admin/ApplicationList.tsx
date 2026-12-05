'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { PaymentCell, paidCount } from '@/components/admin/PaymentCell';
import { BulkInvoiceBar } from '@/components/admin/BulkInvoiceBar';
import type { CasePayments } from '@/lib/cases/payments';
import { Building2, StickyNote } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ProgressBar } from '@/components/ui/ProgressBar';
import type { Application } from '@/lib/supabase/types';
import { formatJpDate } from '@/lib/utils/dateCheck';
import { useTableSort, type SortColumns } from '@/lib/hooks/useTableSort';
import { SortButton } from '@/components/ui/SortableHead';
import type { SortDir, SortState } from '@/lib/utils/sortRows';

export type ApplicationWithProgress = Application & {
  _progress: number;
  _step: string;
  _vendorName?: string | null;
  _stage?: { name: string; color: string; order?: number } | null;
  _toolCode?: string | null;
  _staffName?: string | null;
  _nextDue?: string | null;
  _openChecks?: number;
  /** 次にやること（フェーズ・だれが） */
  _next?: { label: string; who: 'staff' | 'customer' | 'auto'; phase: number } | null;
  /** 入金のようす（4 つのお金の流れ） */
  _payments?: CasePayments;
  /** 交付済（補助金の入金）になった日 YYYY-MM-DD */
  _grantPaidOn?: string | null;
  /** 作ってある請求書の番号（無効にしたものは除く） */
  _invoices?: { fee: string | null; vendor: string | null };
};

function slashDate(d: string): string {
  return d.replace(/-/g, '/');
}

const CIRCLED = ['', '①', '②', '③', '④', '⑤', '✓'];

function NextLabel({ next }: { next?: ApplicationWithProgress['_next'] }) {
  if (!next) return <span className="text-mute text-xs">-</span>;
  const tone =
    next.phase === 6 ? 'text-ok' : next.who === 'staff' ? 'text-ink font-semibold' : 'text-mute';
  return (
    <span className={`inline-flex items-center gap-1 text-[12px] whitespace-nowrap ${tone}`} title={next.who === 'staff' ? '社内がやること' : next.who === 'customer' ? 'お客様を待っている' : '自動で進むのを待っている'}>
      <span className="text-[13px]">{CIRCLED[next.phase] ?? ''}</span>
      {next.label}
      {next.who === 'customer' && next.phase !== 6 ? <span className="text-[10px]">待ち</span> : null}
    </span>
  );
}

function StageBadge({ stage }: { stage?: { name: string; color: string } | null }) {
  if (!stage) return <span className="text-mute text-xs">-</span>;
  return (
    <span className="inline-flex items-center gap-1.5 text-[13px] text-ink whitespace-nowrap">
      <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: stage.color }} />
      {stage.name}
    </span>
  );
}

function DueLabel({ due }: { due?: string | null }) {
  if (!due) return <span className="text-mute text-xs">-</span>;
  const today = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
  const overdue = due < today;
  return (
    <span className={`text-xs whitespace-nowrap ${overdue ? 'text-accent font-semibold' : 'text-charcoal'}`}>
      {due.slice(5).replace('-', '/')}
      {overdue ? ' 期限切れ' : ''}
    </span>
  );
}

/** 「次にやること」の下に出す期限（期限切れは赤、7日以内は灰色。それより先は出さない） */
function DueHint({ due }: { due?: string | null }) {
  if (!due) return null;
  const today = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
  const soon = new Date(Date.now() + 9 * 3600_000 + 7 * 86400_000).toISOString().slice(0, 10);
  if (due > soon) return null;
  const md = due.slice(5).replace('-', '/');
  return due < today ? (
    <div className="text-[11px] text-accent font-semibold whitespace-nowrap">期限切れ {md}</div>
  ) : (
    <div className="text-[11px] text-mute whitespace-nowrap">期限 {md}</div>
  );
}

function portalVariant(s: string | null): 'default' | 'muted' | 'success' | 'warning' | 'destructive' | 'secondary' {
  if (!s) return 'muted';
  if (/不採択|破棄|辞退|取下/.test(s)) return 'destructive';
  if (/未報告|要訂正|不備|差し戻し|未完了/.test(s)) return 'warning';
  if (/報告済|完了|承認済|交付決定/.test(s)) return 'success';
  if (/審査中|申請中|入力中|待ち/.test(s)) return 'secondary';
  return 'default';
}

const STATUS_LABEL: Record<string, { label: string; variant: 'default' | 'muted' | 'success' | 'warning' | 'destructive' | 'secondary' }> = {
  draft: { label: '入力中', variant: 'muted' },
  analyzing: { label: '解析中', variant: 'secondary' },
  review: { label: '確認待ち', variant: 'warning' },
  submitted: { label: '送信済', variant: 'default' },
  rejected: { label: '差戻し', variant: 'destructive' },
  completed: { label: '完了', variant: 'success' },
};

const STEP_LABEL: Record<string, string> = {
  landing: 'URL開封',
  info: '基本情報',
  documents: '書類提出',
  review: '確認',
  complete: '完了',
};

const COLUMNS: SortColumns<ApplicationWithProgress> = {
  stage: (a) => a._stage?.order ?? null,
  next: (a) => (a._next ? a._next.phase * 10 + (a._next.who === 'staff' ? 0 : 1) : null),
  company: (a) => a.company_name || a.applicant_name || null,
  round: (a) => (a.round != null ? a.round * 1000 : null),
  tool: (a) => a._toolCode ?? null,
  staff: (a) => a._staffName ?? null,
  portal: (a) => a.portal_status ?? null,
  granted: (a) => a._grantPaidOn ?? null,
  paid: (a) => paidCount(a._payments),
  due: (a) => a._nextDue ?? null,
  form: (a) => a._progress,
  updated: (a) => a.updated_at,
};
const COLUMN_LABELS: Record<string, string> = {
  stage: '段階',
  next: '次にやること',
  company: '会社名',
  round: '回次',
  tool: 'ツール',
  staff: '担当',
  portal: 'ポータル',
  granted: '交付済の日',
  paid: '入金の済んだ数',
  due: '次の期限',
  form: 'フォームの進み具合',
  updated: '更新日',
};
const FIRST_DIR: Partial<Record<string, SortDir>> = { round: 'desc', form: 'desc', updated: 'desc', granted: 'desc' };
/** ?sort= で開いたときの並び（使い方ページのリンクなど） */
const URL_SORTS: Record<string, SortState> = {
  due: { key: 'due', dir: 'asc' },
  round: { key: 'round', dir: 'desc' },
  stage: { key: 'stage', dir: 'asc' },
};

export function ApplicationList({
  applications: rows,
  emptyMessage,
  urlSort,
}: {
  applications: ApplicationWithProgress[];
  emptyMessage?: string;
  urlSort?: string | null;
}) {
  const router = useRouter();
  const { sorted: applications, sort, toggle, setSort } = useTableSort('cases', rows, COLUMNS, { firstDir: FIRST_DIR });
  useEffect(() => {
    if (urlSort && URL_SORTS[urlSort]) setSort(URL_SORTS[urlSort]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlSort]);
  const head = (key: string, label: string) => <SortButton label={label} sortKey={key} sort={sort} onSort={toggle} />;
  // 請求書をまとめて作るために選んだ案件（絞り込みで見えなくなったものは外す）
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const visibleIds = useMemo(() => new Set(applications.map((a) => a.id)), [applications]);
  const selected = applications.filter((a) => picked.has(a.id)).map((a) => ({ id: a.id, name: a.company_name || a.applicant_name || '（未入力）' }));
  const allPicked = applications.length > 0 && applications.every((a) => picked.has(a.id));
  const togglePick = (id: string) =>
    setPicked((prev) => {
      const next = new Set(Array.from(prev).filter((x) => visibleIds.has(x)));
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  if (applications.length === 0) {
    return (
      <div className="text-center py-16 text-mute">
        {emptyMessage ?? 'まだ申請がありません。'}
      </div>
    );
  }
  return (
    <>
      {/* Desktop: テーブル */}
      <div className="hidden md:block">
        <div className="p-3 pb-0 empty:hidden">
          <BulkInvoiceBar selected={selected} onClear={() => setPicked(new Set())} />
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
                  onChange={() => setPicked(allPicked ? new Set() : new Set(applications.map((a) => a.id)))}
                />
              </TableHead>
              <TableHead>{head('stage', '段階')}</TableHead>
              <TableHead>{head('next', '次にやること')}</TableHead>
              <TableHead>{head('company', '会社・申請者')}</TableHead>
              <TableHead>
                {head('round', '回次')}
                <span className="mx-1 text-rule">・</span>
                {head('tool', 'ツール')}
              </TableHead>
              <TableHead>{head('staff', '担当')}</TableHead>
              <TableHead>
                {head('portal', 'ポータル')}
                <span className="mx-1 text-rule">・</span>
                {head('granted', '交付済')}
              </TableHead>
              <TableHead>{head('paid', '入金')}</TableHead>
              <TableHead className="w-[150px]">{head('form', 'フォーム')}</TableHead>
              <TableHead>{head('updated', '更新')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {applications.map((a) => {
              const status = STATUS_LABEL[a.status] ?? { label: a.status, variant: 'muted' as const };
              return (
                <TableRow
                  key={a.id}
                  className="cursor-pointer"
                  onClick={(e) => {
                    // 行のどこを押しても案件の詳細へ（Ctrl/⌘ や中ボタンなら新しいタブ）
                    if ((e.target as HTMLElement).closest('a,button,input,label,[data-no-row-click]')) return;
                    const url = `/admin/dashboard/${a.id}`;
                    if (e.metaKey || e.ctrlKey) window.open(url, '_blank');
                    else router.push(url);
                  }}
                  onAuxClick={(e) => {
                    if (e.button === 1) window.open(`/admin/dashboard/${a.id}`, '_blank');
                  }}
                >
                  <TableCell data-no-row-click>
                    <input
                      type="checkbox"
                      aria-label={`${a.company_name || a.applicant_name || '案件'}を選ぶ`}
                      checked={picked.has(a.id)}
                      onChange={() => togglePick(a.id)}
                    />
                  </TableCell>
                  <TableCell>
                    <StageBadge stage={a._stage} />
                  </TableCell>
                  <TableCell>
                    <NextLabel next={a._next} />
                    <DueHint due={a._nextDue} />
                  </TableCell>
                  <TableCell>
                    <Link href={`/admin/dashboard/${a.id}`} className="font-medium text-ink hover:underline">
                      {a.company_name || a.applicant_name || '（未入力）'}
                    </Link>
                    {((a.company_name && a.applicant_name) || a.admin_memo) && (
                      <div className="text-[11px] text-mute max-w-[280px] truncate flex items-center gap-1.5">
                        {a.company_name && a.applicant_name && <span>{a.applicant_name}</span>}
                        {a.admin_memo && (
                          <span className="inline-flex items-center gap-0.5 truncate">
                            <StickyNote className="w-3 h-3 shrink-0" />
                            {a.admin_memo}
                          </span>
                        )}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="text-sm whitespace-nowrap">
                    {a.round != null ? `${a.round}次` : '-'} {a._toolCode ?? ''}
                    {a._vendorName && (
                      <div className="flex items-center gap-1 text-[11px] text-mute">
                        <Building2 className="w-3 h-3 shrink-0" />
                        <span className="truncate max-w-[120px]">{a._vendorName}</span>
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="text-sm">{a._staffName ?? <span className="text-mute text-xs">-</span>}</TableCell>
                  <TableCell>
                    {a.portal_status ? (
                      <div className="flex items-center gap-1.5 whitespace-nowrap">
                        <Badge variant={portalVariant(a.portal_status)}>{a.portal_status}</Badge>
                        {a.portal_status_updated_on && (
                          <span className="text-[11px] text-mute tabular-nums">
                            {a.portal_status_updated_on.slice(5).replace('-', '/')}
                          </span>
                        )}
                      </div>
                    ) : a.portal_application_no ? (
                      <span className="text-xs text-mute font-mono">{a.portal_application_no}</span>
                    ) : (
                      <span className="text-mute text-xs">-</span>
                    )}
                    {a._grantPaidOn && (
                      <div className="text-[11px] text-ok whitespace-nowrap tabular-nums">交付済 {slashDate(a._grantPaidOn)}</div>
                    )}
                  </TableCell>
                  <TableCell data-no-row-click className="cursor-default">
                    {a._payments ? <PaymentCell applicationId={a.id} payments={a._payments} /> : null}
                    {a._invoices && (a._invoices.fee || a._invoices.vendor) && (
                      <div className="text-[10px] text-mute mt-0.5 whitespace-nowrap">
                        請求書: {[a._invoices.vendor ? 'お客様あて✓' : null, a._invoices.fee ? 'フィー✓' : null].filter(Boolean).join('・')}
                      </div>
                    )}
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center gap-2 whitespace-nowrap" title={STEP_LABEL[a._step] ?? a._step}>
                      <Badge variant={status.variant}>{status.label}</Badge>
                      <ProgressBar percent={a._progress} size="sm" showPercent={false} className="w-14" />
                      <span className="text-[11px] tabular-nums text-mute">{a._progress}%</span>
                    </div>
                  </TableCell>
                  <TableCell className="text-[12px] text-mute whitespace-nowrap">{formatJpDate(a.updated_at)}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>

      {/* Mobile: カード（並べ替えは選ぶ欄で） */}
      <div className="md:hidden flex items-center gap-2 p-3 pb-0 text-xs text-mute">
        並べ替え
        <select
          className="h-8 rounded-md border border-rule bg-white px-2 text-xs text-ink"
          value={sort ? `${sort.key}:${sort.dir}` : ''}
          onChange={(e) => {
            const [key, dir] = e.target.value.split(':');
            setSort(key ? { key, dir: dir as SortDir } : null);
          }}
        >
          <option value="">更新が新しい順</option>
          {Object.keys(COLUMNS).flatMap((k) =>
            (['asc', 'desc'] as const).map((d) => (
              <option key={`${k}:${d}`} value={`${k}:${d}`}>
                {COLUMN_LABELS[k]}（{d === 'asc' ? '小さい・古い順' : '大きい・新しい順'}）
              </option>
            )),
          )}
        </select>
      </div>
      <ul className="md:hidden space-y-3 p-3">
        {applications.map((a) => {
          const status = STATUS_LABEL[a.status] ?? { label: a.status, variant: 'muted' as const };
          return (
            <li key={a.id}>
              <Link
                href={`/admin/dashboard/${a.id}`}
                className="block border border-rule rounded-lg p-3 bg-white active:bg-off-white"
              >
                <div className="flex items-start justify-between gap-2 mb-2">
                  <div className="flex items-center gap-1 flex-wrap">
                    <StageBadge stage={a._stage} />
                    <NextLabel next={a._next} />
                    <Badge variant={status.variant}>{status.label}</Badge>
                  </div>
                  <span className="text-[11px] text-mute">{formatJpDate(a.updated_at)}</span>
                </div>

                <div className="font-semibold text-sm truncate">
                  {a.company_name || a.applicant_name || '（未入力）'}
                </div>
                {a.company_name && a.applicant_name && (
                  <div className="text-xs text-mute truncate">{a.applicant_name}</div>
                )}

                <div className="flex items-center gap-2 mt-1 text-xs text-charcoal">
                  {a.round != null && <span>{a.round}次</span>}
                  {a._toolCode && <span>{a._toolCode}</span>}
                  {a._staffName && <span className="text-mute">担当 {a._staffName}</span>}
                  {a._nextDue && (
                    <span>
                      期限 <DueLabel due={a._nextDue} />
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2 mt-2 text-xs">
                  <span className="text-mute">
                    {a.applicant_type === 'corporation'
                      ? '法人'
                      : a.applicant_type === 'sole_proprietor'
                        ? '個人事業主'
                        : '種別未選択'}
                  </span>
                  <span className="text-mute">・</span>
                  <span className="text-charcoal">{STEP_LABEL[a._step] ?? a._step}</span>
                </div>
                {a._vendorName && (
                  <div className="flex items-center gap-1 mt-1 text-xs text-charcoal">
                    <Building2 className="w-3.5 h-3.5 text-mute shrink-0" />
                    <span className="truncate">{a._vendorName}</span>
                  </div>
                )}
                {a.portal_status && (
                  <div className="flex items-center gap-2 mt-1 text-xs">
                    <span className="text-mute">ポータル</span>
                    <Badge variant={portalVariant(a.portal_status)}>{a.portal_status}</Badge>
                  </div>
                )}
                {a._grantPaidOn && <div className="mt-1 text-xs text-ok">交付済 {slashDate(a._grantPaidOn)}</div>}

                <div className="mt-2 space-y-1">
                  <ProgressBar percent={a._progress} size="sm" showPercent={false} />
                  <div className="flex justify-between text-[11px]">
                    <span className="text-mute">
                      {a.submitted_at ? `送信 ${formatJpDate(a.submitted_at)}` : '未送信'}
                    </span>
                    <span className="font-semibold">{a._progress}%</span>
                  </div>
                </div>

                {a.admin_memo && (
                  <div className="text-[11px] text-mute mt-2 line-clamp-2 flex items-start gap-1"><StickyNote className="w-3 h-3 mt-0.5 shrink-0" />{a.admin_memo}</div>
                )}
              </Link>
            </li>
          );
        })}
      </ul>
    </>
  );
}
