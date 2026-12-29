import { expect } from '@jest/globals';
import { ProviderCode, ProviderSeasonType, SeasonScheduleState, StartPrecision, seasonPlace, type ProviderDateSpan, type ProviderWeekPoll } from '@poolmaster/shared/domain';
import {
  ProviderSeasonScheduleError,
  ProviderSeasonScheduleReader,
} from '../../../packages/core-api/src/modules/events/provider-season-schedule-reader';
import { ProviderLeagueRefusedError, ProviderLeagueUnknownError, type SportDataProvider } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { fakeSportDataProvider, registryWith } from '../../support/fake-sport-data-provider';
import type { ProviderDefinitionMappingRepository, SportLeagueFeedSource, SportLeagueSeasonRepository } from '@poolmaster/shared/db';
import { balldontlieLeague } from '../../support/balldontlie-provider-rows';
import { feedMappingOf, syncedBy } from '../../support/selected-mapping';
import type { SportLeagueSyncReads } from '../../../packages/core-api/src/modules/sport-catalog/sport-league-sync-reader';

function buildProviderEvent(overrides: Record<string, unknown> = {}) {
  return {
    externalId: 'ext-1',
    providerId: 'mock-golf',
    sport: 'GOLF',
    name: 'The Masters',
    startDate: new Date('2027-04-08T00:00:00.000Z'),
    end: { at: new Date('2027-04-11T00:00:00.000Z'), precision: StartPrecision.DATE_TIME },
    status: 'SCHEDULED',
    ...overrides,
  };
}

function buildProvider(overrides: Partial<SportDataProvider> = {}): SportDataProvider {
  return fakeSportDataProvider({
    providerCode: ProviderCode.BALLDONTLIE,
    getUpcomingEvents: jest.fn().mockResolvedValue([buildProviderEvent()]),
    ...overrides,
  });
}

/** BALLDONTLIE's code: a league's selected mapping names its provider by its row (#1997). */
const SYNCED_PROVIDER = ProviderCode.BALLDONTLIE;

/** A sport league as the reader reads it, with its selected provider mapping; null code: not synced. */
function leagueRow(providerLeagueCode: string | null, extra: Record<string, unknown> = {}) {
  return {
    name: 'PGA TOUR', sport: 'GOLF', participantType: 'INDIVIDUAL', ...extra,
    syncProviders: syncedBy(providerLeagueCode === null ? null : feedMappingOf(balldontlieLeague(providerLeagueCode), 'mapping-1')),
  } as SportLeagueFeedSource;
}

/** The reader's ports over one set of reads, which a test looks at together. */
type SlateReads = Pick<ProviderDefinitionMappingRepository, 'findSeasonTypes'> & Pick<SportLeagueSeasonRepository, 'findDateWindowSpan'>;
function portsOf<Reads extends Pick<SportLeagueSyncReads, 'findFeedSource'> & SlateReads>(reads: Reads) {
  return { ...reads, syncs: reads, definitionMappings: reads, seasons: reads };
}

/**
 * The reads the reader makes: the league as a sync reads its provider, and what its Season's slate
 * is asked for by (no season types and no window unless given).
 */
function prismaOf(league: SportLeagueFeedSource | null, slate: { seasonTypes?: ProviderSeasonType[]; dateWindow?: ProviderDateSpan } = {}) {
  return portsOf({
    findFeedSource: jest.fn(async (_id: string) => league),
    findSeasonTypes: jest.fn(async (_mappingId: string) => slate.seasonTypes ?? []),
    findDateWindowSpan: jest.fn(async (_mappingId: string, _providerSeasonId: string) => slate.dateWindow ?? null),
  });
}

