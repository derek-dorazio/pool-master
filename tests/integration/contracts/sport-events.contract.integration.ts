/**
 * The sport catalog's and events' contract: the sport, sport league, participant, provider mapping,
 * profile and event reads and writes of the in-memory sport events store, the same cases against
 * their Prisma adapters (rules/testing-rules.md §2 *In-memory fakes*). Each world has a golf sport
 * league of its own, so a read by league or Season answers only the case's rows; a read across
 * every league (a sport's events) is asserted on the case's rows.
 */
import { randomUUID } from 'node:crypto';
import type {
  ParticipantProviderMappingRepository,
  ParticipantRepository,
  PlatformPricingProfileRepository,
  PlatformTierProfileRepository,
  SportEventParticipantRepository,
  SportEventRepository,
  SportEventRoundRepository,
  SportLeagueRepository,
  SportRepository,
} from '@poolmaster/shared/db';
import { ParticipantType, ProviderCode, SeasonSlotStatus, Sport, SportEventParticipantStatus, SportEventStatus, providerSourceIdOf } from '@poolmaster/shared/domain';
import {
  PrismaParticipantProviderMappingRepository,
  PrismaParticipantRepository,
  PrismaPlatformPricingProfileRepository,
  PrismaPlatformTierProfileRepository,
  PrismaSportEventParticipantRepository,
  PrismaSportEventRepository,
  PrismaSportEventRoundRepository,
  PrismaSportLeagueRepository,
  PrismaSportRepository,
} from '../../../packages/core-api/src/adapters';
import { BALLDONTLIE_TEST_PROVIDER_ID, TEST_PROVIDER_ROWS } from '../../support/balldontlie-provider-rows';
import { fixtureSeasonId, mapEventToProvider } from '../../support/event-edition';
import { InMemorySportEvents, providerMappingOf } from '../../support/in-memory-sport-events';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { createEventOnSlots, createEventRounds } from '../../support/slotted-events';
import { sportPlay } from '../../support/sport-play';
import { sportRowKeys } from '../../support/sport-rows';
import { deleteTestSportLeagues, testSlotIdIn } from '../../support/test-slots';
import { cleanupTestData, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { describeRepositoryContract } from '../repository-contract';

const YEAR = 2031;
const SOURCE = providerSourceIdOf(ProviderCode.BALLDONTLIE);
const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2031-05-01T12:00:00.000Z');
const at = (days: number) => new Date(NOW.getTime() + days * DAY);

interface LeagueSeed {
  isActive?: boolean;
  /** Synced from BALLDONTLIE's PGA TOUR league, releasing its drafts on their own this many days out. */
  autoReleaseDays?: number;
}

interface SeededLeague {
  id: string;
  sportId: string;
  seasonId: string;
}

interface EventSeed {
  name?: string;
  startsAt: Date;
  status?: SportEventStatus;
  /** Made on a test slot, so a test event; a slot the sync keeps by default. */
  testEvent?: boolean;
  /** Another Season of the league than its current one. */
  seasonId?: string;
  /** The status of its one slot. */
  slotStatus?: SeasonSlotStatus;
}

interface FieldSeed {
  status?: SportEventParticipantStatus;
  seedNumber?: number | null;
}

interface SportEventsWorld {
  sports: SportRepository;
  sportLeagues: SportLeagueRepository;
  participants: ParticipantRepository;
  mappings: ParticipantProviderMappingRepository;
  events: SportEventRepository;
  field: SportEventParticipantRepository;
  rounds: Pick<SportEventRoundRepository, 'findBySportEvent'>;
  tierProfiles: Pick<PlatformTierProfileRepository, 'findBySportLeague' | 'findById'>;
  pricingProfiles: Pick<PlatformPricingProfileRepository, 'findBySportLeague' | 'findById'>;
  sportLeague(seed?: LeagueSeed): Promise<SeededLeague>;
  season(sportLeagueId: string, championshipYear: number): Promise<string>;
  event(league: SeededLeague, seed: EventSeed): Promise<string>;
  roundsOn(sportEventId: string, rounds: number): Promise<void>;
  participant(sportLeagueId: string, name: string): Promise<string>;
  enter(sportEventId: string, participantId: string, seed?: FieldSeed): Promise<string>;
  mapEvent(sportEventId: string, externalId: string): Promise<void>;
}

const sportLeagueIds: string[] = [];

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  const prisma = getPrisma();
  await prisma.sportEvent.deleteMany({ where: { sportLeagueId: { in: sportLeagueIds } } });
  await prisma.participant.deleteMany({ where: { sportLeagueId: { in: sportLeagueIds } } });
  await prisma.sportLeague.updateMany({ where: { id: { in: sportLeagueIds } }, data: { selectedProviderMappingId: null } });
  await prisma.sportLeagueProviderMapping.deleteMany({ where: { sportLeagueId: { in: sportLeagueIds } } });
  await deleteTestSportLeagues(prisma, sportLeagueIds);
  await teardownIntegrationTests();
});

