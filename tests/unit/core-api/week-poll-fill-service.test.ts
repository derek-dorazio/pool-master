import { jest } from '@jest/globals';
import type { SeasonSlotStartFacts, WeekPollFillEffects, WeekPollWrite } from '@poolmaster/shared/db';
import {
  AdminOverrideFact,
  AdminOverrideKind,
  AdminOverrideSubject,
  ProviderSyncFindingKind,
  SeasonSlotStatus,
  StartPrecision,
  type AdminOverrideKey,
  type AdminOverrideScope,
  type AdminOverrideSeasonSlotLocation,
  type FactSource,
  type StandingAdminOverride,
} from '@poolmaster/shared/domain';
import { AdminOverrideEntries } from '../../../packages/core-api/src/modules/admin-overrides/admin-entry';
import { EventWrite } from '../../../packages/core-api/src/modules/events/event-derivations';
import { WeekPollFillService } from '../../../packages/core-api/src/modules/events/week-poll-fill-service';
import { recordingDerivations } from '../../support/event-derivations';
import { calledVia, viaAdmin } from '../../support/in-memory-background-jobs';
import { factAt, standingOverrideOn } from '../../support/standing-overrides';
import { seasonPollSizeOf } from '../../support/week-polls';
import { OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';
import { statusOf } from '../../support/api-error-definitions';
import type { ApiErrorCode } from '@poolmaster/contract';

// A root admin's poll for a week whose feed sends none (#3898): checked against the league's poll
// size and teams, written through the poll's one writer with a FILL on the week's Season slot, the
// week's POLL_MISSING resolved and its tiebreaker games derived again in the same write.

const SLOT_ID = 'slot-week-6';
const EVENT_ID = 'event-week-6';
const LEAGUE_ID = 'league-ncaamf';
const SEASON_ID = 'season-2025';
const NOW = new Date('2025-10-04T12:00:00.000Z');
const ADMIN: Extract<FactSource, { kind: 'ADMIN' }> = { kind: 'ADMIN', userId: 'admin-1', note: 'The AP published it on its site.' };
const POLL_SIZE = 3;
const WHERE: AdminOverrideSeasonSlotLocation = { subject: AdminOverrideSubject.SEASON_SLOT, sportLeagueId: LEAGUE_ID, sportLeagueSeasonId: SEASON_ID, seasonSlotId: SLOT_ID };

/** A poll ranking `teams` by position, best first, or at the ranks given. */
const pollOf = (ranks: readonly number[]) => ranks.map((rank, index) => ({ participantId: `team-${String(index + 1)}`, rank }));

/** A week as its slot's own row and the event on it answer. */
type PollWeekSlot = SeasonSlotStartFacts & { sportEventId: string | null };

function target(overrides: Partial<PollWeekSlot> = {}): PollWeekSlot {
  return {
    seasonSlotId: SLOT_ID, sportLeagueId: LEAGUE_ID, sportLeagueSeasonId: SEASON_ID, isTestData: false, status: SeasonSlotStatus.SCHEDULED,
    start: { at: new Date('2025-10-04T16:00:00.000Z'), precision: StartPrecision.DATE_TIME }, end: null, sportEventId: EVENT_ID, ...overrides,
  };
}

/** The poll entry over one week: its slot, the poll size its feed sends, the poll it holds, and the league's teams. */
interface FillOptions { slot?: PollWeekSlot | null; pollRankCount?: number | null; stored?: WeekPollWrite['ranks'] | null; standing?: boolean; teams?: number; contests?: number; pastRemoval?: boolean }

function fill({ slot = target(), pollRankCount = POLL_SIZE, stored = null, standing = false, teams = 4, contests = 2, pastRemoval = false }: FillOptions = {}) {
  const steps: string[] = [];
  const written: Array<{ polls: readonly WeekPollWrite[]; fills: WeekPollFillEffects }> = [];
  const cleared: string[] = [];
  const opened: Array<{ subject: AdminOverrideKey; kind: AdminOverrideKind; note: string }> = [];
  const resolved: Array<{ kind: ProviderSyncFindingKind; seasonSlotId: string }> = [];
  const locked: AdminOverrideScope[] = [];
  const standingFill = (): StandingAdminOverride => standingOverrideOn(SLOT_ID, { id: 'fill-1', kind: AdminOverrideKind.FILL, subjectId: SLOT_ID, ...factAt(AdminOverrideFact.WEEK_POLL, { seasonSlotId: SLOT_ID }) });
  const overrides = {
    lockScope: async (scope: AdminOverrideScope) => { locked.push(scope); },
    standingOverride: async (_subject: AdminOverrideKey): Promise<StandingAdminOverride | null> => (standing ? standingFill() : null),
    open: async (opening: { subject: AdminOverrideKey; kind: AdminOverrideKind; note: string }) => { opened.push({ subject: opening.subject, kind: opening.kind, note: opening.note }); return { ...standingFill(), id: 'opened' }; },
    closeByAdmin: async () => { throw new Error('A poll entry closes no override'); },
    openMany: async () => { throw new Error('A poll entry opens one override'); },
    closeManyByAdmin: async () => { throw new Error('A poll entry closes no overrides together'); },
  };
  const leagueTeams = new Set(Array.from({ length: teams }, (_unused, index) => `team-${String(index + 1)}`));
  const derivations = recordingDerivations();
  const countContests = jest.fn(async (_sportEventId: string) => contests);
  const service = calledVia(new WeekPollFillService({
    years: OPEN_CHAMPIONSHIP_YEARS,
    seasons: { findSlotStartFacts: async () => (slot === null ? [] : [slot]) },
    slotPlays: { findEventIdOnSlot: async () => slot?.sportEventId ?? null },
    pollSizes: seasonPollSizeOf(pollRankCount).pollSizes,
    polls: { findWeekPolls: async (ids: readonly string[]) => new Map(stored === null ? [] : ids.map((id) => [id, stored] as const)) },
    rankedContests: {
      lockRankedContestsOfWeek: async (week: { sportLeagueSeasonId: string; seasonSlotId: string }) => { steps.push(`lock ranked contests of ${week.sportLeagueSeasonId}/${week.seasonSlotId}`); },
      findRankedWeeksPastRemoval: async (weeks: ReadonlyArray<{ seasonSlotId: string }>, now: Date) => {
        steps.push(`read past removal at ${now.toISOString()}`);
        return new Set(pastRemoval ? weeks.map((week) => week.seasonSlotId) : []);
      },
    },
    writer: {
      writeWeekPolls: async (polls: readonly WeekPollWrite[], fills: WeekPollFillEffects) => { written.push({ polls, fills }); return polls.map((poll) => poll.seasonSlotId); },
      clearWeekPoll: async (seasonSlotId: string) => { steps.push('clear'); cleared.push(seasonSlotId); },
    },
    participants: {
      // The league's teams are team-1 to team-<teams>; any other is another league's.
      findIdsInLeague: async (sportLeagueId: string, ids: readonly string[]) => new Set(ids.filter((id) => sportLeagueId === LEAGUE_ID && leagueTeams.has(id))),
    },
    eventContests: { countAllOnEvent: countContests },
    overrides,
    entries: new AdminOverrideEntries({ years: OPEN_CHAMPIONSHIP_YEARS, overrides }),
    eventRows: { lockForWrite: async (ids) => { steps.push(`lock event ${ids.join(',')}`); } },
    findings: { resolveOfSeasonSlot: async (finding: { kind: ProviderSyncFindingKind; seasonSlotId: string }) => { resolved.push(finding); return 1; } },
    derivations,
    now: () => NOW,
  }), viaAdmin());
  return { service, written, cleared, opened, resolved, locked, derivations, countContests, steps };
}

describe('WeekPollFillService', () => {
  it('previews the poll size and the contests on the week\'s event, saving nothing', async () => {
    const { service, written } = fill();

    expect(await service.preview(SLOT_ID)).toEqual({ contestCount: 2, pollRankCount: POLL_SIZE });
    expect(written).toEqual([]);
  });

  it('stores the entered poll in rank order under the Season\'s lock, opens a FILL on the slot with the admin\'s note, resolves POLL_MISSING and derives the week\'s tiebreakers', async () => {
    const { service, written, opened, resolved, locked, derivations } = fill();

    const entered = await service.enter(SLOT_ID, [...pollOf([1, 2, 3])].reverse(), ADMIN);

    expect(locked[0]).toEqual({ kind: 'SEASON', sportLeagueSeasonId: SEASON_ID });
    expect(written).toEqual([{ polls: [{ seasonSlotId: SLOT_ID, ranks: pollOf([1, 2, 3]) }], fills: { at: NOW, effects: [] } }]);
    expect(opened).toEqual([{ subject: { fact: AdminOverrideFact.WEEK_POLL, subjectId: SLOT_ID }, kind: AdminOverrideKind.FILL, note: ADMIN.note }]);
    expect(resolved).toEqual([{ kind: ProviderSyncFindingKind.POLL_MISSING, seasonSlotId: SLOT_ID }]);
    expect(derivations.calls).toEqual([{ sportEventId: EVENT_ID, wrote: [EventWrite.POLL_WRITTEN] }]);
    expect(entered).toEqual({ seasonSlotId: SLOT_ID, ranks: pollOf([1, 2, 3]), adminOverrideId: 'opened', consequence: { contestCount: 2, pollRankCount: POLL_SIZE } });
  });

  it('stores a week with no event yet and derives nothing, counting no contests', async () => {
    const { service, derivations, countContests } = fill({ slot: target({ sportEventId: null }) });

    const entered = await service.enter(SLOT_ID, pollOf([1, 2, 3]), ADMIN);

    expect(entered.consequence.contestCount).toBe(0);
    expect(derivations.calls).toEqual([]);
    expect(countContests).not.toHaveBeenCalled();
  });

  it.each([
    ['ties that skip the ranks they take up (1, 1, 3)', [1, 1, 3]],
    ['a tie at the last rank, ranking more teams than the poll size (1, 2, 3, 3)', [1, 2, 3, 3]],
  ])('accepts %s', async (_case, ranks) => {
    const { service, written } = fill();

    await service.enter(SLOT_ID, pollOf(ranks), ADMIN);

    expect(written[0]?.polls[0]?.ranks.map((rank) => rank.rank)).toEqual(ranks);
  });

  it.each([
    ['a team ranked twice', [{ participantId: 'team-1', rank: 1 }, { participantId: 'team-2', rank: 2 }, { participantId: 'team-1', rank: 3 }], 'WEEK_POLL_TEAM_TWICE', 422],
    ['a rank past the poll size', pollOf([1, 2, 4]), 'WEEK_POLL_RANK_OUT_OF_RANGE', 422],
    ['a rank below 1', pollOf([0, 1, 2]), 'WEEK_POLL_RANK_OUT_OF_RANGE', 422],
    ['fewer teams than the poll size', pollOf([1, 2]), 'WEEK_POLL_INCOMPLETE', 422],
    ['a rank no tie takes up left out (1, 3, 3)', pollOf([1, 3, 3]), 'WEEK_POLL_INCOMPLETE', 422],
    ['a tie that does not skip its rank (1, 1, 2)', pollOf([1, 1, 2]), 'WEEK_POLL_INCOMPLETE', 422],
    ['a team of another league', pollOf([1, 2, 3, 3, 3]), 'WEEK_POLL_TEAM_NOT_IN_LEAGUE', 422],
  ])('refuses a poll with %s (%s) and stores nothing', async (_case, ranks, code, statusCode) => {
    const { service, written, opened } = fill();

    await expect(service.enter(SLOT_ID, ranks, ADMIN)).rejects.toMatchObject({ code });
    expect(statusOf(code as ApiErrorCode)).toBe(statusCode);
    expect([written, opened]).toEqual([[], []]);
  });

  it.each<[string, FillOptions, string, number]>([
    ['a Season slot that does not exist', { slot: null }, 'SEASON_SLOT_NOT_FOUND', 404],
    ['a league whose feed sends no weekly poll', { pollRankCount: null }, 'WEEK_POLL_NOT_SENT', 422],
    ['a week under way', { slot: target({ status: SeasonSlotStatus.IN_PROGRESS }) }, 'WEEK_POLL_NOT_SCHEDULED', 409],
    ['a week that holds its poll', { stored: pollOf([1, 2, 3]) }, 'WEEK_POLL_STORED', 409],
  ])('refuses an entry for %s (%s), as its preview does', async (_case, options, code, statusCode) => {
    const { service, written } = fill(options);

    await expect(service.enter(SLOT_ID, pollOf([1, 2, 3]), ADMIN)).rejects.toMatchObject({ code });
    expect(statusOf(code as ApiErrorCode)).toBe(statusCode);
    await expect(service.preview(SLOT_ID)).rejects.toMatchObject({ code });
    expect(statusOf(code as ApiErrorCode)).toBe(statusCode);
    expect(written).toEqual([]);
  });

  it('clears the stored poll for a removed fill and derives the week\'s tiebreakers, and does nothing when the week holds none', async () => {
    const holding = fill({ stored: pollOf([1, 2, 3]) });
    await holding.service.writeByAdmin(WHERE, null);
    expect(holding.cleared).toEqual([SLOT_ID]);
    expect(holding.derivations.calls).toEqual([{ sportEventId: EVENT_ID, wrote: [EventWrite.POLL_WRITTEN] }]);

    const empty = fill();
    await empty.service.writeByAdmin(WHERE, null);
    expect([empty.cleared, empty.derivations.calls]).toEqual([[], []]);
  });

  it('writes a poll in the admin\'s name over a different one, and leaves the same poll as it is', async () => {
    const differs = fill({ stored: pollOf([1, 2, 3]) });
    await differs.service.writeByAdmin(WHERE, pollOf([1, 1, 3]));
    expect(differs.cleared).toEqual([SLOT_ID]);
    expect(differs.written.map((write) => write.polls)).toEqual([[{ seasonSlotId: SLOT_ID, ranks: pollOf([1, 1, 3]) }]]);

    const same = fill({ stored: pollOf([1, 2, 3]) });
    await same.service.writeByAdmin(WHERE, pollOf([1, 2, 3]));
    expect([same.cleared, same.written]).toEqual([[], []]);

    const none = fill();
    await none.service.writeByAdmin(WHERE, pollOf([1, 2, 3]));
    expect([none.cleared, none.written.length]).toEqual([[], 1]);
  });

  it('clears a removed fill only after taking the week\'s event lock, then its ranked contests\' locks, and reading the week again under them', async () => {
    const holding = fill({ stored: pollOf([1, 2, 3]) });
    await holding.service.writeByAdmin(WHERE, null);
    expect(holding.steps).toEqual([`lock event ${EVENT_ID}`, `lock ranked contests of ${SEASON_ID}/${SLOT_ID}`, `read past removal at ${NOW.toISOString()}`, 'clear']);
  });

  it('refuses a removed fill\'s clear with 409 ADMIN_OVERRIDE_ACTION_NOT_OFFERED, keeping the poll, when an entry or a lock came on the week before its locks were taken', async () => {
    const entered = fill({ stored: pollOf([1, 2, 3]), pastRemoval: true });
    await expect(entered.service.writeByAdmin(WHERE, null)).rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_ACTION_NOT_OFFERED' });
    expect([entered.cleared, entered.derivations.calls]).toEqual([[], []]);
  });

  it('takes no event lock before the contests\' when the week has no event yet', async () => {
    const eventless = fill({ slot: target({ sportEventId: null }), stored: pollOf([1, 2, 3]) });
    await eventless.service.writeByAdmin(WHERE, null);
    expect(eventless.steps).toEqual([`lock ranked contests of ${SEASON_ID}/${SLOT_ID}`, `read past removal at ${NOW.toISOString()}`, 'clear']);
  });

  it('counts the contests on the week\'s event for its Remove, the count its entry names', async () => {
    expect(await fill({ contests: 5 }).service.contestCountOf(SLOT_ID)).toBe(5);
    expect(await fill({ slot: target({ sportEventId: null }) }).service.contestCountOf(SLOT_ID)).toBe(0);
  });
});
