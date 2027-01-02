import { zErrorEnvelope } from '@poolmaster/contract/sdk/schemas';
import { expectDefined } from '../../support/expect-defined';
import { LEAGUE_PLAY_BY_SCORING_FAMILY } from '../../support/league-play';
import { randomUUID } from 'crypto';
import {
  cleanupTestData,
  getAppPrisma,
  createTestUser,
  withoutJsonBodyHeaders,
  getApp,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests, integrationAdminSlotStatuses, integrationTiers, asJobUnit, integrationAdapters,
  asWriteRoute,
  eachCallAsWriteRoute,
  integrationOwners,
  ownSetSlotIds,
} from '../helpers';
import { BackgroundJobQueue } from '../../../packages/core-api/src/modules/background-jobs';
import { asTestLaidJob, testCurrentJobStart } from '../../support/in-memory-background-jobs';
import { eventRows } from '../leaves-others';
import { enterGolfRound } from '../golf-rounds';
import { JobStartedAs, ContestType, BackgroundJobType, GameSideStatus, type MatchFormat, type ParticipantType, ProviderCode, ProviderSyncKind, SeasonSlotStatus, Sport, SportEventStatus, StartPrecision, syncProviderOf } from '@poolmaster/shared/domain';
import { type DatedRoundSlot, createEventOnRoundSlots, freshEventEdition, fixtureSeasonId, keyedSlotDefinitionId, mapEventToProvider, seasonSlotOfDefinition } from '../../support/event-edition';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
import { participantLeagueId } from '../../support/participant-league';
import { sportRowKeys } from '../../support/sport-rows';
import { sportPlay } from '../../support/sport-play';
import { insertTestSportLeague } from '../../support/test-sport-league';
import { dateSyncedSlot, oneEventSlotId } from '../../support/test-slots';
import { setSlotStatusByHand } from '../../support/slot-status-by-hand';
import { selectSyncProvider, syncLeagueTo } from '../../support/league-sync';
import { newTemplateScoringConfigurationId } from '../../support/scoring-configuration';
import { newTemplateRulesConfigurationId, testRules } from '../../support/rules-configuration';
import { createEventOnSlots, createEventRounds, createSlottedEvent } from '../../support/slotted-events';
import { valueByHand } from '../../support/event-tier-sets';
import { recordStatements, statementTarget } from '../statement-log';
import { eventsMappingOf } from '../../support/selected-mapping';
import { eventOnNoSlot } from '../../support/unreachable-states';
import { typeDefinitionOf } from '../../support/contest-type-definitions';

// The catalog and event-core ports against real Postgres: each query returns the right
// rows, scoping actually scopes, ordering is what the port promises, and the bulk writes
// are all-or-nothing. No mocks.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

async function golfSport() {
  return getPrisma().sport.upsert({
    where: { sport: Sport.GOLF },
    create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) },
    update: {},
  });
}

interface CatalogEvent {
  /** Its sport league and Season; a fresh edition's by default. */
  sportLeagueId?: string;
  sportLeagueSeasonId?: string;
  /** Its one Season slot's start, which is the event's. */
  startsAt?: Date;
  /** True plays it on a root admin's test slot, so it is a test event; a slot the sync keeps by default. */
  testSlot?: boolean;
  autoLifecycleEnabled?: boolean;
  /** True leaves it unreleased (DRAFT), as an admin's new event starts; released (SCHEDULED) by default. */
  unreleased?: boolean;
}

/**
 * A catalog event played on one Season slot of its own, made the way the system makes it
 * (`createSlottedEvent`): its dates are its slot's. Answers its row and its slot's id.
 */
async function createEvent(tag: string, options: CatalogEvent = {}) {
  const prisma = getPrisma();
  const edition = options.sportLeagueId !== undefined && options.sportLeagueSeasonId !== undefined
    ? { sportLeagueId: options.sportLeagueId, sportLeagueSeasonId: options.sportLeagueSeasonId }
    : await freshEventEdition(prisma);
  const event = await createSlottedEvent(prisma, {
    ...edition,
    name: `Catalog ${tag}`,
    slots: [{ startsAt: options.startsAt ?? new Date('2026-05-07T12:00:00.000Z') }],
    isTestData: options.testSlot ?? false,
    ...(options.autoLifecycleEnabled !== undefined && { autoLifecycleEnabled: options.autoLifecycleEnabled }),
    ...(options.unreleased === true && { status: 'DRAFT' }),
  });
  const { sportLeagueSeasonCompetitionSlotId: seasonSlotId } = await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { sportLeagueSeasonCompetitionSlotId: true } });
  return { ...event, seasonSlotId };
}

/**
 * A root admin moves the event's slot to `toStatus` through the slot status owner, and the event
 * follows its slot (`sportEventStatusOfSlots`). Answers the event as it stands then.
 */
async function playEvent(event: { id: string; seasonSlotId: string }, toStatus: typeof SeasonSlotStatus.IN_PROGRESS | typeof SeasonSlotStatus.COMPLETED) {
  const { user } = await createTestUser({ isRootAdmin: true });
  const slots = integrationAdminSlotStatuses();
  const path = toStatus === SeasonSlotStatus.COMPLETED ? [SeasonSlotStatus.IN_PROGRESS, SeasonSlotStatus.COMPLETED] : [SeasonSlotStatus.IN_PROGRESS];
  for (const step of path) {
    await slots.setSlotStatus({ sportEventId: event.id, seasonSlotId: event.seasonSlotId, toStatus: step, actorUserId: user.id });
  }
  return { ...(await getPrisma().sportEvent.findUniqueOrThrow({ where: { id: event.id } })), seasonSlotId: event.seasonSlotId };
}

/** An event's sport league and that league's Season named for `championshipYear`. */
/**
 * An event on a test slot of the definition in its Season (a keyed tournament such as the
 * Masters; a test slot, so one Season can hold a test run beside the real one), starting at
 * `startsAt`, made the way the system makes it.
 */
async function eventInSlotOf(tag: string, edition: { sportLeagueId: string; sportLeagueSeasonId: string }, definitionId: string, startsAt: string) {
  const prisma = getPrisma();
  const seasonSlotId = await seasonSlotOfDefinition(prisma, edition, definitionId, { isTestData: true, label: `catalog ${tag}`, dates: { startsAt: new Date(startsAt), endsAt: null } });
  return createEventOnSlots(prisma, { ...edition, name: `Catalog ${tag}`, seasonSlotIds: [seasonSlotId] });
}

/** A released event of a fresh edition playing a round in each slot given, in the order given (`createEventOnRoundSlots`). */
async function eventOnRounds(tag: string, slots: readonly [DatedRoundSlot, ...DatedRoundSlot[]]) {
  const prisma = getPrisma();
  const { event, eventSlotIds } = await createEventOnRoundSlots(prisma, { ...(await freshEventEdition(prisma)), name: `Catalog ${tag}` }, slots);
  return { event, eventSlotIds: eventSlotIds as [string, ...string[]] };
}

/** Noon UTC on the given day of May 2026, a catalog event's month. */
function day(dayOfMonth: number): Date {
  return new Date(Date.UTC(2026, 4, dayOfMonth, 12));
}

async function inSeason(sportLeagueId: string, championshipYear: number) {
  return { sportLeagueId, sportLeagueSeasonId: await fixtureSeasonId(getPrisma(), sportLeagueId, championshipYear) };
}

async function createParticipant(sportId: string, name: string, externalId?: string) {
  return createLeagueParticipant(await participantLeagueId(getPrisma(), sportId), name, externalId);
}

async function createLeagueParticipant(sportLeagueId: string, name: string, externalId?: string) {
  return getPrisma().sportLeagueParticipant.create({
    data: {
      sportLeagueId, name, participantType: 'INDIVIDUAL',
      // A feed id is a provider mapping's (#2040).
      ...(externalId && { providerMappings: { create: { sportLeagueId, providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'INDIVIDUAL', externalId } } }),
    },
  });
}

