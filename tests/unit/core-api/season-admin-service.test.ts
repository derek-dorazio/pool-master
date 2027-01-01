import type { NextSeasonCreate, NextSeasonFacts, NextSeasonFactsSeason, SeasonProviderIdAdd, SeasonProviderIdAddOutcome, SeasonProviderIdFacts, SportLeagueSeasonRepository } from '@poolmaster/shared/db';
import { SeasonAdminService, type NextSeasonInput } from '../../../packages/core-api/src/modules/sport-catalog/season-admin-service';
import { DomainEventType } from '../../../packages/core-api/src/modules/domain-events/domain-event';
import { fakeLogger } from '../../support/fake-logger';
import { mockFn } from '../../support/mock-fn';
import { inMemoryBackgroundJobs, calledVia, viaAdmin, TEST_JOB_START } from '../../support/in-memory-background-jobs';
import { BackgroundJobQueue } from '../../../packages/core-api/src/modules/background-jobs';
import type { DomainEvents } from '../../../packages/core-api/src/modules/domain-events';
import { JobStartedAs, BackgroundJobType, ProviderSyncStart, type MappedProviderLeague } from '@poolmaster/shared/domain';
import { buildProviderMapping } from '../../factories';
import { instanceOf } from '../../support/narrow';
import { SyncLeagueEventsOf } from '../../../packages/core-api/src/modules/events/league-events-sync-job';
import { CodedError } from '@poolmaster/shared/domain';
import { statusOf } from '../../support/api-error-definitions';

// The next Season a root admin adds (#1995): what the form is prefilled with, which entries are
// refused before anything is written, and that the write carries the follow-up sync, the current
// Season when the new one is already under way, and an audit line naming the admin.

const LEAGUE_ID = 'league-1';
const MAPPING_ID = 'mapping-1';
const PROVIDER_LEAGUE_ID = 'provider-league-1';

function season(championshipYear: number, overrides: Partial<NextSeasonFactsSeason> = {}): NextSeasonFactsSeason {
  return {
    id: `season-${String(championshipYear)}`,
    name: String(championshipYear),
    championshipYear,
    startsAt: new Date(Date.UTC(championshipYear, 5, 11)),
    endsAt: new Date(Date.UTC(championshipYear, 6, 19)),
    providerSeasonId: String(championshipYear),
    ...overrides,
  };
}

function build(options: { seasons?: NextSeasonFactsSeason[]; synced?: boolean; found?: boolean; outcome?: 'CREATED' | 'CONFLICT'; now?: Date; currentSeasonId?: string | null; idFacts?: SeasonProviderIdFacts | null; idOutcome?: SeasonProviderIdAddOutcome } = {}) {
  const seasons = options.seasons ?? [season(2026), season(2022)];
  const facts: NextSeasonFacts = {
    sportLeagueId: LEAGUE_ID,
    sportLeagueName: 'FIFA World Cup',
    eventsMapping: options.synced === false ? null : { id: MAPPING_ID, providerLeagueId: PROVIDER_LEAGUE_ID },
    seasons,
  };
  const writes: Array<{ input: NextSeasonCreate; jobs: readonly unknown[] }> = [];
  const idWrites: SeasonProviderIdAdd[] = [];
  const repo = {
    findNextSeasonFacts: jest.fn(async () => (options.found === false ? null : facts)),
    findCurrentSeasonFactsOfLeague: jest.fn(async () => ({
      sportLeagueId: LEAGUE_ID,
      currentSeasonId: options.currentSeasonId === undefined ? seasons[0]?.id ?? null : options.currentSeasonId,
      seasons: seasons.map((each) => ({ id: each.id, startsAt: each.startsAt, endsAt: each.endsAt, hasSyncedEvent: true })),
    })),
    createNextSeason: jest.fn(async (input: NextSeasonCreate, jobs: readonly unknown[]) => {
      writes.push({ input, jobs });
      return options.outcome ?? 'CREATED';
    }),
    findSeasonProviderIdFacts: jest.fn(async () => (options.idFacts === undefined ? ID_FACTS : options.idFacts)),
    addSeasonProviderId: jest.fn(async (input: SeasonProviderIdAdd): Promise<SeasonProviderIdAddOutcome> => {
      idWrites.push(input);
      return options.idOutcome ?? { outcome: 'ADDED', sportLeagueSeasonProviderMappingId: 'season-mapping-9' };
    }),
  } satisfies Pick<SportLeagueSeasonRepository, 'findNextSeasonFacts' | 'findCurrentSeasonFactsOfLeague' | 'createNextSeason' | 'findSeasonProviderIdFacts' | 'addSeasonProviderId'>;
  const queued = jest.fn();
  // The job the fake handler map answers is the test's own.
  const job = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: inMemoryBackgroundJobs(), currentStart: () => TEST_JOB_START }).request(BackgroundJobType.SYNC_LEAGUE_EVENTS, { of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: '00000000-0000-4000-8000-000000000001' }, { dedupeKey: null });
  const domainEvents = { collect: mockFn<DomainEvents['collect']>(async () => ({ jobs: [job], queued })) };
  const logger = fakeLogger();
  const service = calledVia(new SeasonAdminService({
    seasons: repo,
    providers: { findMappedLeagues: async (ids) => new Map(ids.map((id) => [id, providerLeagueOf(id)])) },
    domainEvents,
    logger,
    now: () => options.now ?? new Date('2026-12-05T12:00:00Z'),
  }), viaAdmin());
  return { service, repo, writes, idWrites, domainEvents, queued, job, logger };
}