describe('ProviderSeasonScheduleReader.listSeasonEvents', () => {
  const pgaLeague = leagueRow('pga');
  const syncedProvider = (overrides: Partial<SportDataProvider> = {}) => buildProvider({ providerCode: SYNCED_PROVIDER, ...overrides });

  it('returns only events of the league\'s provider league, by their code, so the PGA TOUR does not pick up the LPGA', async () => {
    const provider = syncedProvider({
      getUpcomingEvents: jest.fn().mockResolvedValue([
        buildProviderEvent({ externalId: 'pga-1', name: 'Alpha Open', venue: 'A Links', providerLeagueCode: 'pga' }),
        buildProviderEvent({ externalId: 'lpga-1', name: 'LPGA Alpha', providerLeagueCode: 'lpga' }),
        buildProviderEvent({ externalId: 'none-1', name: 'PGA TOUR Exhibition' }),
      ]),
    });
    const prisma = prismaOf(pgaLeague);
    const service = new ProviderSeasonScheduleReader(prisma, registryWith(provider));

    const events = await service.listSeasonEvents('pga', '2027');

    expect(events).toEqual([{
      externalId: 'pga-1',
      name: 'Alpha Open',
      venue: 'A Links',
      location: null,
      startDate: new Date('2027-04-08T00:00:00.000Z'),
      end: { at: new Date('2027-04-11T00:00:00.000Z'), precision: StartPrecision.DATE_TIME },
    }]);
  });

  it('passes on the round count the feed lists for a tournament, and none for one whose feed lists none, so the import never guesses one (#2355)', async () => {
    const provider = syncedProvider({
      getUpcomingEvents: jest.fn().mockResolvedValue([
        buildProviderEvent({ externalId: 'pga-1', providerLeagueCode: 'pga', rounds: 3 }),
        buildProviderEvent({ externalId: 'pga-2', providerLeagueCode: 'pga' }),
      ]),
    });
    const prisma = prismaOf(pgaLeague);

    const events = await new ProviderSeasonScheduleReader(prisma, registryWith(provider)).listSeasonEvents('pga', '2027');

    expect(events.map((event) => [event.externalId, event.rounds])).toEqual([['pga-1', 3], ['pga-2', undefined]]);
    expect(events[1]).not.toHaveProperty('rounds');
  });

  it('asks the provider for the league\'s sport by the provider\'s own Season id, with no date range, naming its provider league so it reads only that league', async () => {
    const provider = syncedProvider();
    const prisma = prismaOf(pgaLeague);
    const service = new ProviderSeasonScheduleReader(prisma, registryWith(provider));

    await service.listSeasonEvents('pga', '2027');

    expect(provider.getUpcomingEvents).toHaveBeenCalledWith('GOLF', undefined, { providerLeague: balldontlieLeague('pga'), providerSeasonId: '2027', seasonTypes: [], dateWindow: null });
  });

  it('asks the provider only for the season types the league mapping\'s slate scope names, read for the selected mapping and the provider\'s Season id, so a mapping change changes what is read', async () => {
    const provider = syncedProvider();
    const prisma = prismaOf(pgaLeague, { seasonTypes: ['REGULAR_SEASON', 'POSTSEASON'] });

    await new ProviderSeasonScheduleReader(prisma, registryWith(provider)).listSeasonEvents('pga', '2027');

    expect(prisma.findSeasonTypes).toHaveBeenCalledWith('mapping-1');
    expect(prisma.findDateWindowSpan).toHaveBeenCalledWith('mapping-1', '2027');
    expect(provider.getUpcomingEvents).toHaveBeenCalledWith('GOLF', undefined, { providerLeague: balldontlieLeague('pga'), providerSeasonId: '2027', seasonTypes: ['REGULAR_SEASON', 'POSTSEASON'], dateWindow: null });
  });

  it('asks the provider for the games no place names only in the span of the Season\'s date windows the mapping places by, from the earliest start to the latest end (#2155)', async () => {
    const span = { startsAt: new Date('2027-03-09T10:00:00Z'), endsAt: new Date('2027-03-15T10:00:00Z') };
    const prisma = prismaOf(pgaLeague, { dateWindow: span });
    const provider = syncedProvider({ getUpcomingEvents: jest.fn(async () => []) });

    await new ProviderSeasonScheduleReader(prisma, registryWith(provider)).listSeasonEvents('league-1', '2027');

    expect(provider.getUpcomingEvents).toHaveBeenCalledWith('GOLF', undefined, { providerLeague: balldontlieLeague('pga'), providerSeasonId: '2027', seasonTypes: [], dateWindow: span });
  });

  it('refuses with 422 PROVIDER_LEAGUE_REFUSED, naming the league, when the provider\'s plan refuses the tour\'s league', async () => {
    const provider = syncedProvider({ getUpcomingEvents: jest.fn().mockRejectedValue(new ProviderLeagueRefusedError('BALLDONTLIE', 'NFL', 401)) });
    const prisma = prismaOf(pgaLeague);
    const service = new ProviderSeasonScheduleReader(prisma, registryWith(provider));

    await expect(service.listSeasonEvents('pga', '2027')).rejects.toMatchObject({
      code: 'PROVIDER_LEAGUE_REFUSED',
      statusCode: 422,
      message: expect.stringContaining('BALLDONTLIE refused NFL') as unknown,
    });
  });

  it('refuses with 422 PROVIDER_LEAGUE_UNKNOWN, naming the code, when the provider reads no league with the code the mapping names', async () => {
    const provider = syncedProvider({ getUpcomingEvents: jest.fn().mockRejectedValue(new ProviderLeagueUnknownError('BALLDONTLIE', 'pga')) });
    const prisma = prismaOf(pgaLeague);
    const service = new ProviderSeasonScheduleReader(prisma, registryWith(provider));

    await expect(service.listSeasonEvents('pga', '2027')).rejects.toMatchObject({
      code: 'PROVIDER_LEAGUE_UNKNOWN',
      statusCode: 422,
      message: expect.stringContaining('"pga"') as unknown,
    });
  });

  it('passes on any other provider failure unchanged', async () => {
    const outage = new Error('BALLDONTLIE request /nfl/v1/games failed: 503');
    const provider = syncedProvider({ getUpcomingEvents: jest.fn().mockRejectedValue(outage) });
    const prisma = prismaOf(pgaLeague);
    const service = new ProviderSeasonScheduleReader(prisma, registryWith(provider));

    await expect(service.listSeasonEvents('pga', '2027')).rejects.toBe(outage);
  });

  it('refuses a league with no selected mapping with 422 SPORT_LEAGUE_NOT_SYNCED, with no fallback to a provider of its sport', async () => {
    const provider = syncedProvider();
    const prisma = prismaOf(leagueRow(null));

    await expect(new ProviderSeasonScheduleReader(prisma, registryWith(provider)).listSeasonEvents('pga', '2027'))
      .rejects.toMatchObject({ code: 'SPORT_LEAGUE_NOT_SYNCED', statusCode: 422 });
    expect(provider.getUpcomingEvents).not.toHaveBeenCalled();
  });

  it('reads the provider the league\'s selected mapping names, never another running provider of its sport', async () => {
    const selected = syncedProvider();
    const other = buildProvider({ providerCode: 'OTHER_FEED' as ProviderCode });
    const prisma = prismaOf(pgaLeague);

    await new ProviderSeasonScheduleReader(prisma, registryWith(other, selected)).listSeasonEvents('pga', '2027');

    expect(selected.getUpcomingEvents).toHaveBeenCalled();
    expect(other.getUpcomingEvents).not.toHaveBeenCalled();
  });

  it('404s SPORT_LEAGUE_NOT_FOUND for an unknown league and PROVIDER_NOT_FOUND when the league\'s provider is not running here', async () => {
    const missing = prismaOf(null);
    const prisma = prismaOf(pgaLeague);
    const other = buildProvider({ providerCode: 'OTHER_FEED' as ProviderCode });

    await expect(new ProviderSeasonScheduleReader(missing, registryWith(syncedProvider())).listSeasonEvents('nope', '2027'))
      .rejects.toMatchObject({ code: 'SPORT_LEAGUE_NOT_FOUND', statusCode: 404 });
    await expect(new ProviderSeasonScheduleReader(prisma, registryWith(other)).listSeasonEvents('pga', '2027'))
      .rejects.toMatchObject({ code: 'PROVIDER_NOT_FOUND', statusCode: 404 });
    expect(other.getUpcomingEvents).not.toHaveBeenCalled();
  });
  it('reads an event the provider gives no venue or end date as having none', async () => {
    const provider = syncedProvider({
      getUpcomingEvents: jest.fn().mockResolvedValue([buildProviderEvent({ externalId: 'pga-2', providerLeagueCode: 'pga', end: undefined })]),
    });
    const prisma = prismaOf(pgaLeague);

    const [event] = await new ProviderSeasonScheduleReader(prisma, registryWith(provider)).listSeasonEvents('pga', '2027');

    expect(event).toMatchObject({ externalId: 'pga-2', venue: null, end: null });
  });

  it('passes on a registry failure other than an unresolved provider unchanged', async () => {
    const broken = new Error('registry unavailable');
    const registry = registryWith(syncedProvider());
    jest.spyOn(registry, 'forLeague').mockImplementation(() => { throw broken; });
    const prisma = prismaOf(pgaLeague);

    await expect(new ProviderSeasonScheduleReader(prisma, registry).listSeasonEvents('pga', '2027')).rejects.toBe(broken);
  });
});

