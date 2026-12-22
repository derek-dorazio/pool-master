import {
  fieldWindowEventIds,
  isQuietFor,
  isScheduledGameDueForScores,
  isGamePastScoresWindow,
  StartPrecision,
  isQuietWarningDue,
  isSyncDue,
  playUnderwaySince,
  SYNC_TICK_MS,
} from '@poolmaster/shared/domain';

const NOW = new Date('2026-11-27T18:00:00.000Z');
const minutes = (count: number) => count * 60_000;
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);

describe('isSyncDue', () => {
  it('is due when the sync never ran, and again once its interval has passed since its last run', () => {
    expect(isSyncDue(undefined, minutes(360), NOW)).toBe(true);
    expect(isSyncDue(at(-minutes(360)), minutes(360), NOW)).toBe(true);
    expect(isSyncDue(at(-minutes(359)), minutes(360), NOW)).toBe(false);
  });

  it('is due a few seconds before its interval, so a tick that runs a little early never skips it', () => {
    expect(isSyncDue(at(-minutes(5) + 3_000), minutes(5), NOW)).toBe(true);
    expect(isSyncDue(at(-minutes(5) + 10_000), minutes(5), NOW)).toBe(false);
  });

  it('is due every tick for an interval shorter than a tick', () => {
    expect(isSyncDue(at(-SYNC_TICK_MS), 30_000, NOW)).toBe(true);
  });
});

describe('fieldWindowEventIds', () => {
  it("syncs the events of each league's earliest slot not yet started, and no later slot's", () => {
    expect(fieldWindowEventIds([
      { sportLeagueId: 'nfl', startsAt: at(minutes(60)), sportEventId: 'week-12' },
      { sportLeagueId: 'nfl', startsAt: at(minutes(60 * 24 * 7)), sportEventId: 'week-13' },
      { sportLeagueId: 'pga', startsAt: at(minutes(60 * 24 * 3)), sportEventId: 'rsm-classic' },
    ], NOW)).toEqual(['week-12', 'rsm-classic']);
  });

  it('takes the earlier start of two overlapping competitions, not the next in a list, and every slot starting then', () => {
    expect(fieldWindowEventIds([
      { sportLeagueId: 'ncaaf', startsAt: at(minutes(60 * 24 * 10)), sportEventId: 'cfp-first-round' },
      { sportLeagueId: 'ncaaf', startsAt: at(minutes(60 * 24)), sportEventId: 'bowl-a' },
      { sportLeagueId: 'ncaaf', startsAt: at(minutes(60 * 24)), sportEventId: 'bowl-b' },
    ], NOW)).toEqual(['bowl-a', 'bowl-b']);
  });

  it('leaves out a slot that has started, judged by its start and never by its status', () => {
    expect(fieldWindowEventIds([
      { sportLeagueId: 'ncaab', startsAt: at(-minutes(60)), sportEventId: 'march-madness' },
      { sportLeagueId: 'ncaab', startsAt: NOW, sportEventId: 'march-madness' },
      { sportLeagueId: 'ncaab', startsAt: at(minutes(60 * 48)), sportEventId: 'march-madness' },
    ], NOW)).toEqual(['march-madness']);
  });

  it('names an event in two next slots once', () => {
    expect(fieldWindowEventIds([
      { sportLeagueId: 'ncaab', startsAt: at(minutes(60)), sportEventId: 'march-madness' },
      { sportLeagueId: 'ncaab', startsAt: at(minutes(60)), sportEventId: 'march-madness' },
    ], NOW)).toEqual(['march-madness']);
  });
});

describe('playUnderwaySince', () => {
  const timed = (offsetMs: number) => ({ at: at(offsetMs), precision: StartPrecision.DATE_TIME });
  const day = { at: new Date(Date.UTC(NOW.getUTCFullYear(), NOW.getUTCMonth(), NOW.getUTCDate())), precision: StartPrecision.DATE };

  it("is the earliest timed kickoff among the event's Games in play with no recorded start, ignoring one with no kickoff", () => {
    expect(playUnderwaySince([
      { kickoff: timed(-minutes(10)), playStartedAt: null },
      { kickoff: null, playStartedAt: null },
      { kickoff: timed(-minutes(90)), playStartedAt: null },
    ], 'UTC')).toEqual(at(-minutes(90)));
  });

  it('is null when no Game in play has a recorded start or a kickoff, or there is none', () => {
    expect(playUnderwaySince([{ kickoff: null, playStartedAt: null }], 'UTC')).toBeNull();
    expect(playUnderwaySince([], 'UTC')).toBeNull();
  });

  it("reads a Game's recorded play start before its kickoff: a timed Game that started late is under way from when it started (#3558)", () => {
    expect(playUnderwaySince([{ kickoff: timed(-minutes(90)), playStartedAt: at(-minutes(20)) }], 'UTC')).toEqual(at(-minutes(20)));
  });

  it("reads a day-only Game from when its play was recorded as started, never its day's local midnight, and nothing while it has no recorded start (#3558)", () => {
    expect(playUnderwaySince([{ kickoff: day, playStartedAt: null }], 'America/New_York')).toBeNull();
    expect(playUnderwaySince([{ kickoff: day, playStartedAt: at(-minutes(5)) }], 'America/New_York')).toEqual(at(-minutes(5)));
  });
});

