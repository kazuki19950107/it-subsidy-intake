import type { Browser, Page } from 'playwright-core';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lastLaunchMode, launchBrowser } from './browser';
import { describeServer, prepareServer } from './hygiene';
import { normalizeApplicationNo } from './normalize';
import { parsePortalDetail, type PortalDetail } from './detail';

export { normalizeApplicationNo };

export const PORTAL_BASE = 'https://console.it-shien.smrj.go.jp';
export const PORTAL_LOGIN_URL = `${PORTAL_BASE}/IT-01/`;
export const PORTAL_LIST_URL = `${PORTAL_BASE}/IT-105/?is_new=true`;

export type PortalRow = {
  application_no: string;
  applicant_name: string | null;
  prefecture: string | null;
  round: string | null;
  application_type: string | null;
  status: string | null;
  status_updated_on: string | null; // YYYY-MM-DD
  handler_name: string | null;
  raw: string[];
  fiscal_year: string | null; // 検索した申請年度（例: 2026年度）
};

export class PortalError extends Error {
  constructor(
    message: string,
    public readonly stage: 'login' | 'list' | 'parse' | 'browser' | 'timeout',
  ) {
    super(message);
    this.name = 'PortalError';
  }
}

/** ローカル実行時のみ、各段階のスクリーンショットと本文を保存する（原因調査用） */
const DEBUG_DIR =
  process.env.PORTAL_DEBUG_DIR ??
  (process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME ? null : join(tmpdir(), 'portal-debug'));

async function debugShot(page: Page, name: string) {
  if (!DEBUG_DIR) return;
  try {
    await mkdir(DEBUG_DIR, { recursive: true });
    const base = join(DEBUG_DIR, `${Date.now()}-${name}`);
    await page.screenshot({ path: `${base}.png`, fullPage: true });
    const text = await page.locator('body').innerText().catch(() => '');
    await writeFile(`${base}.txt`, `${page.url()}\n\n${text}`, 'utf8');
  } catch {
    // 調査用なので失敗しても無視
  }
}

function parseDate(v: string | null): string | null {
  if (!v) return null;
  const m = v.match(/(\d{4})[/年.-](\d{1,2})[/月.-](\d{1,2})/);
  if (!m) return null;
  return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
}

function clean(v: string | undefined): string | null {
  const s = (v ?? '').replace(/\s+/g, ' ').trim();
  return s === '' ? null : s;
}

function visibleText(page: Page, text: string | RegExp) {
  return page.getByText(text, { exact: typeof text === 'string' }).locator('visible=true');
}

async function clickIfVisible(page: Page, text: string | RegExp, timeout = 1_500): Promise<boolean> {
  const loc = visibleText(page, text).first();
  const visible = await loc.isVisible({ timeout }).catch(() => false);
  if (!visible) return false;
  // 見えていても他要素に覆われている場合があるので、長く待たずに諦める
  try {
    await loc.click({ timeout: 3_000 });
    return true;
  } catch {
    return false;
  }
}

/** 一覧テーブルの行を読み取る。列順は 2026 年度ポータルの表示順に依存。 */
async function readRows(page: Page): Promise<string[][]> {
  return page.$$eval('table tbody tr', (trs) =>
    trs.map((tr) => Array.from(tr.children).map((td) => (td as HTMLElement).innerText ?? '')),
  );
}

async function firstRowNo(page: Page): Promise<string> {
  return page
    .$eval('table tbody tr td', (td) => ((td as HTMLElement).innerText ?? '').trim())
    .catch(() => '');
}

/** 表示中の結果を識別する署名（先頭行の交付申請番号 + 行数）。年度を切り替えた際の使い回し検知用 */
async function resultSignature(page: Page): Promise<string> {
  return page
    .$$eval('table tbody tr', (trs) => {
      const first = trs[0]?.children[1] as HTMLElement | undefined;
      return `${(first?.innerText ?? '').trim()}#${trs.length}`;
    })
    .catch(() => '');
}

async function hasVisibleRows(page: Page): Promise<boolean> {
  const rows = page.locator('table tbody tr');
  if ((await rows.count()) === 0) return false;
  return rows.first().isVisible().catch(() => false);
}

// ---------------------------------------------------------------- login

/**
 * ログイン失敗の理由として画面に出ている文を拾う。
 * ログイン画面にいつも出ている「推奨環境」の案内文は理由ではないので除く。
 */
