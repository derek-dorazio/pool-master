import type { ClutchCardLeagueRow } from '@poolmaster/shared/db';
import { ProviderSyncKind } from '@poolmaster/shared/domain';
import { ClutchCardOfferingReader, type ClutchCardOfferingReaderDeps } from '../../../packages/core-api/src/modules/sport-catalog/clutch-card-offering-reader';

// The join of the three owners a Clutch Card offer rests on (#3994): the leagues' profiles and the
// provider leagues they read, what those can give, and the contests a change would strand. The
// queries and the row locks behind them are proved against Postgres.

const league = (id: string, over: Partial<ClutchCardLeagueRow> = {}): ClutchCardLeagueRow => ({
  id, name: id.toUpperCase(), platformScoringProfileId: `scoring-${id}`, platformRatingProfileId: 'rating', playerPlatformTierProfileId: 'tiers',
  syncs: [{ syncKind: ProviderSyncKind.ROSTER, providerLeagueId: 'full' }, { syncKind: ProviderSyncKind.BOX_SCORES, providerLeagueId: 'full' }], ...over,
});
const statsFrom = (providerLeagueId: string): Partial<ClutchCardLeagueRow> => ({ syncs: [{ syncKind: ProviderSyncKind.ROSTER, providerLeagueId: 'full' }, { syncKind: ProviderSyncKind.BOX_SCORES, providerLeagueId }] });

function reader(leagues: readonly ClutchCardLeagueRow[], unfinished: ReadonlyMap<string, number> = new Map()) {
  /** The holds and the reads that follow them, in the order they ran. */
  const calls: string[] = [];
  const deps: ClutchCardOfferingReaderDeps = {
    leagues: {
      findLeagues: async (ids) => {
        calls.push('read leagues');
        return leagues.filter((each) => ids.includes(each.id));
      },
      findIdsReadingStatsFrom: async (providerId) => (providerId === 'provider' ? leagues.map((each) => each.id) : []),
      holdForContestCreate: async (id) => { calls.push(`hold ${id} for a contest`); },
      holdForProfileEdit: async (ids) => { calls.push(`hold ${ids.join(', ')} for an edit`); },
    },
    providers: {
      findPlayerDataOfLeagues: async (ids) => new Map(['full', 'no-stats'].filter((id) => ids.includes(id)).map((id) => [id, { listsPlayers: true, hasPlayerStats: id === 'full' }])),
      holdProviderOfLeague: async (id) => { calls.push(`hold the provider of ${id}`); },
      holdForStatsEdit: async (id) => { calls.push(`hold ${id}`); },
    },
    contests: {
      findUnfinished: async (ids) => {
        calls.push(`read contests of ${ids.join(', ')}`);
        return { contests: [{ id: 'contest-1', name: 'Card', sportLeagueSeasonId: 'nba-2026' }], total: 7 };
      },
      countUnfinishedBySeason: async () => unfinished,
    },
    seasons: {
      findSportLeagueIds: async (ids) => new Map(ids.map((id) => [id, id.slice(0, id.indexOf('-'))])),
      findIdentities: async (ids) => new Map(ids.map((id) => {
        const sportLeagueId = id.slice(0, id.indexOf('-'));
        return [id, { id, name: id, championshipYear: 2026, sportLeagueId, sportLeagueName: sportLeagueId.toUpperCase() }];
      })),
    },
  };
  return { reads: new ClutchCardOfferingReader(deps), calls };
}

describe('ClutchCardOfferingReader', () => {
  it('offers the card on a league whose provider lists players and sends their stats, and on none that lacks the stats, the provider league or a scoring profile', async () => {
    const { reads } = reader([league('nba'), league('mls', statsFrom('no-stats')), league('pga', statsFrom('gone')), league('nhl', { platformScoringProfileId: null })]);

    await expect(reads.findOfferingLeagueIds(['nba', 'mls', 'pga', 'nhl'])).resolves.toEqual(new Set(['nba']));
  });

  it('holds the league before it reads it for a new contest, and answers its scoring profile only when it offers the card', async () => {
    const { reads, calls } = reader([league('nba'), league('mls', statsFrom('no-stats'))]);

    await expect(reads.holdOfferedScoringProfileId('nba')).resolves.toBe('scoring-nba');
    await expect(reads.holdOfferedScoringProfileId('mls')).resolves.toBeNull();
    await expect(reads.holdOfferedScoringProfileId('gone')).resolves.toBeNull();
    expect(calls.slice(0, 2)).toEqual(['hold nba for a contest', 'read leagues']);
  });

  it('holds the league before it reads the contests a profile edit would strand, and names the sport league each is on', async () => {
    const { reads, calls } = reader([league('nba')]);

    await expect(reads.holdUnfinishedPlayerPickContests('nba')).resolves.toEqual({ contests: [{ id: 'contest-1', name: 'Card', sportLeagueId: 'nba', sportLeagueName: 'NBA' }], total: 7 });
    expect(calls).toEqual(['hold nba for an edit', 'read contests of nba']);
  });

  it('holds the provider, then every league reading its stats, before it reads them, and adds up each league\'s unfinished contests over its Seasons', async () => {
    const { reads, calls } = reader([league('nba'), league('mls', statsFrom('no-stats'))], new Map([['nba-2025', 1], ['nba-2026', 2]]));

    const found = await reads.holdLeaguesReadingStatsFrom('provider');

    expect(found.map(({ id, unfinishedCount }) => [id, unfinishedCount])).toEqual([['nba', 3], ['mls', 0]]);
    expect(calls).toEqual(['hold provider', 'hold nba, mls for an edit', 'read leagues']);
  });

  it('holds no league and answers none when no league reads the provider\'s stats', async () => {
    const { reads, calls } = reader([league('nba')]);

    await expect(reads.holdLeaguesReadingStatsFrom('other')).resolves.toEqual([]);
    expect(calls).toEqual(['hold other']);
  });

  it('holds the provider behind the provider league a sync change moves to', async () => {
    const { reads, calls } = reader([]);

    await reads.holdStatsProviderOf('full');

    expect(calls).toEqual(['hold the provider of full']);
  });
});
