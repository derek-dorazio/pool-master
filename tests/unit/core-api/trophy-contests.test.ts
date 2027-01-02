/**
 * A league's final contests with what names and keys their perpetual trophy (#1996, #3998): the
 * record book, the trophies page, a squad's recurring contests and a year's close, joined from
 * what each owner answers.
 */
import type { FinalContestSetup, FinalContestSetupWithEntries, PlacedTrophySlotDefinition, SlotEventName } from '@poolmaster/shared/db';
import { ContestType, LeaguePhase, SlotKind, TemplateCoverageMode, type ContestSquadFinish } from '@poolmaster/shared/domain';
import { TrophyContests } from '../../../packages/core-api/src/modules/championship/trophy-contests';
import { typeDefinitionOf, withTypeDefinition } from '../../support/contest-type-definitions';

const LEAGUE = 'league-1';
const SETTLED = new Date('2026-04-13T02:00:00.000Z');
const ENDED = new Date('2026-04-12T23:00:00.000Z');
const SETUP = { id: 'template-tiered', name: 'Tiered', coverageMode: TemplateCoverageMode.ONE_SLOT };

function setup(id: string, over: Partial<FinalContestSetup> = {}): FinalContestSetup {
  return withTypeDefinition({
    id,
    name: `Contest ${id}`,
    contestType: ContestType.TIERED,
    sportLeagueSeasonId: 'pga-2026',
    endedAt: ENDED,
    settledAt: SETTLED,
    template: SETUP,
    seasonSlotIds: ['slot-masters'],
    ...over,
  });
}

function finish(contestId: string, squadId: string, place: number, tiedCount = 1): ContestSquadFinish {
  return { leagueId: LEAGUE, championshipYear: 2026, contestId, squadId, place, tiedCount, rankedEntryCount: 12 };
}

function slotDefinition(id: string, name: string | null, awardsTrophy: boolean, weekNumber: number | null = null): PlacedTrophySlotDefinition {
  return { id, name, awardsTrophy, key: id, slotKind: weekNumber === null ? SlotKind.TOURNAMENT : SlotKind.WEEK, weekNumber, phase: LeaguePhase.REGULAR, competitionOrderIndex: 0 };
}

const MASTERS_EVENT: SlotEventName = { sportEventId: 'event-masters', name: { name: 'Masters Tournament', weekName: null } };
const WEEK_EVENT: SlotEventName = { sportEventId: 'event-week-1', name: { name: null, weekName: { league: 'PGA Tour', weekNumber: 1 } } };

const DEFINITIONS = new Map([
  ['slot-masters', slotDefinition('masters', 'Masters', true)],
  ['slot-week-1', slotDefinition('week-1', null, false, 1)],
  ['slot-week-2', slotDefinition('week-2', null, false, 2)],
]);

function trophyContestsOver(contests: FinalContestSetup[], finishes: ContestSquadFinish[] = [], closing: FinalContestSetupWithEntries[] = []) {
  const findWinnersAndSquadFinishes = jest.fn(async (contestIds: readonly string[], squadId: string | null) =>
    finishes.filter((row) => contestIds.includes(row.contestId) && (row.place === 1 || row.squadId === squadId)));
  const trophyContests = new TrophyContests({
    contests: { findSetupsOfOpenYears: async () => contests, findSetupsWithEntriesOfYear: async () => closing },
    seasons: {
      findIdentities: async () => new Map([['pga-2026', { id: 'pga-2026', name: '2026', championshipYear: 2026, sportLeagueId: 'pga', sportLeagueName: 'PGA Tour' }]]),
      findPreviousIds: async () => new Map([['pga-2026', 'pga-2025']]),
      findTrophyDefinitions: async () => DEFINITIONS,
    },
    events: { findNamesOnSlots: async () => new Map([['slot-masters', MASTERS_EVENT], ['slot-week-1', WEEK_EVENT]]) },
    finishes: { findOfContests: async (contestIds) => finishes.filter((row) => contestIds.includes(row.contestId)), findWinnersAndSquadFinishes },
  });
  return { trophyContests, findWinnersAndSquadFinishes };
}