export function loginFailureHint(bodyText: string): string {
  const lines = bodyText
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/推奨/.test(l));
  return (
    lines.find((l) => /(誤り|間違|ロック|無効|失敗|エラー|できません)/.test(l)) ??
    'ログイン後の画面に遷移しませんでした'
  );
}

async function openLoginPage(page: Page) {
  const idInput = page.locator('input[type="text"]').first();
  // 混み合っているとログイン画面の表示が遅れるので、一度だけ読み直す
  let reason = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await page.goto(PORTAL_LOGIN_URL, { waitUntil: 'domcontentloaded', timeout: 45_000 });
      await idInput.waitFor({ state: 'visible', timeout: 30_000 });
      return;
    } catch (e) {
      // 「接続を断られた」「時間切れ」など、本当の理由を残す（原因を分けるため）
      reason = ((e as Error).message ?? '').split('\n')[0].slice(0, 120);
      await debugShot(page, `login-page-missing-${attempt}`);
      if (attempt === 0) await page.waitForTimeout(3_000).catch(() => {});
    }
  }
  throw new PortalError(
    `ログイン画面が表示されませんでした（ポータルが混み合っているか、止まっている可能性）${reason ? `: ${reason}` : ''}`,
    'login',
  );
}

async function login(page: Page, loginId: string, password: string) {
  await openLoginPage(page);
  const idInput = page.locator('input[type="text"]').first();
  const pwInput = page.locator('input[type="password"]').first();
  await idInput.fill(loginId);
  await pwInput.fill(password);

  await debugShot(page, 'login-filled');
  // ヘッダーにも「ログイン」リンクがあるため、フォーム下のボタン（DOM 上で後ろ）を押す
  await visibleText(page, 'ログイン').last().click();

  // ログイン成功 = ログアウトボタンが出る / URL が IT-01 から離れる
  try {
    await Promise.race([
      page.waitForURL((u) => !u.pathname.startsWith('/IT-01'), { timeout: 30_000 }),
      visibleText(page, 'ログアウト').first().waitFor({ timeout: 30_000 }),
    ]);
  } catch {
    await debugShot(page, 'login-failed');
    const bodyText = (await page.locator('body').innerText().catch(() => '')) ?? '';
    throw new PortalError(`ポータルにログインできません: ${loginFailureHint(bodyText)}`, 'login');
  }
  await debugShot(page, 'login-ok');
}

// ---------------------------------------------------------------- navigation

const onListPage = (page: Page) => /\/IT-10\d/.test(new URL(page.url()).pathname);

/**
 * 一覧へはメニュー経由で遷移する。URL を直接開くと SPA のセッションが失われ
 * ログイン画面に戻されるため（2026-09 時点の挙動）。
 */
async function navigateToList(page: Page) {
  const menu = visibleText(page, '交付申請関連').first();
  const item = visibleText(page, '交付申請検索').first();

  // ログイン直後はメニューの描画が遅れることがあるので、出るまで少し待つ
  await menu.waitFor({ state: 'visible', timeout: 15_000 }).catch(() => {});
  for (let attempt = 0; attempt < 3 && !(await item.isVisible().catch(() => false)); attempt++) {
    if (attempt === 0) await menu.hover().catch(() => {});
    else await menu.click().catch(() => {});
    await page.waitForTimeout(700);
  }

  if (await item.isVisible().catch(() => false)) {
    // ドロップダウンが閉じていると他要素にクリックを奪われるため、段階的に強めていく
    await menu.hover().catch(() => {});
    await page.waitForTimeout(500);
    await item.click({ timeout: 5_000 }).catch(() => {});
    if (!onListPage(page)) {
      await page.waitForTimeout(1_000);
      if (!onListPage(page)) await item.click({ force: true, timeout: 5_000 }).catch(() => {});
    }
    if (!onListPage(page)) {
      await page.waitForTimeout(1_000);
      if (!onListPage(page)) await item.dispatchEvent('click').catch(() => {});
    }
    await page.waitForURL((u) => /\/IT-10\d/.test(u.pathname), { timeout: 20_000 }).catch(() => {});
  } else {
    // メニューが見つからなければ直接遷移を試す（セッションが保たれる場合もある）
    await page.goto(PORTAL_LIST_URL, { waitUntil: 'domcontentloaded' });
  }

  await page.waitForTimeout(1_500);
  await debugShot(page, 'list-opened');
  if (/\/IT-01\/?$/.test(new URL(page.url()).pathname)) {
    throw new PortalError('一覧へ遷移した時点でログイン画面に戻されました', 'list');
  }
  if (!onListPage(page)) {
    throw new PortalError('交付申請検索の画面に遷移できませんでした（メニュー構成が変わった可能性）', 'list');
  }
}

