import { eventNameLabel, displayString } from '@poolmaster/shared/display-strings';
import { ContestStatus, CupContestCount, CupName, CupStatus } from '@poolmaster/shared/domain';
import type { CupContestRowDto, CupDto, CupProjectedStandingDto, CupProjectionDto, CupStandingRowDto } from '@/lib/api';
import { formatCupPoints, formatDateDisplay, formatPlace, type DisplayPreferences } from '@/features/shared/ui';

/** How many squads the race chart draws. */
export const RACE_CHART_SQUADS = 5;

export type Movement = { label: string; description: string; direction: 'up' | 'down' | 'none' };

/** A squad's movement since before the latest counted contest: "▲2", "▼1", or "–" for none yet. */
export function describeMovement(movement: number | null): Movement {
  if (movement === null || movement === 0) {
    return { label: '–', description: movement === null ? displayString('page.championships.cupNoMovement') : displayString('page.championships.cupNoChange'), direction: 'none' };
  }
  const places = Math.abs(movement);
  return movement > 0
    ? { label: `▲${places}`, description: displayString('page.championships.cupUp', { count: places }), direction: 'up' }
    : { label: `▼${places}`, description: displayString('page.championships.cupDown', { count: places }), direction: 'down' };
}

/** Whether a cup has a projection to show: it is open and a contest it counts is live. */
export function hasLiveContest(cup: CupDto): boolean {
  return cup.status === CupStatus.OPEN
    && cup.contests.some((contest) => contest.status === ContestStatus.ACTIVE && contest.count === CupContestCount.NOT_FINAL);
}

/** What the greyed "If it ended now" column shows for a squad: "2nd · 25", "T1 · 72.5". */
export function formatProjectedStanding(
  row: Pick<CupProjectedStandingDto, 'position' | 'tied' | 'points'>,
  locale: string,
): string {
  return `${formatPlace(row)} · ${formatCupPoints(row.points, locale)}`;
}

/** The line over the standings that says what the greyed column is. */
export function describeProjection(projection: CupProjectionDto): string {
  const names = joinNames(projection.contests.map((contest) => contest.name));
  return displayString('page.championships.cupProjection', { contests: names });
}

/** Names as a sentence lists them: "A", "A and B", "A, B and C". */
export function joinNames(names: string[]) {
  if (names.length <= 1) return names.join('');
  return names.length === 2
    ? displayString('page.championships.cupJoinTwo', { first: names[0] ?? '', second: names[1] ?? '' })
    : displayString('page.championships.cupJoinMany', { list: names.slice(0, -1).join(', '), last: names.at(-1) ?? '' });
}

export type CupContestState = {
  label: string;
  tone: 'final' | 'live' | 'active' | 'neutral';
  /** Why it stands where it does: who won it, or why it doesn't count. */
  note: string;
};

/** What a cup's contest row says about the contest: Final with its winner, Live, or why it doesn't count. */
export function describeCupContest(contest: CupContestRowDto): CupContestState {
  switch (contest.count) {
    case CupContestCount.COUNTED:
      return { label: displayString('page.championships.cupFinal'), tone: 'final', note: displayString('page.championships.cupWonBy', { names: joinNames(contest.winners.map((winner) => winner.squadName)) }) };
    case CupContestCount.NO_RESULT:
      return { label: displayString('page.championships.cupNoResult'), tone: 'neutral', note: displayString('page.championships.viewAllCancelled') };
    case CupContestCount.NOT_FINAL:
      return contest.status === ContestStatus.ACTIVE
        ? { label: displayString('page.championships.cupLive'), tone: 'live', note: displayString('page.championships.cupCountsOnceFinal') }
        : { label: displayString('page.championships.cupOpen'), tone: 'active', note: displayString('page.championships.cupCountsOnceFinal') };
    case CupContestCount.AFTER_CROWNING:
      return { label: displayString('page.championships.cupAfterCrowning'), tone: 'neutral', note: displayString('page.championships.cupCrownedBefore') };
  }
}

/** The cups to show: each the API says is shown, from its first counted contest (#2036). */
export function cupsOnShow(cups: CupDto[]): CupDto[] {
  return cups.filter((cup) => cup.isShown);
}

