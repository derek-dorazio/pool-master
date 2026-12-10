/**
 * The world the sport events contract suites run in (rules/testing-rules.md §2 *In-memory fakes*):
 * the in-memory sport events store's ports, or their Prisma adapters, and the seeding each target
 * offers. Each world's sport leagues are its own golf leagues, so a read by league or Season
 * answers only the case's rows. A suite file runs `afterSportEventsWorlds` after its cases.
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
  SportEventSlotParticipantValuationRepository,
  SportEventSlotTierRepository,
  SportLeagueRepository,
  SportRepository,
} from '@poolmaster/shared/db';
import { ParticipantType, ProviderCode, type SeasonSlotStatus, Sport, type SportEventParticipantStatus, SportEventStatus, providerSourceIdOf } from '@poolmaster/shared/domain';
import {
  PrismaParticipantProviderMappingRepository,
  PrismaParticipantRepository,
  PrismaPlatformPricingProfileRepository,
  PrismaPlatformTierProfileRepository,
  PrismaSportEventParticipantRepository,
  PrismaSportEventRepository,
  PrismaSportEventRoundRepository,
  PrismaSportEventSlotParticipantValuationRepository,
  PrismaSportEventSlotTierRepository,
  PrismaSportLeagueRepository,
  PrismaSportRepository,
} from '../../../packages/core-api/src/adapters';
import { BALLDONTLIE_TEST_PROVIDER_ID, TEST_PROVIDER_ROWS } from '../../support/balldontlie-provider-rows';
import { fixtureSeasonId, mapEventToProvider } from '../../support/event-edition';
import { type InMemorySportEvents, providerMappingOf } from '../../support/in-memory-sport-events';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { createEventOnSlots, createEventRounds } from '../../support/slotted-events';
import { sportPlay } from '../../support/sport-play';
import { sportRowKeys } from '../../support/sport-rows';
import { deleteTestSportLeagues, testSlotIdIn } from '../../support/test-slots';
import { cleanupTestData, getAppPrisma, getPrisma } from '../helpers';
import { seedContest, seedLeague } from './postgres-rows';

export const YEAR = 2031;
export const SOURCE = providerSourceIdOf(ProviderCode.BALLDONTLIE);
export const DAY = 24 * 60 * 60 * 1000;
export const NOW = new Date('2031-05-01T12:00:00.000Z');
export const at = (days: number) => new Date(NOW.getTime() + days * DAY);

export interface LeagueSeed {
  isActive?: boolean;
  /** Synced from BALLDONTLIE's PGA TOUR league, releasing its drafts on their own this many days out. */
  autoReleaseDays?: number;
}

export interface SeededLeague {
  id: string;
  sportId: string;
  seasonId: string;
}

export interface EventSeed {
  name?: string;
  startsAt: Date;
  status?: SportEventStatus;
  /** Made on a test slot, so a test event; a slot the sync keeps by default. */
  testEvent?: boolean;
  /** Another Season of the league than its current one. */
  seasonId?: string;
  /** The status of its first slot. */
  slotStatus?: SeasonSlotStatus;
  /** The starts of slots it plays after its first, each a slot the sync keeps. */
  laterSlotsAt?: readonly Date[];
}

export interface FieldSeed {
  status?: SportEventParticipantStatus;
  seedNumber?: number | null;
}

export interface SportEventsWorld {
  sports: SportRepository;
  sportLeagues: SportLeagueRepository;
  participants: ParticipantRepository;
  mappings: ParticipantProviderMappingRepository;
  events: SportEventRepository;
  field: SportEventParticipantRepository;
  rounds: Pick<SportEventRoundRepository, 'findBySportEvent'>;
  tiers: SportEventSlotTierRepository;
  valuations: SportEventSlotParticipantValuationRepository;
  tierProfiles: Pick<PlatformTierProfileRepository, 'findBySportLeague' | 'findById'>;
  pricingProfiles: Pick<PlatformPricingProfileRepository, 'findBySportLeague' | 'findById'>;
  sportLeague(seed?: LeagueSeed): Promise<SeededLeague>;
  season(sportLeagueId: string, championshipYear: number): Promise<string>;
  event(league: SeededLeague, seed: EventSeed): Promise<string>;
  roundsOn(sportEventId: string, rounds: number): Promise<void>;
  participant(sportLeagueId: string, name: string): Promise<string>;
  enter(sportEventId: string, participantId: string, seed?: FieldSeed): Promise<string>;
  mapEvent(sportEventId: string, externalId: string): Promise<void>;
  /** A pick of the field row by an entry of a contest on its event. */
  pick(sportEventParticipantId: string): Promise<void>;
}

const sportLeagueIds: string[] = [];