describe('Sport and SportLeague repositories', () => {
  it('reads a sport by id, null for an unknown id, and lists every sport most popular first', async () => {
    const golf = await golfSport();
    const sports = integrationAdapters().sports;

    await expect(sports.findById(golf.id)).resolves.toMatchObject({ id: golf.id, sport: Sport.GOLF });
    await expect(sports.findById(randomUUID())).resolves.toBeNull();
    // Every sport the migrations seed survives the cleanup, as reference data, listed by each row's
    // stored display order (most popular first), not the database enum's declaration order.
    const allSports = await sports.findAll();
    expect(allSports.map((row) => [row.sport, row.urlSegment, row.displayOrder])).toEqual([
      [Sport.FOOTBALL, 'football', 0],
      [Sport.BASKETBALL, 'basketball', 1],
      [Sport.BASEBALL, 'baseball', 2],
      [Sport.HOCKEY, 'hockey', 3],
      [Sport.SOCCER, 'soccer', 4],
      [Sport.GOLF, 'golf', 5],
      [Sport.AUTO_RACING, 'auto-racing', 6],
      [Sport.TENNIS, 'tennis', 7],
      [Sport.HORSE_RACING, 'horse-racing', 8],
      [Sport.CYCLING, 'cycling', 9],
      [Sport.RUNNING, 'running', 10],
    ]);
    expect(allSports.find((row) => row.sport === Sport.GOLF)?.id).toBe(golf.id);
  });

  // League model 3d (#2143): a league's address is a short code that names it on its own, never a
  // slug of its full name, so no two leagues share one, even in different sports.
  it('seeds every sport league with its short URL segment, none shared by two leagues of any sport', async () => {
    const leagues = await getPrisma().sportLeague.findMany({ select: { urlSegment: true, sport: { select: { sport: true } } } });
    const segments = leagues.map((league) => league.urlSegment);

    expect(leagues.map((league) => `${league.sport.sport}/${league.urlSegment}`).sort()).toEqual([
      'AUTO_RACING/f1', 'AUTO_RACING/indycar', 'AUTO_RACING/nascar',
      'BASEBALL/mlb',
      'BASKETBALL/nba', 'BASKETBALL/ncaamb', 'BASKETBALL/ncaawb', 'BASKETBALL/wnba',
      'CYCLING/uci-men', 'CYCLING/uci-women',
      'FOOTBALL/ncaamf', 'FOOTBALL/nfl',
      'GOLF/lpga', 'GOLF/pga',
      'HOCKEY/ncaamh', 'HOCKEY/ncaawh', 'HOCKEY/nhl', 'HOCKEY/pwhl',
      'HORSE_RACING/thoroughbred',
      'RUNNING/marathon-men', 'RUNNING/marathon-women',
      'SOCCER/copa-america', 'SOCCER/epl', 'SOCCER/euro', 'SOCCER/mls', 'SOCCER/ncaams', 'SOCCER/ncaaws', 'SOCCER/nwsl', 'SOCCER/ucl', 'SOCCER/womens-world-cup', 'SOCCER/world-cup',
      'TENNIS/atp', 'TENNIS/ncaamt', 'TENNIS/ncaawt', 'TENNIS/wta',
    ]);
    expect(new Set(segments).size).toBe(segments.length);
  });

  it('refuses a sport league whose segment another sport\'s league already has', async () => {
    const hockey = await getPrisma().sport.findUniqueOrThrow({ where: { sport: Sport.HOCKEY }, select: { id: true } });

    await expect(getPrisma().sportLeague.create({
      data: { ...(await sportLeagueRowDefaults(getPrisma())), ...sportPlay(Sport.HOCKEY), sportId: hockey.id, name: 'Segment clash', timeZone: 'UTC', urlSegment: 'nba' },
    })).rejects.toThrow(/Unique constraint failed on the fields: \(`url_segment`\)/);
  });

  // #2083: no API adds a sport league, so the migrations that seed them are checked against the
  // validity table instead of a create request.
  it('seeds every sport league with a scoring family and participant type that its slot definitions\' match formats admit', async () => {
    const definitions = await getPrisma().sportLeagueCompetitionSlot.findMany({
      select: { key: true, matchFormat: true, sportLeague: { select: { name: true, scoringFamily: true, participantType: true } } },
    });

    expect(definitions.length).toBeGreaterThan(0);
    const admitted = ({ matchFormat, sportLeague }: (typeof definitions)[number]) => {
      const play = LEAGUE_PLAY_BY_SCORING_FAMILY[sportLeague.scoringFamily];
      return (play.matchFormats as readonly MatchFormat[]).includes(matchFormat)
        && (play.participantTypes as readonly ParticipantType[]).includes(sportLeague.participantType);
    };
    expect(definitions.filter((definition) => !admitted(definition))
      .map((definition) => `${definition.sportLeague.name} ${definition.key}`)).toEqual([]);
  });

  // The provider tables migration maps each league BALLDONTLIE lists to its provider league (#1997),
  // replacing the match keyword a year import used to find the provider's events by.
  const mappedCodeOf = async (sport: Sport, name: string) => (await getPrisma().sportLeagueProviderMapping.findMany({
    where: { sportLeague: { name, sport: { sport } } },
    select: { providerLeague: { select: { code: true, provider: { select: { code: true } } } } },
  })).map((row) => `${row.providerLeague.provider.code}:${row.providerLeague.code}`);

  it.each([
    [Sport.GOLF, 'PGA TOUR', 'pga'],
    [Sport.FOOTBALL, 'NFL', 'nfl'],
    [Sport.FOOTBALL, 'NCAA Men\'s Football', 'ncaaf'],
    [Sport.BASKETBALL, 'NCAA Men\'s Basketball', 'ncaab'],
    [Sport.BASKETBALL, 'NCAA Women\'s Basketball', 'ncaaw'],
    [Sport.BASKETBALL, 'NBA', 'nba'],
    [Sport.BASKETBALL, 'WNBA', 'wnba'],
    [Sport.HOCKEY, 'NHL', 'nhl'],
    [Sport.BASEBALL, 'MLB', 'mlb'],
    [Sport.SOCCER, 'Premier League', 'epl'],
    [Sport.SOCCER, 'FIFA World Cup', 'worldcup'],
  ])('maps the seeded %s league %s to BALLDONTLIE\'s %s league, and to no other', async (sport, name, code) => {
    await expect(mappedCodeOf(sport, name)).resolves.toEqual([`BALLDONTLIE:${code}`]);
  });

  it('maps no league of another sport that shares a mapped league\'s name, nor a Clutch Card league', async () => {
    await expect(mappedCodeOf(Sport.HOCKEY, 'NCAA Men\'s Hockey')).resolves.toEqual([]);
    await expect(mappedCodeOf(Sport.SOCCER, 'NCAA Women\'s Soccer')).resolves.toEqual([]);
    await expect(mappedCodeOf(Sport.FOOTBALL, 'CFP Semifinals')).resolves.toEqual([]);
    await expect(mappedCodeOf(Sport.BASKETBALL, 'NBA Finals')).resolves.toEqual([]);
  });

  it('seeds BALLDONTLIE\'s Provider row at its free-tier rate with webhooks switched on, and each of its leagues with its webhook timing and usual game length', async () => {
    const provider = await getPrisma().provider.findUniqueOrThrow({
      where: { code: 'BALLDONTLIE' },
      include: { leagues: { select: { code: true, typicalGameMinutes: true, quietAfterMinutes: true }, orderBy: { code: 'asc' } } },
    });

    expect(provider).toMatchObject({ name: 'BALLDONTLIE', baseUrl: 'https://api.balldontlie.io', requestsPerMinute: 5, webhooksEnabled: true, isEnabled: true });
    expect(provider).not.toHaveProperty('priority');
    expect(provider.leagues.map((league) => league.code)).toEqual(['epl', 'f1', 'mlb', 'mls', 'nba', 'ncaab', 'ncaaf', 'ncaaw', 'nfl', 'nhl', 'pga', 'wnba', 'worldcup']);
    expect(provider.leagues.find((league) => league.code === 'mlb')).toEqual({ code: 'mlb', typicalGameMinutes: 180, quietAfterMinutes: 210 });
  });

  it('refuses a provider rate outside the range the API holds it to', async () => {
    await expect(getPrisma().provider.updateMany({ where: { code: 'BALLDONTLIE' }, data: { requestsPerMinute: 0 } })).rejects.toThrow();
  });

  it('finds a sport by its sport value and lists a sport\'s leagues, switched off or not, unplaced ones by name', async () => {
    const sport = await golfSport();
    const sports = integrationAdapters().sports;
    const sportLeagues = eachCallAsWriteRoute(integrationAdapters(getAppPrisma()).sportLeagues, ['setActive']);
    await insertTestSportLeague(getPrisma(), { sport: sport.sport, name: 'PGA Tour', championshipYear: 2026 });
    const liv = await insertTestSportLeague(getPrisma(), { sport: sport.sport, name: 'LIV Golf', championshipYear: 2026 });
    await sportLeagues.setActive(liv.id, false);

    // Golf's reference leagues (the PGA TOUR its majors template names, #714) survive the cleanup,
    // so only this test's own two are read.
    const ours = (rows: Array<{ name: string }>) => rows.map((row) => row.name).filter((name) => name === 'LIV Golf' || name === 'PGA Tour');

    await expect(sports.findBySport(Sport.GOLF)).resolves.toMatchObject({ id: sport.id, sport: Sport.GOLF });
    expect(ours(await sportLeagues.findAll({ sportId: sport.id }))).toEqual(['LIV Golf', 'PGA Tour']);
  });

  it('SportLeagueSyncReader.findSyncProviders reads the sport leagues with the ids asked for, none for an unknown id or no ids (#1166)', async () => {
    const sport = await golfSport();
    const pga = await insertTestSportLeague(getPrisma(), { sport: sport.sport, name: 'PGA Tour', championshipYear: 2026 });
    const liv = await insertTestSportLeague(getPrisma(), { sport: sport.sport, name: 'LIV Golf', championshipYear: 2026 });
    await insertTestSportLeague(getPrisma(), { sport: sport.sport, name: 'Korn Ferry Tour', championshipYear: 2026 });

    const rows = await integrationAdapters().sportLeagueSyncs.findSyncProviders([pga.id, liv.id, randomUUID()]);

    expect(rows.map((row) => row.name).sort()).toEqual(['LIV Golf', 'PGA Tour']);
    await expect(integrationAdapters().sportLeagueSyncs.findSyncProviders([])).resolves.toEqual([]);
  });

  it('answers which of the asked ids are sport leagues, by id alone, leaving out an unknown id, and none for no ids (#3982)', async () => {
    const sport = await golfSport();
    const sportLeagues = integrationAdapters(getAppPrisma()).sportLeagues;
    const pga = await insertTestSportLeague(getPrisma(), { sport: sport.sport, name: 'PGA Tour', championshipYear: 2026 });
    const liv = await insertTestSportLeague(getPrisma(), { sport: sport.sport, name: 'LIV Golf', championshipYear: 2026 });

    const found = await sportLeagues.findExistingIds([pga.id, liv.id, randomUUID()]);

    expect([...found].sort()).toEqual([pga.id, liv.id].sort());
    await expect(sportLeagues.findExistingIds([])).resolves.toEqual([]);
  });

  it('names the sport leagues with the ids asked for by id, no other league, none for an unknown id or no ids', async () => {
    const sport = await golfSport();
    const sportLeagues = integrationAdapters(getAppPrisma()).sportLeagues;
    const pga = await insertTestSportLeague(getPrisma(), { sport: sport.sport, name: 'PGA Tour', championshipYear: 2026 });
    const liv = await insertTestSportLeague(getPrisma(), { sport: sport.sport, name: 'LIV Golf', championshipYear: 2026 });
    await insertTestSportLeague(getPrisma(), { sport: sport.sport, name: 'Korn Ferry Tour', championshipYear: 2026 });

    await expect(sportLeagues.findNames([pga.id, liv.id, randomUUID()])).resolves.toEqual(new Map([[pga.id, 'PGA Tour'], [liv.id, 'LIV Golf']]));
    await expect(sportLeagues.findNames([])).resolves.toEqual(new Map());
  });

  it('SportLeagueSyncReader.findEventSynced reads the active event-synced sport leagues, leaving out an unsynced league and an inactive synced one', async () => {
    const sport = await golfSport();
    const prisma = getPrisma();
    const tag = randomUUID().slice(0, 8);
    const league = async (name: string, data: Record<string, unknown> = {}) => prisma.sportLeague.create({
      data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `${tag} ${name}`, ...data },
    });
    const pgaTour = await prisma.providerLeague.findFirstOrThrow({ where: { code: 'pga' }, select: { id: true } });
    const repository = integrationAdapters(getAppPrisma()).sportLeagues;
    const synced = await league('Synced');
    await repository.setSyncProviders(synced.id, { syncKinds: Object.values(ProviderSyncKind), providerLeagueId: pgaTour.id });
    await league('Unsynced');
    const inactive = await league('Inactive Synced');
    await repository.setSyncProviders(inactive.id, { syncKinds: Object.values(ProviderSyncKind), providerLeagueId: pgaTour.id });
    await prisma.sportLeague.update({ where: { id: inactive.id }, data: { isActive: false } });

    const rows = await integrationAdapters().sportLeagueSyncs.findEventSynced();

    expect(rows.filter((row) => row.name.startsWith(tag)).map((row) => row.name)).toEqual([`${tag} Synced`]);
  });

  it('SportLeagueSyncReader.findScoredFromProviderLeague answers the synced leagues whose scores sync reads the provider\'s league, leaving out one only its events sync reads it for, an inactive one, one with no events sync and one read from another provider league (#4125)', async () => {
    const sport = await golfSport();
    const prisma = getPrisma();
    const repository = integrationAdapters(getAppPrisma()).sportLeagues;
    const { id: providerId } = await prisma.provider.findUniqueOrThrow({ where: { code: ProviderCode.BALLDONTLIE }, select: { id: true } });
    const code = `scored-${randomUUID().slice(0, 8)}`;
    const [asked, another] = await Promise.all([code, `${code}-other`].map((each) => prisma.providerLeague.create({ data: { providerId, code: each, name: each, sportId: sport.id, webhookEventSet: 'NONE', playoffSeeds: 'NOT_SENT', quietAfterMinutes: 41, typicalGameMinutes: 243, statCorrectionHours: 17 } })));
    const league = async (kinds: ReadonlyArray<{ syncKinds: ProviderSyncKind[]; providerLeagueId: string }>) => {
      const row = await insertTestSportLeague(prisma, { sport: sport.sport, name: `Scored ${randomUUID().slice(0, 8)}`, championshipYear: 2026 });
      for (const each of kinds) await repository.setSyncProviders(row.id, each);
      return row.id;
    };
    const both = [ProviderSyncKind.EVENTS, ProviderSyncKind.SCORES];
    try {
      await expect(integrationAdapters().sportLeagueSyncs.findScoredFromProviderLeague(ProviderCode.BALLDONTLIE, code)).resolves.toBeNull();

      const scored = [await league([{ syncKinds: both, providerLeagueId: asked.id }]), await league([{ syncKinds: [ProviderSyncKind.EVENTS], providerLeagueId: another.id }, { syncKinds: [ProviderSyncKind.SCORES], providerLeagueId: asked.id }])];
      await league([{ syncKinds: [ProviderSyncKind.EVENTS], providerLeagueId: asked.id }, { syncKinds: [ProviderSyncKind.SCORES], providerLeagueId: another.id }]);
      await league([{ syncKinds: [ProviderSyncKind.SCORES], providerLeagueId: asked.id }]);
      await league([{ syncKinds: both, providerLeagueId: another.id }]);
      const inactive = await league([{ syncKinds: both, providerLeagueId: asked.id }]);
      await prisma.sportLeague.update({ where: { id: inactive }, data: { isActive: false } });

      await expect(integrationAdapters().sportLeagueSyncs.findScoredFromProviderLeague(ProviderCode.BALLDONTLIE, code)).resolves.toEqual({ provider: { id: providerId, code: ProviderCode.BALLDONTLIE }, sportLeagueIds: [...scored].sort() });
      await expect(integrationAdapters().sportLeagueSyncs.findScoredFromProviderLeague(ProviderCode.POOLMASTER, code)).resolves.toBeNull();
    } finally {
      await cleanupTestData();
      await prisma.providerLeague.deleteMany({ where: { id: { in: [asked.id, another.id] } } });
    }
  });

  it('SportLeagueSyncReader.countSyncedByProvider counts a league once for each provider any of its kinds reads, once where two kinds read the same provider, and leaves out an inactive league and one whose events no provider syncs (#4032)', async () => {
    const sport = await golfSport();
    const prisma = getPrisma();
    const repository = integrationAdapters(getAppPrisma()).sportLeagues;
    const poolmasterLeague = await prisma.providerLeague.create({ data: { provider: { connect: { code: ProviderCode.POOLMASTER } }, code: `count-${randomUUID().slice(0, 8)}`, name: 'Counted', sport: { connect: { sport: Sport.GOLF } }, webhookEventSet: 'NONE', playoffSeeds: 'NOT_SENT', quietAfterMinutes: 41, typicalGameMinutes: 243, statCorrectionHours: 17 } });
    const pgaTour = await prisma.providerLeague.findFirstOrThrow({ where: { code: 'pga' }, select: { id: true } });
    const league = async (kinds: ReadonlyArray<{ syncKinds: ProviderSyncKind[]; providerLeagueId: string }>) => {
      const row = await insertTestSportLeague(prisma, { sport: sport.sport, name: `Counted ${randomUUID().slice(0, 8)}`, championshipYear: 2026 });
      for (const each of kinds) await repository.setSyncProviders(row.id, each);
      return row;
    };
    try {
      const before = await integrationAdapters().sportLeagueSyncs.countSyncedByProvider();
      const added = async () => {
        const now = await integrationAdapters().sportLeagueSyncs.countSyncedByProvider();
        return [ProviderCode.BALLDONTLIE, ProviderCode.POOLMASTER].map((code) => (now.get(code) ?? 0) - (before.get(code) ?? 0));
      };

      await league([{ syncKinds: [ProviderSyncKind.EVENTS, ProviderSyncKind.SCORES], providerLeagueId: pgaTour.id }]);
      expect(await added()).toEqual([1, 0]);
      const twoProviders = await league([{ syncKinds: [ProviderSyncKind.EVENTS], providerLeagueId: pgaTour.id }, { syncKinds: [ProviderSyncKind.FIELD], providerLeagueId: poolmasterLeague.id }]);
      expect(await added()).toEqual([2, 1]);

      const noEvents = await league([{ syncKinds: [ProviderSyncKind.SCORES], providerLeagueId: pgaTour.id }]);
      const inactive = await league([{ syncKinds: [ProviderSyncKind.EVENTS], providerLeagueId: pgaTour.id }]);
      await prisma.sportLeague.update({ where: { id: inactive.id }, data: { isActive: false } });
      expect(await added()).toEqual([2, 1]);

      // Each league's events provider, of the leagues asked about and synced.
      await expect(integrationAdapters().sportLeagueSyncs.findEventsProviderCodes([twoProviders.id, noEvents.id, inactive.id, randomUUID()])).resolves.toEqual(new Map([[twoProviders.id, ProviderCode.BALLDONTLIE]]));
      await expect(integrationAdapters().sportLeagueSyncs.findEventsProviderCodes([])).resolves.toEqual(new Map());
    } finally {
      await cleanupTestData();
      await prisma.providerLeague.delete({ where: { id: poolmasterLeague.id } });
    }
  });

  it('SportLeagueSyncReader.findEventSynced reads each event-synced league with its own provider league\'s pace and its provider\'s, for a provider league written after the app started (#3384)', async () => {
    const sport = await golfSport();
    const prisma = getPrisma();
    const code = `pace-${randomUUID().slice(0, 8)}`;
    // Written to the database directly, as another task's createProviderLeague would.
    const providerLeague = await prisma.providerLeague.create({
      data: {
        provider: { connect: { code: ProviderCode.BALLDONTLIE } }, code, name: `Pace ${code}`, sport: { connect: { sport: Sport.GOLF } },
        webhookEventSet: 'NONE', playoffSeeds: 'NOT_SENT', quietAfterMinutes: 41, typicalGameMinutes: 243, statCorrectionHours: 17,
        syncExpectations: { create: [{ syncKind: 'SCORES', expectedGapMinutes: 15 }, { syncKind: 'FIELD', expectedGapMinutes: 60 }] },
      },
    });
    try {
      const league = await insertTestSportLeague(prisma, { sport: sport.sport, name: `Paced Tour ${code}`, championshipYear: 2026 });
      await syncLeagueTo(prisma, league.id, code);
      const provider = await prisma.provider.findUniqueOrThrow({ where: { code: ProviderCode.BALLDONTLIE }, select: { syncStart: true, hasPlayerStats: true } });

      const rows = await integrationAdapters().sportLeagueSyncs.findEventSynced();

      expect(rows.find((row) => row.id === league.id)?.providerLeaguePace).toEqual({
        isEnabled: true,
        webhookEventSet: 'NONE',
        quietAfterMinutes: 41,
        typicalGameMinutes: 243,
        statCorrectionHours: 17,
        loadExpectations: [{ syncKind: 'FIELD', expectedGapMinutes: 60 }, { syncKind: 'SCORES', expectedGapMinutes: 15 }],
        provider,
      });
    } finally {
      await cleanupTestData();
      await prisma.providerLeagueSyncExpectation.deleteMany({ where: { providerLeagueId: providerLeague.id } });
      await prisma.providerLeague.delete({ where: { id: providerLeague.id } });
    }
  });

  it('PrismaSportLeagueRepository.setSyncProviders [leaves-others] maps a league to the provider league it is set to sync from for the kinds asked, leaves its other kinds and another league\'s rows alone, then keeps the mapping when those kinds are turned off (#1997, #3288)', async () => {
    const sport = await golfSport();
    const prisma = getPrisma();
    const sportLeagues = integrationAdapters(getAppPrisma()).sportLeagues;
    const pgaTour = await prisma.providerLeague.findFirstOrThrow({ where: { code: 'pga' }, select: { id: true } });
    const league = await insertTestSportLeague(prisma, { sport: sport.sport, name: `Mapped Tour ${randomUUID().slice(0, 8)}`, championshipYear: 2026 });
    const neighbour = await insertTestSportLeague(prisma, { sport: sport.sport, name: `Neighbour Tour ${randomUUID().slice(0, 8)}`, championshipYear: 2026 });
    await sportLeagues.setSyncProviders(neighbour.id, { syncKinds: Object.values(ProviderSyncKind), providerLeagueId: pgaTour.id });
    const neighbourRows = () => prisma.sportLeagueSyncProvider.findMany({ where: { sportLeagueId: neighbour.id }, select: { syncKind: true, sportLeagueProviderMappingId: true }, orderBy: { syncKind: 'asc' } });
    const neighbourBefore = await neighbourRows();

    const written = async (...write: Parameters<typeof sportLeagues.setSyncProviders>) => {
      await sportLeagues.setSyncProviders(...write);
      return expectDefined(await integrationAdapters().sportLeagueSyncs.findSyncProvidersOf(league.id), 'the league just written');
    };
    const synced = await written(league.id, { syncKinds: [ProviderSyncKind.EVENTS, ProviderSyncKind.SCORES], providerLeagueId: pgaTour.id });
    const again = await written(league.id, { syncKinds: [ProviderSyncKind.FIELD], providerLeagueId: pgaTour.id });
    const scoresOff = await written(league.id, { syncKinds: [ProviderSyncKind.SCORES], providerLeagueId: null });

    expect(eventsMappingOf(synced)).toMatchObject({
      providerLeagueId: pgaTour.id, providerLeagueCode: 'pga', providerLeagueName: 'PGA TOUR', providerCode: 'BALLDONTLIE', providerName: 'BALLDONTLIE',
    });
    expect(synced.syncProviders.map((row) => row.syncKind)).toEqual([ProviderSyncKind.EVENTS, ProviderSyncKind.SCORES]);
    expect(again.syncProviders.map((row) => row.syncKind).sort()).toEqual([ProviderSyncKind.EVENTS, ProviderSyncKind.FIELD, ProviderSyncKind.SCORES].sort());
    expect(syncProviderOf(again, ProviderSyncKind.FIELD)?.id).toBe(eventsMappingOf(synced)?.id);
    expect(scoresOff.syncProviders.map((row) => row.syncKind).sort()).toEqual([ProviderSyncKind.EVENTS, ProviderSyncKind.FIELD].sort());
    await expect(prisma.sportLeagueProviderMapping.count({ where: { sportLeagueId: league.id } })).resolves.toBe(1);
    expect(neighbourBefore).toHaveLength(Object.values(ProviderSyncKind).length);
    await expect(neighbourRows()).resolves.toEqual(neighbourBefore);
  });

  it('refuses selecting a mapping that belongs to another league, by the composite key to its own mappings', async () => {
    const sport = await golfSport();
    const prisma = getPrisma();
    const sportLeagues = integrationAdapters(getAppPrisma()).sportLeagues;
    const pgaTour = await prisma.providerLeague.findFirstOrThrow({ where: { code: 'pga' }, select: { id: true } });
    const tag = randomUUID().slice(0, 8);
    const mapped = await insertTestSportLeague(getPrisma(), { sport: sport.sport, name: `Owner ${tag}`, championshipYear: 2026 });
    const other = await insertTestSportLeague(getPrisma(), { sport: sport.sport, name: `Other ${tag}`, championshipYear: 2026 });
    await sportLeagues.setSyncProviders(mapped.id, { syncKinds: Object.values(ProviderSyncKind), providerLeagueId: pgaTour.id });
    const mapping = eventsMappingOf(expectDefined(await integrationAdapters().sportLeagueSyncs.findSyncProvidersOf(mapped.id), 'the league just written'));

    await expect(selectSyncProvider(prisma, other.id, mapping?.id ?? null)).rejects.toThrow();
  });
});