describe('ProviderSeasonScheduleError', () => {
  it('pool-master-753 carries message/code/statusCode', () => {
    const error = new ProviderSeasonScheduleError('boom', 'PROVIDER_NOT_FOUND', 422);
    expect(error.message).toBe('boom');
    expect(error.code).toBe('PROVIDER_NOT_FOUND');
    expect(error.statusCode).toBe(422);
    expect(error.name).toBe('ProviderSeasonScheduleError');
  });
});

describe('ProviderSeasonScheduleReader.listSeasonRoster', () => {
  const nflLeague = leagueRow('nfl', { name: 'NFL', sport: 'FOOTBALL' });
  const prisma = () => (prismaOf(nflLeague));
  const PLAYER = { externalId: '33', name: 'Patrick Mahomes', teamExternalId: '17', teamName: 'Kansas City Chiefs', positionCode: 'QB' };

  it('asks the league\'s provider for the roster of its provider league by the provider\'s own Season id', async () => {
    const getRoster = jest.fn().mockResolvedValue([PLAYER]);
    const provider = buildProvider({ providerCode: SYNCED_PROVIDER, getRoster });

    const roster = await new ProviderSeasonScheduleReader(prisma(), registryWith(provider)).listSeasonRoster('nfl', '2026');

    expect(roster).toEqual([PLAYER]);
    expect(getRoster).toHaveBeenCalledWith('FOOTBALL', { providerLeague: balldontlieLeague('nfl'), providerSeasonId: '2026' });
  });

  it('reads no roster from a provider that has no roster read', async () => {
    const provider = buildProvider({ providerCode: SYNCED_PROVIDER, getRoster: undefined });

    await expect(new ProviderSeasonScheduleReader(prisma(), registryWith(provider)).listSeasonRoster('nfl', '2026')).resolves.toEqual([]);
  });

  it('refuses with 422 PROVIDER_LEAGUE_REFUSED when the provider\'s plan refuses the league, and 404 SPORT_LEAGUE_NOT_FOUND for an unknown league', async () => {
    const refused = buildProvider({ providerCode: SYNCED_PROVIDER, getRoster: jest.fn().mockRejectedValue(new ProviderLeagueRefusedError('BALLDONTLIE', 'NFL', 401)) });
    const missing = prismaOf(null);

    await expect(new ProviderSeasonScheduleReader(prisma(), registryWith(refused)).listSeasonRoster('nfl', '2026'))
      .rejects.toMatchObject({ code: 'PROVIDER_LEAGUE_REFUSED', statusCode: 422 });
    await expect(new ProviderSeasonScheduleReader(missing, registryWith(refused)).listSeasonRoster('nope', '2026'))
      .rejects.toMatchObject({ code: 'SPORT_LEAGUE_NOT_FOUND', statusCode: 404 });
  });
});