// ---------------------------------------------------------------- search

/** 検索条件タブに表示されている「20XX年度」ラベルを新しい順に返す */
async function listFiscalYears(page: Page): Promise<string[]> {
  // 画面の描画が遅いと年度がまだ出ていないので、出るまで少しずつ待つ（最大 20 秒ほど）
  for (let attempt = 0; attempt < 8; attempt++) {
    await clickIfVisible(page, '検索条件', 1_000);
    await page.waitForTimeout(attempt === 0 ? 300 : 2_000);
    const years = await readFiscalYears(page);
    if (years.length > 0) return years;
  }
  return [];
}

async function readFiscalYears(page: Page): Promise<string[]> {
  const labels = await page.$$eval('label, span, div', (els) =>
    Array.from(
      new Set(
        els
          .filter((e) => (e as HTMLElement).offsetParent !== null && e.getClientRects().length > 0)
          .map((e) => (e.textContent ?? '').trim())
          .filter((t) => /^\d{4}年度$/.test(t)),
      ),
    ),
  );
  return labels.sort().reverse();
}

const NO_HIT_RE =
  /検索条件を満たす.*(ありません|存在しません)|該当(する|の)?(データ|案件|情報|申請)?(が|は)?(ありません|存在しません|見つかりません)|検索結果(が|は)(ありません|0件)/;

/**
 * 指定年度で「コンソーシアム全体で検索」を実行し、結果テーブルが出るまで待つ。
 * 0 件のときは false。
 */
/** 「該当なし」がこの時間出続けたら、本当に 0 件とみなす（前の検索の表示が残っているだけのことがあるため） */
const NO_HIT_STABLE_MS = 5_000;

/** 年度ごとに、どちらの検索ボタンを押したか（「全体」か「通常」）。0件の原因を調べるため */
type SearchLog = string[];

