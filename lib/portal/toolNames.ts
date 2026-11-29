/** ツール名を比べるための形（全角・半角をそろえ、空白を取る） */
export function toolNameKey(name: string): string {
  return name.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
}

/**
 * 空白の有無などだけが違うツール名（「Vis Drive」と「VisDrive」など）を 1 つにまとめる。
 * 表示する名前は、いちばん多く使われている書き方にする
 */
export function mergeToolNameVariants(list: { tool_names: string[] }[]): void {
  const counts = new Map<string, Map<string, number>>();
  for (const c of list) {
    for (const n of c.tool_names) {
      const k = toolNameKey(n);
      const m = counts.get(k) ?? new Map<string, number>();
      m.set(n, (m.get(n) ?? 0) + 1);
      counts.set(k, m);
    }
  }
  const display = new Map<string, string>();
  for (const [k, m] of counts) {
    const best = Array.from(m.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ja'))[0][0];
    display.set(k, best);
  }
  for (const c of list) {
    c.tool_names = Array.from(new Set(c.tool_names.map((n) => display.get(toolNameKey(n)) ?? n)));
  }
}