/** The provider league the league's events sync reads, whose provider's syncs the clock starts. */
function providerLeagueOf(providerLeagueId: string): MappedProviderLeague {
  return buildProviderMapping({ providerLeagueId, providerSyncStart: ProviderSyncStart.SCHEDULED });
}

/** A Season added by #1995, with no id yet at the league's other provider league. */
const ID_FACTS: SeasonProviderIdFacts = {
  sportLeagueName: 'FIFA World Cup',
  seasonName: '2030',
  sportLeagueProviderMappingId: 'mapping-2',
  providerSeasonIdThere: null,
  holderName: null,
};
const ID_INPUT = { providerLeagueId: 'provider-league-2', providerSeasonId: 'wc-2030' };

const NEXT: NextSeasonInput = {
  name: '2030',
  championshipYear: 2030,
  startsAt: new Date('2030-06-13T00:00:00Z'),
  endsAt: new Date('2030-07-21T00:00:00Z'),
  providerSeasonId: '2030',
};

async function refusal(promise: Promise<unknown>): Promise<{ code: string; statusCode: number }> {
  const error = await promise.then(() => null, (thrown: unknown) => thrown);
  const { code } = instanceOf(error, CodedError);
  return { code, statusCode: statusOf(code) };
}

describe('SeasonAdminService.propose', () => {
  it('moves the latest Season\'s championship year and dates on by the gap between the last two (4 for a World Cup), and shows its name and provider id only for reference', async () => {
    const { service } = build();

    expect(await service.propose(LEAGUE_ID)).toEqual({
      previousName: '2026',
      previousProviderSeasonId: '2026',
      championshipYear: 2030,
      startsAt: new Date(Date.UTC(2030, 5, 11)),
      endsAt: new Date(Date.UTC(2030, 6, 19)),
    });
  });

  it('proposes nothing for a league with one Season, since there is no gap to move by', async () => {
    const { service } = build({ seasons: [season(2026, { name: '2025-26' })] });

    expect(await service.propose(LEAGUE_ID)).toEqual({ previousName: '2025-26', previousProviderSeasonId: '2026', championshipYear: null, startsAt: null, endsAt: null });
  });

  it('proposes nothing and names nothing for a league with no Season', async () => {
    const { service } = build({ seasons: [] });

    expect(await service.propose(LEAGUE_ID)).toEqual({ previousName: null, previousProviderSeasonId: null, championshipYear: null, startsAt: null, endsAt: null });
  });

  it('answers 404 SPORT_LEAGUE_NOT_FOUND for a league that does not exist', async () => {
    const { service } = build({ found: false });

    expect(await refusal(service.propose(LEAGUE_ID))).toEqual({ code: 'SPORT_LEAGUE_NOT_FOUND', statusCode: 404 });
  });
});