describe('isScheduledGameDueForScores (#3098)', () => {
  const NEW_YORK = 'America/New_York';
  const day = { at: new Date('2027-01-14T00:00:00Z'), precision: StartPrecision.DATE };
  it("keeps a scheduled day-only Game due for scores from its day's local midnight until the overdue wait after its day's end", () => {
    expect(isScheduledGameDueForScores(day, NEW_YORK, new Date('2027-01-14T04:59:00Z'))).toBe(false);
    expect(isScheduledGameDueForScores(day, NEW_YORK, new Date('2027-01-14T05:00:00Z'))).toBe(true);
    expect(isScheduledGameDueForScores(day, NEW_YORK, new Date('2027-01-15T09:00:00Z'))).toBe(true);
    expect(isScheduledGameDueForScores(day, NEW_YORK, new Date('2027-01-15T09:01:00Z'))).toBe(false);
  });

  it('keeps a scheduled timed Game due from its kickoff until the overdue wait after it', () => {
    const kickoff = { at: new Date('2027-01-14T19:00:00Z'), precision: StartPrecision.DATE_TIME };
    expect(isScheduledGameDueForScores(kickoff, NEW_YORK, new Date('2027-01-14T18:59:00Z'))).toBe(false);
    expect(isScheduledGameDueForScores(kickoff, NEW_YORK, new Date('2027-01-14T23:00:00Z'))).toBe(true);
    expect(isScheduledGameDueForScores(kickoff, NEW_YORK, new Date('2027-01-14T23:01:00Z'))).toBe(false);
  });
});

describe('isGamePastScoresWindow (#3278)', () => {
  const NEW_YORK = 'America/New_York';

  it('is past the window once a timed kickoff is more than the overdue wait ago, just as the tick stops polling it', () => {
    const kickoff = { at: new Date('2027-01-14T19:00:00Z'), precision: StartPrecision.DATE_TIME };
    expect(isGamePastScoresWindow(kickoff, NEW_YORK, new Date('2027-01-14T23:00:00Z'))).toBe(false);
    expect(isGamePastScoresWindow(kickoff, NEW_YORK, new Date('2027-01-14T23:01:00Z'))).toBe(true);
  });

  it("reads a day-only kickoff by its day's end in the league's time zone, so a Game placed on its own day is never past", () => {
    const day = { at: new Date('2027-01-14T00:00:00Z'), precision: StartPrecision.DATE };
    expect(isGamePastScoresWindow(day, NEW_YORK, new Date('2027-01-15T04:00:00Z'))).toBe(false);
    expect(isGamePastScoresWindow(day, NEW_YORK, new Date('2027-01-15T09:00:00Z'))).toBe(false);
    expect(isGamePastScoresWindow(day, NEW_YORK, new Date('2027-01-15T09:01:00Z'))).toBe(true);
  });
});

describe('isQuietWarningDue', () => {
  const quiet = (sinceMs: number, lastHeardMs: number | null, quietAfterMs = minutes(20)) => isQuietWarningDue({
    playUnderwaySince: at(-sinceMs),
    lastHeardAt: lastHeardMs === null ? null : at(-lastHeardMs),
    quietAfterMs,
    now: NOW,
    tickMs: SYNC_TICK_MS,
  });

  it('warns on the tick that crosses each whole quiet window since the provider was last heard from, and on no tick between', () => {
    expect(quiet(minutes(60), minutes(20))).toBe(true);
    expect(quiet(minutes(60), minutes(21))).toBe(false);
    expect(quiet(minutes(60), minutes(40))).toBe(true);
  });

  it('counts quiet from when play began while no notification has arrived, so play just starting is not quiet', () => {
    expect(quiet(minutes(5), null)).toBe(false);
    expect(quiet(minutes(20), null)).toBe(true);
  });

  it('never warns about an event notified within its window, or with no quiet window', () => {
    expect(quiet(minutes(60), minutes(2))).toBe(false);
    expect(quiet(minutes(60), null, 0)).toBe(false);
  });
});

describe('isQuietFor', () => {
  const quietFor = (sinceMs: number, lastHeardMs: number | null, quietAfterMs = minutes(20)) => isQuietFor({
    playUnderwaySince: at(-sinceMs),
    lastHeardAt: lastHeardMs === null ? null : at(-lastHeardMs),
    quietAfterMs,
    now: NOW,
  });

  it('holds on every tick once the window has passed since the provider was last heard from, so a skipped tick never pushes a finding to the next window', () => {
    expect(quietFor(minutes(60), minutes(20))).toBe(true);
    expect(quietFor(minutes(60), minutes(21))).toBe(true);
    expect(quietFor(minutes(60), minutes(39))).toBe(true);
  });

  it('does not hold within the window, from play starting or the last notification, or with no window', () => {
    expect(quietFor(minutes(5), null)).toBe(false);
    expect(quietFor(minutes(60), minutes(19))).toBe(false);
    expect(quietFor(minutes(60), null, 0)).toBe(false);
  });
});
