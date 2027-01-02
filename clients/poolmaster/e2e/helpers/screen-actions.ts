import { expect, type Page, type Request, type Response } from '@playwright/test';
import type { ContestDetailDto, ContestManagementResponse, ContestSummaryDto, MyContestEntrySummaryDto, SelectionStateResponse, SquaresBoardResponse } from '@poolmaster/contract/sdk';
import type { ApiAction } from '../../src/lib/api-action';

/**
 * #2819 — the actions a contest's screens offer, and the API answer that allows each. Every
 * control that acts on a contest carries `data-action` with its name (`ApiAction`); a screen offers exactly the
 * names its surface can show that the API allows the viewer now (`rules/testing-rules.md` §6
 * *Browser E2E Tests*, screen-matches-API checks). Each rule reads only what the API answered.
 */

/** What the API answered the viewer about one contest. */
export type ViewerReads = {
  isCommissioner: boolean;
  /** The single-contest read as the viewer; null when the API refuses it (a member, before Open). */
  contest: ContestDetailDto | null;
  /** The contest's row on its league's list of current contests as the viewer reads it; null when the list leaves it out. */
  listed: ContestSummaryDto | null;
  /** The viewer's own entries in the contest, as the league's my-entries read answers them. */
  myEntries: readonly MyContestEntrySummaryDto[];
  /** The managed-contest read; null for a member. */
  managed: ContestManagementResponse['contest'] | null;
  /** A squares contest's board as the viewer reads it; null for any other contest type. */
  squares: SquaresBoardResponse | null;
  /** A random draw's room (the selection state) as the viewer reads it; null for any other contest type, and before Open. */
  room: SelectionStateResponse | null;
};

const mine = (reads: ViewerReads) => reads.contest?.myEntryIds.length ?? 0;

/** Whether the viewer has a team the contest could take an entry from: the one refusal a list row cannot show. */
const hasTeam = (reads: ViewerReads) => reads.contest?.entryRefusal !== 'NO_TEAM';

/**
 * Whether a list of contests lets the viewer start an entry (#3980): its row says the contest takes
 * entries, and the viewer has a team. A row does not say a contest is full, so the list offers the
 * entry and the API refuses it; the contest's own page goes by `entryRefusal`.
 */
const listTakesEntry = (reads: ViewerReads) => reads.listed?.entriesOpen === true && hasTeam(reads);

/** Each action's rule: when the API's answers allow it for this viewer now, on the surface asking. */
const ALLOWED_WHEN: Record<ApiAction, (reads: ViewerReads, surface: Surface) => boolean> = {
  'make-picks': (reads, surface) => (surface === 'leagueHome' ? listTakesEntry(reads) && reads.listed?.membersPick === true && reads.myEntries.length === 0 : reads.contest?.entryRefusal === null && reads.contest.membersPick && mine(reads) === 0),
  'join-draw': (reads, surface) => (surface === 'leagueHome' ? listTakesEntry(reads) && reads.listed?.membersPick === false && reads.myEntries.length === 0 : reads.contest?.entryRefusal === null && !reads.contest.membersPick && mine(reads) === 0),
  // On a list, whether the team may add an entry is on its own entry rows (`addEntryRefusal`).
  'add-entry': (reads, surface) => (surface === 'leagueHome' ? reads.myEntries.some((entry) => entry.addEntryRefusal === null) : reads.contest?.entryRefusal === null && mine(reads) > 0),
  // A team's own entries take changes until the entry cutoff, as the API answers (#2873): on a list, while its row takes entries.
  'edit-picks': (reads, surface) => (surface === 'leagueHome' ? reads.listed?.entriesOpen === true && reads.myEntries.length > 0 : reads.contest?.canWithdraw === true),
  // A live contest picked slot by slot asks for the slot taking picks now, named on the viewer's own entry rows (#2641, #3980).
  'week-picks': (reads) => reads.listed?.status === 'ACTIVE' && reads.myEntries.some((entry) => entry.openPickSlot !== null),
  'withdraw': (reads) => mine(reads) > 0 && reads.contest?.canWithdraw === true,
  // The commissioner's entry reminder (#4109): shown while entries are taken, and locked, not gone, for a plan without it or just after one was sent.
  'send-reminder': ({ contest }) => (contest?.entryReminder ?? null) !== null,
  // The contest page's header links to the manage page in Set up, where it stands in for the entry button, for whoever the API says manages it (#2873).
  'manage': ({ contest }) => contest?.isBeingSetUp === true && contest.canManage,
  'open': ({ managed }) => managed?.status === 'DRAFT' && managed.openBlockedBy === null,
  'edit-rules': ({ managed }) => managed?.canEditRules === true,
  'change-event': ({ managed }) => managed?.canChangeCoverage === true,
  'change-box-limit': ({ managed }) => managed?.canChangeBoxLimit === true,
  // Whether the draw can run now is the room's `drawOpen`, the rule the draw route enforces (#2854).
  'run-draw': ({ managed, room }) => managed !== null && room?.drawOpen === true,
  'draw-numbers': ({ isCommissioner, squares }) => isCommissioner && squares?.drawOpen === true,
};