/** The cups crowned in the last few days, as the API says: League Home and the Trophy case say who won each. */
export function recentlyCrownedCups(cups: CupDto[]): CupDto[] {
  return cups.filter((cup) => cup.isRecentlyCrowned);
}

/**
 * The cup an old Points race link named by its sports league opens (#2036): that sports league's
 * Season Cup, else its first cup. Links now name the cup itself.
 */
export function cupOfOldLink(cups: CupDto[], sportLeagueId: string): CupDto | undefined {
  const ofLeague = cups.filter((cup) => cup.sportLeagueId === sportLeagueId);
  return ofLeague.find((cup) => cup.nameKind === CupName.SEASON) ?? ofLeague.at(0);
}

/**
 * When a cup crowns, as its row says it: "Crowned Aug 24" once crowned; "Crowned after the Tour
 * Championship (Aug 24)" while open, from the API's expected crowning; "Crowning now" once its
 * season is over and the crowning job has yet to run; null while its last event's end is unknown.
 */
export function describeCupCrowning(cup: CupDto, preferences: DisplayPreferences): string | null {
  if (cup.crownedAt) {
    return displayString('page.championships.cupCrownedOn', { date: formatDateDisplay(cup.crownedAt, preferences) });
  }
  if (cup.isOver) {
    return displayString('page.championships.cupCrowningNow');
  }
  if (!cup.expectedCrowningAt) {
    return null;
  }
  const date = formatDateDisplay(cup.expectedCrowningAt, preferences);
  return cup.expectedCrowningEvent === null ? displayString('page.championships.cupCrownedOn', { date }) : displayString('page.championships.cupCrownedAfter', { event: eventNameLabel(cup.expectedCrowningEvent), date });
}

/** The squads in 1st, once any contest has counted; nobody leads a cup still at 0. */
export function cupLeaders(cup: CupDto): CupStandingRowDto[] {
  return cup.standings.filter((row) => row.position === 1 && row.points > 0);
}

/** The contest that will count next: a live one first, then the next to open, by first event start. */
export function nextContestToCount(cup: CupDto): CupContestRowDto | null {
  const waiting = cup.contests.filter((contest) => contest.count === CupContestCount.NOT_FINAL);
  return waiting.find((contest) => contest.status === ContestStatus.ACTIVE) ?? waiting.at(0) ?? null;
}

export type RaceSeries = Pick<CupStandingRowDto, 'squadId' | 'squadName'> & {
  /** The running total before any contest (0), then after each counted contest. */
  points: number[];
};

/** The race chart's lines: the top squads' running totals, from 0 before the first counted contest. */
export function buildRaceSeries(cup: CupDto, squads = RACE_CHART_SQUADS): RaceSeries[] {
  return cup.standings.slice(0, squads).map((row) => ({
    squadId: row.squadId,
    squadName: row.squadName,
    points: [0, ...row.pointsAfter],
  }));
}

/**
 * One line on where a cup stands: who leads, or who won it once crowned, and the focus squad's
 * place ("you are 6th", or the squad by name on a squad's own page). Before anything has counted,
 * it says so.
 */
export function describeCupStanding(cup: CupDto, focus: { squadId: string | null; isViewer: boolean }): string {
  const leaders = cupLeaders(cup);
  if (!leaders.length) {
    return displayString('page.championships.cupNothingCounted');
  }
  const names = joinNames(leaders.map((row) => row.squadName));
  const isCrowned = cup.status === CupStatus.CROWNED;
  const leaderText = leaders.length === 1
    ? (isCrowned ? displayString('page.championships.cupWon', { names }) : displayString('page.championships.cupLeads', { names }))
    : (isCrowned ? displayString('page.championships.cupShareCup', { names }) : displayString('page.championships.cupShareLead', { names }));
  const focusRow = cup.standings.find((row) => row.squadId === focus.squadId);
  if (!focusRow) {
    return leaderText;
  }
  const place = formatPlace(focusRow);
  if (focus.isViewer) {
    return isCrowned ? displayString('page.championships.cupYouWere', { leader: leaderText, place }) : displayString('page.championships.cupYouAre', { leader: leaderText, place });
  }
  return isCrowned
    ? displayString('page.championships.cupTeamWas', { leader: leaderText, team: focusRow.squadName, place })
    : displayString('page.championships.cupTeamIs', { leader: leaderText, team: focusRow.squadName, place });
}