// #2003, #2010 — a SportEvent is one sport league's, played in one Season of that league.
describe('SportEventRepository — sport league and Season', () => {
  async function tour(name: string) {
    const sport = await golfSport();
    return insertTestSportLeague(getPrisma(), { sport: sport.sport, name, championshipYear: 2026 });
  }

  async function edition(sportLeagueId: string, championshipYear: number, tag: string) {
    return createEvent(tag, await inSeason(sportLeagueId, championshipYear));
  }

  it('narrows by sport league and by Season, reads the sport league and Season back, and counts per sport league with zeros', async () => {
    const [pga, lpga, empty] = [await tour('PGA Tour'), await tour('LPGA-style Tour'), await tour('Empty Tour')];
    const masters2025 = await edition(pga.id, 2025, 'masters-2025');
    const masters2026 = await edition(pga.id, 2026, 'masters-2026');
    await edition(lpga.id, 2026, 'us-open-2026');
    const events = integrationOwners().events.sportEvents;

    expect((await getPrisma().sportEvent.findMany({ where: { sportLeagueId: pga.id }, select: { id: true } })).map((row) => row.id).sort()).toEqual([masters2025.id, masters2026.id].sort());
    await expect(events.findContestEvents([masters2025.id])).resolves.toMatchObject([{
      sportLeagueSeasonId: masters2025.sportLeagueSeasonId, championshipYear: 2025, sportLeagueId: pga.id,
    }]);
    expect(await events.countBySportLeagues([pga.id, lpga.id, empty.id])).toEqual(new Map([[pga.id, 2], [lpga.id, 1], [empty.id, 0]]));
  });

  // #2010 — an event's Season is its own sport league's: the composite key refuses a Season of
  // another league, so no read has to check the two agree.
  it('refuses an event whose Season is another sport league\'s, and stores the event in its own league\'s Season', async () => {
    const [pga, lpga] = [await tour('PGA Tour'), await tour('LPGA-style Tour')];
    const lpgaSeasonId = await fixtureSeasonId(getPrisma(), lpga.id, 2026);

    // The row alone, before any slot: the key refuses it whatever slot it would be put in.
    await expect(eventOnNoSlot(getPrisma(), { name: 'Catalog crossed', startDate: new Date('2026-05-07T12:00:00.000Z'), sportLeagueId: pga.id, sportLeagueSeasonId: lpgaSeasonId })).rejects.toMatchObject({ code: 'P2003' });
    await expect(edition(pga.id, 2026, 'own')).resolves.toMatchObject({ sportLeagueId: pga.id, sportLeagueSeasonId: await fixtureSeasonId(getPrisma(), pga.id, 2026) });
    await expect(getPrisma().sportEvent.count({ where: { sportLeagueId: { in: [pga.id, lpga.id] } } })).resolves.toBe(1);
  });
});

describe('SportLeagueParticipantRepository — a sport league\'s roster (#1853)', () => {
  async function setup() {
    const sport = await golfSport();
    const suffix = randomUUID().slice(0, 8);
    const pga = await insertTestSportLeague(getPrisma(), { sport: sport.sport, name: `Roster Tour ${suffix}`, championshipYear: 2026 });
    const lpga = await insertTestSportLeague(getPrisma(), { sport: sport.sport, name: `Roster Women's Tour ${suffix}`, championshipYear: 2026 });
    const [ben, al, cy] = [
      await createLeagueParticipant(pga.id, 'Ben'),
      await createLeagueParticipant(pga.id, 'Al'),
      await createLeagueParticipant(pga.id, 'Cy'),
    ];
    const nelly = await createLeagueParticipant(lpga.id, 'Nelly');
    return { pga, lpga, ben, al, cy, nelly, participants: integrationOwners().participants.participants };
  }

  it('lists only the league\'s own participants, best rank first, unranked last, then by name, and counts each league\'s', async () => {
    const { pga, lpga, cy, participants } = await setup();
    await participants.updateRankings(pga.id, [{ participantId: cy.id, ranking: 1 }]);

    const rows = await participants.findBySportLeague(pga.id);

    expect(rows.map((row) => [row.name, row.ranking])).toEqual([['Cy', 1], ['Al', null], ['Ben', null]]);
    const none = randomUUID();
    expect(await participants.countBySportLeagues([pga.id, lpga.id, none])).toEqual(new Map([[pga.id, 3], [lpga.id, 1], [none, 0]]));
  });

  it('re-ranks all or nothing: a participant of another league leaves every ranking as it was', async () => {
    const { pga, ben, nelly, participants } = await setup();

    await expect(participants.updateRankings(pga.id, [
      { participantId: ben.id, ranking: 7 },
      { participantId: nelly.id, ranking: 8 },
    ])).rejects.toThrow();

    await expect(participants.findById(ben.id)).resolves.toMatchObject({ ranking: null });
    await expect(participants.findById(nelly.id)).resolves.toMatchObject({ ranking: null });
  });

  it('re-ranks several participants at once, the later of two rankings for one participant winning', async () => {
    const { pga, ben, al, participants } = await setup();

    await participants.updateRankings(pga.id, [
      { participantId: ben.id, ranking: 2 },
      { participantId: al.id, ranking: 1 },
      { participantId: ben.id, ranking: 3 },
    ]);

    expect((await participants.findBySportLeague(pga.id)).map((row) => [row.name, row.ranking])).toEqual([['Al', 1], ['Ben', 3], ['Cy', null]]);
  });

});

describe('PrismaSportEventRepository event lists (#2983)', () => {
  /** Golf events across two leagues, one switched off, two Seasons and four statuses, and one basketball event. */
  async function catalog() {
    const prisma = getPrisma();
    const tag = randomUUID().slice(0, 8);
    const sport = await golfSport();
    const active = await insertTestSportLeague(prisma, { sport: sport.sport, name: `List A ${tag}`, championshipYear: 2026 });
    const inactive = await insertTestSportLeague(prisma, { sport: sport.sport, name: `List B ${tag}`, championshipYear: 2026 });
    await prisma.sportLeague.update({ where: { id: inactive.id }, data: { isActive: false } });
    const basketball = await insertTestSportLeague(prisma, { sport: Sport.BASKETBALL, name: `List C ${tag}`, championshipYear: 2026 });
    const event = async (name: string, sportLeagueId: string, championshipYear: number, iso: string, options: Pick<CatalogEvent, 'testSlot' | 'unreleased'> = {}) =>
      createEvent(name, { ...(await inSeason(sportLeagueId, championshipYear)), startsAt: new Date(iso), ...options });
    const slotted = await event('slotted', active.id, 2026, '2026-05-07T12:00:00.000Z', { testSlot: true });
    const hoops = await event('hoops', basketball.id, 2026, '2026-05-08T12:00:00.000Z');
    const draft = await event(`Zephyrine ${tag}`, active.id, 2026, '2026-05-14T12:00:00.000Z', { unreleased: true });
    const switchedOff = await event('switched off', inactive.id, 2026, '2026-05-21T12:00:00.000Z');
    const nextSeason = await playEvent(await event('next season', active.id, 2027, '2027-05-07T12:00:00.000Z'), SeasonSlotStatus.IN_PROGRESS);
    const { sportLeagueCompetitionSlotId } = await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: slotted.seasonSlotId }, select: { sportLeagueCompetitionSlotId: true } });
    const ids = [slotted, hoops, draft, switchedOff, nextSeason].map((row) => row.id);
    return {
      tag, active, slotDefinitionId: sportLeagueCompetitionSlotId, nextSeasonId: nextSeason.sportLeagueSeasonId,
      slotted: slotted.id, hoops: hoops.id, draft: draft.id, switchedOff: switchedOff.id, nextSeason: nextSeason.id,
      /** The fixture's events among those found, in the order found. */
      ours: (found: readonly { id: string }[]) => found.map((row) => row.id).filter((id) => ids.includes(id)),
    };
  }
  const events = () => integrationOwners().events.sportEvents;

  it('findDraftsWithSlotStartingWithin lists a DRAFT event with a slot starting in the window, never a released one with a slot there nor a draft with none', async () => {
    const fixture = await catalog();
    const window = { after: new Date('2026-05-01T00:00:00.000Z'), by: new Date('2026-05-20T00:00:00.000Z') };

    expect(fixture.ours(await events().findDraftsWithSlotStartingWithin(window.after, window.by))).toEqual([fixture.draft]);
    expect(fixture.ours(await events().findDraftsWithSlotStartingWithin(window.after, new Date('2026-05-10T00:00:00.000Z')))).toEqual([]);
  });
});

describe('a Season slot whose start came as a day only (#3097)', () => {
  async function dayOnlyDraft(timeZone: string, day: string) {
    const sport = await golfSport();
    const league = await insertTestSportLeague(getPrisma(), { sport: sport.sport, name: `Day only ${randomUUID().slice(0, 8)}`, championshipYear: 2026 });
    await getPrisma().sportLeague.update({ where: { id: league.id }, data: { timeZone } });
    const draft = await createEvent('day-only draft', { unreleased: true, ...(await inSeason(league.id, 2026)) });
    const { seasonSlotId } = draft;
    await dateSyncedSlot(getPrisma(), seasonSlotId, { startsAt: new Date(`${day}T00:00:00Z`), startsAtPrecision: StartPrecision.DATE, endsAt: new Date(`${day}T23:00:00Z`) });
    return { draft, seasonSlotId };
  }

  it("findDraftsWithSlotStartingWithin leaves out a draft whose only slot's day has begun in its league's time zone, though the slot has not started, and lists it while its day is still to come", async () => {
    // Tokyo's 10 May begins at 15:00 UTC on 9 May, before its stored day.
    const { draft } = await dayOnlyDraft('Asia/Tokyo', '2026-05-10');
    const listed = async (after: string) => (await integrationOwners().events.sportEvents.findDraftsWithSlotStartingWithin(new Date(after), new Date('2026-05-20T00:00:00Z'))).map((event) => event.id);

    expect(await listed('2026-05-09T14:00:00Z')).toContain(draft.id);
    expect(await listed('2026-05-09T16:00:00Z')).not.toContain(draft.id);
  });

  it('refuses a start written with no precision, and a precision with no start', async () => {
    const { seasonSlotId } = await dayOnlyDraft('UTC', '2026-05-10');

    await expect(getPrisma().sportLeagueSeasonCompetitionSlot.update({ where: { id: seasonSlotId }, data: { startsAtPrecision: null } })).rejects.toThrow(/starts_at_precision_check/u);
    await expect(getPrisma().sportLeagueSeasonCompetitionSlot.update({ where: { id: seasonSlotId }, data: { startsAt: null } })).rejects.toThrow(/starts_at_precision_check/u);
  });
});