/** The screens the spec opens, and the actions each one can show. */
export const SURFACES = {
  leagueHome: ['make-picks', 'join-draw', 'add-entry', 'edit-picks', 'week-picks'],
  contestPage: ['make-picks', 'join-draw', 'add-entry', 'edit-picks', 'withdraw', 'send-reminder', 'manage', 'draw-numbers'],
  manageContest: ['open', 'edit-rules', 'change-event', 'change-box-limit', 'run-draw'],
} as const satisfies Record<string, readonly ApiAction[]>;

export type Surface = keyof typeof SURFACES;

/**
 * Actions a surface shows in another form: a squares contest's page is its board, where an entry's
 * picks are its boxes, claimed on the board itself, so it has no separate way to edit them.
 */
function shownInAnotherForm(surface: Surface, action: ApiAction, reads: ViewerReads): boolean {
  return surface === 'contestPage' && action === 'edit-picks' && reads.contest?.contestFormat === 'SQUARES';
}

/** The actions the API allows the viewer on a surface, sorted. */
export function allowedActions(surface: Surface, reads: ViewerReads): string[] {
  return SURFACES[surface].filter((action) => ALLOWED_WHEN[action](reads, surface) && !shownInAnotherForm(surface, action, reads)).sort();
}

/** The actions a screen offers: every `data-action` on it, those folded into a "More actions" menu included, each once, sorted. */
export async function offeredActions(page: Page): Promise<string[]> {
  const namesShown = () => page.locator('[data-action]').evaluateAll((elements) => elements.map((element) => element.getAttribute('data-action') ?? ''));
  const names = await namesShown();
  // A menu's actions are on the page only while it is open, so each one is opened, read and closed.
  const menus = page.getByRole('button', { name: /^More actions\b/ });
  for (const menu of await menus.all()) {
    await menu.click();
    await expect(page.getByRole('menu')).toBeVisible();
    names.push(...(await namesShown()));
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toBeHidden();
  }
  return [...new Set(names)].sort();
}

/** A display-strings key (`page.contests.listFull`) or an enum code (`RANDOM_DRAW`) shown as text. */
const RAW_KEY = /\b(?:page|word|enum|error|email)\.[a-z][A-Za-z]*\.[A-Za-z]|\b[A-Z][A-Z0-9]+_[A-Z0-9_]+\b/;

/** How long a screen makes no API call before its reads count as settled. */
const QUIET_MS = 300;

/**
 * Watches every API call a page makes while it is open: a 4xx or 5xx is a screen calling a route
 * that refuses it, or one that fails. `quietFor` is how long no API call has been waiting for an
 * answer (0 while one is). `unanswered` names the calls that got no answer: those dropped, with the
 * browser's reason (one dropped by leaving a page is no fault, so these fail nothing), and those
 * still waiting.
 */