async function runSearch(
  page: Page,
  fiscalYear: string,
  prevSignature: string,
  log?: SearchLog,
  /** 指定すると、その交付申請番号だけを検索する（詳細を開くときに使う） */
  applicationNo?: string,
): Promise<boolean> {
  // 検索条件タブへ
  await clickIfVisible(page, '検索条件', 1_000);
  await page.waitForTimeout(400);

  // 申請年度（必須）。タブ切替直後は描画が遅れることがあるので一度だけやり直す
  const yearLabel = visibleText(page, fiscalYear).first();
  try {
    await yearLabel.click({ timeout: 8_000 });
  } catch {
    await clickIfVisible(page, '検索条件', 1_000);
    await page.waitForTimeout(800);
    try {
      await yearLabel.click({ timeout: 8_000 });
    } catch {
      await debugShot(page, `search-${fiscalYear}-year-missing`);
      throw new PortalError(`申請年度「${fiscalYear}」を選択できませんでした`, 'list');
    }
  }
  await page.waitForTimeout(1_200);

  if (applicationNo) {
    // 検索条件の最初の入力欄が「交付申請番号」（2026-12 に画面で確認）
    await clickIfVisible(page, '検索条件', 1_000);
    await page.locator('input[type="text"]').locator('visible=true').first().fill(applicationNo, { timeout: 8_000 });
  }

  // 年度を選んだ時点でポータルが自動検索して結果タブに切り替わることがある。
  // 前回と同じ結果（使い回し）でなければそのまま採用する
  if (!applicationNo && (await hasVisibleRows(page))) {
    const sig = await resultSignature(page);
    if (sig && sig !== prevSignature) {
      log?.push(`${fiscalYear}=自動`);
      await debugShot(page, `search-${fiscalYear}-rows`);
      return true;
    }
  }

  await debugShot(page, `search-${fiscalYear}-before`);

  // コンソーシアム全体で検索（幹事社アカウントのみ表示。無ければ通常の検索）
  // クリック後に画面が再描画されて Playwright 側の完了待ちが長引くことがあるため、
  // 短いタイムアウトで打ち切り、結果テーブルの出現確認に進む
  const wideBtn = page.locator('a, button', { hasText: /^\s*コンソーシアム全体で検索\s*$/ }).locator('visible=true').first();
  const searchBtn = page.locator('a, button', { hasText: /^\s*検索\s*$/ }).locator('visible=true').last();
  // 「コンソーシアム全体で検索」は描画が遅れることがある。通常の検索だと自社の分しか出ず 0 件になるので、少し待つ
  const wide = await wideBtn
    .waitFor({ state: 'visible', timeout: 6_000 })
    .then(() => true)
    .catch(() => false);
  const target = wide ? wideBtn : searchBtn;
  log?.push(`${fiscalYear}=${wide ? '全体' : '通常'}`);
  if (!(await target.isVisible().catch(() => false))) {
    // ボタンが無いのに結果が出ているなら自動検索済みとみなす
    if (await hasVisibleRows(page)) {
      await debugShot(page, `search-${fiscalYear}-rows`);
      return true;
    }
    await debugShot(page, `search-${fiscalYear}-no-button`);
    throw new PortalError(`検索ボタンが見つかりません（${fiscalYear}）`, 'list');
  }
  try {
    await target.click({ timeout: 10_000 });
  } catch {
    if (!(await hasVisibleRows(page))) {
      await target.dispatchEvent('click').catch(() => {});
    }
  }

  const deadline = Date.now() + 150_000;
  let confirmed = false;
  // 「該当なし」が出続けている時間。検索を押した直後に「検索結果」タブを開くと、
  // 新しい結果が出るまでの 1〜2 秒、前の年度の「該当なし」や行がそのまま見える（2026-12 に確認）。
  // それを今回の結果と取りちがえないように、「該当なし」はしばらく出続けたときだけ信じる
  let noHitSince = 0;
  while (Date.now() < deadline) {
    if (await hasVisibleRows(page)) {
      // 前の検索の行が残っているだけなら、新しい結果が出るまで待つ
      const stale = prevSignature !== '' && (await resultSignature(page)) === prevSignature;
      if (!stale) {
        await debugShot(page, `search-${fiscalYear}-rows`);
        return true;
      }
    }
    // 「時間がかかる場合がありますが、よろしいですか？」→ はい（コンソーシアム検索時のみ出る）
    if (!confirmed && (await clickIfVisible(page, 'はい', 300))) {
      confirmed = true;
      await page.waitForTimeout(800);
      continue;
    }
    // 結果タブが自動で開かない場合に備える
    const resultTab = visibleText(page, '検索結果').first();
    if (await resultTab.isVisible().catch(() => false)) {
      await resultTab.click().catch(() => {});
      await page.waitForTimeout(500);
      if (await hasVisibleRows(page)) {
        const stale = prevSignature !== '' && (await resultSignature(page)) === prevSignature;
        if (!stale) {
          await debugShot(page, `search-${fiscalYear}-rows`);
          return true;
        }
      }
    }
    // 必須未入力などの入力エラー
    const formError = await visibleText(page, /必須項目です|すべての項目を入力してください/)
      .first()
      .isVisible()
      .catch(() => false);
    if (formError) {
      await debugShot(page, `search-${fiscalYear}-form-error`);
      throw new PortalError(`検索条件の入力エラー（${fiscalYear}）: 画面構成が変わった可能性`, 'list');
    }
    const noHit = await visibleText(page, NO_HIT_RE).first().isVisible().catch(() => false);
    if (!noHit) {
      noHitSince = 0;
    } else if (!noHitSince) {
      noHitSince = Date.now();
    } else if (Date.now() - noHitSince >= NO_HIT_STABLE_MS) {
      await debugShot(page, `search-${fiscalYear}-empty`);
      return false;
    }
    await page.waitForTimeout(1_000);
  }
  await debugShot(page, `search-${fiscalYear}-timeout`);
  throw new PortalError(
    `検索結果が表示されませんでした（${fiscalYear}）${DEBUG_DIR ? ` 調査用画像: ${DEBUG_DIR}` : ''}`,
    'list',
  );
}

/** ページ番号リンク（1,2,3...）を辿って全行を集める。ページ送りは画面内切替で通信なし。 */
async function collectAllRows(
  page: Page,
  onPage?: (rows: string[][], pageNo: number) => void,
): Promise<string[][]> {
  const all: string[][] = [];
  const first = await readRows(page);
  if (first.length === 0) return all;
  all.push(...first);
  onPage?.(first, 1);

  const pageNumbers = await resultPageNumbers(page);

  for (const n of pageNumbers) {
    if (n <= 1) continue;
    await gotoResultPage(page, n);
    const rowsN = await readRows(page);
    all.push(...rowsN);
    onPage?.(rowsN, n);
  }
  return all;
}

