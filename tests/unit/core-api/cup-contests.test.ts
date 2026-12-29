/**
 * A league's contests as its cups read them (#3998): the contests' rows joined to the slot
 * definitions they cover and to when their events start.
 */
import type { CupContestRow, CupCountingRule } from '@poolmaster/shared/db';
import { ContestStatus, ContestType, CupCoverage, CupName, type CupDefinition } from '@poolmaster/shared/domain';
import { CupContests } from '../../../packages/core-api/src/modules/cups/cup-contests';

const LEAGUE = 'league-1';
const SEASON = 'pga-2026';

function row(id: string, over: Partial<CupContestRow> = {}): CupContestRow {
  return {
    id,
    leagueId: LEAGUE,
    championshipYear: 2026,
    sportLeagueSeasonId: SEASON,
    name: `Contest ${id}`,
    status: ContestStatus.OPEN,
    contestType: ContestType.TIERED,
    countsInCups: true,
    seasonSlotIds: ['slot-masters'],
    completedAt: null,
    ...over,
  };
}

function definition(slotDefinitionIds: string[]): CupDefinition {
  return {
    id: `cup-${slotDefinitionIds.join('-')}`,
    sportLeagueId: 'pga',
    key: 'majors',
    coverage: CupCoverage.LISTED_SLOTS,
    nameKind: CupName.NAMED,
    properName: 'Majors',
    slotDefinitionIds,
    contestTypes: [ContestType.TIERED],
  };
}

interface World {
  rows?: CupContestRow[];
  rules?: CupCountingRule[];
  starts?: Array<[string, string]>;
}

function cupContestsOver({ rows = [], rules = [], starts = [] }: World) {
  const findOfSeasons = jest.fn(async (_leagueId: string, sportLeagueSeasonIds: readonly string[]) => rows.filter((contest) => sportLeagueSeasonIds.includes(contest.sportLeagueSeasonId)));
  const cupContests = new CupContests({
    contests: { findContest: async (id) => rows.find((contest) => contest.id === id) ?? null, findOfSeasons, findListedYears: async () => [] },
    seasons: { findSlotDefinitionIds: async () => new Map([['slot-masters', 'masters'], ['slot-us-open', 'us-open'], ['slot-week-1', 'week-1']]) },
    events: { findStartsOnSlots: async () => new Map(starts.map(([slotId, at]) => [slotId, new Date(at)])) },
    cups: { findCountingRules: async () => rules },
  });
  return { cupContests, findOfSeasons };
}

describe('one contest as a cup counts it', () => {
  it('carries its league and the slot definitions its covered slots play', async () => {
    const { cupContests } = cupContestsOver({ rows: [row('two-majors', { seasonSlotIds: ['slot-masters', 'slot-us-open'] })] });

    expect(await cupContests.findContest('two-majors')).toEqual({
      id: 'two-majors',
      leagueId: LEAGUE,
      sportLeagueSeasonId: SEASON,
      name: 'Contest two-majors',
      status: ContestStatus.OPEN,
      contestType: ContestType.TIERED,
      countsInCups: true,
      slotDefinitionIds: ['masters', 'us-open'],
      completedAt: null,
    });
  });

  it('is null when the contest is gone', async () => {
    expect(await cupContestsOver({}).cupContests.findContest('gone')).toBeNull();
  });

  it('is refused when a slot it covers has no definition, naming the slot and the contest', async () => {
    const { cupContests } = cupContestsOver({ rows: [row('broken', { seasonSlotIds: ['slot-missing'] })] });

    await expect(cupContests.findContest('broken')).rejects.toThrow('Season slot slot-missing of contest broken was not found.');
  });
});

describe('the contests an open cup lists', () => {
  it('run by when the first event of each starts, and by id where two start together', async () => {
    const { cupContests } = cupContestsOver({
      rows: [row('late', { seasonSlotIds: ['slot-us-open'] }), row('b-early'), row('a-early'), row('both', { seasonSlotIds: ['slot-us-open', 'slot-week-1'] })],
      starts: [['slot-masters', '2026-04-09T12:00:00.000Z'], ['slot-us-open', '2026-06-18T12:00:00.000Z'], ['slot-week-1', '2026-01-08T12:00:00.000Z']],
    });

    const listed = await cupContests.findListed(LEAGUE, [SEASON]);

    expect(listed.map((contest) => [contest.id, contest.firstEventStartsAt.toISOString()])).toEqual([
      ['both', '2026-01-08T12:00:00.000Z'],
      ['a-early', '2026-04-09T12:00:00.000Z'],
      ['b-early', '2026-04-09T12:00:00.000Z'],
      ['late', '2026-06-18T12:00:00.000Z'],
    ]);
  });

  it('leave out a contest with no event on any slot it covers', async () => {
    const { cupContests } = cupContestsOver({
      rows: [row('with-event'), row('without-event', { seasonSlotIds: ['slot-us-open'] })],
      starts: [['slot-masters', '2026-04-09T12:00:00.000Z']],
    });

    expect((await cupContests.findListed(LEAGUE, [SEASON])).map((contest) => contest.id)).toEqual(['with-event']);
  });
});

describe('the contests one of a league\'s cups counts', () => {
  it('are those any cup of their own Season counts, not those only another Season\'s cup would', async () => {
    const { cupContests } = cupContestsOver({
      rows: [
        row('masters'),
        row('us-open', { seasonSlotIds: ['slot-us-open'] }),
        row('week-1', { seasonSlotIds: ['slot-week-1'] }),
        row('other-season', { sportLeagueSeasonId: 'pga-2027' }),
      ],
      rules: [
        { sportLeagueSeasonId: SEASON, definition: definition(['masters']) },
        { sportLeagueSeasonId: SEASON, definition: definition(['us-open']) },
        { sportLeagueSeasonId: 'pga-2027', definition: definition(['week-1']) },
      ],
    });

    expect(await cupContests.findIdsCountedInCups(LEAGUE, [2026, 2027])).toEqual(new Set(['masters', 'us-open']));
  });

  it('are none, with no contest read, in a league with no cup', async () => {
    const { cupContests, findOfSeasons } = cupContestsOver({ rows: [row('masters')] });

    expect(await cupContests.findIdsCountedInCups(LEAGUE, [2026])).toEqual(new Set());
    expect(findOfSeasons).not.toHaveBeenCalled();
  });
});
