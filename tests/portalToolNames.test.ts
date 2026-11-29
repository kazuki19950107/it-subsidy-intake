import { describe, it, expect } from 'vitest';
import { mergeToolNameVariants, toolNameKey } from '@/lib/portal/toolNames';

describe('toolNameKey', () => {
  it('空白と全角・半角の違いを無視する', () => {
    expect(toolNameKey('Vis Drive')).toBe(toolNameKey('VisDrive'));
    expect(toolNameKey('Ｖｉｓ　Ｄｒｉｖｅ')).toBe(toolNameKey('VisDrive'));
    expect(toolNameKey('VisDrive（サブスク）')).not.toBe(toolNameKey('VisDrive'));
  });
});

describe('mergeToolNameVariants', () => {
  it('いちばん多い書き方にまとめ、重複を消す', () => {
    const list = [
      { tool_names: ['Vis Drive'] },
      { tool_names: ['Vis Drive'] },
      { tool_names: ['VisDrive', 'BUGROCKS'] },
      { tool_names: ['Vis Drive', 'VisDrive'] },
    ];
    mergeToolNameVariants(list);
    expect(list.map((c) => c.tool_names)).toEqual([
      ['Vis Drive'],
      ['Vis Drive'],
      ['Vis Drive', 'BUGROCKS'],
      ['Vis Drive'],
    ]);
  });
});