/** 検索結果の n ページ目を開く（先頭行が変わるまで待つ） */
async function gotoResultPage(page: Page, n: number): Promise<void> {
  const before = await firstRowNo(page);
  const link = page.locator('a', { hasText: new RegExp(`^${n}$`) }).locator('visible=true').first();
  await link.waitFor({ state: 'visible', timeout: 15_000 });
  await link.click();
  await page
    .waitForFunction(
      (prev) => {
        const td = document.querySelector('table tbody tr td');
        return td && (td as HTMLElement).innerText.trim() !== prev;
      },
      before,
      { timeout: 15_000 },
    )
    .catch(() => {});
}

/** その行が一覧に出るまで待つ（出なければ false） */
async function waitRow(page: Page, applicationNo: string, timeout: number): Promise<boolean> {
  return page
    .locator('table tbody tr', { hasText: applicationNo })
    .first()
    .waitFor({ state: 'visible', timeout })
    .then(() => true)
    .catch(() => false);
}

/** 検索結果のページ番号（見えているリンク） */
async function resultPageNumbers(page: Page): Promise<number[]> {
  return page.$$eval('a', (as) =>
    Array.from(
      new Set(
        as
          .filter((a) => (a as HTMLElement).offsetParent !== null)
          .map((a) => (a.textContent ?? '').trim())
          .filter((t) => /^\d+$/.test(t))
          .map((t) => Number(t)),
      ),
    ).sort((a, b) => a - b),
  );
}

/** その行が一覧に見えているか */
async function rowVisible(page: Page, applicationNo: string): Promise<boolean> {
  return page
    .locator('table tbody tr', { hasText: applicationNo })
    .first()
    .isVisible()
    .catch(() => false);
}

function toPortalRow(cells: string[], fiscalYear: string): PortalRow | null {
  // 0:No. 1:交付申請番号 2:申請者名 3:都道府県 4:募集回 5:申請枠・申請類型 6:ステータス 7:ステータス最終更新日 8:担当事業者名
  const no = normalizeApplicationNo(cells[1]);
  if (!no || !/^[A-Z]{2,4}\d{2}-\d{5,}$/.test(no)) return null;
  return {
    application_no: no,
    applicant_name: clean(cells[2]),
    prefecture: clean(cells[3]),
    round: clean(cells[4]),
    application_type: clean(cells[5]),
    status: clean(cells[6]),
    status_updated_on: parseDate(clean(cells[7])),
    handler_name: clean(cells[8]),
    raw: cells.map((c) => c.replace(/\s+/g, ' ').trim()),
    fiscal_year: fiscalYear,
  };
}

// ---------------------------------------------------------------- main

/**
 * ポータルにログインし、「保存済交付申請検索」を申請年度ごとに
 * 「コンソーシアム全体で検索」して全件を取得する。交付申請番号で重複排除済み。
 */
export type ScrapeResult = {
  rows: PortalRow[];
  /** 詳細（交付申請 確認）を読んだ案件。交付申請番号 → 内容 */
  details: Record<string, PortalDetail>;
  /** 詳細の読み取りについてのお知らせ（年度の失敗とは別） */
  detailNotes: string[];
  /** 年度単位で失敗したが全体は続行した場合のメッセージ */
  warnings: string[];
  yearsSearched: string[];
  /** 起動したときのサーバーの様子（成功した回も残して、失敗した回と比べる） */
  server: string;
  /** 詳細の読み取りの結果（対象・読めた・失敗の数と、失敗の例） */
  detail: string;
  /**
   * 詳細を読めなかった、紐付いていない案件（しばらく読まずにおくため）。
   * closed は「申請内容確認」ボタンが無く、ポータル側で開けない状態だったもの
   */
  detailFailed: Array<{ no: string; closed: boolean }>;
};

export type ScrapeOptions = {
  /** 一覧の行ごとに、詳細（交付申請 確認）を読むかを決める */
  shouldReadDetail?: (row: PortalRow) => boolean;
  /** 詳細を読むのに使ってよい時間（ミリ秒）。超えたら残りは次回 */
  detailBudgetMs?: number;
  /** 1 回で読む詳細の上限 */
  maxDetails?: number;
  /** 先に読みたい行（当システムの案件と紐付いた行）。それ以外は otherDetailsMax 件までにして、枠を残す */
  isPriorityDetail?: (row: PortalRow) => boolean;
  /** 先に読みたい行以外で、1 回に読む詳細の上限 */
  otherDetailsMax?: number;
  /** ブラウザを起動してからこの時間を過ぎたら、詳細はもう読まない（一覧を最後まで読んで保存する時間を残す） */
  detailDeadlineMs?: number;
  /** ブラウザを起動してから、これを過ぎたらブラウザを閉じてやめる（ミリ秒） */
  timeBudgetMs?: number;
};