describe('ProviderSeasonScheduleReader.listTimedStarts (#2781)', () => {
  const pga = () => prismaOf(leagueRow('pga'));
  const TEE_TIME = { code: '40', startsAt: new Date('2027-04-08T11:40:00Z') };

  it('asks the league\'s events provider for the timed starts of the codes, for its provider league and the provider\'s Season id', async () => {
    const getTimedStarts = jest.fn().mockResolvedValue([TEE_TIME]);
    const provider = buildProvider({ providerCode: SYNCED_PROVIDER, getTimedStarts });

    await expect(new ProviderSeasonScheduleReader(pga(), registryWith(provider)).listTimedStarts('pga', SYNCED_PROVIDER, '2027', ['40'])).resolves.toEqual([TEE_TIME]);
    expect(getTimedStarts).toHaveBeenCalledWith('GOLF', ['40'], { providerLeague: balldontlieLeague('pga'), providerSeasonId: '2027' });
  });

  it('reads nothing, not even the league, for no codes or for a provider that times nothing', async () => {
    const reads = pga();
    const timing = buildProvider({ providerCode: SYNCED_PROVIDER, getTimedStarts: jest.fn().mockResolvedValue([TEE_TIME]) });
    const untimed = buildProvider({ providerCode: SYNCED_PROVIDER, getTimedStarts: undefined });

    await expect(new ProviderSeasonScheduleReader(reads, registryWith(timing)).listTimedStarts('pga', SYNCED_PROVIDER, '2027', [])).resolves.toEqual([]);
    await expect(new ProviderSeasonScheduleReader(reads, registryWith(untimed)).listTimedStarts('pga', SYNCED_PROVIDER, '2027', ['40'])).resolves.toEqual([]);
    expect(reads.findFeedSource).not.toHaveBeenCalled();
  });

  it('refuses with 422 PROVIDER_LEAGUE_REFUSED when the provider\'s plan refuses the tee-time read', async () => {
    const refused = buildProvider({ providerCode: SYNCED_PROVIDER, getTimedStarts: jest.fn().mockRejectedValue(new ProviderLeagueRefusedError('BALLDONTLIE', 'PGA TOUR', 401)) });

    await expect(new ProviderSeasonScheduleReader(pga(), registryWith(refused)).listTimedStarts('pga', SYNCED_PROVIDER, '2027', ['40']))
      .rejects.toMatchObject({ code: 'PROVIDER_LEAGUE_REFUSED', statusCode: 422 });
  });
});

