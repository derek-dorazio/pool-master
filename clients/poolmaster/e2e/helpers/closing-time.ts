import { expect, type Page } from '@playwright/test';
import { ContestType } from '@poolmaster/contract';
import type { ContestDetailDto, UserDto } from '@poolmaster/contract/sdk';
import type { Surface } from './screen-actions';

/**
 * #3440 — the closing time each screen prints is the contest read's `locksAt` (epic #3074): the one
 * time the API locks entries and picks at. A screen that took a time of its own, a kickoff or an
 * event's start, would tell members they still have time when the API refuses them. A date and time
 * is compared as the viewer's own settings write it, and a countdown in minutes.
 */

export type ClockOf = Pick<UserDto, 'displayLocale' | 'displayTimeZone'>;

/** A date and time as the screens write it for a member: in the zone and locale the API answers, with the zone named. */
function writtenFor(viewer: ClockOf, at: string): string {
  return new Date(at).toLocaleString(viewer.displayLocale, {
    year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: viewer.displayTimeZone, timeZoneName: 'short',
  });
}

const HOUR = 60;
const DAY = 24 * HOUR;

/**
 * The whole minutes to `at` a page opened within the last minute or two can be showing: a countdown
 * moves once a minute, so it may be a tick behind the clock.
 */
function minutesUntil(at: string): number[] {
  const now = Math.floor((Date.parse(at) - Date.now()) / 60_000);
  return [now, now + 1, now + 2];
}

/** A stretch as the status card writes it: "3d 4h", "4h 20m" or "20m". */
function shortStretch(minutes: number): string {
  const [days, hours] = [Math.floor(minutes / DAY), Math.floor((minutes % DAY) / HOUR)];
  if (days > 0) return `${String(days)}d ${String(hours)}h`;
  return hours > 0 ? `${String(hours)}h ${String(minutes % HOUR)}m` : `${String(minutes)}m`;
}

/** The minutes a countdown's three boxes show between them. */
async function countdownMinutes(page: Page, testId: string): Promise<number> {
  const [days, hours, minutes] = await Promise.all(['days', 'hours', 'min'].map(async (part) => Number.parseInt(await page.getByTestId(`${testId}-${part}`).innerText(), 10)));
  return days * DAY + hours * HOUR + minutes;
}

/**
 * Checks the closing time an open contest's screen shows, on the page already open at `surface`:
 * League Home's hero (its date and its countdown), the contest page's countdown, shown until
 * somebody enters and never on a squares board, and the manage page's status card.
 */
export async function expectClosingTime(page: Page, { surface, contest, viewer, nobodyEntered, on }: {
  surface: Surface;
  contest: ContestDetailDto;
  viewer: ClockOf;
  nobodyEntered: boolean;
  /** The screen being checked, for a failure message. */
  on: string;
}): Promise<void> {
  const { locksAt } = contest;
  expect(locksAt, `${on}: an open contest has a lock`).toEqual(expect.any(String));
  if (!locksAt) return;
  const says = `${on}: closes at the contest read's locksAt (${locksAt})`;
  switch (surface) {
    case 'leagueHome': {
      const hero = `league-home-hero-${contest.id}`;
      await expect.soft(page.getByTestId(`${hero}-closes`), says).toHaveText(`Entries close ${writtenFor(viewer, locksAt)}`);
      expect.soft(minutesUntil(locksAt), says).toContain(await countdownMinutes(page, `${hero}-countdown`));
      return;
    }
    case 'contestPage':
      if (nobodyEntered && contest.contestType !== ContestType.SQUARES) {
        expect.soft(minutesUntil(locksAt), says).toContain(await countdownMinutes(page, 'contest-board-countdown'));
      }
      return;
    case 'manageContest':
      expect.soft(minutesUntil(locksAt).map(shortStretch), says).toContain((await page.getByTestId('contest-stat-until-close').locator('dd').innerText()).trim());
  }
}

/** Checks a live contest's own page says when its entries closed: the same lock, passed (#3440). */
export async function expectClosedTime(page: Page, { contest, viewer, on }: { contest: ContestDetailDto; viewer: ClockOf; on: string }): Promise<void> {
  expect(contest.locksAt, `${on}: a live contest has a lock`).toEqual(expect.any(String));
  if (!contest.locksAt) return;
  await expect.soft(page.getByTestId('contest-entries-closed'), `${on}: entries closed at the contest read's locksAt (${contest.locksAt})`)
    .toHaveText(`Entries closed ${writtenFor(viewer, contest.locksAt)}`);
}