describe('a Season slot whose end came as a day only (#3570)', () => {
  it('recordSyncedSlots stores a day-only end as DATE and a timed one as DATE_TIME, and the database refuses an end with no precision or a precision with no end', async () => {
    const { seasonSlotId } = await (async () => {
      const sport = await golfSport();
      const league = await insertTestSportLeague(getPrisma(), { sport: sport.sport, name: `Day-only end ${randomUUID().slice(0, 8)}`, championshipYear: 2026 });
      const draft = await createEvent('day-only end draft', { unreleased: true, ...(await inSeason(league.id, 2026)) });
      return { seasonSlotId: draft.seasonSlotId };
    })();
    const ends = async () => getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: seasonSlotId }, select: { endsAt: true, endsAtPrecision: true } });

    await dateSyncedSlot(getPrisma(), seasonSlotId, { startsAt: new Date('2026-05-07T00:00:00Z'), startsAtPrecision: StartPrecision.DATE, endsAt: new Date('2026-05-10T00:00:00Z'), endsAtPrecision: StartPrecision.DATE });
    expect(await ends()).toEqual({ endsAt: new Date('2026-05-10T00:00:00Z'), endsAtPrecision: StartPrecision.DATE });
    await dateSyncedSlot(getPrisma(), seasonSlotId, { startsAt: new Date('2026-05-07T11:40:00Z'), endsAt: new Date('2026-05-10T18:30:00Z') });
    expect(await ends()).toEqual({ endsAt: new Date('2026-05-10T18:30:00Z'), endsAtPrecision: StartPrecision.DATE_TIME });

    await expect(getPrisma().sportLeagueSeasonCompetitionSlot.update({ where: { id: seasonSlotId }, data: { endsAtPrecision: null } })).rejects.toThrow(/ends_at_precision_check/u);
    await expect(getPrisma().sportLeagueSeasonCompetitionSlot.update({ where: { id: seasonSlotId }, data: { endsAt: null } })).rejects.toThrow(/ends_at_precision_check/u);
  });
});

describe('PrismaSportEventRepository.findPreviousEditionIds (#2975)', () => {
  it("finds the event's edition in its league's previous Season by championship year, never an earlier one in its own Season nor one two Seasons back", async () => {
    const sport = await golfSport();
    const prisma = getPrisma();
    const league = await insertTestSportLeague(prisma, { sport: sport.sport, name: `Editions ${randomUUID().slice(0, 8)}`, championshipYear: 2026 });
    const masters = await keyedSlotDefinitionId(prisma, league.id, 'MASTERS');
    const open = await keyedSlotDefinitionId(prisma, league.id, 'OPEN');
    const inSlot = async (tag: string, championshipYear: number, definitionId: string, startDate: string) =>
      eventInSlotOf(tag, await inSeason(league.id, championshipYear), definitionId, startDate);
    await inSlot('masters 2024', 2024, masters, '2024-04-11T12:00:00.000Z');
    await inSlot('open 2025', 2025, open, '2025-07-17T12:00:00.000Z');
    await inSlot('masters test run 2026', 2026, masters, '2026-03-01T12:00:00.000Z');
    const thisYear = await inSlot('masters 2026', 2026, masters, '2026-04-09T12:00:00.000Z');
    const repository = integrationOwners().events.sportEvents;

    await expect(repository.findPreviousEditionIds(thisYear.id)).resolves.toEqual([]);

    const lastYear = await inSlot('masters 2025', 2025, masters, '2025-04-10T12:00:00.000Z');

    await expect(repository.findPreviousEditionIds(thisYear.id)).resolves.toEqual([lastYear.id]);
  });

  it('finds no previous edition for an event in no Season slot, nor for one in its league\'s first Season', async () => {
    const sport = await golfSport();
    const prisma = getPrisma();
    const league = await insertTestSportLeague(prisma, { sport: sport.sport, name: `First Season ${randomUUID().slice(0, 8)}`, championshipYear: 2026 });
    const masters = await keyedSlotDefinitionId(prisma, league.id, 'MASTERS');
    const first = await eventInSlotOf('first season', await inSeason(league.id, 2026), masters, '2026-04-09T12:00:00.000Z');
    const unslotted = await eventOnNoSlot(prisma, { ...(await inSeason(league.id, 2027)), name: 'Catalog no slot', startDate: new Date('2027-04-08T12:00:00.000Z') });
    const repository = integrationOwners().events.sportEvents;

    await expect(repository.findPreviousEditionIds(first.id)).resolves.toEqual([]);
    await expect(repository.findPreviousEditionIds(unslotted.id)).resolves.toEqual([]);
  });
});

describe('PrismaSportLeagueRepository.findAll', () => {
  async function leagues() {
    const prisma = getPrisma();
    const tag = randomUUID().slice(0, 8);
    const golf = await golfSport();
    const on = await insertTestSportLeague(prisma, { sport: golf.sport, name: `Golf on ${tag}`, championshipYear: 2026 });
    const off = await insertTestSportLeague(prisma, { sport: golf.sport, name: `Golf off ${tag}`, championshipYear: 2026 });
    await prisma.sportLeague.update({ where: { id: off.id }, data: { isActive: false } });
    const hoops = await insertTestSportLeague(prisma, { sport: Sport.BASKETBALL, name: `Hoops ${tag}`, championshipYear: 2026 });
    const ids = [on.id, off.id, hoops.id];
    return { golfSportId: golf.id, on: on.id, off: off.id, hoops: hoops.id, ours: (found: readonly { id: string }[]) => found.map((row) => row.id).filter((id) => ids.includes(id)) };
  }
  const repository = () => integrationAdapters(getAppPrisma()).sportLeagues;

  it('[every-league] lists every sport league in the platform\'s order: by sport, then the league\'s place, then name', async () => {
    const fixture = await leagues();
    // Basketball comes before golf in the sports' display order; both golf leagues are unplaced, so by name.
    expect(fixture.ours(await repository().findAll({}))).toEqual([fixture.hoops, fixture.off, fixture.on]);
  });

  it('lists leagues in the same order as every template read lists its templates\' leagues, a placed one first, then unplaced ones by name, names that differ only in case in the same order', async () => {
    const prisma = getPrisma();
    const tag = randomUUID().slice(0, 8);
    const golf = await golfSport();
    const unplacedB = await insertTestSportLeague(prisma, { sport: golf.sport, name: `Order B ${tag}`, championshipYear: 2026 });
    // A sport's league names are unique, so the nearest to a tie is two that differ only in case: the
    // database's collation orders them, the same way in both reads.
    const tieOne = await insertTestSportLeague(prisma, { sport: golf.sport, name: `Order A ${tag}`, championshipYear: 2026 });
    const tieTwo = await insertTestSportLeague(prisma, { sport: golf.sport, name: `order a ${tag}`, championshipYear: 2026 });
    const placed = await insertTestSportLeague(prisma, { sport: golf.sport, name: `Order Z ${tag}`, championshipYear: 2026 });
    await prisma.sportLeague.update({ where: { id: placed.id }, data: { displayOrder: 1 } });
    const ids = [unplacedB.id, tieOne.id, tieTwo.id, placed.id];
    for (const sportLeagueId of ids) {
      await prisma.contestConfigTemplate.create({
        data: {
          scoringConfigurationId: await newTemplateScoringConfigurationId(prisma),
          rulesConfigurationId: await newTemplateRulesConfigurationId(prisma, testRules('TIERED')),
          sportLeagueId, contestType: 'TIERED', coverageMode: 'FROM_SLOT', active: true, name: 'Order', description: 'Order', sortOrder: 1, templateKey: `order-${randomUUID()}`,
        },
      });
    }
    const ours = (found: readonly string[]) => found.filter((id, at) => ids.includes(id) && found.indexOf(id) === at);

    const leagueOrder = ours((await repository().findAll({ sportId: golf.id })).map((row) => row.id));
    const templateOrder = ours((await integrationAdapters().contestSetups.findSetupCatalogEntries()).map((row) => row.sportLeagueId));

    // A template, or a place among its sport's leagues, keeps a league from the cleanup: this test's go.
    await prisma.contestConfigTemplate.deleteMany({ where: { sportLeagueId: { in: ids } } });
    await prisma.sportLeague.update({ where: { id: placed.id }, data: { displayOrder: null } });

    expect(leagueOrder[0]).toBe(placed.id);
    expect(new Set(leagueOrder)).toEqual(new Set(ids));
    expect(templateOrder).toEqual(leagueOrder);
  });

  it('[one-sport] lists the named sport\'s leagues and leaves another sport\'s out', async () => {
    const fixture = await leagues();
    expect(fixture.ours(await repository().findAll({ sportId: fixture.golfSportId }))).toEqual([fixture.off, fixture.on]);
  });
});

describe('PrismaSportLeagueRepository.edit', () => {
  it('[leaves-others] writes the named sport league\'s details given and nothing of its switch, leaving every other sport league as it was', async () => {
    const prisma = getPrisma();
    const tag = randomUUID().slice(0, 8);
    const golf = await golfSport();
    const target = await insertTestSportLeague(prisma, { sport: golf.sport, name: `Rename ${tag}`, championshipYear: 2026 });
    const other = await insertTestSportLeague(prisma, { sport: golf.sport, name: `Kept ${tag}`, championshipYear: 2026 });
    const repository = eachCallAsWriteRoute(integrationAdapters(getAppPrisma()).sportLeagues, ['edit']);

    await expect(repository.edit(target.id, { name: `Renamed ${tag}`, autoReleaseDaysBeforeStart: 3 }))
      .resolves.toMatchObject({ id: target.id, name: `Renamed ${tag}`, autoReleaseDaysBeforeStart: 3, isActive: true });
    await expect(prisma.sportLeague.findUniqueOrThrow({ where: { id: other.id } }))
      .resolves.toMatchObject({ name: `Kept ${tag}`, autoReleaseDaysBeforeStart: 7, isActive: true });
  });
});

describe('PrismaSportLeagueRepository.setActive', () => {
  it('[leaves-others] switches the named sport league on or off and answers it, leaving every other sport league as it was', async () => {
    const prisma = getPrisma();
    const tag = randomUUID().slice(0, 8);
    const golf = await golfSport();
    const target = await insertTestSportLeague(prisma, { sport: golf.sport, name: `Switch ${tag}`, championshipYear: 2026 });
    const other = await insertTestSportLeague(prisma, { sport: golf.sport, name: `Bystander ${tag}`, championshipYear: 2026 });
    const repository = eachCallAsWriteRoute(integrationAdapters(getAppPrisma()).sportLeagues, ['setActive']);

    await expect(repository.setActive(target.id, false)).resolves.toMatchObject({ id: target.id, isActive: false, name: `Switch ${tag}` });
    await expect(prisma.sportLeague.findUniqueOrThrow({ where: { id: other.id } })).resolves.toMatchObject({ isActive: true });

    await expect(repository.setActive(target.id, true)).resolves.toMatchObject({ id: target.id, isActive: true });
    await expect(prisma.sportLeague.findUniqueOrThrow({ where: { id: other.id } })).resolves.toMatchObject({ isActive: true, name: `Bystander ${tag}` });
  });

  it('writes nothing when the sport league is already switched that way, keeping its updatedAt', async () => {
    const prisma = getPrisma();
    const golf = await golfSport();
    const league = await insertTestSportLeague(prisma, { sport: golf.sport, name: `Already on ${randomUUID().slice(0, 8)}`, championshipYear: 2026 });
    const before = await prisma.sportLeague.findUniqueOrThrow({ where: { id: league.id } });
    const repository = eachCallAsWriteRoute(integrationAdapters(getAppPrisma()).sportLeagues, ['setActive']);

    await expect(repository.setActive(league.id, true)).resolves.toMatchObject({ id: league.id, isActive: true });

    await expect(prisma.sportLeague.findUniqueOrThrow({ where: { id: league.id } })).resolves.toMatchObject({ isActive: true, updatedAt: before.updatedAt });
  });
});

describe('SportLeagueSyncReader.findOurKeysProviderIds', () => {
  it('answers the providers naming our keys that the league\'s syncs read, once each, and none for a league that syncs only from a feed', async () => {
    const prisma = getPrisma();
    const golf = await golfSport();
    const [ours, fed] = await Promise.all(['Our keys', 'Fed'].map((name) => insertTestSportLeague(prisma, { sport: golf.sport, name: `${name} ${randomUUID().slice(0, 8)}`, championshipYear: 2026 })));
    const poolmaster = await prisma.provider.findUniqueOrThrow({ where: { code: ProviderCode.POOLMASTER }, select: { id: true } });
    const code = `ours-${ours.id.slice(0, 8)}`;
    const document = await prisma.providerLeague.create({
      data: { providerId: poolmaster.id, code, name: code, sportId: golf.id, webhookEventSet: 'NONE', playoffSeeds: 'NOT_SENT', quietAfterMinutes: 240, typicalGameMinutes: 300, statCorrectionHours: 120 },
      select: { id: true },
    });
    await syncLeagueTo(prisma, ours.id, code, ProviderCode.POOLMASTER);
    await syncLeagueTo(prisma, fed.id, 'pga');
    const { sportLeagueSyncs } = integrationAdapters();

    await expect(sportLeagueSyncs.findOurKeysProviderIds(ours.id)).resolves.toEqual([poolmaster.id]);
    await expect(sportLeagueSyncs.findOurKeysProviderIds(fed.id)).resolves.toEqual([]);
    await prisma.sportLeagueSyncProvider.deleteMany({ where: { sportLeagueId: ours.id } });
    await prisma.sportLeagueProviderMapping.deleteMany({ where: { sportLeagueId: ours.id } });
    await prisma.providerLeague.delete({ where: { id: document.id } });
  });
});

describe('ProviderSettingsRepository.findNames', () => {

  it('names each provider asked about by its row id, leaving out an id no row has', async () => {
    const providers = integrationOwners().ingestion.providerSettings;

    await expect(providers.findNames([BALLDONTLIE_TEST_PROVIDER_ID, randomUUID()])).resolves.toEqual(new Map([[BALLDONTLIE_TEST_PROVIDER_ID, 'BALLDONTLIE']]));
    await expect(providers.findNames([])).resolves.toEqual(new Map());
  });

});