/**
 * 1 回の同期にかけてよい時間。Vercel の上限（300 秒）で打ち切られると、
 * ブラウザが残ったままになり、次の同期まで失敗させるので、その前に自分でやめる。
 */
export const SCRAPE_TIME_BUDGET_MS = 230_000;

/** ポータル側で詳細を開けない状態（行に「申請内容確認」ボタンが無い） */
class DetailClosedError extends Error {}

/**
 * 一覧の行の「申請内容確認」を押して「交付申請 確認」画面を読み、「戻る」で一覧に戻る。
 * ポータルは URL を直接開くとログイン画面に戻されるため、必ず一覧のボタンから開く。
 * 「戻る」で戻ると検索結果はそのまま残る（2026-11 に確認）。
 */
async function readDetailFromList(page: Page, applicationNo: string): Promise<PortalDetail | null> {
  const row = page.locator('table tbody tr', { hasText: applicationNo }).first();
  // どの段階で止まったかを分けて残す（直すときの手がかり）
  await row
    .getByText('申請内容確認', { exact: true })
    .first()
    .click({ timeout: 10_000 })
    .catch(() => {
      throw new DetailClosedError('「申請内容確認」を押せません（入力中などでボタンが無い可能性）');
    });
  // 「交付申請破棄」など、ツールや金額の欄が無い案件もあるので、申請情報の欄が出たら読む
  const opened = await page
    .waitForFunction(
      (no) => /\/IT-113\//.test(location.pathname) && document.body.innerText.replace(/\s/g, '').includes(no),
      applicationNo,
      { timeout: 20_000 },
    )
    .then(() => true)
    .catch(() => false);
  // ツールの表は少し遅れて出ることがあるので、出るまで少し待つ（無い案件もある）
  if (opened) {
    await visibleText(page, '補助金申請額合計').first().waitFor({ timeout: 4_000 }).catch(() => {});
  }
  if (!opened) {
    const shown = ((await page.locator('body').innerText().catch(() => '')) ?? '').replace(/\s+/g, ' ').slice(0, 120);
    // 一覧に戻しておく（次の案件を読めるように）
    await visibleText(page, '戻る').first().click({ timeout: 5_000 }).catch(() => {});
    throw new Error(`申請内容の画面が出ません（画面: ${shown}）`);
  }
  const { text, toolRows } = await page.evaluate(() => {
    const tables = Array.from(document.querySelectorAll('table'));
    const t = tables.find((x) => /ITツール名/.test(x.innerText) && /カテゴリー/.test(x.innerText));
    const rows = t
      ? Array.from(t.querySelectorAll('tr'))
          .slice(1)
          .map((tr) => Array.from(tr.children).map((td) => (td as HTMLElement).innerText))
      : [];
    return { text: document.body.innerText, toolRows: rows };
  });
  // 一覧に戻る（検索結果は残る）
  await visibleText(page, '戻る').first().click({ timeout: 10_000 });
  await page
    .locator('table tbody tr')
    .first()
    .waitFor({ state: 'visible', timeout: 20_000 })
    .catch(() => {
      // 読めた内容は使う。一覧へは次の案件のときに開き直す
    });
  // 別の案件や別の画面を読んでいないか（番号が本文にあるか）を確かめる
  if (!text.replace(/\s/g, '').includes(applicationNo)) return null;
  return parsePortalDetail(text, toolRows);
}