describe('the record book\'s contests', () => {
  it('carry their Season, the Season before it, their trophy and every squad\'s finish', async () => {
    const { trophyContests } = trophyContestsOver([setup('masters')], [finish('masters', 'eagles', 1), finish('masters', 'birdies', 2)]);

    expect(await trophyContests.readHistoryContests(LEAGUE, [])).toEqual([{
      id: 'masters',
      contestId: 'masters',
      name: 'Contest masters',
      contestType: ContestType.TIERED,
      sportLeagueId: 'pga',
      sportLeagueName: 'PGA Tour',
      season: { id: 'pga-2026', name: '2026', championshipYear: 2026 },
      previousSeasonId: 'pga-2025',
      completedAt: ENDED,
      settledAt: SETTLED,
      rankedEntryCount: 12,
      trophy: { key: { templateId: 'template-tiered', slotDefinitionIds: ['masters'] }, setupName: 'Tiered', soleSlotName: 'Masters', event: MASTERS_EVENT.name },
      finishes: [{ squadId: 'eagles', place: 1, tiedCount: 1 }, { squadId: 'birdies', place: 2, tiedCount: 1 }],
    }]);
  });

  it('keep a contest that earns no trophy or that nobody placed in, with neither made up', async () => {
    const { trophyContests } = trophyContestsOver([setup('week-1', { seasonSlotIds: ['slot-week-1'] }), setup('no-setup', { template: null })]);

    const contests = await trophyContests.readHistoryContests(LEAGUE, []);

    expect(contests.map(({ id, trophy, rankedEntryCount, finishes }) => ({ id, trophy, rankedEntryCount, finishes }))).toEqual([
      { id: 'week-1', trophy: null, rankedEntryCount: 0, finishes: [] },
      { id: 'no-setup', trophy: null, rankedEntryCount: 0, finishes: [] },
    ]);
  });

  it('are refused when a contest\'s Season is not found, naming both', async () => {
    const { trophyContests } = trophyContestsOver([setup('orphan', { sportLeagueSeasonId: 'gone' })]);

    await expect(trophyContests.readHistoryContests(LEAGUE, [])).rejects.toThrow('Season gone of contest orphan was not found.');
  });
});

describe('a perpetual trophy\'s runs', () => {
  it('name every squad tied for 1st, and read finishes only of the contests that earn a trophy', async () => {
    const { trophyContests, findWinnersAndSquadFinishes } = trophyContestsOver(
      [setup('masters'), setup('week-1', { seasonSlotIds: ['slot-week-1'] }), setup('unplaced')],
      [finish('masters', 'eagles', 1, 2), finish('masters', 'birdies', 1, 2), finish('masters', 'bogeys', 3)],
    );

    const runs = await trophyContests.readTrophyRuns(LEAGUE, []);

    expect(runs.map((run) => [run.id, run.winnerSquadIds])).toEqual([['masters', ['eagles', 'birdies']], ['unplaced', []]]);
    expect(findWinnersAndSquadFinishes).toHaveBeenCalledWith(['masters', 'unplaced'], null);
  });

  it('of a contest over several slots name no single slot, nor an event when it covers two', async () => {
    const season = { ...SETUP, coverageMode: TemplateCoverageMode.SEASON };
    const { trophyContests } = trophyContestsOver([setup('season-long', { template: season, seasonSlotIds: ['slot-week-1', 'slot-masters'] })]);

    const [run] = await trophyContests.readTrophyRuns(LEAGUE, []);

    expect(run.trophy).toEqual({ key: { templateId: 'template-tiered', slotDefinitionIds: [] }, setupName: 'Tiered', soleSlotName: null, event: null });
  });

  it('show one squad its own finish, or none where it did not place, with how many entries were ranked', async () => {
    const { trophyContests } = trophyContestsOver(
      [setup('placed'), setup('missed'), setup('unplaced')],
      [finish('placed', 'eagles', 1), finish('placed', 'birdies', 4, 2), finish('missed', 'eagles', 1)],
    );

    const runs = await trophyContests.readSquadTrophyRuns(LEAGUE, 'birdies', []);

    expect(runs.map((run) => [run.contestId, run.rankedEntryCount, run.squadFinish])).toEqual([
      ['placed', 12, { place: 4, tiedCount: 2 }],
      ['missed', 12, null],
      ['unplaced', 0, null],
    ]);
  });
});

describe('the contests a year\'s close copies', () => {
  it('carry each covered definition once in play order, the only event\'s name, who entered and every finish', async () => {
    const { trophyContests } = trophyContestsOver([], [finish('pool', 'eagles', 1)], [
      { ...setup('pool', { seasonSlotIds: ['slot-week-2', 'slot-week-1', 'slot-week-1'] }), entryCount: 3, enteredSquadIds: ['eagles', 'birdies'] },
    ]);

    expect(await trophyContests.readCloseContests({ leagueId: LEAGUE, championshipYear: 2026 })).toEqual([{
      id: 'pool',
      name: 'Contest pool',
      contestType: ContestType.TIERED,
      typeDefinition: typeDefinitionOf(ContestType.TIERED),
      template: SETUP,
      slotDefinitions: [{ id: 'week-1', name: null, awardsTrophy: false }, { id: 'week-2', name: null, awardsTrophy: false }],
      event: WEEK_EVENT.name,
      sportLeagueId: 'pga',
      sportLeagueName: 'PGA Tour',
      season: { id: 'pga-2026', name: '2026' },
      previousSeasonId: 'pga-2025',
      endedAt: ENDED,
      settledAt: SETTLED,
      entryCount: 3,
      enteredSquadIds: ['eagles', 'birdies'],
      finishes: [{ squadId: 'eagles', place: 1, tiedCount: 1, rankedEntryCount: 12 }],
    }]);
  });
});