describe('removing a test slot and an unused sport league', () => {
  it('[leaves-others] PrismaSportEventRepository.delete, then PrismaSportLeagueSeasonRepository.deleteTestSlot, remove a test slot\'s event and the slot, keeping every participant its field held, on another field or on none, and every row of the other event (#3871)', async () => {
    const prisma = getPrisma();
    const event = await createEvent('test slot', { testSlot: true });
    const other = await createEvent('other field');
    const slotId = event.seasonSlotId;
    const participant = (name: string) => prisma.sportLeagueParticipant.create({ data: { sportLeagueId: event.sportLeagueId, name: `${name} ${randomUUID().slice(0, 6)}`, participantType: 'INDIVIDUAL' } });
    const [onlyHere, alsoThere, synced] = [await participant('Only here'), await participant('Also there'), await participant('Synced')];
    await prisma.sportEventParticipant.createMany({ data: [
      { sportEventId: event.id, participantId: onlyHere.id },
      { sportEventId: event.id, participantId: alsoThere.id },
      { sportEventId: event.id, participantId: synced.id },
      { sportEventId: other.id, participantId: alsoThere.id },
    ] });
    const otherBefore = await eventRows(other.id);

    await asWriteRoute(async () => {
      await integrationOwners().events.sportEvents.delete(event.id, []);
      await integrationOwners().sportCatalog.sportLeagueSeasons.deleteTestSlot(slotId);
    });
    expect(await eventRows(other.id)).toEqual(otherBefore);

    await expect(prisma.sportEvent.findUnique({ where: { id: event.id } })).resolves.toBeNull();
    await expect(prisma.sportLeagueSeasonCompetitionSlot.findUnique({ where: { id: slotId } })).resolves.toBeNull();
    const left = await prisma.sportLeagueParticipant.findMany({ where: { id: { in: [onlyHere.id, alsoThere.id, synced.id] } }, select: { id: true } });
    expect(left.map((row) => row.id).sort()).toEqual([onlyHere.id, alsoThere.id, synced.id].sort());
  });

  it('[leaves-others] PrismaSportLeagueSeasonRepository.deleteTestSlot removes a test slot that has no event, and never a synced slot', async () => {
    const prisma = getPrisma();
    const event = await createEvent('slot only', { testSlot: true });
    const testSlot = event.seasonSlotId;
    const syncedSlot = (await createEvent('synced slot')).seasonSlotId;
    await prisma.sportEventSlot.deleteMany({ where: { sportLeagueSeasonCompetitionSlotId: testSlot } });
    const seasons = eachCallAsWriteRoute(integrationOwners().sportCatalog.sportLeagueSeasons, ['deleteTestSlot']);

    await seasons.deleteTestSlot(testSlot);
    await seasons.deleteTestSlot(syncedSlot);

    const slots = await prisma.sportLeagueSeasonCompetitionSlot.findMany({ where: { id: { in: [testSlot, syncedSlot] } }, select: { id: true } });
    expect(slots).toEqual([{ id: syncedSlot }]);
  });

  it('[leaves-others] PrismaSportLeagueRepository.delete deletes a sport league with its Seasons, leaving another\'s, and lockForDelete answers whether there is one', async () => {
    const sport = await golfSport();
    const unused = await insertTestSportLeague(getPrisma(), { sport: sport.sport, name: `Unused ${randomUUID()}`, championshipYear: 2026 });
    const other = await insertTestSportLeague(getPrisma(), { sport: sport.sport, name: `Other ${randomUUID()}`, championshipYear: 2026 });
    const leagues = eachCallAsWriteRoute(integrationAdapters(getAppPrisma()).sportLeagues, ['delete', 'lockForDelete']);
    const seasonRowsOf = async (sportLeagueId: string) => ({
      slots: await getPrisma().sportLeagueSeasonCompetitionSlot.findMany({ where: { sportLeagueId }, orderBy: { id: 'asc' } }),
      competitions: await getPrisma().sportLeagueSeasonCompetition.findMany({ where: { sportLeagueId }, orderBy: { id: 'asc' } }),
      phases: await getPrisma().sportLeagueSeasonPhase.findMany({ where: { sportLeagueId }, orderBy: { id: 'asc' } }),
    });
    const otherBefore = await seasonRowsOf(other.id);

    await expect(leagues.lockForDelete(unused.id)).resolves.toBe(true);
    await expect(leagues.lockForDelete(randomUUID())).resolves.toBe(false);
    await leagues.delete(unused.id);

    expect(await seasonRowsOf(other.id)).toEqual(otherBefore);
    const left = await getPrisma().sportLeague.findMany({ where: { id: { in: [unused.id, other.id] } }, select: { id: true } });
    expect(left).toEqual([{ id: other.id }]);
    await expect(getPrisma().sportLeagueSeason.count({ where: { sportLeagueId: unused.id } })).resolves.toBe(0);
  });


  it('ContestSetupRepository.countSetupsOfSportLeague, EventPageRepository.countOfSportLeague and CupRepository.countOfSportLeague each count the rows that keep the sport league, and none for a league with none', async () => {
    const prisma = getPrisma();
    const sport = await golfSport();
    const unused = await insertTestSportLeague(prisma, { sport: sport.sport, name: `Unused ${randomUUID()}`, championshipYear: 2026 });
    const paged = await prisma.eventPage.findFirstOrThrow({ select: { sportLeagueId: true } });
    const ofLeague = { where: { sportLeagueId: paged.sportLeagueId } };
    const { contestSetups, eventPages, cups } = integrationAdapters(getAppPrisma());
    const countsOf = async (sportLeagueId: string) => [await contestSetups.countSetupsOfSportLeague(sportLeagueId), await eventPages.countOfSportLeague(sportLeagueId), await cups.countOfSportLeague(sportLeagueId)];

    const counted = await countsOf(paged.sportLeagueId);

    expect(counted).toEqual([await prisma.contestConfigTemplate.count(ofLeague), await prisma.eventPage.count(ofLeague), await prisma.cup.count(ofLeague)]);
    expect(counted[0]).toBeGreaterThan(0);
    expect(counted[1]).toBeGreaterThan(0);
    await expect(countsOf(unused.id)).resolves.toEqual([0, 0, 0]);
  });

  it('refuses a root admin\'s delete of a sport league a participant is in with 409 SPORT_LEAGUE_IN_USE, keeping its Season rows, and deletes it once nothing uses it', async () => {
    const sport = await golfSport();
    const league = await insertTestSportLeague(getPrisma(), { sport: sport.sport, name: `Used ${randomUUID()}`, championshipYear: 2026 });
    await createLeagueParticipant(league.id, 'Kept Golfer');
    const admin = await createTestUser({ isRootAdmin: true });
    const remove = () => getApp().inject({ method: 'DELETE', url: `/api/v1/sport-leagues/${league.id}`, headers: withoutJsonBodyHeaders(admin.headers) });

    const refused = await remove();

    const { error } = zErrorEnvelope.parse(refused.json());
    expect([refused.statusCode, error.code]).toEqual([409, 'SPORT_LEAGUE_IN_USE']);
    await expect(getPrisma().sportLeagueSeason.count({ where: { sportLeagueId: league.id } })).resolves.toBe(1);
    await getPrisma().sportLeagueParticipant.deleteMany({ where: { sportLeagueId: league.id } });
    expect((await remove()).statusCode).toBe(204);
    await expect(getPrisma().sportLeague.count({ where: { id: league.id } })).resolves.toBe(0);
  });
});

describe('SportLeagueParticipantRepository — reads and writes', () => {

  it('reads a participant by id, and updates only the fields given', async () => {
    const sport = await golfSport();
    const participants = eachCallAsWriteRoute(integrationOwners().participants.participants, ['edit']);

    const created = await getPrisma().sportLeagueParticipant.create({ data: {
      sportLeagueId: await participantLeagueId(getPrisma(), sport.id),
      ranking: 12,
      name: 'Ludvig Aberg',
      participantType: 'INDIVIDUAL',
      nationality: 'SWE',
      abbreviation: 'ABG',
      status: 'ACTIVE',
    } });
    const updated = await participants.edit(created.id, { ranking: 3 }, []);

    expect(updated).toEqual(expect.objectContaining({
      id: created.id,
      name: 'Ludvig Aberg',
      status: 'ACTIVE',
      ranking: 3,
      nationality: 'SWE',
      abbreviation: 'ABG',
    }));
    await expect(participants.findById(created.id)).resolves.toEqual(updated);
    await expect(participants.findById(randomUUID())).resolves.toBeNull();
  });

  it('edits the short name and ranking it is given, and writes the facts an override may hold only through writeFacts, reading the participant back as saved', async () => {
    const sport = await golfSport();
    const participants = eachCallAsWriteRoute(integrationOwners().participants.participants, ['edit', 'writeFacts']);
    const created = await getPrisma().sportLeagueParticipant.create({ data: {
      sportLeagueId: await participantLeagueId(getPrisma(), sport.id), ranking: null, name: 'Old Name', participantType: 'INDIVIDUAL', status: 'ACTIVE',
    } });

    await participants.edit(created.id, { shortName: 'N. Name', ranking: 4 }, []);
    await participants.writeFacts({
      participantId: created.id,
      values: { name: 'New Name', firstName: 'New', lastName: 'Name', nationality: 'USA', status: 'INACTIVE' },
      enterableFacts: { source: { kind: 'FEED', providerCode: ProviderCode.BALLDONTLIE }, at: new Date('2026-05-01T00:00:00.000Z'), overrideEffects: [] },
      jobs: [],
    });
    const updated = await participants.findById(created.id);

    expect(updated).toEqual(expect.objectContaining({
      name: 'New Name', firstName: 'New', lastName: 'Name', shortName: 'N. Name', nationality: 'USA',
      status: 'INACTIVE', ranking: 4,
    }));
    await expect(participants.findById(created.id)).resolves.toEqual(updated);
  });

  it('[leaves-others] PrismaSportLeagueParticipantRepository.delete removes the participant with its provider identities, leaving another\'s; PrismaSportLeagueParticipantRepository.lockForDelete says whether the row is there', async () => {
    const sport = await golfSport();
    const { participants, participantProviderMappings } = integrationOwners().participants;
    const [gone, stays] = [await createParticipant(sport.id, 'Gone Golfer'), await createParticipant(sport.id, 'Staying Golfer')];
    for (const participant of [gone, stays]) {
      await asWriteRoute(() => participantProviderMappings.bind({ providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'INDIVIDUAL', externalId: `feed-${participant.id}`, participantId: participant.id, sportLeagueId: participant.sportLeagueId, mappedAt: new Date('2026-05-01T00:00:00.000Z') }));
    }

    await expect(asWriteRoute(async () => {
      const found = await participants.lockForDelete(gone.id);
      await participants.delete(gone.id);
      return found;
    })).resolves.toBe(true);
    await expect(asWriteRoute(() => participants.lockForDelete(gone.id))).resolves.toBe(false);

    await expect(participants.findById(gone.id)).resolves.toBeNull();
    await expect(participants.findById(stays.id)).resolves.toEqual(expect.objectContaining({ id: stays.id }));
    await expect(participantProviderMappings.hasMapping(gone.id)).resolves.toBe(false);
    await expect(participantProviderMappings.hasMapping(stays.id)).resolves.toBe(true);
  });

  it('PrismaSportEventParticipantRepository.countByParticipant counts the event fields a participant is on, and none for one on no field', async () => {
    const sport = await golfSport();
    const [free, fielded] = [await createParticipant(sport.id, 'Free Golfer'), await createParticipant(sport.id, 'Fielded Golfer')];
    const event = await createEvent('count-fields');
    await getPrisma().sportEventParticipant.create({ data: { sportEventId: event.id, participantId: fielded.id } });
    const { sportEventParticipants } = integrationAdapters();

    await expect(sportEventParticipants.countByParticipant(fielded.id)).resolves.toBe(1);
    await expect(sportEventParticipants.countByParticipant(free.id)).resolves.toBe(0);
  });

  it('PrismaSportLeagueParticipantRepository.findIdsInLeague answers which of the ids are participants of the league, leaving out another league\'s and an unknown id', async () => {
    const sport = await golfSport();
    const mine = await createParticipant(sport.id, 'Own Golfer');
    const other = await insertTestSportLeague(getPrisma(), { sport: sport.sport, name: 'Other id league', championshipYear: 2026 });
    const elsewhere = await createLeagueParticipant(other.id, 'Elsewhere Golfer');
    const { participants } = integrationOwners().participants;

    await expect(participants.findIdsInLeague(mine.sportLeagueId, [mine.id, elsewhere.id, randomUUID()])).resolves.toEqual(new Set([mine.id]));
    await expect(participants.findIdsInLeague(mine.sportLeagueId, [])).resolves.toEqual(new Set());
  });

  it('PrismaSportLeagueParticipantRepository.findNamesInOrder answers the named participants alone in name order, and PrismaSportLeagueParticipantProviderMappingRepository.findTeamFeedIds each team\'s id at the mapping\'s provider, the lowest where it has two, and nothing for a player or a team only another provider knows, where PrismaSportLeagueParticipantProviderMappingRepository.findEveryTeamFeedId gives both ids', async () => {
    const prisma = getPrisma();
    const league = await insertTestSportLeague(prisma, { sport: Sport.BASKETBALL, name: 'Feed ids league', championshipYear: 2026 });
    const mappingId = await syncLeagueTo(prisma, league.id, 'nba');
    const [zebras, aces, others, player] = [await createLeagueParticipant(league.id, 'Zebras'), await createLeagueParticipant(league.id, 'Aces'), await createLeagueParticipant(league.id, 'Others'), await createLeagueParticipant(league.id, 'Player')];
    const { id: otherProviderId } = await prisma.provider.findUniqueOrThrow({ where: { code: ProviderCode.POOLMASTER }, select: { id: true } });
    const mapped = (participantId: string, externalId: string, over: { providerId?: string; participantType?: 'TEAM' | 'INDIVIDUAL' } = {}) => ({ participantId, sportLeagueId: league.id, providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'TEAM' as const, externalId, ...over });
    await prisma.sportLeagueParticipantProviderMapping.createMany({
      data: [mapped(zebras.id, 'team-9'), mapped(zebras.id, 'team-3'), mapped(aces.id, 'team-1'), mapped(others.id, 'team-5', { providerId: otherProviderId }), mapped(player.id, 'player-1', { participantType: 'INDIVIDUAL' })],
    });
    const { participants, participantProviderMappings } = integrationOwners().participants;

    await expect(participants.findNamesInOrder([zebras.id, aces.id, randomUUID()])).resolves.toEqual([{ id: aces.id, name: 'Aces' }, { id: zebras.id, name: 'Zebras' }]);
    await expect(participantProviderMappings.findTeamFeedIds([zebras.id, aces.id, others.id, player.id], mappingId)).resolves.toEqual(new Map([[zebras.id, 'team-3'], [aces.id, 'team-1']]));
    await expect(participantProviderMappings.findTeamFeedIds([], mappingId)).resolves.toEqual(new Map());
    // A conference's teams are told by every id: a feed's game may name either of the two.
    expect((await participantProviderMappings.findEveryTeamFeedId([zebras.id, aces.id, others.id, player.id], mappingId)).map((row) => [row.participantId, row.externalId]).sort((left, right) => (expectDefined(left[1]) < expectDefined(right[1]) ? -1 : 1)))
      .toEqual([[aces.id, 'team-1'], [zebras.id, 'team-3'], [zebras.id, 'team-9']]);
    await expect(participantProviderMappings.findEveryTeamFeedId([], mappingId)).resolves.toEqual([]);
  });

  it('PrismaSportLeagueParticipantProviderMappingRepository.bind: binds a provider identity once per sport league: binding it again in the league moves it, binding it in another league adds a second, and a league lookup finds only its own', async () => {
    const sport = await golfSport();
    const mappings = eachCallAsWriteRoute(integrationOwners().participants.participantProviderMappings, ['bind']);
    const [first, second] = [await createParticipant(sport.id, 'First'), await createParticipant(sport.id, 'Second')];
    const lcs = await insertTestSportLeague(getPrisma(), { sport: sport.sport, name: 'Other league', championshipYear: 2026 });
    const elsewhere = await createLeagueParticipant(lcs.id, 'First elsewhere');
    const identity = { providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'INDIVIDUAL' as const, externalId: 'feed-42' };

    await mappings.bind({ ...identity, participantId: first.id, sportLeagueId: first.sportLeagueId, mappedAt: new Date('2026-05-01T00:00:00.000Z') });
    const moved = await mappings.bind({ ...identity, participantId: second.id, sportLeagueId: second.sportLeagueId, mappedAt: new Date('2026-05-02T00:00:00.000Z') });
    await mappings.bind({ ...identity, participantId: elsewhere.id, sportLeagueId: lcs.id, mappedAt: new Date('2026-05-03T00:00:00.000Z') });

    expect(moved).toMatchObject({ participantId: second.id, externalId: 'feed-42', participantType: 'INDIVIDUAL' });
    await expect(mappings.findByParticipant(first.id)).resolves.toEqual([]);
    await expect(mappings.findByProviderAndSportLeague(BALLDONTLIE_TEST_PROVIDER_ID, second.sportLeagueId)).resolves.toEqual([
      expect.objectContaining({ participantId: second.id, externalId: 'feed-42', mappedAt: new Date('2026-05-02T00:00:00.000Z') }),
    ]);
    await expect(mappings.findByProviderAndSportLeague(BALLDONTLIE_TEST_PROVIDER_ID, lcs.id)).resolves.toEqual([expect.objectContaining({ participantId: elsewhere.id })]);
    await expect(mappings.findByParticipant(second.id)).resolves.toEqual([expect.objectContaining({ participantId: second.id, externalId: 'feed-42' })]);
    await expect(mappings.findByParticipant(elsewhere.id)).resolves.toEqual([expect.objectContaining({ participantId: elsewhere.id, externalId: 'feed-42' })]);
  });

  it('keeps a team and a player of one league apart when the feed gives them the same raw id, since a mapping is unique per participant type', async () => {
    const sport = await golfSport();
    const mappings = eachCallAsWriteRoute(integrationOwners().participants.participantProviderMappings, ['bind']);
    const [team, player] = [await createParticipant(sport.id, 'Raw Team'), await createParticipant(sport.id, 'Raw Player')];
    const raw = { providerId: BALLDONTLIE_TEST_PROVIDER_ID, externalId: '17', mappedAt: new Date('2026-05-01T00:00:00.000Z') };

    await mappings.bind({ ...raw, participantType: 'TEAM', participantId: team.id, sportLeagueId: team.sportLeagueId });
    await mappings.bind({ ...raw, participantType: 'INDIVIDUAL', participantId: player.id, sportLeagueId: player.sportLeagueId });

    await expect(mappings.findByParticipant(team.id)).resolves.toEqual([expect.objectContaining({ participantType: 'TEAM' })]);
    await expect(mappings.findByParticipant(player.id)).resolves.toEqual([expect.objectContaining({ participantType: 'INDIVIDUAL' })]);
  });

  it('binds nothing and answers null for a provider id that names no Provider row', async () => {
    const sport = await golfSport();
    const mappings = eachCallAsWriteRoute(integrationOwners().participants.participantProviderMappings, ['bind']);
    const participant = await createParticipant(sport.id, 'Unknown Provider');

    await expect(mappings.bind({
      providerId: randomUUID(), participantType: 'INDIVIDUAL', externalId: 'feed-x', participantId: participant.id, sportLeagueId: participant.sportLeagueId, mappedAt: new Date(),
    })).resolves.toBeNull();
    await expect(mappings.findByParticipant(participant.id)).resolves.toEqual([]);
  });

  it('PrismaSportLeagueParticipantProviderMappingRepository.findByExternalIdsInLeague: finds the provider ids asked for of that league\'s own participants only, though another league has the same feed id (#2165)', async () => {
    const sport = await golfSport();
    const mappings = eachCallAsWriteRoute(integrationOwners().participants.participantProviderMappings, ['bind']);
    const [mine, unasked] = [await createParticipant(sport.id, 'Polled'), await createParticipant(sport.id, 'Not asked')];
    const other = await insertTestSportLeague(getPrisma(), { sport: sport.sport, name: 'Other polled league', championshipYear: 2026 });
    const elsewhere = await createLeagueParticipant(other.id, 'Polled elsewhere');
    const mappedAt = new Date('2026-05-01T00:00:00.000Z');
    await mappings.bind({ providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'INDIVIDUAL', externalId: 'poll-1', participantId: mine.id, sportLeagueId: mine.sportLeagueId, mappedAt });
    await mappings.bind({ providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'INDIVIDUAL', externalId: 'poll-2', participantId: unasked.id, sportLeagueId: unasked.sportLeagueId, mappedAt });
    await mappings.bind({ providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'INDIVIDUAL', externalId: 'poll-1', participantId: elsewhere.id, sportLeagueId: other.id, mappedAt });

    await expect(mappings.findByExternalIdsInLeague(mine.sportLeagueId, ProviderCode.BALLDONTLIE, ['poll-1'])).resolves.toEqual([{ participantId: mine.id, externalId: 'poll-1' }]);
  });

  it('reads no provider identities when asked about no external ids, though the provider has some', async () => {
    const sport = await golfSport();
    const mappings = eachCallAsWriteRoute(integrationOwners().participants.participantProviderMappings, ['bind']);
    const participant = await createParticipant(sport.id, 'Unasked');
    await mappings.bind({ providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'INDIVIDUAL', externalId: 'feed-7', participantId: participant.id, sportLeagueId: participant.sportLeagueId, mappedAt: new Date('2026-05-01T00:00:00.000Z') });

    await expect(mappings.findByExternalIdsOnEvent(randomUUID(), ProviderCode.BALLDONTLIE, [])).resolves.toEqual([]);
    await expect(mappings.findByExternalIdsInLeague(participant.sportLeagueId, ProviderCode.BALLDONTLIE, [])).resolves.toEqual([]);
  });
});

