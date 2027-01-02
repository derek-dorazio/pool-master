/**
 * What a crowned cup and a year's views show from saved rows when a row names a squad or a time the
 * league no longer has (#3971, #4016).
 */
import type { CrownedCup } from '@poolmaster/shared/db';
import { ChampionshipTile, ContestType, CupContestCount, CupName, CupTrophy, type Squad, SquadStatus, TeamIconKey } from '@poolmaster/shared/domain';
import { tileViews } from '../../../packages/core-api/src/modules/championship/championship-views';
import { CrownedCupHistory } from '../../../packages/core-api/src/modules/cups/crowned-cup-history';
import { namedSquads } from '../../../packages/core-api/src/modules/history/history-views';
import { InMemoryCrownedCups } from '../../support/in-memory-crowned-cups';

const LEAGUE = 'league-1';
const NOW = new Date('2026-01-10T12:00:00.000Z');
const squad = (id: string, name: string): Squad => ({ id, leagueId: LEAGUE, name, iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD, status: SquadStatus.ACTIVE, createdBy: 'user-1', createdAt: NOW, updatedAt: NOW });
const [ann, bo] = [squad('ann', 'Ann'), squad('bo', 'Bo')];

const cup: CrownedCup = { id: 'cup-1', sportLeagueId: 'pga', championshipYear: 2025, sportLeagueName: 'PGA Tour', nameKind: CupName.SEASON, properName: null };
const place = (squadId: string, position: number, points: number) => ({ squadId, position, displayPosition: String(position), points, wins: 0, podiums: 1, contestsCounted: 1, trophy: position === 1 ? CupTrophy.CHAMPION : null });
const contest = (id: string, endedAt: Date | null, finishes: ReadonlyArray<readonly [squadId: string, place: number, points: number]>) => ({
  id, contestId: null, contestName: id, contestType: ContestType.TIERED, firstEventStartsAt: new Date('2025-04-10T12:00:00.000Z'), endedAt, rankedEntryCount: finishes.length,
  finishes: finishes.map(([squadId, position, points]) => ({ squadId, place: position, tiedCount: 1, points })),
});

function historyOf(record: Pick<InMemoryCrownedCups['records'][number], 'standings' | 'contests'>): CrownedCupHistory {
  const crownedCups = new InMemoryCrownedCups();
  crownedCups.records.push({ leagueId: LEAGUE, cup, crownedAt: NOW, pointsProfileId: 'standard', ...record });
  return new CrownedCupHistory({ crownedCups, now: () => NOW });
}

describe('a crowned cup read from what its crowning saved', () => {
  it('runs each squad\'s points through the contests in the order they ended, one with no end first and two that ended together by row, adding nothing where it did not place', async () => {
    const ended = new Date('2025-06-15T23:00:00.000Z');
    const history = historyOf({
      standings: [place('ann', 1, 600), place('bo', 2, 200)],
      contests: [contest('c', ended, [['ann', 1, 300]]), contest('b', ended, [['bo', 1, 200]]), contest('a', null, [['ann', 1, 300]]), contest('d', ended, [])],
    });

    const [view] = await history.readCupsOfYear(LEAGUE, 2025, [ann, bo]);

    expect(view.standings.map((row) => [row.squad.name, row.pointsAfter])).toEqual([['Ann', [300, 300, 600]], ['Bo', [0, 200, 200]]]);
    expect(view.contests.find((row) => row.id === 'd')).toMatchObject({ count: CupContestCount.NO_RESULT, winners: [] });
  });

  it('leaves out of its places and winners a squad the league no longer has', async () => {
    const history = historyOf({ standings: [place('gone', 1, 300), place('bo', 2, 200)], contests: [contest('a', NOW, [['gone', 1, 300], ['bo', 2, 200]])] });

    const [view] = await history.readCupsOfYear(LEAGUE, 2025, [ann, bo]);

    expect(view.standings.map((row) => [row.squad.name, row.position])).toEqual([['Bo', 2]]);
    expect(view.contests[0]?.winners).toEqual([]);
  });

  it('gives a squad with no place in the cup a row without a standing, and no points in a contest it did not place in', async () => {
    const history = historyOf({ standings: [place('bo', 1, 200)], contests: [contest('a', NOW, [['bo', 1, 200]])] });

    expect((await history.readSquadCupsOfYear(LEAGUE, ann, 2025))[0]).toMatchObject({ contestsCounted: 1, squadCount: 1, standing: null });
    expect((await history.readSquadPoints(LEAGUE, cup.id, ann))?.contests).toEqual([expect.objectContaining({ id: 'a', finish: null, points: 0 })]);
  });

  it('answers no points for a cup the league has not crowned', async () => {
    await expect(historyOf({ standings: [], contests: [] }).readSquadPoints(LEAGUE, 'another-cup', ann)).resolves.toBeNull();
  });
});

describe('the squads a saved year names', () => {
  it('are in name order, without one the league no longer has', () => {
    const byId = new Map([[bo.id, bo], [ann.id, ann]]);

    expect(namedSquads(['bo', 'gone', 'ann'], byId).map((row) => row.name)).toEqual(['Ann', 'Bo']);
    const tally = (squadId: string) => ({ squadId, points: 0, finishes: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0], podiums: 1, medals: { firsts: 1, seconds: 0, thirds: 0, topTens: 1 }, played: 1 });
    expect(tileViews([tally('gone'), tally('bo')], byId).find((tile) => tile.tile === ChampionshipTile.MOST_FIRSTS)?.squads.map((row) => row.name)).toEqual(['Bo']);
  });
});