/** The field row the event holds for the participant. */
async function fieldRowOf(field: SportEventParticipantRepository, sportEventId: string, participantId: string): Promise<string> {
  const row = (await field.findBySportEvent(sportEventId)).find((each) => each.participantId === participantId);
  if (!row) throw new Error(`No field row for ${participantId} on ${sportEventId}`);
  return row.id;
}

async function postgresWorld(): Promise<SportEventsWorld> {
  const prisma = getPrisma();
  const app = getAppPrisma();
  const field = new PrismaSportEventParticipantRepository(app);
  return {
    sports: new PrismaSportRepository(app),
    sportLeagues: new PrismaSportLeagueRepository(app),
    participants: new PrismaParticipantRepository(app),
    mappings: new PrismaParticipantProviderMappingRepository(app),
    events: new PrismaSportEventRepository(app),
    field,
    rounds: new PrismaSportEventRoundRepository(app),
    tierProfiles: new PrismaPlatformTierProfileRepository(app),
    pricingProfiles: new PrismaPlatformPricingProfileRepository(app),
    sportLeague: async ({ isActive = true, autoReleaseDays } = {}) => {
      const sport = await prisma.sport.upsert({ where: { sport: Sport.GOLF }, create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) }, update: {} });
      const league = await prisma.sportLeague.create({
        data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(Sport.GOLF), sportId: sport.id, name: `Events Contract Tour ${randomUUID().slice(0, 8)}`, isActive, autoReleaseDaysBeforeStart: autoReleaseDays ?? null },
        select: { id: true },
      });
      sportLeagueIds.push(league.id);
      if (autoReleaseDays !== undefined) {
        const providerLeague = await prisma.providerLeague.findFirstOrThrow({ where: { code: 'pga', providerId: BALLDONTLIE_TEST_PROVIDER_ID }, select: { id: true } });
        const mapping = await prisma.sportLeagueProviderMapping.create({ data: { sportLeagueId: league.id, providerLeagueId: providerLeague.id }, select: { id: true } });
        await prisma.sportLeague.update({ where: { id: league.id }, data: { selectedProviderMappingId: mapping.id } });
      }
      return { id: league.id, sportId: sport.id, seasonId: await fixtureSeasonId(prisma, league.id, YEAR) };
    },
    season: (sportLeagueId, championshipYear) => fixtureSeasonId(prisma, sportLeagueId, championshipYear),
    event: async (league, { name, startsAt, status, testEvent = false, seasonId = league.seasonId, slotStatus }) => {
      const slotId = await testSlotIdIn(prisma, league.id, seasonId, startsAt, null, testEvent);
      if (slotStatus !== undefined) await prisma.sportLeagueSeasonCompetitionSlot.update({ where: { id: slotId }, data: { status: slotStatus } });
      const event = await createEventOnSlots(prisma, { sportLeagueId: league.id, sportLeagueSeasonId: seasonId, name: name ?? `Open ${randomUUID().slice(0, 6)}`, seasonSlotIds: [slotId], status });
      return event.id;
    },
    roundsOn: (sportEventId, rounds) => createEventRounds(prisma, sportEventId, rounds),
    participant: async (sportLeagueId, name) => (await prisma.participant.create({
      data: { sportLeagueId, name, participantType: ParticipantType.INDIVIDUAL, status: 'ACTIVE' },
      select: { id: true },
    })).id,
    enter: async (sportEventId, participantId, seed = {}) => {
      await field.createMany(sportEventId, [{ participantId, ...seed }]);
      return fieldRowOf(field, sportEventId, participantId);
    },
    mapEvent: (sportEventId, externalId) => mapEventToProvider(prisma, sportEventId, { providerId: SOURCE, externalId }),
  };
}