describe('PrismaSportEventRepository.moveStatus', () => {
  it('[leaves-others] makes its guarded move on the event named only, leaving another event in the same status', async () => {
    const mine = await createEvent('transition mine');
    const other = await createEvent('transition other');
    const before = await eventRows(other.id);

    await expect(asWriteRoute(() => integrationOwners().events.sportEvents.moveStatus([mine.id], { from: ['SCHEDULED'], to: 'IN_PROGRESS' }))).resolves.toEqual([mine.id]);

    expect(await eventRows(other.id)).toEqual(before);
  });
});

describe('SportEvent core repositories', () => {
  it('reads an event back with its sport league, and counts participants with zeros', async () => {
    const sport = await golfSport();
    const pga = await insertTestSportLeague(getPrisma(), { sport: sport.sport, name: 'PGA Tour', championshipYear: 2026 });
    const later = await createEvent('later', { startsAt: new Date('2026-06-01T00:00:00.000Z'), ...(await inSeason(pga.id, 2026)) });
    const earlier = await playEvent(await createEvent('earlier', { startsAt: new Date('2026-05-01T00:00:00.000Z') }), SeasonSlotStatus.IN_PROGRESS);
    const golfer = await createParticipant(sport.id, 'Rory');
    await getPrisma().sportEventParticipant.create({ data: { sportEventId: later.id, participantId: golfer.id } });
    const events = integrationOwners().events.sportEvents;

    await expect(events.findRowById(later.id)).resolves.toMatchObject({ sportLeagueId: pga.id, autoLifecycleEnabled: true });
    expect(await events.countParticipants([later.id, earlier.id])).toEqual(new Map([[later.id, 1], [earlier.id, 0]]));
  });

  it('reads several events by id in one query, leaving out an unknown id, and reads none for no ids', async () => {
    const first = await createEvent('first');
    const second = await createEvent('second');
    await createEvent('unasked');
    const events = integrationOwners().events.sportEvents;

    expect((await events.findRowsByIds([first.id, second.id, randomUUID()])).map((row) => String(row.name)).sort((a, b) => a.localeCompare(b))).toEqual(['Catalog first', 'Catalog second']);
    await expect(events.findRowsByIds([])).resolves.toEqual([]);
  });

  it('summarizes each provider\'s scheduled and in-progress events of the leagues it syncs and their latest change, counting slate events with no event mapping, with an entry for every provider asked', async () => {
    // A provider's events are those it syncs (#2338): a game league's events are found by their
    // Season slots and have no event mapping, a golf event may have one; neither a test event nor
    // an event of a league synced by no provider counts.
    const sport = await golfSport();
    const synced = await insertTestSportLeague(getPrisma(), { sport: sport.sport, name: `Synced summary ${randomUUID()}`, championshipYear: 2026 });
    await syncLeagueTo(getPrisma(), synced.id, 'pga');
    const unsynced = await insertTestSportLeague(getPrisma(), { sport: sport.sport, name: `Unsynced summary ${randomUUID()}`, championshipYear: 2026 });
    const live = await playEvent(await createEvent('live', await inSeason(synced.id, 2026)), SeasonSlotStatus.IN_PROGRESS);
    const mapped = await createEvent('scheduled', await inSeason(synced.id, 2026));
    await mapEventToProvider(getPrisma(), mapped.id, { providerCode: ProviderCode.BALLDONTLIE, externalId: `catalog-scheduled-${mapped.id}` });
    await playEvent(await createEvent('done', await inSeason(synced.id, 2026)), SeasonSlotStatus.COMPLETED);
    await createEvent('test', { testSlot: true, ...(await inSeason(synced.id, 2026)) });
    await createEvent('elsewhere', await inSeason(unsynced.id, 2026));
    const touched = await getPrisma().sportEvent.update({ where: { id: live.id }, data: { name: 'Catalog live, renamed' } });

    const summary = await integrationOwners().events.sportEvents.summarizeByProviders([ProviderCode.BALLDONTLIE, ProviderCode.TEST_DATA]);

    expect([...summary.keys()]).toEqual([ProviderCode.BALLDONTLIE, ProviderCode.TEST_DATA]);
    // Other suites' synced leagues may hold events too, so count this test's leagues' share.
    const ownActive = await getPrisma().sportEvent.count({ where: { sportLeagueId: { in: [synced.id, unsynced.id] }, status: { in: ['SCHEDULED', 'IN_PROGRESS'] } } });
    expect(ownActive).toBe(4);
    // Other suites' leagues synced by either provider count as they are.
    const othersActive = (providerCode: ProviderCode) => getPrisma().sportEvent.count({
      where: {
        sportLeagueId: { notIn: [synced.id, unsynced.id] },
        status: { in: ['SCHEDULED', 'IN_PROGRESS'] },
        sportLeague: { isActive: true, syncProviders: { some: { syncKind: ProviderSyncKind.EVENTS, sportLeagueProviderMapping: { providerLeague: { provider: { code: providerCode } } } } } },
        slots: { none: { seasonSlot: { isTestData: true } } },
      },
    });
    expect(summary.get(ProviderCode.TEST_DATA)?.activeEventCount).toBe(await othersActive(ProviderCode.TEST_DATA));
    expect(summary.get(ProviderCode.BALLDONTLIE)?.activeEventCount).toBe(await othersActive(ProviderCode.BALLDONTLIE) + 2);
    expect(summary.get(ProviderCode.BALLDONTLIE)?.lastChangedAt?.getTime()).toBeGreaterThanOrEqual(touched.updatedAt.getTime());
  });

  it('summarizes every provider asked from one grouped read of their events and one read of their leagues\' sync rows, sending no statement per provider (#3150)', async () => {
    const sport = await golfSport();
    const synced = await insertTestSportLeague(getPrisma(), { sport: sport.sport, name: `Synced statements ${randomUUID()}`, championshipYear: 2026 });
    await syncLeagueTo(getPrisma(), synced.id, 'pga');
    await createEvent('statements', await inSeason(synced.id, 2026));
    const events = integrationOwners().events.sportEvents;

    const { statements } = await recordStatements(() => events.summarizeByProviders([ProviderCode.BALLDONTLIE, ProviderCode.TEST_DATA]));

    expect(statements.map(statementTarget)).toEqual(['SELECT sport_events', 'SELECT sport_league_sync_providers']);
  });

  describe('PrismaSportEventRepository.findNotifiedEventsOfGames', () => {
    // A game league's events are found by their Season slots and carry no event mapping (#2338),
    // so a game's notification must reach them through the league the provider syncs.
    async function gameNotifiedEvents() {
      const sport = await golfSport();
      const synced = await insertTestSportLeague(getPrisma(), { sport: sport.sport, name: `Synced notified ${randomUUID()}`, championshipYear: 2026 });
      await syncLeagueTo(getPrisma(), synced.id, 'pga');
      const unsynced = await insertTestSportLeague(getPrisma(), { sport: sport.sport, name: `Unsynced notified ${randomUUID()}`, championshipYear: 2026 });
      const slate = await playEvent(await createEvent('slate', await inSeason(synced.id, 2026)), SeasonSlotStatus.IN_PROGRESS);
      const testEvent = await playEvent(await createEvent('test live', { testSlot: true, ...(await inSeason(synced.id, 2026)) }), SeasonSlotStatus.IN_PROGRESS);
      const elsewhere = await playEvent(await createEvent('unsynced live', await inSeason(unsynced.id, 2026)), SeasonSlotStatus.IN_PROGRESS);
      // A scheduled event is due by its Season slots' starts, so each is on a slot the sync keeps.
      const scheduled = await createEvent('due', await inSeason(synced.id, 2026));
      const manual = await createEvent('manual', { autoLifecycleEnabled: false, ...(await inSeason(synced.id, 2026)) });
      const scheduledSlotId = scheduled.seasonSlotId;
      return { sport: sport.sport, slate, scheduled, scheduledSlotId, sportEventIds: [slate.id, testEvent.id, elsewhere.id, scheduled.id, manual.id] };
    }

    it('[live-only] finds a game notification\'s in-progress events the provider syncs, a slate event with no event mapping included, but not a scheduled one, a test event or an event of a league it does not sync', async () => {
      const { sport, slate, sportEventIds } = await gameNotifiedEvents();

      await expect(integrationOwners().events.sportEvents.findNotifiedEventsOfGames({ providerCode: ProviderCode.BALLDONTLIE, sport, sportEventIds }))
        .resolves.toEqual([{ sportEventId: slate.id, sport, providerCode: ProviderCode.BALLDONTLIE, externalId: null }]);
    });

    it('[due-to-start] with a start time, also finds a scheduled auto-lifecycle event that starts by then, but not one under manual lifecycle', async () => {
      const { sport, slate, scheduled, sportEventIds } = await gameNotifiedEvents();

      const found = await integrationOwners().events.sportEvents
        .findNotifiedEventsOfGames({ providerCode: ProviderCode.BALLDONTLIE, sport, sportEventIds, startedBy: scheduled.startDate });

      expect(found.map((each) => each.sportEventId).sort()).toEqual([slate.id, scheduled.id].sort());
    });

    it('[due-to-start] goes by the scheduled event\'s Season slots, so an event whose computed start has passed is not due while its slot starts later, nor once that slot is cancelled', async () => {
      const { sport, slate, scheduled, scheduledSlotId, sportEventIds } = await gameNotifiedEvents();
      const events = integrationOwners().events.sportEvents;
      const later = new Date(scheduled.startDate.getTime() + 7 * 24 * 60 * 60 * 1000);
      // The sync dates the slot a week after the event's computed start.
      await dateSyncedSlot(getPrisma(), scheduledSlotId, { startsAt: later, endsAt: new Date(later.getTime() + 3 * 60 * 60 * 1000) });

      const startedBy = async (at: Date) => (await events.findNotifiedEventsOfGames({ providerCode: ProviderCode.BALLDONTLIE, sport, sportEventIds, startedBy: at })).map((each) => each.sportEventId).sort();

      expect(await startedBy(scheduled.startDate)).toEqual([slate.id]);
      expect(await startedBy(later)).toEqual([slate.id, scheduled.id].sort());
      // A root admin calls the slot off.
      await setSlotStatusByHand(getPrisma(), [scheduledSlotId], SeasonSlotStatus.CANCELLED, (await createTestUser({ isRootAdmin: true })).user.id);
      expect(await startedBy(later)).toEqual([slate.id]);
    });

    it("[due-to-start] finds a scheduled event whose Season slot's start came as a day only once that day has begun in its league's time zone, though its play has not started, and not before (#3097)", async () => {
      const { sport, slate, scheduled, scheduledSlotId, sportEventIds } = await gameNotifiedEvents();
      const events = integrationOwners().events.sportEvents;
      await getPrisma().sportLeague.update({ where: { id: scheduled.sportLeagueId }, data: { timeZone: 'America/New_York' } });
      // The feed dates the slot 14 January with no time: New York's 14 January begins at 05:00 UTC.
      await dateSyncedSlot(getPrisma(), scheduledSlotId, { startsAt: new Date('2027-01-14T00:00:00Z'), startsAtPrecision: StartPrecision.DATE, endsAt: new Date('2027-01-17T00:00:00Z') });
      const startedBy = async (at: string) => (await events.findNotifiedEventsOfGames({ providerCode: ProviderCode.BALLDONTLIE, sport, sportEventIds, startedBy: new Date(at) })).map((each) => each.sportEventId).sort();

      expect(await startedBy('2027-01-14T04:59:00Z')).toEqual([slate.id]);
      expect(await startedBy('2027-01-14T05:00:00Z')).toEqual([slate.id, scheduled.id].sort());
    });

    it('finds no event for a notification naming no events', async () => {
      await expect(integrationOwners().events.sportEvents.findNotifiedEventsOfGames({ providerCode: ProviderCode.BALLDONTLIE, sport: (await golfSport()).sport, sportEventIds: [] }))
        .resolves.toEqual([]);
    });
  });

  describe('PrismaSportEventRepository.findNotifiedEventsByProviderId', () => {
    async function ownIdEvents() {
      const sport = await golfSport();
      const synced = await insertTestSportLeague(getPrisma(), { sport: sport.sport, name: `Synced own id ${randomUUID()}`, championshipYear: 2026 });
      await syncLeagueTo(getPrisma(), synced.id, 'pga');
      const tournament = await playEvent(await createEvent('tournament', await inSeason(synced.id, 2026)), SeasonSlotStatus.IN_PROGRESS);
      const externalId = `catalog-tournament-${tournament.id}`;
      await mapEventToProvider(getPrisma(), tournament.id, { providerCode: ProviderCode.BALLDONTLIE, externalId });
      const other = await playEvent(await createEvent('other tournament', await inSeason(synced.id, 2026)), SeasonSlotStatus.IN_PROGRESS);
      await mapEventToProvider(getPrisma(), other.id, { providerCode: ProviderCode.BALLDONTLIE, externalId: `catalog-tournament-${other.id}` });
      const upcoming = await createEvent('upcoming', await inSeason(synced.id, 2026));
      const upcomingId = `catalog-tournament-${upcoming.id}`;
      await mapEventToProvider(getPrisma(), upcoming.id, { providerCode: ProviderCode.BALLDONTLIE, externalId: upcomingId });
      return { sport: sport.sport, tournament, externalId, upcoming, upcomingId };
    }

    it('[live-only] finds the in-progress event the provider knows by the notification\'s id, and not another of its events', async () => {
      const { sport, tournament, externalId } = await ownIdEvents();

      await expect(integrationOwners().events.sportEvents.findNotifiedEventsByProviderId({ providerCode: ProviderCode.BALLDONTLIE, sport, externalId }))
        .resolves.toEqual([{ sportEventId: tournament.id, sport, providerCode: ProviderCode.BALLDONTLIE, externalId }]);
    });

    it('[due-to-start] finds a scheduled auto-lifecycle event by its id only once a start time it starts by is given', async () => {
      const { sport, upcoming, upcomingId } = await ownIdEvents();
      const events = integrationOwners().events.sportEvents;

      await expect(events.findNotifiedEventsByProviderId({ providerCode: ProviderCode.BALLDONTLIE, sport, externalId: upcomingId })).resolves.toEqual([]);
      await expect(events.findNotifiedEventsByProviderId({ providerCode: ProviderCode.BALLDONTLIE, sport, externalId: upcomingId, startedBy: upcoming.startDate }))
        .resolves.toEqual([{ sportEventId: upcoming.id, sport, providerCode: ProviderCode.BALLDONTLIE, externalId: upcomingId }]);
    });
  });

  it('reads rounds in order, and the event\'s field alone with each row\'s rounds by round number and its own standing', async () => {
    const sport = await golfSport();
    const event = await createEvent('standings');
    const otherEvent = await createEvent('other');
    await oneEventSlotId(getPrisma(), event.id);
    const [round1, round2] = await createEventRounds(getPrisma(), event.id, 2);
    const seps = [];
    for (const name of ['Leader', 'Unranked', 'Second']) {
      const person = await createParticipant(sport.id, name);
      seps.push(await getPrisma().sportEventParticipant.create({ data: { sportEventId: event.id, participantId: person.id } }));
    }
    const [leader, unranked, second] = seps;
    const outsider = await getPrisma().sportEventParticipant.create({
      data: { sportEventId: otherEvent.id, participantId: (await createParticipant(sport.id, 'Elsewhere')).id },
    });
    // The rounds entered as an upload enters them, and each standing follows from its golfer's
    // rounds: the leader two rounds ahead, second after one, the withdrawn golfer unranked, and
    // a golfer of another event leading that one. The leader's second round goes in first, so the
    // read, not the order of entry, puts the rounds in order.
    await enterGolfRound(event.id, round2.roundNumber, [{ participantId: leader.participantId, strokes: 70, scoreToPar: -2 }]);
    await enterGolfRound(event.id, round1.roundNumber, [
      { participantId: leader.participantId, strokes: 70, scoreToPar: -2 },
      { participantId: second.participantId, strokes: 72, scoreToPar: 0 },
      { participantId: unranked.participantId, strokes: 40, scoreToPar: 4, status: GameSideStatus.DID_NOT_FINISH },
    ]);
    await oneEventSlotId(getPrisma(), otherEvent.id);
    const [otherRound] = await createEventRounds(getPrisma(), otherEvent.id, 1);
    await enterGolfRound(otherEvent.id, otherRound.roundNumber, [{ participantId: outsider.participantId, strokes: 65, scoreToPar: -7 }]);

    expect((await integrationOwners().events.sportEventRounds.findBySportEvent(event.id)).map((row) => row.roundNumber)).toEqual([1, 2]);
    const { sportLeagueId } = event;
    const field = await integrationOwners().events.sportEventParticipants.findFieldForEvent({ sportEventId: event.id, sportLeagueId, playsField: true }, (await ownSetSlotIds([event.id])).get(event.id));
    expect(field.map((row) => [
      row.participant.name,
      row.standing?.position,
      row.fieldResults.map(({ sportEventRoundId, roundNumber }) => [sportEventRoundId, roundNumber]),
    ])).toEqual([
      ['Leader', 1, [[round1.id, 1], [round2.id, 2]]],
      ['Second', 2, [[round1.id, 1]]],
      ['Unranked', null, [[round1.id, 1]]],
    ]);
  });

  it('prices an event\'s field from its first slot in play order when no tiered or budget template lists any, whichever slot was made first (#2044)', async () => {
    const sport = await golfSport();
    // Made out of play order: the final's slot first, then the semifinal's, which is played first.
    const { event, eventSlotIds: [finalSlotId, semifinalSlotId] } = await eventOnRounds('two-slot-field', [{ slotKind: 'FINAL', startsAt: day(8) }, { slotKind: 'SEMIFINAL', startsAt: day(7) }]);
    const { event: oneSlot, eventSlotIds: [oneSlotId] } = await eventOnRounds('one-slot-field', [{ slotKind: 'FINAL', startsAt: day(8) }]);
    const golfer = await createParticipant(sport.id, 'Two Slot Golfer');
    const [row, oneSlotRow] = await Promise.all([event, oneSlot].map((sportEvent) => getPrisma().sportEventParticipant.create({ data: { sportEventId: sportEvent.id, participantId: golfer.id } })));
    await valueByHand(getPrisma(), { id: finalSlotId, sportEventId: event.id }, [{ sportEventParticipantId: row.id, price: 7000 }]);
    await valueByHand(getPrisma(), { id: semifinalSlotId, sportEventId: event.id }, [{ sportEventParticipantId: row.id, price: 9000 }]);
    await valueByHand(getPrisma(), { id: oneSlotId, sportEventId: oneSlot.id }, [{ sportEventParticipantId: oneSlotRow.id, price: 5000 }]);

    const fields = await integrationOwners().events.sportEventParticipants.findFieldsForEvents([
      { sportEventId: event.id, sportLeagueId: event.sportLeagueId, playsField: true },
      { sportEventId: oneSlot.id, sportLeagueId: oneSlot.sportLeagueId, playsField: true },
    ], await ownSetSlotIds([event.id, oneSlot.id]));

    expect(fields.map((field) => [field.entry.sportEventId, field.valuation?.sportEventSlotId])).toEqual([[event.id, semifinalSlotId], [oneSlot.id, oneSlotId]]);
  });

  it('keeps an event\'s tier set on the first slot an active tiered or budget template lists, not a play-in before it, prices its field from there, and reads another slot\'s prices when named (#2044)', async () => {
    const sport = await golfSport();
    const { event, eventSlotIds: [playInSlotId, roundOf64SlotId] } = await eventOnRounds('play-in-field', [{ slotKind: 'PLAY_IN', startsAt: day(7) }, { slotKind: 'ROUND_OF_64', startsAt: day(8) }]);
    const definitionOf = async (sportEventSlotId: string) => (await getPrisma().sportEventSlot.findUniqueOrThrow({
      where: { id: sportEventSlotId }, select: { seasonSlot: { select: { sportLeagueCompetitionSlotId: true } } },
    })).seasonSlot.sportLeagueCompetitionSlotId;
    const [playInDefinition, roundOf64Definition] = [await definitionOf(playInSlotId), await definitionOf(roundOf64SlotId)];
    // The tiered template starts at the round of 64; the play-in is listed only by a bracket and by a
    // retired tiered template, neither of which picks from a tier set.
    const template = { sportLeagueId: event.sportLeagueId, coverageMode: 'FROM_SLOT', name: 'Setup', description: 'Setup', sortOrder: 1 } as const;
    const templateIds: string[] = [];
    for (const [contestType, active, definitionId] of [['TIERED', true, roundOf64Definition], ['BRACKET', true, playInDefinition], ['TIERED', false, playInDefinition]] as const) {
      templateIds.push((await getPrisma().contestConfigTemplate.create({
        data: { scoringConfigurationId: await newTemplateScoringConfigurationId(getPrisma()), rulesConfigurationId: await newTemplateRulesConfigurationId(getPrisma(), testRules(contestType)), ...template, contestType, active, templateKey: `play-in-${randomUUID()}`, slots: { create: { sportLeagueCompetitionSlotId: definitionId } } },
        select: { id: true },
      })).id);
    }
    // The setups have no rules of their own, so they go once read: other tests list every template.
    const dropTemplates = () => getPrisma().contestConfigTemplate.deleteMany({ where: { id: { in: templateIds } } });
    const { setTemplates } = integrationOwners().contests;
    const listings = await recordStatements(() => setTemplates.findListings([playInDefinition, roundOf64Definition]));
    const oneListing = await recordStatements(() => setTemplates.findListings([roundOf64Definition]));
    const noListing = await recordStatements(() => setTemplates.findListings([]));
    const row = await getPrisma().sportEventParticipant.create({ data: { sportEventId: event.id, participantId: (await createParticipant(sport.id, 'Play-in Golfer')).id } });
    await valueByHand(getPrisma(), { id: playInSlotId, sportEventId: event.id }, [{ sportEventParticipantId: row.id, price: 7000 }]);
    await valueByHand(getPrisma(), { id: roundOf64SlotId, sportEventId: event.id }, [{ sportEventParticipantId: row.id, price: 9000 }]);

    const [tierSlots, field] = await Promise.all([
      integrationAdapters().eventSetSlots.findTierSlots([event.id]).then((slots) => slots.get(event.id) ?? []),
      integrationOwners().events.sportEventParticipants.findFieldForEvent({ sportEventId: event.id, sportLeagueId: event.sportLeagueId, playsField: true }, (await ownSetSlotIds([event.id])).get(event.id)),
    ]).finally(dropTemplates);

    // Neither the bracket nor the retired template is one whose contest picks from the play-in's set.
    expect(listings.result).toEqual(new Map([[playInDefinition, []], [roundOf64Definition, [{ templateId: templateIds[0], coverageMode: 'FROM_SLOT', typeDefinition: typeDefinitionOf(ContestType.TIERED) }]]]));
    expect([listings.statements.length, oneListing.statements.length, noListing.statements.length]).toEqual([1, 1, 0]);
    const playInSeasonSlotId = tierSlots.find((slot) => slot.id === playInSlotId)?.seasonSlotId;
    const playInField = await integrationOwners().events.sportEventParticipants.findSlotField({ sportEventId: event.id, sportLeagueId: event.sportLeagueId, playsField: true }, expectDefined(playInSeasonSlotId));

    expect(tierSlots.map((slot) => [slot.id, slot.slotDefinitionId, slot.holdsTierSet, slot.isTierSetSlot])).toEqual([
      [playInSlotId, playInDefinition, false, false], [roundOf64SlotId, roundOf64Definition, true, true],
    ]);
    expect([field.map((fieldRow) => fieldRow.valuation?.sportEventSlotId), playInField.map((fieldRow) => fieldRow.valuation?.sportEventSlotId)]).toEqual([[roundOf64SlotId], [playInSlotId]]);
  });

  it('keeps a released event\'s tier set on the slot it was built for when its tiered template is switched off, the field still priced from there after the next field sync (#2226)', async () => {
    const sport = await golfSport();
    // Released, so the tier-set slot's set is locked; a sync may still value a later slot that holds one.
    const { event, eventSlotIds: [playInSlotId, roundOf64SlotId] } = await eventOnRounds('template-off', [{ slotKind: 'PLAY_IN', startsAt: day(7) }, { slotKind: 'ROUND_OF_64', startsAt: day(8) }]);
    const { seasonSlot: { sportLeagueCompetitionSlotId: roundOf64Definition } } = await getPrisma().sportEventSlot.findUniqueOrThrow({
      where: { id: roundOf64SlotId }, select: { seasonSlot: { select: { sportLeagueCompetitionSlotId: true } } },
    });
    const template = await getPrisma().contestConfigTemplate.create({
      data: {
        scoringConfigurationId: await newTemplateScoringConfigurationId(getPrisma()),
        sportLeagueId: event.sportLeagueId, coverageMode: 'FROM_SLOT', name: 'Setup', description: 'Setup', sortOrder: 1, rulesConfigurationId: await newTemplateRulesConfigurationId(getPrisma(), testRules('TIERED')),
        contestType: 'TIERED', active: true, templateKey: `template-off-${randomUUID()}`, slots: { create: { sportLeagueCompetitionSlotId: roundOf64Definition } },
      },
      select: { id: true },
    });
    const row = await getPrisma().sportEventParticipant.create({ data: { sportEventId: event.id, participantId: (await createParticipant(sport.id, 'Priced Golfer')).id, oddsToWin: 5 } });
    // Every slot has tiers to fill, so a sync that valued the play-in would tier and price it.
    await getPrisma().sportEventSlotTier.createMany({ data: [playInSlotId, roundOf64SlotId].map((sportEventSlotId) => ({ sportEventSlotId, tierKey: 'tier-1', tierNumber: 1 })) });
    // The set was built while the template chose the round of 64: tiered from a profile, its prices stored there.
    const { id: platformTierProfileId } = await getPrisma().platformTierProfile.findFirstOrThrow({ select: { id: true } });
    await getPrisma().sportEventSlot.update({ where: { id: roundOf64SlotId }, data: { platformTierProfileId } });
    await valueByHand(getPrisma(), { id: roundOf64SlotId, sportEventId: event.id }, [{ sportEventParticipantId: row.id, price: 9000 }]);
    await getPrisma().contestConfigTemplate.update({ where: { id: template.id }, data: { active: false } });

    const read = async () => Promise.all([
      integrationAdapters().eventSetSlots.findTierSlots([event.id]).then((slots) => slots.get(event.id) ?? []),
      integrationOwners().events.sportEventParticipants.findFieldForEvent({ sportEventId: event.id, sportLeagueId: event.sportLeagueId, playsField: true }, (await ownSetSlotIds([event.id])).get(event.id)),
    ]);
    const [before, after] = await (async () => {
      const first = await read();
      await asJobUnit(() => integrationTiers().valueSyncedField(event.id));
      return [first, await read()] as const;
    })().finally(() => getPrisma().contestConfigTemplate.deleteMany({ where: { id: template.id } }));

    // With no template listing a slot the first (the play-in) would be chosen; the built set keeps
    // the round of 64, and the play-in holds no set, so the sync builds none there to take over.
    for (const [tierSlots, field] of [before, after]) {
      expect(tierSlots.map((slot) => [slot.id, slot.holdsTierSet, slot.isTierSetSlot])).toEqual([[playInSlotId, false, false], [roundOf64SlotId, true, true]]);
      expect(field.map((fieldRow) => fieldRow.valuation?.sportEventSlotId)).toEqual([roundOf64SlotId]);
    }
    expect(await getPrisma().sportEventSlot.findUniqueOrThrow({ where: { id: playInSlotId }, select: { platformTierProfileId: true, salaryCap: true } }))
      .toEqual({ platformTierProfileId: null, salaryCap: null });
  });

  it('keeps a released event\'s built tier-set slot, still listed, when a template newly lists an earlier slot: the earlier slot holds no set, and the field keeps its price after the next field sync', async () => {
    const sport = await golfSport();
    // Released, so the tier-set slot's set is locked (#431).
    const { event, eventSlotIds: [roundOf64SlotId, roundOf32SlotId] } = await eventOnRounds('earlier-listed', [{ slotKind: 'ROUND_OF_64', startsAt: day(7) }, { slotKind: 'ROUND_OF_32', startsAt: day(8) }]);
    const definitionOf = async (sportEventSlotId: string) => (await getPrisma().sportEventSlot.findUniqueOrThrow({
      where: { id: sportEventSlotId }, select: { seasonSlot: { select: { sportLeagueCompetitionSlotId: true } } },
    })).seasonSlot.sportLeagueCompetitionSlotId;
    const [roundOf64Definition, roundOf32Definition] = [await definitionOf(roundOf64SlotId), await definitionOf(roundOf32SlotId)];
    // The one-slot tiered template listed the round of 32 when the event was released, and its set was built there.
    const template = await getPrisma().contestConfigTemplate.create({
      data: {
        scoringConfigurationId: await newTemplateScoringConfigurationId(getPrisma()),
        sportLeagueId: event.sportLeagueId, coverageMode: 'ONE_SLOT', name: 'Setup', description: 'Setup', sortOrder: 1, rulesConfigurationId: await newTemplateRulesConfigurationId(getPrisma(), testRules('TIERED')),
        contestType: 'TIERED', active: true, templateKey: `earlier-listed-${randomUUID()}`, slots: { create: { sportLeagueCompetitionSlotId: roundOf32Definition } },
      },
      select: { id: true },
    });
    const row = await getPrisma().sportEventParticipant.create({ data: { sportEventId: event.id, participantId: (await createParticipant(sport.id, 'Kept Golfer')).id, oddsToWin: 5 } });
    // Every slot has tiers to fill, so a sync that valued the round of 64 would tier and price it.
    await getPrisma().sportEventSlotTier.createMany({ data: [roundOf64SlotId, roundOf32SlotId].map((sportEventSlotId) => ({ sportEventSlotId, tierKey: 'tier-1', tierNumber: 1 })) });
    const { id: platformTierProfileId } = await getPrisma().platformTierProfile.findFirstOrThrow({ select: { id: true } });
    await getPrisma().sportEventSlot.update({ where: { id: roundOf32SlotId }, data: { platformTierProfileId } });
    await valueByHand(getPrisma(), { id: roundOf32SlotId, sportEventId: event.id }, [{ sportEventParticipantId: row.id, price: 9000 }]);
    // An admin then has the template list the round of 64 too, before the slot its set was built for.
    await getPrisma().contestConfigTemplate.update({ where: { id: template.id }, data: { slots: { create: { sportLeagueCompetitionSlotId: roundOf64Definition } } } });

    const read = async () => Promise.all([
      integrationAdapters().eventSetSlots.findTierSlots([event.id]).then((slots) => slots.get(event.id) ?? []),
      integrationOwners().events.sportEventParticipants.findFieldForEvent({ sportEventId: event.id, sportLeagueId: event.sportLeagueId, playsField: true }, (await ownSetSlotIds([event.id])).get(event.id)),
    ]);
    const [before, after] = await (async () => {
      const first = await read();
      await asJobUnit(() => integrationTiers().valueSyncedField(event.id));
      return [first, await read()] as const;
    })().finally(() => getPrisma().contestConfigTemplate.deleteMany({ where: { id: template.id } }));

    for (const [tierSlots, field] of [before, after]) {
      expect(tierSlots.map((slot) => [slot.id, slot.holdsTierSet, slot.isTierSetSlot])).toEqual([[roundOf64SlotId, false, false], [roundOf32SlotId, true, true]]);
      expect(field.map((fieldRow) => fieldRow.valuation?.sportEventSlotId)).toEqual([roundOf32SlotId]);
    }
    expect(await getPrisma().sportEventSlot.findUniqueOrThrow({ where: { id: roundOf64SlotId }, select: { platformTierProfileId: true, salaryCap: true } }))
      .toEqual({ platformTierProfileId: null, salaryCap: null });
  });

  it("reads several events' fields in one read, in the order asked, each row's tour membership checked against its own event's tour (#1315)", async () => {
    const sport = await golfSport();
    const [pga, lpga] = [
      await insertTestSportLeague(getPrisma(), { sport: sport.sport, name: 'Field PGA', championshipYear: 2026 }),
      await insertTestSportLeague(getPrisma(), { sport: sport.sport, name: 'Field LPGA', championshipYear: 2026 }),
    ];
    const pgaEvent = await createEvent('pga-field', await inSeason(pga.id, 2026));
    const lpgaEvent = await createEvent('lpga-field', await inSeason(lpga.id, 2026));
    const unasked = await createEvent('unasked-field');
    const member = await createLeagueParticipant(pga.id, 'PGA Member');
    const guest = await createParticipant(sport.id, 'Guest');
    for (const event of [pgaEvent, lpgaEvent, unasked]) {
      await getPrisma().sportEventParticipant.createMany({ data: [member, guest].map((golfer) => ({ sportEventId: event.id, participantId: golfer.id })) });
    }

    const fields = await integrationOwners().events.sportEventParticipants.findFieldsForEvents([
      { sportEventId: lpgaEvent.id, sportLeagueId: lpga.id, playsField: true },
      { sportEventId: pgaEvent.id, sportLeagueId: pga.id, playsField: true },
    ], await ownSetSlotIds([lpgaEvent.id, pgaEvent.id]));

    expect(fields.map((row) => [row.entry.sportEventId, row.participant.name, row.affiliatedWithSportLeague])).toEqual([
      [lpgaEvent.id, 'Guest', false],
      [lpgaEvent.id, 'PGA Member', false],
      [pgaEvent.id, 'Guest', false],
      [pgaEvent.id, 'PGA Member', true],
    ]);
    await expect(integrationOwners().events.sportEventParticipants.findFieldsForEvents([], new Map())).resolves.toEqual([]);
  });
});

