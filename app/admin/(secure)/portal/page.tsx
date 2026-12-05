import { listPortalCases } from '@/lib/portal/queries';
import { createServiceRoleClient } from '@/lib/supabase/server';
import { latestRunsByVendor, listSyncableVendors } from '@/lib/portal/sync';
import { PortalCasesClient } from './PortalCasesClient';
import { PortalSyncAlert } from '@/components/admin/PortalSyncAlert';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export default async function PortalPage() {
  const [cases, vendors, runs, { data: toolRows }] = await Promise.all([
    listPortalCases(),
    listSyncableVendors(),
    latestRunsByVendor(),
    createServiceRoleClient().from('tools').select('id, code').eq('active', true).order('sort_order'),
  ]);
  const yearCounts = new Map<string, number>();
  for (const c of cases) {
    const y = c.fiscal_year ?? '年度不明';
    yearCounts.set(y, (yearCounts.get(y) ?? 0) + 1);
  }
  const yearSummary = Array.from(yearCounts.entries())
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([y, n]) => `${y} ${n}件`)
    .join('・');

  return (
    <div className="space-y-6">
      <PortalSyncAlert />
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-ink">ポータル案件</h1>
        <p className="text-sm text-mute">
          IT導入支援事業者ポータルの「保存済交付申請検索」から取り込んだ案件です。1日2回（朝4時〜・昼13時〜）自動で取得するほか、手動でも更新できます。
        </p>
        <p className="text-xs text-mute mt-1">
          取込済み {cases.length}件（{yearSummary || '年度不明'}）・申請と紐づき済み{' '}
          {cases.filter((c) => c.application).length}件
        </p>
      </div>

      <PortalCasesClient
        cases={cases}
        planOptions={(toolRows ?? []) as Array<{ id: string; code: string }>}
        vendors={vendors.map((v) => ({
          id: v.id,
          name: v.name,
          lastRun: runs[v.id]
            ? {
                status: runs[v.id].status,
                finished_at: runs[v.id].finished_at,
                started_at: runs[v.id].started_at,
                rows_count: runs[v.id].rows_count,
                error: runs[v.id].error,
              }
            : null,
        }))}
      />
    </div>
  );
}