describe('ProviderSeasonScheduleReader.listWeekPolls (#2165)', () => {
  const ncaaf = () => prismaOf(leagueRow('ncaaf'));
  const WEEK_6 = seasonPlace(ProviderSeasonType.WHOLE_SEASON, 6);
  const POLL: ProviderWeekPoll = { place: WEEK_6, published: true, ranks: [{ externalId: '11', rank: 1 }] };

  it('asks the league\'s events provider for the polls of the places, for its provider league and the provider\'s Season id', async () => {
    const getWeekPolls = jest.fn().mockResolvedValue([POLL]);
    const provider = buildProvider({ providerCode: SYNCED_PROVIDER, getWeekPolls });

    await expect(new ProviderSeasonScheduleReader(ncaaf(), registryWith(provider)).listWeekPolls('ncaaf', SYNCED_PROVIDER, '2027', [WEEK_6])).resolves.toEqual([POLL]);
    expect(getWeekPolls).toHaveBeenCalledWith(expect.any(String), [WEEK_6], { providerLeague: balldontlieLeague('ncaaf'), providerSeasonId: '2027' });
  });

  it('reads nothing, not even the league, for no places or for a provider that reads no poll', async () => {
    const reads = ncaaf();
    const polling = buildProvider({ providerCode: SYNCED_PROVIDER, getWeekPolls: jest.fn().mockResolvedValue([POLL]) });
    const pollless = buildProvider({ providerCode: SYNCED_PROVIDER, getWeekPolls: undefined });

    await expect(new ProviderSeasonScheduleReader(reads, registryWith(polling)).listWeekPolls('ncaaf', SYNCED_PROVIDER, '2027', [])).resolves.toEqual([]);
    await expect(new ProviderSeasonScheduleReader(reads, registryWith(pollless)).listWeekPolls('ncaaf', SYNCED_PROVIDER, '2027', [WEEK_6])).resolves.toEqual([]);
    expect(reads.findFeedSource).not.toHaveBeenCalled();
  });

  it('refuses with 422 PROVIDER_LEAGUE_REFUSED when the provider\'s plan refuses the poll read, never answering it as no poll', async () => {
    const refused = buildProvider({ providerCode: SYNCED_PROVIDER, getWeekPolls: jest.fn().mockRejectedValue(new ProviderLeagueRefusedError('BALLDONTLIE', 'NCAA Football', 401)) });

    await expect(new ProviderSeasonScheduleReader(ncaaf(), registryWith(refused)).listWeekPolls('ncaaf', SYNCED_PROVIDER, '2027', [WEEK_6]))
      .rejects.toMatchObject({ code: 'PROVIDER_LEAGUE_REFUSED', statusCode: 422 });
  });
});