describe('A sport league\'s lock profile: its unfinished events\' locks and the save that queues their refresh (#3080)', () => {
  const madeProfileIds: string[] = [];
  afterAll(async () => {
    await cleanupTestData();
    await getPrisma().platformLockProfile.deleteMany({ where: { id: { in: madeProfileIds } } });
  });

  it('[leaves-others] PrismaSlotPlayReader.findUnfinishedLockGames answers the league\'s draft, scheduled and under-way events, leaving out a completed and a cancelled one and every event of another league', async () => {
    const sport = await golfSport();
    const tag = randomUUID().slice(0, 8);
    const league = await insertTestSportLeague(getPrisma(), { sport: sport.sport, name: `Unfinished ${tag}`, championshipYear: 2026 });
    const other = await insertTestSportLeague(getPrisma(), { sport: sport.sport, name: `Other ${tag}`, championshipYear: 2026 });
    const season = await inSeason(league.id, 2026);
    const eventOf = async (name: string, status: SportEventStatus, edition = season) => {
      const event = await createEvent(`${name} ${tag}`, edition);
      await getPrisma().sportEvent.update({ where: { id: event.id }, data: { status } });
      return event;
    };
    const draft = await eventOf('draft', SportEventStatus.DRAFT);
    const scheduled = await eventOf('scheduled', SportEventStatus.SCHEDULED);
    const underWay = await eventOf('under way', SportEventStatus.IN_PROGRESS);
    await eventOf('completed', SportEventStatus.COMPLETED);
    await eventOf('cancelled', SportEventStatus.CANCELLED);
    await eventOf('other league', SportEventStatus.SCHEDULED, await inSeason(other.id, 2026));

    const found = await integrationAdapters(getAppPrisma()).slotPlays.findUnfinishedLockGames(league.id);

    expect(found.map((slot) => slot.sportEventId).sort()).toEqual([draft.id, scheduled.id, underWay.id].sort());
  });

  it('[leaves-others] PrismaSportLeagueRepository.edit writes the new lock profile and the jobs given in one commit, and a save with no jobs inserts none, leaving another league\'s profile as it was', async () => {
    const sport = await golfSport();
    const tag = randomUUID().slice(0, 8);
    const league = await insertTestSportLeague(getPrisma(), { sport: sport.sport, name: `Profile ${tag}`, championshipYear: 2026 });
    const other = await insertTestSportLeague(getPrisma(), { sport: sport.sport, name: `Neighbour ${tag}`, championshipYear: 2026 });
    const profileOf = async (id: string) => (await getPrisma().sportLeague.findUniqueOrThrow({ where: { id }, select: { platformLockProfileId: true } })).platformLockProfileId;
    const otherBefore = await profileOf(other.id);
    const profile = await getPrisma().platformLockProfile.create({
      data: { code: `TEST_EDIT_${tag.toUpperCase()}`, description: 'A profile for this test.', leadMinutes: 30, fallbackDaysBefore: 0, fallbackMinuteOfDay: 12 * 60 },
    });
    madeProfileIds.push(profile.id);
    const sportEventId = randomUUID();
    const refreshes = () => getPrisma().backgroundJob.count({ where: { type: BackgroundJobType.REFRESH_EVENT_DERIVATIONS, payload: { path: ['sportEventId'], equals: sportEventId } } });
    const queue = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: integrationAdapters(getAppPrisma()).backgroundJobs, currentStart: testCurrentJobStart });
    const job = asTestLaidJob(() => queue.request(BackgroundJobType.REFRESH_EVENT_DERIVATIONS, { sportEventId }, { dedupeKey: `${BackgroundJobType.REFRESH_EVENT_DERIVATIONS}:${sportEventId}` }));
    const sportLeagues = eachCallAsWriteRoute(integrationAdapters(getAppPrisma()).sportLeagues, ['edit']);

    await sportLeagues.edit(league.id, { platformLockProfileId: profile.id }, { jobs: [job] });

    expect(await profileOf(league.id)).toBe(profile.id);
    await expect(refreshes()).resolves.toBe(1);

    await sportLeagues.edit(league.id, { platformLockProfileId: otherBefore });

    expect(await profileOf(league.id)).toBe(otherBefore);
    await expect(refreshes()).resolves.toBe(1);
    expect(await profileOf(other.id)).toBe(otherBefore);
  });
});