function inMemoryWorld(): SportEventsWorld {
  const store = new InMemorySportEvents();
  const events = store.sportEventRepo();
  const field = store.fieldRepo();
  return {
    sports: store.sportRepo(),
    sportLeagues: store.sportLeagueRepo(),
    participants: store.participantRepo(),
    mappings: store.mappingRepo(),
    events,
    field,
    rounds: store.roundRepo(),
    tierProfiles: store.platformTierProfileRepo(),
    pricingProfiles: store.platformPricingProfileRepo(),
    sportLeague: async ({ isActive = true, autoReleaseDays } = {}) => {
      const sport = store.sports.find((row) => row.sport === Sport.GOLF) ?? store.addSport(Sport.GOLF);
      const league = store.addSportLeague(sport.id, `Events Contract Tour ${randomUUID().slice(0, 8)}`);
      const seasonId = `${league.id}-${String(YEAR)}`;
      store.seasonYears.set(seasonId, YEAR);
      Object.assign(league, {
        isActive,
        currentSeasonId: seasonId,
        autoReleaseDaysBeforeStart: autoReleaseDays ?? null,
        selectedProviderMapping: autoReleaseDays === undefined ? null : {
          id: randomUUID(), providerLeagueId: randomUUID(), providerLeagueCode: 'pga', providerLeagueName: 'PGA TOUR',
          providerCode: ProviderCode.BALLDONTLIE, providerName: TEST_PROVIDER_ROWS.BALLDONTLIE.name, providerId: SOURCE,
        },
      });
      return { id: league.id, sportId: sport.id, seasonId };
    },
    season: async (sportLeagueId, championshipYear) => {
      const seasonId = `${sportLeagueId}-${String(championshipYear)}`;
      store.seasonYears.set(seasonId, championshipYear);
      return seasonId;
    },
    event: async (league, { name, startsAt, status = SportEventStatus.SCHEDULED, testEvent = false, seasonId = league.seasonId, slotStatus }) => {
      const slotId = store.addTestSlot({ id: league.id, currentSeasonId: seasonId }, startsAt, {
        ...(!testEvent && { isTestData: false, label: null }),
        ...(slotStatus !== undefined && { status: slotStatus }),
      });
      const [event] = await events.createMany([{
        name: name ?? `Open ${randomUUID().slice(0, 6)}`, startDate: startsAt, status, sportLeagueId: league.id, sportLeagueSeasonId: seasonId,
        autoLifecycleEnabled: true, seasonSlotIds: [slotId],
      }]);
      return event.id;
    },
    roundsOn: async (sportEventId, rounds) => {
      const event = store.events.find((row) => row.id === sportEventId) as { startDate: Date };
      await store.addRounds(sportEventId, Array.from({ length: rounds }, (_, index) => ({ roundNumber: index + 1, scheduledDate: new Date(event.startDate.getTime() + index * DAY) })));
    },
    participant: async (sportLeagueId, name) => {
      const league = store.sportLeagues.find((row) => row.id === sportLeagueId);
      return store.addParticipant(league?.sportId ?? 'sport-unknown', name, { sportLeagueId }).id;
    },
    enter: async (sportEventId, participantId, seed = {}) => {
      await field.createMany(sportEventId, [{ participantId, ...seed }]);
      return fieldRowOf(field, sportEventId, participantId);
    },
    mapEvent: async (sportEventId, externalId) => {
      const event = store.events.find((row) => row.id === sportEventId);
      event?.providerMappings.push(providerMappingOf({ providerId: SOURCE, externalId }));
    },
  };
}

const ids = (rows: ReadonlyArray<{ id: string }>) => rows.map((row) => row.id);
const byText = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);
/** The rows among `mine`, in the order answered. */
const among = (answered: readonly string[], mine: readonly string[]) => answered.filter((id) => mine.includes(id));
const binding = (participantId: string, sportLeagueId: string, externalId: string) => ({
  participantId, sportLeagueId, participantType: ParticipantType.INDIVIDUAL, providerId: BALLDONTLIE_TEST_PROVIDER_ID, externalId, mappedAt: NOW,
});

