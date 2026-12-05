import { describe, expect, it } from 'vitest';
import { grantedOn } from '@/lib/portal/granted';

describe('grantedOn（交付済になった日）', () => {
  const now = '2026-12-05T01:00:00.000Z';
  it('初めて交付済を見たら、状態の更新日を使う', () => {
    expect(grantedOn(null, '補助金 交付済', '2026-11-18', now)).toBe('2026-11-18');
  });
  it('更新日が無ければ、取り込んだ日（日本時間）', () => {
    expect(grantedOn(null, '補助金 交付済', null, '2026-12-04T16:00:00.000Z')).toBe('2026-12-05');
  });
  it('前に記録した日は、状態が変わっても残す', () => {
    expect(grantedOn('2026-11-18', '効果報告 未報告', '2026-12-01', now)).toBe('2026-11-18');
  });
  it('交付済でなければ空', () => {
    expect(grantedOn(null, '交付決定', '2026-11-18', now)).toBeNull();
  });
});
