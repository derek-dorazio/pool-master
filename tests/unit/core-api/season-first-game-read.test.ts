/**
 * The first-game read (#2142, slice 26.4) over a fake schedule: which weeks it asks for, when it
 * writes a competition's first game, when it waits, and the FIRST_GAME_NOT_FOUND finding at its cap.
 * The repository reads behind it are proved against Postgres in first-game-read.integration.ts.
 */
import { expect } from '@jest/globals';
import type { FirstGameCompetition } from '@poolmaster/shared/db';
import { ProviderSyncFindingKind, ProviderSyncFindingSeverity, type ProviderDateSpan, type ProviderSyncFindingRaise, StartPrecision, FIRST_GAME_READ_WEEKS } from '@poolmaster/shared/domain';
import type { ProviderRegularSeasonGame } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import type { UnreadGame } from '../../../packages/core-api/src/modules/ingestion/core/short-game-list';
import { SeasonFirstGameRead } from '../../../packages/core-api/src/modules/events/season-first-game-read';
import { unreadGameOf } from '../../support/feed-rows';
import { FROZEN_CHAMPIONSHIP_YEARS, OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';

/** The read, then the write it answers, as the events sync runs them in its first-games part (#3005). */
const readThenWrite = async (read: Pick<SeasonFirstGameRead, 'read' | 'write'>, sportLeagueId: string, mappingId: string) => read.write(sportLeagueId, await read.read(sportLeagueId, mappingId));

const DAY = 24 * 60 * 60 * 1000;
const SEASON_START = new Date('2026-10-01T00:00:00Z');
const COMPETITION: FirstGameCompetition = {
  sportLeagueSeasonCompetitionId: 'regular-2027',
  sportLeagueSeasonId: 'season-2027',
  providerSeasonId: '2026',
  seasonStartsAt: SEASON_START,
  weekOneSeasonSlotId: 'week-1',
};

/** A regular-season game starting at `startsAt`, between two teams the read does not look at. */
const game = (startsAt: Date, completed: boolean): ProviderRegularSeasonGame => ({ providerGameId: String(startsAt.getTime()), startsAt, startsAtPrecision: StartPrecision.DATE_TIME, completed, teams: ['home', 'away'] });

/** A first-game read over a schedule listing `games`, and `unread` ones the provider sent that could not be read, as of `now`. */
function firstGameRead(games: ProviderRegularSeasonGame[], now: Date, years = OPEN_CHAMPIONSHIP_YEARS, unread: ReadonlyArray<Pick<UnreadGame, 'failedRow'> & { startsAt: Date }> = []) {
  const asked: ProviderDateSpan[] = [];
  const recorded: Array<{ id: string; firstGameAt: Date }> = [];
  const raised: ProviderSyncFindingRaise[] = [];
  const resolved: Array<{ kind: ProviderSyncFindingKind; seasonSlotId: string }> = [];
  const read = new SeasonFirstGameRead({
    years,
    seasons: {
      findCompetitionsAwaitingFirstGame: async () => [COMPETITION],
      recordFirstGame: async (id, firstGameAt) => { recorded.push({ id, firstGameAt }); return true; },
    },
    schedule: {
      listRegularSeasonGames: async (_league, _season, span) => {
        asked.push(span);
        const inSpan = ({ startsAt }: { startsAt: Date }) => startsAt >= span.startsAt && startsAt < span.endsAt;
        return { rows: games.filter(inSpan), failedRows: unread.filter(inSpan).map(({ failedRow }) => failedRow) };
      },
    },
    findings: {
      raise: async (raises) => { raised.push(...raises); },
      resolveOfSeasonSlot: async (input) => { resolved.push(input); return 1; },
    },
    now: () => now,
  });
  return { read, asked, recorded, raised, resolved };
}

const at = (days: number) => new Date(SEASON_START.getTime() + days * DAY);

describe('SeasonFirstGameRead read, then write', () => {
  it('writes the earliest game of the first week holding any, once it is completed, asking week by week from the Season\'s start and no further', async () => {
    const store = firstGameRead([
      game(at(22), true),
      game(at(20), true),
      game(at(40), true),
    ], at(60));

    await expect(readThenWrite(store.read, 'league-1', 'mapping-1')).resolves.toEqual(['RECORDED']);

    // Weeks 1 to 3 asked; the third (days 14 to 21) holds day 20, its earliest.
    expect(store.asked).toEqual([0, 1, 2].map((week) => ({ startsAt: at(week * 7), endsAt: at(week * 7 + 7) })));
    expect(store.recorded).toEqual([{ id: 'regular-2027', firstGameAt: at(20) }]);
    expect(store.resolved).toEqual([{ kind: ProviderSyncFindingKind.FIRST_GAME_NOT_FOUND, seasonSlotId: 'week-1' }]);
    expect(store.raised).toEqual([]);
  });

  it('records no first game and raises nothing for a Season whose championship year has begun to close, answering YEAR_CLOSED (#4017)', async () => {
    const found = firstGameRead([game(at(1), true)], at(60), FROZEN_CHAMPIONSHIP_YEARS);
    const missing = firstGameRead([], at(60), FROZEN_CHAMPIONSHIP_YEARS);

    await expect(readThenWrite(found.read, 'league-1', 'mapping-1')).resolves.toEqual(['YEAR_CLOSED']);
    await expect(readThenWrite(missing.read, 'league-1', 'mapping-1')).resolves.toEqual(['YEAR_CLOSED']);

    expect([found.recorded, found.resolved, missing.raised]).toEqual([[], [], []]);
  });

  it('waits, writing nothing, while the first week\'s earliest game is not completed', async () => {
    const store = firstGameRead([game(at(20), false), game(at(18), false), game(at(19), true)], at(19));

    await expect(readThenWrite(store.read, 'league-1', 'mapping-1')).resolves.toEqual(['WAITING']);
    expect(store.recorded).toEqual([]);
    expect(store.raised).toEqual([]);
  });

  it('waits, writing and raising nothing, while a game of the first week holding any could not be read, and answers that game\'s failed row: it may be the first (#4602)', async () => {
    const { failedRow } = unreadGameOf('900');
    const store = firstGameRead([game(at(10), true)], at(60), undefined, [{ startsAt: at(9), failedRow }]);

    const reads = await store.read.read('league-1', 'mapping-1');

    expect(reads).toEqual([expect.objectContaining({ found: 'WAITING', failedRows: [failedRow] })]);
    await expect(store.read.write('league-1', reads)).resolves.toEqual(['WAITING']);
    // The week before it holds no game, and the one after it is not asked for.
    expect(store.asked).toHaveLength(2);
    expect([store.recorded, store.raised]).toEqual([[], []]);
  });

  it('waits without a finding while a week of the read has not begun, asking only for the weeks that have', async () => {
    const store = firstGameRead([], at(10));

    await expect(readThenWrite(store.read, 'league-1', 'mapping-1')).resolves.toEqual(['WAITING']);
    expect(store.asked).toHaveLength(2);
    expect(store.raised).toEqual([]);
  });

  it('stops at the cap with no game in any week, raising one WARNING on the competition\'s Week 1 slot and writing nothing', async () => {
    const store = firstGameRead([game(at(FIRST_GAME_READ_WEEKS * 7 + 1), true)], at(200));

    await expect(readThenWrite(store.read, 'league-1', 'mapping-1')).resolves.toEqual(['NOT_FOUND']);

    expect(store.asked).toHaveLength(FIRST_GAME_READ_WEEKS);
    expect(store.recorded).toEqual([]);
    expect(store.raised).toEqual([{
      kind: ProviderSyncFindingKind.FIRST_GAME_NOT_FOUND,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: 'league-1',
      sportEventId: null,
      providerId: null,
      providerValue: null,
      providerValueName: null,
      seasonSlotId: 'week-1',
    }]);
  });
});