export function watchFailedRequests(page: Page): { failures: string[]; unanswered: () => string[]; quietFor: () => number; stop: () => void } {
  const failures: string[] = [];
  const dropped: string[] = [];
  const pending = new Set<Request>();
  let lastSettled = Date.now();
  const isApi = (request: Request) => new URL(request.url()).pathname.startsWith('/api/');
  const nameOf = (request: Request) => `${request.method()} ${new URL(request.url()).pathname}`;
  const onRequest = (request: Request) => {
    if (isApi(request)) pending.add(request);
  };
  const onSettled = (request: Request) => {
    if (pending.delete(request)) lastSettled = Date.now();
  };
  const onDropped = (request: Request) => {
    if (isApi(request)) dropped.push(`${nameOf(request)} dropped (${request.failure()?.errorText ?? 'no reason given'})`);
    onSettled(request);
  };
  const onResponse = (response: Response) => {
    if (response.status() >= 400 && isApi(response.request())) {
      failures.push(`${nameOf(response.request())} answered ${response.status()}`);
    }
  };
  page.on('request', onRequest);
  page.on('requestfinished', onSettled);
  page.on('requestfailed', onDropped);
  page.on('response', onResponse);
  return {
    failures,
    unanswered: () => [...dropped, ...[...pending].map((request) => `${nameOf(request)} still waiting`)],
    quietFor: () => (pending.size > 0 ? 0 : Date.now() - lastSettled),
    stop: () => {
      page.off('request', onRequest);
      page.off('requestfinished', onSettled);
      page.off('requestfailed', onDropped);
      page.off('response', onResponse);
    },
  };
}

/** How much of a screen's text a failure quotes. */
const QUOTED_TEXT_LENGTH = 600;

/** What a screen that never showed its landmark was doing, so the log alone says why (#4282). */
async function whyNotLoaded(page: Page, watch: ReturnType<typeof watchFailedRequests>): Promise<string> {
  const listOf = (calls: string[]) => (calls.length > 0 ? calls.join('; ') : 'none');
  // Read before the page is asked anything, so a call answered meanwhile still counts as waiting.
  const [failed, unanswered] = [listOf(watch.failures), listOf(watch.unanswered())];
  const text = await page.locator('body').innerText({ timeout: 1_000 }).catch((error: unknown) => `could not be read: ${String(error)}`);
  return [
    `At: ${new URL(page.url()).pathname}`,
    `API calls that failed: ${failed}`,
    `API calls with no answer: ${unanswered}`,
    `On screen: ${text.replace(/\s+/g, ' ').trim().slice(0, QUOTED_TEXT_LENGTH) || 'nothing'}`,
  ].join('\n');
}

/**
 * Opens `path`, waits for one of its `landmarks` and for its reads to settle, and checks the screen is
 * healthy: no error card, no raw display key or enum code, and no API answer of 4xx or 5xx. A
 * screen that shows no landmark fails with its API calls and its text.
 */
export async function openHealthyScreen(page: Page, path: string, landmarks: readonly [string, ...string[]]): Promise<void> {
  const watch = watchFailedRequests(page);
  try {
    await page.goto(path);
    const [first, ...rest] = landmarks;
    await expect(rest.reduce((either, testId) => either.or(page.getByTestId(testId)), page.getByTestId(first)).first()).toBeVisible()
      .catch(async (error: unknown) => {
        throw new Error(`${path} showed none of: ${landmarks.join(', ')}\n${await whyNotLoaded(page, watch)}\n\n${error instanceof Error ? error.message : String(error)}`, { cause: error });
      });
    // The screen's own API reads have all answered and none has followed for a moment, rather than
    // `networkidle`, which Playwright discourages and which also waits on assets and other hosts.
    await expect.poll(() => watch.quietFor(), { message: `${path} finishes its API reads` }).toBeGreaterThanOrEqual(QUIET_MS);
    expect.soft(await page.locator('[role="alert"]').count(), `${path} shows an error card`).toBe(0);
    const text = await page.locator('body').innerText();
    const raw = RAW_KEY.exec(text);
    expect.soft(raw ? text.slice(Math.max(0, raw.index - 60), raw.index + raw[0].length + 20) : null, `${path} shows a raw display key or enum code`).toBeNull();
    expect.soft(watch.failures, `${path} made API calls that failed`).toEqual([]);
  } finally {
    watch.stop();
  }
}
