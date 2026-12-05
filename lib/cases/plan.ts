import { matchToolMasters, type PortalTool } from '@/lib/portal/detail';

// 案件のプラン（ツールマスタ）を決める（純粋関数）。
// 1) 紐付いた案件のツール → 2) 一覧で選んだプラン（case_payments.tool_id）→ 3) ポータルのツール名で 1 つに決まるもの

export type PlanMaster = { id: string; code: string; name: string; active?: boolean };

export type PlanResult<T> = {
  tool: T | null;
  /** 紐付いた案件のツールで決まっている */
  locked: boolean;
  /** ポータルのツール名で候補が 2 つ以上あり、決まっていない（例: BUGROCKS → BU か LU） */
  ambiguous: T[];
};

export function resolvePlan<T extends PlanMaster>(opts: {
  appToolId: string | null | undefined;
  chosenToolId: string | null | undefined;
  portalTools: PortalTool[] | null | undefined;
  masters: T[];
}): PlanResult<T> {
  const byId = (id: string | null | undefined) => (id ? (opts.masters.find((m) => m.id === id) ?? null) : null);
  const app = byId(opts.appToolId);
  if (app) return { tool: app, locked: true, ambiguous: [] };
  const chosen = byId(opts.chosenToolId);
  if (chosen) return { tool: chosen, locked: false, ambiguous: [] };
  const hits = matchToolMasters(opts.portalTools ?? [], opts.masters.filter((m) => m.active !== false));
  if (hits.length === 1) return { tool: hits[0], locked: false, ambiguous: [] };
  return { tool: null, locked: false, ambiguous: hits };
}