describe('ProviderSeasonScheduleReader.listLeagueTeams', () => {
  const nflLeague = leagueRow('nfl', { name: 'NFL', sport: 'FOOTBALL', participantType: 'TEAM' });
  const prisma = (row: SportLeagueFeedSource | null = nflLeague) => (prismaOf(row));
  const TEAM = { externalId: '17', providerCode: SYNCED_PROVIDER, sport: 'FOOTBALL', name: 'Kansas City Chiefs', status: 'ACTIVE', conference: { providerCode: 'AFC', divisionProviderCode: 'WEST' } };

  it('asks the league\'s provider for the teams of its provider league, naming the Season', async () => {
    const getLeagueParticipants = jest.fn().mockResolvedValue([TEAM]);
    const provider = buildProvider({ providerCode: SYNCED_PROVIDER, getLeagueParticipants });

    await expect(new ProviderSeasonScheduleReader(prisma(), registryWith(provider)).listLeagueTeams('nfl', '2026')).resolves.toEqual([TEAM]);
    expect(getLeagueParticipants).toHaveBeenCalledWith('FOOTBALL', { providerLeague: balldontlieLeague('nfl'), providerSeasonId: '2026' });
  });

  it('reads no teams for a league whose participants are not teams, and none from a provider with no team list read', async () => {
    const getLeagueParticipants = jest.fn().mockResolvedValue([TEAM]);
    const golf = leagueRow('pga', { participantType: 'INDIVIDUAL' });

    await expect(new ProviderSeasonScheduleReader(prisma(golf), registryWith(buildProvider({ providerCode: SYNCED_PROVIDER, getLeagueParticipants }))).listLeagueTeams('pga', '2026')).resolves.toEqual([]);
    expect(getLeagueParticipants).not.toHaveBeenCalled();
    await expect(new ProviderSeasonScheduleReader(prisma(), registryWith(buildProvider({ providerCode: SYNCED_PROVIDER, getLeagueParticipants: undefined }))).listLeagueTeams('nfl', '2026')).resolves.toEqual([]);
  });

  it('refuses with 422 PROVIDER_LEAGUE_REFUSED when the provider\'s plan refuses the league, and 404 SPORT_LEAGUE_NOT_FOUND for an unknown league', async () => {
    const refused = buildProvider({ providerCode: SYNCED_PROVIDER, getLeagueParticipants: jest.fn().mockRejectedValue(new ProviderLeagueRefusedError('BALLDONTLIE', 'NFL', 401)) });

    await expect(new ProviderSeasonScheduleReader(prisma(), registryWith(refused)).listLeagueTeams('nfl', '2026'))
      .rejects.toMatchObject({ code: 'PROVIDER_LEAGUE_REFUSED', statusCode: 422 });
    await expect(new ProviderSeasonScheduleReader(prisma(null), registryWith(refused)).listLeagueTeams('nope', '2026'))
      .rejects.toMatchObject({ code: 'SPORT_LEAGUE_NOT_FOUND', statusCode: 404 });
  });
});

describe('ProviderSeasonScheduleReader.listPlayoffSeeds', () => {
  const nflLeague = leagueRow('nfl', { name: 'NFL', sport: 'FOOTBALL' });
  const prisma = (row: SportLeagueFeedSource | null = nflLeague) => (prismaOf(row));
  const SEED = { externalId: '17', seed: 1 };

  it('asks the league\'s provider for its provider league\'s seeds for the Season, by the provider\'s own id for it', async () => {
    const getPlayoffSeeds = jest.fn().mockResolvedValue([SEED]);
    const provider = buildProvider({ providerCode: SYNCED_PROVIDER, getPlayoffSeeds });

    await expect(new ProviderSeasonScheduleReader(prisma(), registryWith(provider)).listPlayoffSeeds('nfl', '2026')).resolves.toEqual([SEED]);
    expect(getPlayoffSeeds).toHaveBeenCalledWith('FOOTBALL', { providerLeague: balldontlieLeague('nfl'), providerSeasonId: '2026' });
  });

  it('reads no seeds from a provider with no seed read, refuses with 422 PROVIDER_LEAGUE_REFUSED when the plan refuses them, and 404 SPORT_LEAGUE_NOT_FOUND for an unknown league', async () => {
    await expect(new ProviderSeasonScheduleReader(prisma(), registryWith(buildProvider({ providerCode: SYNCED_PROVIDER, getPlayoffSeeds: undefined }))).listPlayoffSeeds('nfl', '2026')).resolves.toEqual([]);
    const refused = buildProvider({ providerCode: SYNCED_PROVIDER, getPlayoffSeeds: jest.fn().mockRejectedValue(new ProviderLeagueRefusedError('BALLDONTLIE', 'NFL', 401)) });
    await expect(new ProviderSeasonScheduleReader(prisma(), registryWith(refused)).listPlayoffSeeds('nfl', '2026'))
      .rejects.toMatchObject({ code: 'PROVIDER_LEAGUE_REFUSED', statusCode: 422 });
    await expect(new ProviderSeasonScheduleReader(prisma(null), registryWith(refused)).listPlayoffSeeds('nope', '2026'))
      .rejects.toMatchObject({ code: 'SPORT_LEAGUE_NOT_FOUND', statusCode: 404 });
  });
});