describe('SeasonAdminService.create', () => {
  it('writes the entered Season at the selected mapping, at the clock\'s time, with its events sync in the same write, wakes the sync only after it, and logs the admin who added it', async () => {
    const { service, writes, domainEvents, queued, job, logger, repo } = build();

    const id = await service.create(LEAGUE_ID, NEXT, 'admin-1');

    expect(domainEvents.collect).toHaveBeenCalledWith({ type: DomainEventType.SPORT_LEAGUE_SEASON_CREATED, sportLeagueId: LEAGUE_ID, sportLeagueSeasonId: id, syncStart: ProviderSyncStart.SCHEDULED });
    expect(writes).toEqual([{ input: { id, sportLeagueId: LEAGUE_ID, sportLeagueProviderMappingId: MAPPING_ID, ...NEXT, createdAt: new Date('2026-12-05T12:00:00Z') }, jobs: [job] }]);
    expect(queued.mock.invocationCallOrder[0]).toBeGreaterThan(repo.createNextSeason.mock.invocationCallOrder[0]);
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'sportLeagues.season.created', sportLeagueId: LEAGUE_ID, sportLeagueSeasonId: id, userId: 'admin-1', championshipYear: 2030, providerSeasonId: '2030' }),
      expect.any(String),
    );
  });

  it('makes the new Season current in the same write when it is already under way, rather than waiting for the nightly recompute', async () => {
    const { service, writes } = build({ now: new Date('2030-06-20T00:00:00Z') });

    const id = await service.create(LEAGUE_ID, NEXT, 'admin-1');

    expect(writes[0]?.input.currentSeasonId).toBe(id);
  });

  it('leaves the current Season alone when the new one has not started', async () => {
    const { service, writes } = build();

    await service.create(LEAGUE_ID, NEXT, 'admin-1');

    expect(writes[0]?.input).not.toHaveProperty('currentSeasonId');
  });

  it.each([
    ['a championship year not after the latest', { championshipYear: 2026 }, 'SEASON_NOT_AFTER_LATEST', 422],
    ['a start not after the latest Season\'s', { startsAt: new Date(Date.UTC(2026, 5, 11)) }, 'SEASON_NOT_AFTER_LATEST', 422],
    ['a start before the latest Season has ended, so both would be under way at once', { startsAt: new Date(Date.UTC(2026, 6, 1)) }, 'SEASON_OVERLAPS', 422],
    ['a start at the moment the latest Season ends', { startsAt: new Date(Date.UTC(2026, 6, 19)) }, 'SEASON_OVERLAPS', 422],
    ['an end at its start', { endsAt: NEXT.startsAt }, 'SEASON_DATES_INVALID', 422],
    ['a provider id another Season has', { providerSeasonId: '2022' }, 'PROVIDER_SEASON_ID_TAKEN', 409],
  ])('refuses %s and writes nothing', async (_case, change, code, statusCode) => {
    const { service, repo, domainEvents } = build();

    expect(await refusal(service.create(LEAGUE_ID, { ...NEXT, ...change }, 'admin-1'))).toEqual({ code, statusCode });
    expect(repo.createNextSeason).not.toHaveBeenCalled();
    expect(domainEvents.collect).not.toHaveBeenCalled();
  });

  it('refuses a league with no feed with 409 SPORT_LEAGUE_NOT_SYNCED, since a Season is read only through its provider', async () => {
    const { service, repo } = build({ synced: false });

    expect(await refusal(service.create(LEAGUE_ID, NEXT, 'admin-1'))).toEqual({ code: 'SPORT_LEAGUE_NOT_SYNCED', statusCode: 409 });
    expect(repo.createNextSeason).not.toHaveBeenCalled();
  });

  it('answers 409 SEASON_EXISTS when a Season written meanwhile took its year or provider id, and wakes no sync', async () => {
    const { service, queued } = build({ outcome: 'CONFLICT' });

    expect(await refusal(service.create(LEAGUE_ID, NEXT, 'admin-1'))).toEqual({ code: 'SEASON_EXISTS', statusCode: 409 });
    expect(queued).not.toHaveBeenCalled();
  });

  it('adds the first Season of a synced league with none, with nothing to come after', async () => {
    const { service, writes } = build({ seasons: [] });

    await service.create(LEAGUE_ID, NEXT, 'admin-1');

    expect(writes).toHaveLength(1);
  });
});

describe('SeasonAdminService.addProviderSeasonId (#2596)', () => {
  it('writes the entered id at the league\'s mapping to that provider league and logs the admin', async () => {
    const { service, idWrites, logger } = build();

    expect(await service.addProviderSeasonId(LEAGUE_ID, 'season-2030', ID_INPUT, 'admin-1')).toBe('season-mapping-9');

    expect(idWrites).toEqual([{ sportLeagueId: LEAGUE_ID, sportLeagueSeasonId: 'season-2030', sportLeagueProviderMappingId: 'mapping-2', providerSeasonId: 'wc-2030' }]);
    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ action: 'sportLeagues.season.providerIdAdded', userId: 'admin-1', providerSeasonId: 'wc-2030' }), expect.any(String));
  });

  it.each([
    ['an unknown league', null, { code: 'SPORT_LEAGUE_NOT_FOUND', statusCode: 404 }],
    ['a Season not of the league', { ...ID_FACTS, seasonName: null }, { code: 'SPORT_LEAGUE_SEASON_NOT_FOUND', statusCode: 404 }],
    ['a provider league the league is not mapped to', { ...ID_FACTS, sportLeagueProviderMappingId: null }, { code: 'PROVIDER_LEAGUE_NOT_FOUND', statusCode: 404 }],
    ['a Season with an id there already, which is written once', { ...ID_FACTS, providerSeasonIdThere: 'wc-2030' }, { code: 'PROVIDER_SEASON_ID_SET', statusCode: 409 }],
    ['an id another Season has there', { ...ID_FACTS, holderName: '2026' }, { code: 'PROVIDER_SEASON_ID_TAKEN', statusCode: 409 }],
  ])('refuses %s and writes nothing', async (_case, idFacts, expected) => {
    const { service, idWrites } = build({ idFacts });

    expect(await refusal(service.addProviderSeasonId(LEAGUE_ID, 'season-2030', ID_INPUT, 'admin-1'))).toEqual(expected);
    expect(idWrites).toEqual([]);
  });

  it('answers 409 PROVIDER_SEASON_ID_SET when an id written meanwhile won the write', async () => {
    const { service } = build({ idOutcome: { outcome: 'CONFLICT' } });

    expect(await refusal(service.addProviderSeasonId(LEAGUE_ID, 'season-2030', ID_INPUT, 'admin-1'))).toEqual({ code: 'PROVIDER_SEASON_ID_SET', statusCode: 409 });
  });
});