/** Removes the worlds' sport leagues and everything on them; a suite's afterAll runs it before teardown. */
export async function afterSportEventsWorlds(): Promise<void> {
  await cleanupTestData();
  const prisma = getPrisma();
  await prisma.sportEvent.deleteMany({ where: { sportLeagueId: { in: sportLeagueIds } } });
  await prisma.participant.deleteMany({ where: { sportLeagueId: { in: sportLeagueIds } } });
  await prisma.sportLeague.updateMany({ where: { id: { in: sportLeagueIds } }, data: { selectedProviderMappingId: null } });
  await prisma.sportLeagueProviderMapping.deleteMany({ where: { sportLeagueId: { in: sportLeagueIds } } });
  await deleteTestSportLeagues(prisma, sportLeagueIds);
}

/** The field row the event holds for the participant. */
async function fieldRowOf(field: SportEventParticipantRepository, sportEventId: string, participantId: string): Promise<string> {
  const row = (await field.findBySportEvent(sportEventId)).find((each) => each.participantId === participantId);
  if (!row) throw new Error(`No field row for ${participantId} on ${sportEventId}`);
  return row.id;
}

export async function postgresSportEvents(): Promise<SportEventsWorld> {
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
    tiers: new PrismaSportEventSlotTierRepository(app),
    valuations: new PrismaSportEventSlotParticipantValuationRepository(app),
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
    event: async (league, { name, startsAt, status, testEvent = false, seasonId = league.seasonId, slotStatus, laterSlotsAt = [] }) => {
      const slotId = await testSlotIdIn(prisma, league.id, seasonId, startsAt, null, testEvent);
      if (slotStatus !== undefined) await prisma.sportLeagueSeasonCompetitionSlot.update({ where: { id: slotId }, data: { status: slotStatus } });
      const laterIds = [];
      for (const later of laterSlotsAt) laterIds.push(await testSlotIdIn(prisma, league.id, seasonId, later, null, false));
      const event = await createEventOnSlots(prisma, { sportLeagueId: league.id, sportLeagueSeasonId: seasonId, name: name ?? `Open ${randomUUID().slice(0, 6)}`, seasonSlotIds: [slotId, ...laterIds], status });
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
    pick: async (sportEventParticipantId) => {
      const { sportEventId } = await prisma.sportEventParticipant.findUniqueOrThrow({ where: { id: sportEventParticipantId }, select: { sportEventId: true } });
      const { leagueId, commissionerId } = await seedLeague('Events Contract');
      const contestId = await seedContest(leagueId, [sportEventId]);
      const squad = await prisma.squad.create({ data: { leagueId, createdBy: commissionerId, name: `Squad ${randomUUID().slice(0, 6)}` }, select: { id: true } });
      const entry = await prisma.contestEntry.create({ data: { contestId, squadId: squad.id, name: 'Entry 1' }, select: { id: true } });
      await prisma.contestEntryPick.create({ data: { entryId: entry.id, sportEventParticipantId } });
    },
  };
}

export function inMemorySportEvents(store: InMemorySportEvents): SportEventsWorld {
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
    tiers: store.tierRepo(),
    valuations: store.valuationRepo(),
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
    event: async (league, { name, startsAt, status = SportEventStatus.SCHEDULED, testEvent = false, seasonId = league.seasonId, slotStatus, laterSlotsAt = [] }) => {
      const slotId = store.addTestSlot({ id: league.id, currentSeasonId: seasonId }, startsAt, {
        ...(!testEvent && { isTestData: false, label: null }),
        ...(slotStatus !== undefined && { status: slotStatus }),
      });
      const laterIds = laterSlotsAt.map((later) => store.addTestSlot({ id: league.id, currentSeasonId: seasonId }, later, { isTestData: false, label: null }));
      const [event] = await events.createMany([{
        name: name ?? `Open ${randomUUID().slice(0, 6)}`, startDate: startsAt, status, sportLeagueId: league.id, sportLeagueSeasonId: seasonId,
        autoLifecycleEnabled: true, seasonSlotIds: [slotId, ...laterIds],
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
    pick: async (sportEventParticipantId) => {
      store.picksByEntry.set(sportEventParticipantId, (store.picksByEntry.get(sportEventParticipantId) ?? 0) + 1);
    },
  };
}

export const ids = (rows: ReadonlyArray<{ id: string }>) => rows.map((row) => row.id);
export const byText = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);
/** The rows among `mine`, in the order answered. */
export const among = (answered: readonly string[], mine: readonly string[]) => answered.filter((id) => mine.includes(id));
export const binding = (participantId: string, sportLeagueId: string, externalId: string) => ({
  participantId, sportLeagueId, participantType: ParticipantType.INDIVIDUAL, providerId: BALLDONTLIE_TEST_PROVIDER_ID, externalId, mappedAt: NOW,
});