describe('ProviderSeasonScheduleReader.readSeasonScheduleState (#2644)', () => {
  const pga = () => prismaOf(leagueRow('pga'));

  it('asks the league\'s events provider whether the Season\'s schedule is complete, for its provider league and the provider\'s Season id', async () => {
    const getSeasonScheduleState = jest.fn().mockResolvedValue(SeasonScheduleState.COMPLETE);
    const provider = buildProvider({ providerCode: SYNCED_PROVIDER, getSeasonScheduleState });

    await expect(new ProviderSeasonScheduleReader(pga(), registryWith(provider)).readSeasonScheduleState('pga', '2027')).resolves.toBe(SeasonScheduleState.COMPLETE);
    expect(getSeasonScheduleState).toHaveBeenCalledWith('GOLF', { providerLeague: balldontlieLeague('pga'), providerSeasonId: '2027' });
  });

  it('reads no state from a provider that states none, and refuses with 422 PROVIDER_LEAGUE_REFUSED when the provider\'s plan refuses the read', async () => {
    const silent = buildProvider({ providerCode: SYNCED_PROVIDER, getSeasonScheduleState: undefined });
    const refused = buildProvider({ providerCode: SYNCED_PROVIDER, getSeasonScheduleState: jest.fn().mockRejectedValue(new ProviderLeagueRefusedError('BALLDONTLIE', 'PGA TOUR', 401)) });

    await expect(new ProviderSeasonScheduleReader(pga(), registryWith(silent)).readSeasonScheduleState('pga', '2027')).resolves.toBeNull();
    await expect(new ProviderSeasonScheduleReader(pga(), registryWith(refused)).readSeasonScheduleState('pga', '2027'))
      .rejects.toMatchObject({ code: 'PROVIDER_LEAGUE_REFUSED', statusCode: 422 });
  });
});

describe('ProviderSeasonScheduleReader.listBoxScores', () => {
  const nflLeague = leagueRow('nfl', { name: 'NFL', sport: 'FOOTBALL' });
  const prisma = () => (prismaOf(nflLeague));
  const LINE = { providerGameId: '7001', playerExternalId: '33', playerName: 'Patrick Mahomes', stats: [{ stat: 'PASSING_YARDS', value: 291 }] };

  it('asks the league\'s provider for the box scores of its provider league\'s games by the provider\'s own game ids and the id their event is read by', async () => {
    const getBoxScores = jest.fn().mockResolvedValue([LINE]);
    const provider = buildProvider({ providerCode: SYNCED_PROVIDER, getBoxScores });

    const lines = await new ProviderSeasonScheduleReader(prisma(), registryWith(provider)).listBoxScores('nfl', '2026', ['7001']);

    expect(lines).toEqual([LINE]);
    expect(getBoxScores).toHaveBeenCalledWith('FOOTBALL', { providerLeague: balldontlieLeague('nfl'), eventReadId: '2026', providerGameIds: ['7001'] });
  });

  it('reads no box scores from a provider that has no box score read', async () => {
    const provider = buildProvider({ providerCode: SYNCED_PROVIDER, getBoxScores: undefined });

    await expect(new ProviderSeasonScheduleReader(prisma(), registryWith(provider)).listBoxScores('nfl', '2026', ['7001'])).resolves.toEqual([]);
  });

  it('refuses with 422 PROVIDER_LEAGUE_REFUSED when the provider\'s plan refuses the stats, and 404 SPORT_LEAGUE_NOT_FOUND for an unknown league', async () => {
    const refused = buildProvider({ providerCode: SYNCED_PROVIDER, getBoxScores: jest.fn().mockRejectedValue(new ProviderLeagueRefusedError('BALLDONTLIE', 'NFL', 401)) });
    const missing = prismaOf(null);

    await expect(new ProviderSeasonScheduleReader(prisma(), registryWith(refused)).listBoxScores('nfl', '2026', ['7001']))
      .rejects.toMatchObject({ code: 'PROVIDER_LEAGUE_REFUSED', statusCode: 422 });
    await expect(new ProviderSeasonScheduleReader(missing, registryWith(refused)).listBoxScores('nope', '2026', ['7001']))
      .rejects.toMatchObject({ code: 'SPORT_LEAGUE_NOT_FOUND', statusCode: 404 });
  });
});

