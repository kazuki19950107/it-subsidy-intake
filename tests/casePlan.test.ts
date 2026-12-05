import { describe, expect, it } from 'vitest';
import { resolvePlan } from '@/lib/cases/plan';
import { shortYen, toCasePayments } from '@/lib/cases/payments';
import { matchToolMaster, matchToolMasters } from '@/lib/portal/detail';

const BU = { id: 'bu', code: 'BU', name: 'BUGROCKS', maker_payout: 150000, agent_payout: 150000 };
const LU = { id: 'lu', code: 'LU', name: 'BUGROCKS', maker_payout: '50000', agent_payout: '50000' };
const EM = { id: 'em', code: 'EM', name: 'テストツール', maker_payout: null, agent_payout: null };
const masters = [BU, LU, EM];
const bug = [{ tool_no: null, name: 'ＢＵＧＲＯＣＫＳ', category: null, subtotal: null }];

describe('プラン', () => {
  it('同じツールでプランが違うと、1 つに決まらない', () => {
    expect(matchToolMasters(bug, masters).map((t) => t.id)).toEqual(['bu', 'lu']);
    expect(matchToolMaster(bug, masters)).toBeNull();
  });
  it('紐付いた案件のツール → 選んだプラン → ポータルのツール名の順に決める', () => {
    expect(resolvePlan({ appToolId: 'lu', chosenToolId: 'bu', portalTools: bug, masters })).toMatchObject({ tool: LU, locked: true });
    expect(resolvePlan({ appToolId: null, chosenToolId: 'bu', portalTools: bug, masters })).toMatchObject({ tool: BU, locked: false });
    const r = resolvePlan({ appToolId: null, chosenToolId: null, portalTools: bug, masters });
    expect(r.tool).toBeNull();
    expect(r.ambiguous.map((t) => t.code)).toEqual(['BU', 'LU']);
    const one = [{ tool_no: null, name: 'テストツール Pro', category: null, subtotal: null }];
    expect(resolvePlan({ appToolId: null, chosenToolId: null, portalTools: one, masters }).tool?.id).toBe('em');
  });
  it('プランの払う額が入金の欄に入る', () => {
    const p = toCasePayments('KSN07-1', null, null, { tool: LU, locked: false });
    expect(p.payouts).toEqual({ assemble_to_maker: 50000, assemble_to_agent: 50000 });
    expect(p.plan).toEqual({ id: 'lu', code: 'LU' });
    expect(toCasePayments('KSN07-1', null).payouts).toEqual({});
    expect(shortYen(150000)).toBe('15万');
    expect(shortYen(123456)).toBe('123,456');
  });
});