export async function scrapePortalCases(
  loginId: string,
  password: string,
  options: ScrapeOptions = {},
): Promise<ScrapeResult> {
  // 前回の残りのブラウザを止めてから起動する。様子は記録に付ける（失敗の原因を分けるため）
  let server = await prepareServer();
  const diagText = () => `${describeServer(server)}・${lastLaunchMode()}`;
  const diag = () => '\n' + diagText();
  const openBrowser = async (): Promise<Browser> => {
    try {
      return await launchBrowser();
    } catch (e) {
      throw new PortalError(`ブラウザを起動できません: ${(e as Error).message}${diag()}`, 'browser');
    }
  };
  const openPage = async (b: Browser): Promise<Page> => {
    const context = await b.newContext({
      locale: 'ja-JP',
      timezoneId: 'Asia/Tokyo',
      viewport: { width: 1400, height: 1000 },
    });
    const p = await context.newPage();
    p.setDefaultTimeout(30_000);
    return p;
  };
  let browser = await openBrowser();
  const scrapeStarted = Date.now();
  // 時間を過ぎたらブラウザを閉じる。動いている操作はすべてすぐ失敗して、下の catch に来る
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    browser.close().catch(() => {});
  }, options.timeBudgetMs ?? SCRAPE_TIME_BUDGET_MS);
  try {
    let page = await openPage(browser);

    try {
      await login(page, loginId, password);
    } catch (e) {
      if (!(e instanceof PortalError && e.stage === 'login') || timedOut) throw e;
      // ログインで失敗したら、ブラウザを作り直してもう一度だけ試す
      // （ブラウザの具合が悪いだけのことがあるため。IDやパスワードの誤りなら、もう一度失敗する）
      await browser.close().catch(() => {});
      server = await prepareServer();
      await new Promise((r) => setTimeout(r, 5_000));
      browser = await openBrowser();
      page = await openPage(browser);
      await login(page, loginId, password);
    }
    await navigateToList(page);

    const years = await listFiscalYears(page);
    if (years.length === 0) {
      throw new PortalError('検索条件に申請年度が見つかりません（画面構成が変わった可能性）', 'list');
    }

    const map = new Map<string, PortalRow>();
    const warnings: string[] = [];
    const searchLog: SearchLog = [];
    // 詳細（交付申請 確認）: 一覧の各ページで、対象の行だけボタンから開いて読む
    const details: Record<string, PortalDetail> = {};
    const detailNotes: string[] = [];
    const maxDetails = options.maxDetails ?? 10;
    let detailTargets = 0;
    let otherRead = 0;
    const linkedRead = new Set<string>();
    // 詳細は、一覧を全年度・全ページ読み終えてから読む。
    // 詳細を開いて「戻る」で戻ると、ページ番号のリンクや検索条件がふだんどおりに出ないことがあり、
    // 一覧の途中で読むと 2 ページ目以降や次の年度を取りこぼすため（2026-11 に確認）
    type DetailTarget = { row: PortalRow; year: string; pageNo: number; priority: boolean };
    const targets: DetailTarget[] = [];
    const yearsSearched: string[] = [];
    let rowsSeen = 0;
    let prevSignature = '';
    for (const year of years) {
      try {
        const hit = await runSearch(page, year, prevSignature, searchLog);
        yearsSearched.push(year);
        if (!hit) {
          searchLog.push(`${year}: 0件`);
          continue;
        }
        prevSignature = await resultSignature(page);
        const cells = await collectAllRows(page, (pageCells, pageNo) => {
          if (!options.shouldReadDetail) return;
          for (const c of pageCells) {
            const row = toPortalRow(c, year);
            if (!row || targets.some((t) => t.row.application_no === row.application_no)) continue;
            if (!options.shouldReadDetail(row)) continue;
            targets.push({ row, year, pageNo, priority: options.isPriorityDetail?.(row) ?? true });
          }
        });
        rowsSeen += cells.length;
        searchLog.push(`${year}: ${cells.length}件`);
        for (const c of cells) {
          const row = toPortalRow(c, year);
          if (row && !map.has(row.application_no)) map.set(row.application_no, row);
        }
      } catch (e) {
        // 1 年度の失敗で全体を捨てない。取れた年度分は保存し、失敗は警告として残す
        const msg = e instanceof Error ? e.message : String(e);
        warnings.push(`${year}: ${msg.split('\n')[0].slice(0, 200)}`);
        await debugShot(page, `search-${year}-failed`);
        // 画面状態を戻してから次の年度へ
        await clickIfVisible(page, '検索条件', 1_000).catch(() => false);
      }
    }

    // 紐付いた案件を先に。同じ年度・同じページのものを続けて読む（検索のし直しを減らす）
    targets.sort(
      (a, b) =>
        Number(b.priority) - Number(a.priority) ||
        a.year.localeCompare(b.year) ||
        a.pageNo - b.pageNo,
    );
    detailTargets = targets.filter((t) => t.priority).length;
    // 対象の行が見えていなければ、検索画面を開き直してその年度を検索し、そのページを開く
    // 対象の行が見えていなければ、検索画面を開き直して、その交付申請番号だけで検索する
    // （ページ送りをしないので確実。手で試して確かめた方法）
    const showRow = async (t: DetailTarget) => {
      const no = t.row.application_no;
      if (await rowVisible(page, no)) return;
      await navigateToList(page);
      const hit = await runSearch(page, t.year, await resultSignature(page), undefined, no);
      if (await waitRow(page, no, 15_000)) return;
      const shown = ((await page.locator('body').innerText().catch(() => '')) ?? '').replace(/\s+/g, ' ').slice(0, 160);
      throw new Error(
        `一覧にその申請が見つかりません（${t.year}・番号で検索・検索結果${hit ? 'あり' : 'なし'}・${new URL(page.url()).pathname}・画面: ${shown}）`,
      );
    };
    const detailStarted = Date.now();
    const otherFailed: string[] = [];
    const detailFailedNos: Array<{ no: string; closed: boolean }> = [];
    let stopReason = '';
    for (const t of targets) {
      // 時間切れでブラウザが閉じられても、一覧は読み終えているので、詳細だけやめて一覧は保存する
      if (timedOut) {
        stopReason = '時間切れ';
        break;
      }
      if (Object.keys(details).length >= maxDetails) {
        stopReason = `1回の上限${maxDetails}件`;
        break;
      }
      if (
        Date.now() - detailStarted > (options.detailBudgetMs ?? 30_000) ||
        (options.detailDeadlineMs != null && Date.now() - scrapeStarted > options.detailDeadlineMs)
      ) {
        stopReason = '詳細に使える時間を使い切った';
        break;
      }
      if (!t.priority && otherRead >= (options.otherDetailsMax ?? maxDetails)) continue;
      const no = t.row.application_no;
      try {
        await showRow(t);
        const d = await readDetailFromList(page, no);
        if (d) {
          details[no] = d;
          if (t.priority) linkedRead.add(no);
        }
        if (!t.priority) otherRead++;
      } catch (e) {
        const msg = (e as Error).message.split('\n')[0].slice(0, 400);
        if (t.priority) {
          detailNotes.push(`詳細 ${no}: ${msg}`);
          await debugShot(page, `detail-${no}-failed`);
        } else {
          // 紐付いていない案件は、開けない状態（入力中など）のこともあるので知らせない。枠には数えて、時間を使いすぎない
          otherRead++;
          otherFailed.push(`${no}: ${msg}`);
          detailFailedNos.push({ no, closed: e instanceof DetailClosedError });
          console.warn(`[portal] 詳細 ${no}: ${msg}`);
        }
      }
    }
    if (yearsSearched.length === 0) {
      throw new PortalError(`どの年度も検索できませんでした: ${warnings.join(' / ')}`, 'list');
    }
    if (rowsSeen > 0 && map.size === 0) {
      throw new PortalError(
        '一覧は表示されましたが交付申請番号を読み取れませんでした（列順が変わった可能性）',
        'parse',
      );
    }

    const rows = Array.from(map.values());
    // 紐付いた案件が読み切れなかったときだけ知らせる（紐付いていない案件は少しずつ読むので、毎回は出さない）
    const read = Object.keys(details).filter((no) => linkedRead.has(no)).length;
    if (detailTargets > read && detailNotes.length === 0) {
      detailNotes.push(`申請内容は ${read}/${detailTargets}件 読みました（残りは次回の同期で）`);
    }

    // セッションを残さない
    await visibleText(page, 'ログアウト').first().click({ timeout: 5_000 }).catch(() => {});

    const otherTargets = targets.length - detailTargets;
    const detail =
      `検索: ${searchLog.join('・')} / ` +
      `詳細: 紐付き ${read}/${detailTargets}件・紐付いていない案件 ${otherRead - otherFailed.length}件読めた` +
      `（まだ読んでいない ${otherTargets}件中、失敗 ${otherFailed.length}件）` +
      (stopReason ? `・途中でやめた理由: ${stopReason}` : '') +
      (otherFailed.length > 0 ? ` 例: ${otherFailed.slice(0, 3).join(' / ')}` : '');

    return { rows, details, warnings, detailNotes, yearsSearched, server: diagText(), detail, detailFailed: detailFailedNos };
  } catch (e) {
    if (timedOut) {
      const sec = Math.round((options.timeBudgetMs ?? SCRAPE_TIME_BUDGET_MS) / 1000);
      throw new PortalError(`${sec}秒たっても終わらないのでやめました（ポータルの応答が遅い）${diag()}`, 'timeout');
    }
    // 起動の失敗には、すでに付いている
    if (e instanceof PortalError && e.stage === 'browser') throw e;
    if (e instanceof PortalError) throw new PortalError(`${e.message}${diag()}`, e.stage);
    if (e instanceof Error) e.message = `${e.message}${diag()}`;
    throw e;
  } finally {
    clearTimeout(timer);
    await browser.close().catch(() => {});
  }
}