describeRepositoryContract<SportEventsWorld>(
  'Sport events',
  { postgres: postgresWorld, inMemory: inMemoryWorld },
  (world) => {
    describe('SportRepository.findById', () => {
      it('answers the sport by its id, and null for an id no sport has', async () => {
        const w = world();
        const league = await w.sportLeague();
        expect((await w.sports.findById(league.sportId))?.sport).toBe(Sport.GOLF);
        expect(await w.sports.findById(randomUUID())).toBeNull();
      });
    });

    describe('SportLeagueRepository.findById', () => {
      it('answers the sport league by its id, switched off as it is, and null for an id no league has', async () => {
        const w = world();
        const league = await w.sportLeague({ isActive: false });
        await w.sportLeague();
        const found = await w.sportLeagues.findById(league.id);
        expect({ id: found?.id, isActive: found?.isActive }).toEqual({ id: league.id, isActive: false });
        expect(await w.sportLeagues.findById(randomUUID())).toBeNull();
      });
    });

    describe('ParticipantRepository.findByIds', () => {
      it('answers the participants named, by name, leaving out one not named and an unknown id', async () => {
        const w = world();
        const league = await w.sportLeague();
        const zed = await w.participant(league.id, 'Zed Player');
        const amy = await w.participant(league.id, 'Amy Player');
        await w.participant(league.id, 'Bob Player');
        expect(ids(await w.participants.findByIds([zed, amy, randomUUID()]))).toEqual([amy, zed]);
      });
    });

    describe('ProfileRepository.findBySportLeague of tier profiles', () => {
      it('answers the tier profile the sport league names, and null for a league that does not exist', async () => {
        const w = world();
        const league = await w.sportLeague();
        const named = (await w.sportLeagues.findById(league.id))?.platformTierProfileId;
        expect((await w.tierProfiles.findBySportLeague(league.id))?.id).toBe(named);
        expect(await w.tierProfiles.findBySportLeague(randomUUID())).toBeNull();
      });
    });

    describe('ProfileRepository.findById of tier profiles', () => {
      it('answers the tier profile by its id, and null for an id no profile has', async () => {
        const w = world();
        const league = await w.sportLeague();
        const named = (await w.sportLeagues.findById(league.id))?.platformTierProfileId ?? '';
        expect((await w.tierProfiles.findById(named))?.id).toBe(named);
        expect(await w.tierProfiles.findById(randomUUID())).toBeNull();
      });
    });

    describe('ProfileRepository.findBySportLeague of pricing profiles', () => {
      it('answers the pricing profile the sport league names, and null for a league that does not exist', async () => {
        const w = world();
        const league = await w.sportLeague();
        const named = (await w.sportLeagues.findById(league.id))?.platformPricingProfileId;
        expect((await w.pricingProfiles.findBySportLeague(league.id))?.id).toBe(named);
        expect(await w.pricingProfiles.findBySportLeague(randomUUID())).toBeNull();
      });
    });

    describe('ProfileRepository.findById of pricing profiles', () => {
      it('answers the pricing profile by its id, and null for an id no profile has', async () => {
        const w = world();
        const league = await w.sportLeague();
        const named = (await w.sportLeagues.findById(league.id))?.platformPricingProfileId ?? '';
        expect((await w.pricingProfiles.findById(named))?.id).toBe(named);
        expect(await w.pricingProfiles.findById(randomUUID())).toBeNull();
      });
    });

    describe('ParticipantProviderMappingRepository.findByParticipantIds', () => {
      it('answers every mapping of the participants named, not another participant\'s', async () => {
        const w = world();
        const league = await w.sportLeague();
        const amy = await w.participant(league.id, 'Amy');
        const bob = await w.participant(league.id, 'Bob');
        const cat = await w.participant(league.id, 'Cat');
        await w.mappings.bind(binding(amy, league.id, 'A-1'));
        await w.mappings.bind(binding(bob, league.id, 'B-1'));
        await w.mappings.bind(binding(cat, league.id, 'C-1'));
        const found = await w.mappings.findByParticipantIds([amy, bob]);
        expect(found.map((row) => row.externalId).sort(byText)).toEqual(['A-1', 'B-1']);
      });
    });

    describe('ParticipantProviderMappingRepository.findByProviderExternalIds', () => {
      it('answers the mappings of the feed ids named in the league scoped to, not the same feed id in another league', async () => {
        const w = world();
        const league = await w.sportLeague();
        const other = await w.sportLeague();
        const amy = await w.participant(league.id, 'Amy');
        const bob = await w.participant(league.id, 'Bob');
        const elsewhere = await w.participant(other.id, 'Amy Elsewhere');
        await w.mappings.bind(binding(amy, league.id, 'X-1'));
        await w.mappings.bind(binding(bob, league.id, 'X-2'));
        await w.mappings.bind(binding(elsewhere, other.id, 'X-1'));
        const found = await w.mappings.findByProviderExternalIds(ProviderCode.BALLDONTLIE, { sportLeagueId: league.id }, ['X-1', 'X-3']);
        expect(found.map((row) => row.participantId)).toEqual([amy]);
      });

      it('scopes by the event\'s league when the scope is an event', async () => {
        const w = world();
        const league = await w.sportLeague();
        const other = await w.sportLeague();
        const event = await w.event(league, { startsAt: at(10) });
        const amy = await w.participant(league.id, 'Amy');
        const elsewhere = await w.participant(other.id, 'Amy Elsewhere');
        await w.mappings.bind(binding(amy, league.id, 'Y-1'));
        await w.mappings.bind(binding(elsewhere, other.id, 'Y-1'));
        const found = await w.mappings.findByProviderExternalIds(ProviderCode.BALLDONTLIE, { sportEventId: event }, ['Y-1']);
        expect(found.map((row) => row.participantId)).toEqual([amy]);
      });
    });

    describe('ParticipantProviderMappingRepository.bind', () => {
      it('moves a feed id already bound in the league to the participant now named, keeping the one mapping row', async () => {
        const w = world();
        const league = await w.sportLeague();
        const amy = await w.participant(league.id, 'Amy');
        const bob = await w.participant(league.id, 'Bob');
        const first = await w.mappings.bind(binding(amy, league.id, 'Z-1'));
        const moved = await w.mappings.bind(binding(bob, league.id, 'Z-1'));
        expect({ id: moved?.id, participantId: moved?.participantId, providerName: moved?.providerName }).toEqual({ id: first?.id, participantId: bob, providerName: TEST_PROVIDER_ROWS.BALLDONTLIE.name });
        expect((await w.mappings.findByParticipantIds([amy, bob])).map((row) => row.participantId)).toEqual([bob]);
      });

      it('answers null for a provider id no provider has, binding nothing', async () => {
        const w = world();
        const league = await w.sportLeague();
        const amy = await w.participant(league.id, 'Amy');
        expect(await w.mappings.bind({ ...binding(amy, league.id, 'Q-1'), providerId: randomUUID() })).toBeNull();
        expect(await w.mappings.findByParticipantIds([amy])).toEqual([]);
      });
    });

    describe('SportEventRepository.findById', () => {
      it('answers the event by its id, and null for an id no event has', async () => {
        const w = world();
        const league = await w.sportLeague();
        const event = await w.event(league, { name: 'The Open', startsAt: at(5) });
        const found = await w.events.findById(event);
        expect({ id: found?.id, name: found?.name, sportLeagueId: found?.sportLeagueId, championshipYear: found?.championshipYear }).toEqual({ id: event, name: 'The Open', sportLeagueId: league.id, championshipYear: YEAR });
        expect(await w.events.findById(randomUUID())).toBeNull();
      });
    });

    describe('SportEventRepository.findByIds', () => {
      it('answers the events named, leaving out one not named and an unknown id', async () => {
        const w = world();
        const league = await w.sportLeague();
        const first = await w.event(league, { startsAt: at(5) });
        const second = await w.event(league, { startsAt: at(12) });
        await w.event(league, { startsAt: at(19) });
        expect(ids(await w.events.findByIds([second, first, randomUUID()])).sort(byText)).toEqual([first, second].sort(byText));
        expect(await w.events.findByIds([])).toEqual([]);
      });
    });

    describe('SportEventRepository.findByProviderRefs', () => {
      it('answers the league\'s events the provider knows by the ids named, not another league\'s event with the same id', async () => {
        const w = world();
        const league = await w.sportLeague();
        const other = await w.sportLeague();
        const mapped = await w.event(league, { startsAt: at(5) });
        const unnamed = await w.event(league, { startsAt: at(12) });
        await w.event(league, { startsAt: at(19) });
        const elsewhere = await w.event(other, { startsAt: at(5) });
        await w.mapEvent(mapped, 'E-1');
        await w.mapEvent(unnamed, 'E-2');
        await w.mapEvent(elsewhere, 'E-1');
        expect(ids(await w.events.findByProviderRefs(SOURCE, league.id, ['E-1', 'E-9']))).toEqual([mapped]);
        expect(await w.events.findByProviderRefs(SOURCE, league.id, [])).toEqual([]);
      });
    });

    describe('SportEventRepository.deleteProviderRefs', () => {
      it('removes the provider\'s ids of the events named and leaves another event\'s id', async () => {
        const w = world();
        const league = await w.sportLeague();
        const named = await w.event(league, { startsAt: at(5) });
        const kept = await w.event(league, { startsAt: at(12) });
        await w.mapEvent(named, 'D-1');
        await w.mapEvent(kept, 'D-2');
        await w.events.deleteProviderRefs(SOURCE, [named]);
        expect((await w.events.findById(named))?.providerMappings).toEqual([]);
        expect((await w.events.findById(kept))?.providerMappings.map((mapping) => mapping.externalId)).toEqual(['D-2']);
      });
    });

    describe('SportEventRepository.findFieldFeedIds', () => {
      it('answers each event\'s active field as its feed ids in the league, leaving out a withdrawn row, another league\'s id and an event with no field', async () => {
        const w = world();
        const league = await w.sportLeague();
        const other = await w.sportLeague();
        const event = await w.event(league, { startsAt: at(5) });
        const empty = await w.event(league, { startsAt: at(12) });
        const amy = await w.participant(league.id, 'Amy');
        const bob = await w.participant(league.id, 'Bob');
        const cat = await w.participant(league.id, 'Cat');
        await w.mappings.bind(binding(amy, league.id, 'F-1'));
        await w.mappings.bind(binding(bob, league.id, 'F-2'));
        await w.mappings.bind(binding(cat, other.id, 'F-3'));
        await w.enter(event, amy);
        await w.enter(event, bob, { status: SportEventParticipantStatus.WITHDRAWN });
        await w.enter(event, cat);
        const feeds = await w.events.findFieldFeedIds(SOURCE, league.id, [event, empty]);
        expect([...feeds.keys()]).toEqual([event]);
        expect([...(feeds.get(event) ?? [])]).toEqual(['F-1']);
      });
    });

    describe('SportEventRepository.findBySportInStatuses', () => {
      it('answers a root admin every event of the sport in the statuses, by start then name', async () => {
        const w = world();
        const league = await w.sportLeague();
        const off = await w.sportLeague({ isActive: false });
        const later = await w.event(league, { name: 'A Later', startsAt: at(20) });
        const draft = await w.event(league, { name: 'B Draft', startsAt: at(10), status: SportEventStatus.DRAFT });
        const sameStartFirst = await w.event(off, { name: 'A Same', startsAt: at(10) });
        await w.event(league, { name: 'Done', startsAt: at(1), status: SportEventStatus.COMPLETED });
        const found = await w.events.findBySportInStatuses(Sport.GOLF, [SportEventStatus.SCHEDULED, SportEventStatus.DRAFT], { forMember: false });
        expect(among(ids(found), [later, draft, sameStartFirst])).toEqual([sameStartFirst, draft, later]);
      });

      it('answers a member only released events of sport leagues switched on', async () => {
        const w = world();
        const league = await w.sportLeague();
        const off = await w.sportLeague({ isActive: false });
        const released = await w.event(league, { startsAt: at(10) });
        const draft = await w.event(league, { startsAt: at(11), status: SportEventStatus.DRAFT });
        const switchedOff = await w.event(off, { startsAt: at(12) });
        const found = await w.events.findBySportInStatuses(Sport.GOLF, [SportEventStatus.SCHEDULED, SportEventStatus.DRAFT], { forMember: true });
        expect(among(ids(found), [released, draft, switchedOff])).toEqual([released]);
      });
    });

    describe('SportEventRepository.findBySeason', () => {
      it('answers the Season\'s events by start then name, a member only the released ones, not another Season\'s', async () => {
        const w = world();
        const league = await w.sportLeague();
        const nextSeason = await w.season(league.id, YEAR + 1);
        const later = await w.event(league, { name: 'Later', startsAt: at(20) });
        const draft = await w.event(league, { name: 'B Draft', startsAt: at(10), status: SportEventStatus.DRAFT });
        const same = await w.event(league, { name: 'A Same', startsAt: at(10) });
        await w.event(league, { startsAt: at(380), seasonId: nextSeason });
        expect(ids(await w.events.findBySeason(league.seasonId, { forMember: false }))).toEqual([same, draft, later]);
        expect(ids(await w.events.findBySeason(league.seasonId, { forMember: true }))).toEqual([same, later]);
      });
    });

    describe('SportEventRepository.findBySportLeague', () => {
      it('answers the league\'s events of every Season by start then name, or only those in the statuses named', async () => {
        const w = world();
        const league = await w.sportLeague();
        const other = await w.sportLeague();
        const nextSeason = await w.season(league.id, YEAR + 1);
        const nextYear = await w.event(league, { name: 'Next', startsAt: at(380), seasonId: nextSeason });
        const draft = await w.event(league, { name: 'B Draft', startsAt: at(10), status: SportEventStatus.DRAFT });
        const same = await w.event(league, { name: 'A Same', startsAt: at(10) });
        await w.event(other, { startsAt: at(10) });
        expect(ids(await w.events.findBySportLeague(league.id))).toEqual([same, draft, nextYear]);
        expect(ids(await w.events.findBySportLeague(league.id, [SportEventStatus.DRAFT]))).toEqual([draft]);
      });
    });

    describe('SportEventRepository.createMany', () => {
      it('creates the events in one insert, answering them in the order given', async () => {
        const w = world();
        const league = await w.sportLeague();
        const first = await w.event(league, { name: 'First', startsAt: at(5) });
        const second = await w.event(league, { name: 'Second', startsAt: at(12) });
        expect((await w.events.findByIds([first, second])).map((event) => event.name).sort(byText)).toEqual(['First', 'Second']);
        expect(await w.events.createMany([])).toEqual([]);
      });
    });

    describe('SportEventRepository.update', () => {
      it('writes the fields given, leaves the rest, and touches no other event', async () => {
        const w = world();
        const league = await w.sportLeague();
        const event = await w.event(league, { name: 'Before', startsAt: at(5) });
        const other = await w.event(league, { name: 'Other', startsAt: at(12) });
        const updated = await w.events.update(event, { name: 'After', venue: 'Augusta', autoLifecycleEnabled: false });
        expect({ name: updated.name, venue: updated.venue, autoLifecycleEnabled: updated.autoLifecycleEnabled, status: updated.status }).toEqual({ name: 'After', venue: 'Augusta', autoLifecycleEnabled: false, status: SportEventStatus.SCHEDULED });
        expect((await w.events.findById(other))?.name).toBe('Other');
      });
    });

    describe('SportEventRepository.transitionStatus', () => {
      it('moves the event while it is in the status it moves from, and answers null once it has moved on', async () => {
        const w = world();
        const league = await w.sportLeague();
        const event = await w.event(league, { startsAt: at(5), status: SportEventStatus.DRAFT });
        const other = await w.event(league, { startsAt: at(12), status: SportEventStatus.DRAFT });
        const moved = await w.events.transitionStatus(event, { from: SportEventStatus.DRAFT, to: SportEventStatus.SCHEDULED, release: { releasedAt: NOW, autoReleaseCheck: null } });
        expect(moved?.status).toBe(SportEventStatus.SCHEDULED);
        expect(await w.events.transitionStatus(event, { from: SportEventStatus.DRAFT, to: SportEventStatus.SCHEDULED })).toBeNull();
        expect((await w.events.findById(other))?.status).toBe(SportEventStatus.DRAFT);
        expect(await w.events.transitionStatus(randomUUID(), { from: SportEventStatus.DRAFT, to: SportEventStatus.SCHEDULED })).toBeNull();
      });

      it('writes the end date given with the move', async () => {
        const w = world();
        const league = await w.sportLeague();
        const event = await w.event(league, { startsAt: at(-5), status: SportEventStatus.IN_PROGRESS });
        const moved = await w.events.transitionStatus(event, { from: SportEventStatus.IN_PROGRESS, to: SportEventStatus.COMPLETED, endDate: at(-1) });
        expect(moved?.endDate).toEqual(at(-1));
      });
    });

    describe('SportEventRepository.delete', () => {
      it('deletes the event with its field and rounds, leaving another event whole', async () => {
        const w = world();
        const league = await w.sportLeague();
        const event = await w.event(league, { startsAt: at(5) });
        const kept = await w.event(league, { startsAt: at(12) });
        const amy = await w.participant(league.id, 'Amy');
        await w.enter(event, amy);
        await w.enter(kept, amy);
        await w.roundsOn(event, 2);
        await w.roundsOn(kept, 2);
        await w.events.delete(event);
        expect(await w.events.findById(event)).toBeNull();
        expect(await w.field.findBySportEvent(event)).toEqual([]);
        expect(await w.rounds.findBySportEvent(event)).toEqual([]);
        expect((await w.field.findBySportEvent(kept)).map((row) => row.participantId)).toEqual([amy]);
        expect((await w.rounds.findBySportEvent(kept)).map((round) => round.roundNumber)).toEqual([1, 2]);
      });
    });

    describe('SportEventRepository.countParticipants', () => {
      it('counts each event\'s field rows, withdrawn ones too, 0 for an event with none', async () => {
        const w = world();
        const league = await w.sportLeague();
        const event = await w.event(league, { startsAt: at(5) });
        const empty = await w.event(league, { startsAt: at(12) });
        await w.enter(event, await w.participant(league.id, 'Amy'));
        await w.enter(event, await w.participant(league.id, 'Bob'), { status: SportEventParticipantStatus.WITHDRAWN });
        expect(await w.events.countParticipants([event, empty])).toEqual(new Map([[event, 2], [empty, 0]]));
      });
    });

    describe('SportEventRepository.isTestEvent', () => {
      it('answers true for an event on a test slot, false for one the sync keeps, null for no event', async () => {
        const w = world();
        const league = await w.sportLeague();
        const test = await w.event(league, { startsAt: at(5), testEvent: true });
        const synced = await w.event(league, { startsAt: at(12) });
        expect(await w.events.isTestEvent(test)).toBe(true);
        expect(await w.events.isTestEvent(synced)).toBe(false);
        expect(await w.events.isTestEvent(randomUUID())).toBeNull();
      });
    });

    describe('SportEventRepository.findReleaseFacts', () => {
      it('counts the event\'s scheduled rounds and, for an event that pairs by seed, its active field rows with no seed', async () => {
        const w = world();
        const league = await w.sportLeague();
        const event = await w.event(league, { startsAt: at(5) });
        const other = await w.event(league, { startsAt: at(12) });
        await w.roundsOn(event, 3);
        await w.roundsOn(other, 1);
        await w.enter(event, await w.participant(league.id, 'Seeded'), { seedNumber: 1 });
        await w.enter(event, await w.participant(league.id, 'Unseeded'));
        await w.enter(event, await w.participant(league.id, 'Withdrawn'), { status: SportEventParticipantStatus.WITHDRAWN });
        await w.enter(other, await w.participant(league.id, 'Elsewhere'));
        const bySeed = await w.events.findReleaseFacts({ id: event, sportLeagueId: league.id, pairsBySeed: true, format: null });
        expect({ rounds: bySeed.scheduledRoundCount, unseeded: bySeed.unseededParticipantCount, seats: bySeed.emptySeatCount, formatScored: bySeed.formatScored })
          .toEqual({ rounds: 3, unseeded: 1, seats: null, formatScored: null });
        const unpaired = await w.events.findReleaseFacts({ id: event, sportLeagueId: league.id, pairsBySeed: false, format: null });
        expect(unpaired.unseededParticipantCount).toBe(0);
      });
    });

    describe('SportEventRepository.findAutoReleaseCandidates', () => {
      it('answers the drafts of synced, switched-on leagues that release on their own with a slot to start by the horizon, by id', async () => {
        const w = world();
        const synced = await w.sportLeague({ autoReleaseDays: 7 });
        const handOnly = await w.sportLeague();
        const off = await w.sportLeague({ isActive: false, autoReleaseDays: 7 });
        const due = [
          await w.event(synced, { startsAt: at(3), status: SportEventStatus.DRAFT }),
          await w.event(synced, { startsAt: at(5), status: SportEventStatus.DRAFT }),
        ];
        const notDue = [
          await w.event(synced, { startsAt: at(30), status: SportEventStatus.DRAFT }),
          await w.event(synced, { startsAt: at(4) }),
          await w.event(synced, { startsAt: at(4), status: SportEventStatus.DRAFT, testEvent: true }),
          await w.event(synced, { startsAt: at(-1), status: SportEventStatus.DRAFT, slotStatus: SeasonSlotStatus.IN_PROGRESS }),
          await w.event(handOnly, { startsAt: at(4), status: SportEventStatus.DRAFT }),
          await w.event(off, { startsAt: at(4), status: SportEventStatus.DRAFT }),
        ];
        const mine = [...due, ...notDue];
        const found = (await w.events.findAutoReleaseCandidates(NOW, at(7))).filter((candidate) => mine.includes(candidate.id));
        expect(found.map((candidate) => candidate.id)).toEqual([...due].sort(byText));
        expect(found.map(({ syncProviderId, autoReleaseDaysBeforeStart }) => ({ syncProviderId, autoReleaseDaysBeforeStart }))).toEqual([
          { syncProviderId: SOURCE, autoReleaseDaysBeforeStart: 7 },
          { syncProviderId: SOURCE, autoReleaseDaysBeforeStart: 7 },
        ]);
      });
    });
  },
);