describe('ProviderSeasonScheduleReader at a provider league the league will switch to (#2032)', () => {
  const league = { name: 'NFL', sport: 'FOOTBALL' as const };
  const mapping = feedMappingOf(balldontlieLeague('ncaaf'), 'mapping-2');
  const reader = (provider: SportDataProvider) => new ProviderSeasonScheduleReader(prismaOf(null), registryWith(provider));
  const GAME = { providerGameId: 'g-1', providerEventId: 'w-1', start: { at: new Date('2026-09-10T00:20:00.000Z'), precision: StartPrecision.DATE_TIME }, teams: ['17', '12'] };
  const PLAYER = { externalId: '33', name: 'Patrick Mahomes', teamExternalId: '17', teamName: 'Kansas City Chiefs', positionCode: 'QB' };

  it('asks the mapping\'s provider for that provider league\'s Season games and roster by the provider\'s own Season id, not the league\'s selected one', async () => {
    const getSeasonGames = jest.fn().mockResolvedValue([GAME]);
    const getRoster = jest.fn().mockResolvedValue([PLAYER]);
    const provider = buildProvider({ providerCode: SYNCED_PROVIDER, getSeasonGames, getRoster });

    await expect(reader(provider).listSeasonGamesAt(league, mapping, '2026')).resolves.toEqual([GAME]);
    await expect(reader(provider).listSeasonRosterAt(league, mapping, '2026')).resolves.toEqual([PLAYER]);
    expect(getSeasonGames).toHaveBeenCalledWith('FOOTBALL', { providerLeague: balldontlieLeague('ncaaf'), providerSeasonId: '2026' });
    expect(getRoster).toHaveBeenCalledWith('FOOTBALL', { providerLeague: balldontlieLeague('ncaaf'), providerSeasonId: '2026' });
  });

  it('reads no games and no roster from a provider with neither read, so a re-map onto it matches nothing', async () => {
    const provider = buildProvider({ providerCode: SYNCED_PROVIDER, getSeasonGames: undefined, getRoster: undefined });

    await expect(reader(provider).listSeasonGamesAt(league, mapping, '2026')).resolves.toEqual([]);
    await expect(reader(provider).listSeasonRosterAt(league, mapping, '2026')).resolves.toEqual([]);
  });

  it('refuses with 422 PROVIDER_LEAGUE_REFUSED when the provider\'s plan refuses the provider league\'s games or roster', async () => {
    const refusal = () => jest.fn().mockRejectedValue(new ProviderLeagueRefusedError('BALLDONTLIE', 'NCAAF', 401));
    const provider = buildProvider({ providerCode: SYNCED_PROVIDER, getSeasonGames: refusal(), getRoster: refusal() });

    await expect(reader(provider).listSeasonGamesAt(league, mapping, '2026')).rejects.toMatchObject({ code: 'PROVIDER_LEAGUE_REFUSED', statusCode: 422 });
    await expect(reader(provider).listSeasonRosterAt(league, mapping, '2026')).rejects.toMatchObject({ code: 'PROVIDER_LEAGUE_REFUSED', statusCode: 422 });
  });
});
