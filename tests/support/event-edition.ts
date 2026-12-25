import { StartPrecision } from '@poolmaster/shared/domain';
/**
 * #2003, #2010 — every SportEvent is one sport league's, in one Season of that league (a composite
 * key). A test that writes an event row directly needs both, and usually does not care about
 * either: `freshEventEdition` gives the shared fixture tour (or the league named) and its Season.
 *
 * The fixture tour hangs off a real sport row (GOLF unless the test names another) because the
 * sport list validates names against the Sport enum; a made-up sport row would break any contract
 * test that lists sports. Each sport has its own fixture tour, playing as that sport's leagues are
 * seeded, since an event is scored by its league's family (#2001), and an event reads its sport
 * through its Season's league (#2042, #2004): a test about another sport's event names that sport.
 */
import { randomInt, randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient, PrismaSeriesFormat, PrismaSlotKind, PrismaSlotPairing, SportEvent } from '@prisma/client';
import { ensureChampionshipYears } from './championship-years';
import { type ProviderCode, Sport, type PeriodUnit } from '@poolmaster/shared/domain';
import { competitionFor, seasonCompetitionFor } from './competitions';
import { sportLeagueRowDefaults } from './league-profiles';
import { sportPlay } from './sport-play';
import { sportRowKeys } from './sport-rows';
import { codeOf } from './narrow';
import { makeSeasonCurrent } from './current-season';
import { createEventOnSlots, type SlottedEventInput } from './slotted-events';
import { dateSyncedSlot, uniqueTestSlotLabel } from './test-slots';
import { adaptersOver, seedUnit } from './adapters-over';

export const FIXTURE_TOUR_NAME = 'Fixture Tour (plans/147 test editions)';

const LINKED_EVENT_ROUNDS = 4;
/** The key prefix of the slot definition a linked provider event is played in, one made per event. */
const LINKED_EVENT_SLOT_KEY = 'LINKED_EVENT';
let linkedEventCount = 0;

type Db = Pick<PrismaClient, 'sport' | 'sportLeague' | 'sportLeaguePhase' | 'sportLeagueCompetition' | 'sportLeagueCompetitionSlot' | 'sportLeagueSeason' | 'championshipYear' | 'platformTierProfile' | 'platformPricingProfile' | 'platformLockProfile'>;

/** What an event row needs to be one league's (#2010): spread it into `sportEvent.create`. */
export interface EventEdition {
  sportLeagueId: string;
  sportLeagueSeasonId: string;
}

/** The time zone a test league's calendar weeks break in: test leagues keep UTC. */
export const TEST_LEAGUE_TIME_ZONE = 'UTC';

/**
 * The Season of `sportLeagueId` named for `championshipYear` (#2003). Seasons are added by
 * migration: a migration's league already has its recent ones, and a test's own league is given
 * the calendar-year Season it asks for, made on first use. Two first uses racing find the winner's.
 */
export async function fixtureSeasonId(
  prisma: Pick<PrismaClient, 'sportLeagueSeason' | 'championshipYear'>,
  sportLeagueId: string,
  championshipYear: number,
): Promise<string> {
  await ensureChampionshipYears(prisma, [championshipYear]);
  const where = { sportLeagueId_championshipYear: { sportLeagueId, championshipYear } };
  try {
    return (await prisma.sportLeagueSeason.upsert({
      where,
      create: {
        sportLeagueId,
        championshipYear,
        name: String(championshipYear),
        startsAt: new Date(Date.UTC(championshipYear, 0, 1)),
        endsAt: new Date(Date.UTC(championshipYear + 1, 0, 1) - 1),
      },
      update: {},
      select: { id: true },
    })).id;
  } catch (error) {
    if (codeOf(error) !== 'P2002') throw error;
    return (await prisma.sportLeagueSeason.findUniqueOrThrow({ where, select: { id: true } })).id;
  }
}

/**
 * The Season year every fixture uses when its caller names no Season (#3905): one year for the
 * whole run, read once, never worked out again from a date. A test dates its events from today,
 * so a per-call or per-start year splits one contest's events over two Seasons when they fall
 * either side of New Year, or when the run crosses midnight on 31 December (#3886). A test that
 * means a particular Season states it, by `championshipYear` or `sportLeagueSeasonId`.
 */
export const RUN_SEASON_YEAR = new Date().getUTCFullYear();

/**
 * Makes `championshipYear`'s Season `sportLeagueId`'s current one, made on first use: what the
 * daily recompute does for a migration's league, for a test league that creates events through
 * the API (a new event goes in the current Season).
 */
export async function withCurrentSeason(
  prisma: PrismaClient,
  sportLeagueId: string,
  championshipYear = RUN_SEASON_YEAR,
): Promise<string> {
  const seasonId = await fixtureSeasonId(prisma, sportLeagueId, championshipYear);
  // A Season a migration adds has every phase and competition of its league; one a fixture made is
  // given them, so a test slot of any of the league's definitions can be added to it.
  const phases = await prisma.sportLeaguePhase.findMany({ where: { sportLeagueId }, select: { id: true } });
  await prisma.sportLeagueSeasonPhase.createMany({
    data: phases.map((phase) => ({ sportLeagueId, sportLeagueSeasonId: seasonId, sportLeaguePhaseId: phase.id })),
    skipDuplicates: true,
  });
  const competitions = await prisma.sportLeagueCompetition.findMany({ where: { sportLeagueId }, select: { id: true, sportLeaguePhaseId: true } });
  await prisma.sportLeagueSeasonCompetition.createMany({
    data: competitions.map((competition) => ({
      sportLeagueId, sportLeagueSeasonId: seasonId, sportLeaguePhaseId: competition.sportLeaguePhaseId, sportLeagueCompetitionId: competition.id,
    })),
    skipDuplicates: true,
  });
  await makeSeasonCurrent(prisma, sportLeagueId, seasonId);
  return seasonId;
}

export async function freshEventEdition(
  prisma: Db,
  options: { championshipYear?: number; onPgaTour?: boolean; sport?: Sport; sportLeagueId?: string } = {},
): Promise<EventEdition> {
  const sport = await sportRow(prisma, options.sport ?? Sport.GOLF);
  // Every contest setup is one sport league's (#1825), and the fixture tour has none: an event a
  // contest is made from a seeded setup on goes on the PGA TOUR, the migrations' own league. An
  // event is in its Season's league (#2004), so a test wanting a league of its own names it here.
  const tour = options.sportLeagueId !== undefined
    ? { id: options.sportLeagueId }
    : options.onPgaTour
      ? await prisma.sportLeague.findUniqueOrThrow({ where: { sportId_name: { sportId: sport.id, name: 'PGA TOUR' } } })
      : { id: await fixtureTourId(prisma, sport.sport) };
  const sportLeagueSeasonId = await fixtureSeasonId(prisma, tour.id, options.championshipYear ?? RUN_SEASON_YEAR);
  return { sportLeagueId: tour.id, sportLeagueSeasonId };
}

/**
 * The fixture tour's id, made on first use. A provider feed's participants are the event league's
 * (#1853), so a test whose sync or live scores reach a `freshEventEdition` event puts its golfers
 * here. Like every league a migration adds (#2002), the tour has its phase and slot definitions: a
 * regular season of one tournament, the slot its Seasons and events link to once they have one.
 */
export async function fixtureTourId(prisma: Db, sportCode: Sport = Sport.GOLF): Promise<string> {
  const sport = await sportRow(prisma, sportCode);
  const where = { sportId_name: { sportId: sport.id, name: FIXTURE_TOUR_NAME } };
  let sportLeagueId: string;
  try {
    sportLeagueId = (await prisma.sportLeague.upsert({
      where,
      create: { ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: FIXTURE_TOUR_NAME, timeZone: TEST_LEAGUE_TIME_ZONE },
      update: {},
      select: { id: true },
    })).id;
  } catch (error) {
    // Two reads made it at once: the one that lost finds the winner's.
    if (codeOf(error) !== 'P2002') throw error;
    sportLeagueId = (await prisma.sportLeague.findUniqueOrThrow({ where, select: { id: true } })).id;
  }
  await fixtureTourStructure(prisma, sportLeagueId);
  return sportLeagueId;
}

const FIXTURE_TOUR_SLOT_KEY = 'FIXTURE_TOURNAMENT';

/** How the fixture tour's slot is played: as its league is scored, with no periods (test data only). */
async function fixtureSlotPlay(prisma: Db, sportLeagueId: string) {
  const { scoringFamily } = await prisma.sportLeague.findUniqueOrThrow({ where: { id: sportLeagueId }, select: { scoringFamily: true } });
  return { matchFormat: scoringFamily === 'HEAD_TO_HEAD' ? 'HEAD_TO_HEAD' as const : 'FIELD' as const, canEndTied: false };
}

/** The fixture tour's one phase, competition and slot; `skipDuplicates` lets two first uses race safely. */
async function fixtureTourStructure(prisma: Db, sportLeagueId: string): Promise<void> {
  const { competitionId } = await competitionFor(prisma, { sportLeagueId, phase: 'REGULAR' });
  await prisma.sportLeagueCompetitionSlot.createMany({
    data: [{
      sportLeagueId, sportLeagueCompetitionId: competitionId, key: FIXTURE_TOUR_SLOT_KEY, slotKind: 'TOURNAMENT',
      awardsTrophy: false, squaresEligible: false, isNeutralSite: false, seriesFormat: 'SINGLE_GAME', seriesGames: 1, pairing: 'FIXED',
      ...(await fixtureSlotPlay(prisma, sportLeagueId)),
    }],
    skipDuplicates: true,
  });
}

/** The fixture tour's one slot definition: the slot a `freshEventEdition` event can be put in. */
export async function fixtureTourSlotId(prisma: Db, sportCode: Sport = Sport.GOLF): Promise<string> {
  const sportLeagueId = await fixtureTourId(prisma, sportCode);
  return (await prisma.sportLeagueCompetitionSlot.findUniqueOrThrow({ where: { sportLeagueId_key: { sportLeagueId, key: FIXTURE_TOUR_SLOT_KEY } }, select: { id: true } })).id;
}

/**
 * A slot definition of the league's own, in its phase's first competition (the regular season's
 * unless `phase` says otherwise), keyed `key` (made on first use):
 * a test that needs two events in different slots, or a template covering one of them (#2010).
 */
export async function keyedSlotDefinitionId(
  prisma: Db,
  sportLeagueId: string,
  key: string,
  options: { phase?: 'REGULAR' | 'POSTSEASON'; slotKind?: PrismaSlotKind; weekNumber?: number; name?: string; pairing?: PrismaSlotPairing; seriesGames?: number; seriesFormat?: PrismaSeriesFormat; canEndTied?: boolean; periods?: { unit: PeriodUnit; count: number }; isNeutralSite?: boolean; squaresEligible?: boolean } = {},
): Promise<string> {
  const { competitionId } = await competitionFor(prisma, { sportLeagueId, phase: options.phase ?? 'REGULAR' });
  await prisma.sportLeagueCompetitionSlot.createMany({
    data: [{
      sportLeagueId, sportLeagueCompetitionId: competitionId, key, slotKind: options.slotKind ?? 'TOURNAMENT', weekNumber: options.weekNumber ?? null, name: options.name ?? null,
      awardsTrophy: false, squaresEligible: options.squaresEligible ?? false, isNeutralSite: options.isNeutralSite ?? false,
      seriesFormat: options.seriesFormat ?? ((options.seriesGames ?? 1) > 1 ? 'BEST_OF' : 'SINGLE_GAME'), seriesGames: options.seriesGames ?? 1, pairing: options.pairing ?? 'FIXED',
      ...(await fixtureSlotPlay(prisma, sportLeagueId)),
      ...(options.canEndTied === undefined ? {} : { canEndTied: options.canEndTied }),
      ...(options.periods ? { periodUnit: options.periods.unit, periodCount: options.periods.count } : {}),
    }],
    skipDuplicates: true,
  });
  return (await prisma.sportLeagueCompetitionSlot.findUniqueOrThrow({ where: { sportLeagueId_key: { sportLeagueId, key } }, select: { id: true } })).id;
}

/**
 * Puts the event in a Season slot of the definition (#2010): a test slot of its Season, labelled
 * by the event, so several tests' events can share one definition in one Season. Returns the
 * Season slot's id.
 */
export async function putEventInSlot(
  prisma: PrismaClient | Prisma.TransactionClient,
  sportEventId: string,
  sportLeagueCompetitionSlotId: string,
  /** A synced slot (false) is unlabelled and makes no test event; a test slot is the default. */
  options: { isTestData?: boolean } = {},
): Promise<string> {
  const event = await prisma.sportEvent.findUniqueOrThrow({ where: { id: sportEventId }, select: { sportLeagueId: true, sportLeagueSeasonId: true } });
  const seasonSlotId = await seasonSlotOfDefinition(prisma, event, sportLeagueCompetitionSlotId, { isTestData: options.isTestData ?? true, label: `event ${sportEventId}` });
  await prisma.sportEventSlot.create({ data: { sportEventId, sportLeagueSeasonId: event.sportLeagueSeasonId, sportLeagueSeasonCompetitionSlotId: seasonSlotId } });
  return seasonSlotId;
}

/**
 * A Season slot of the definition in the edition's Season, with no event yet (#2010): a test slot
 * labelled `label`, or, with `isTestData` false, an unlabelled slot the sync keeps. With `dates`,
 * the slot is dated, as the events sync dates a slot from its provider's games. Returns its id.
 */
export async function seasonSlotOfDefinition(
  prisma: PrismaClient | Prisma.TransactionClient,
  edition: EventEdition,
  sportLeagueCompetitionSlotId: string,
  options: { isTestData: boolean; label: string; dates?: { startsAt: Date; endsAt: Date | null } },
): Promise<string> {
  const definition = await prisma.sportLeagueCompetitionSlot.findUniqueOrThrow({
    where: { id: sportLeagueCompetitionSlotId },
    select: { sportLeagueCompetitionId: true, competition: { select: { sportLeaguePhaseId: true } }, seriesFormat: true, seriesGames: true, pairing: true },
  });
  const seasonCompetitionId = await seasonCompetitionFor(prisma, {
    sportLeagueId: edition.sportLeagueId,
    sportLeagueSeasonId: edition.sportLeagueSeasonId,
    competition: { competitionId: definition.sportLeagueCompetitionId, phaseId: definition.competition.sportLeaguePhaseId },
  });
  const { dates } = options;
  if (options.isTestData && dates !== undefined) {
    // A test slot's dates are the root admin's (`createTestSlot`).
    if (!('$transaction' in prisma)) throw new Error('A dated test slot is made on the client, not in a transaction.');
    const created = await seedUnit(prisma, async () => adaptersOver(prisma).sportLeagueSeasons.createTestSlot({
      sportLeagueId: edition.sportLeagueId, sportLeagueSeasonId: edition.sportLeagueSeasonId, slotDefinitionId: sportLeagueCompetitionSlotId,
      label: options.label, start: { at: dates.startsAt, precision: StartPrecision.DATE_TIME },
      end: dates.endsAt === null ? null : { at: dates.endsAt, precision: StartPrecision.DATE_TIME },
    }));
    if (created.outcome !== 'CREATED') throw new Error(`The test slot was not made: ${created.outcome}.`);
    return created.slot.id;
  }
  const seasonSlot = await prisma.sportLeagueSeasonCompetitionSlot.create({
    data: {
      sportLeagueId: edition.sportLeagueId, sportLeagueSeasonId: edition.sportLeagueSeasonId, sportLeagueSeasonCompetitionId: seasonCompetitionId,
      sportLeagueCompetitionSlotId, seriesFormat: definition.seriesFormat, seriesGames: definition.seriesGames, pairing: definition.pairing,
      isTestData: options.isTestData, label: options.isTestData ? options.label : null,
    },
    select: { id: true },
  });
  // The sync dates a slot's both ends from its kickoffs: a slot given no end ends at its one kickoff.
  if (options.dates !== undefined) await dateSyncedSlot(prisma, seasonSlot.id, { startsAt: options.dates.startsAt, endsAt: options.dates.endsAt ?? options.dates.startsAt });
  return seasonSlot.id;
}

/** A sport's row, made on first use (cleanupTestData clears the sports table). */
function sportRow(prisma: Db, sport: Sport) {
  return prisma.sport.upsert({ where: { sport }, create: { sport, ...sportRowKeys(sport) }, update: {} });
}

/**
 * The events made on the fixture tour: a shared cleanup's own. An event a test makes on the PGA
 * TOUR is that test's to remove: other suites running beside it hold PGA TOUR events with rounds
 * and contests, which a sweep of the whole tour would reach (#2010; the series that once told a
 * fixture edition apart are gone).
 */
export const FIXTURE_EDITION_EVENTS: Prisma.SportEventWhereInput = {
  sportLeague: { name: FIXTURE_TOUR_NAME },
};

/**
 * The events the provider with this code knows by `externalId` (#2004): through their
 * provider mappings, since an event holds no provider id of its own.
 */
export function providerEventWhere(providerCode: ProviderCode, externalId: string | Prisma.StringFilter): Prisma.SportEventWhereInput {
  return { providerMappings: { some: { provider: { code: providerCode }, externalId } } };
}

/**
 * The scope a feed job sends with an event's detail or scores (#2182): the event the job is
 * about, found here by the provider's id for it, as the test linked it. A detail no stored event
 * is linked to gets a job about an event that does not exist, so nothing is written.
 */
export async function feedScopeOf(
  prisma: Pick<PrismaClient, 'sportEvent' | 'provider'>,
  detail: { providerCode: ProviderCode; externalId: string },
): Promise<{ sportEventId: string; providerRowId: string }> {
  const [event, provider] = await Promise.all([
    prisma.sportEvent.findFirst({ where: providerEventWhere(detail.providerCode, detail.externalId), select: { id: true } }),
    prisma.provider.findUniqueOrThrow({ where: { code: detail.providerCode }, select: { id: true } }),
  ]);
  return { sportEventId: event?.id ?? randomUUID(), providerRowId: provider.id };
}

/**
 * Gives an event its provider's id for it (#2004), as the sync writes it: a mapping under the
 * event's league's mapping to the provider league `providerLeagueCode` names (BALLDONTLIE's
 * `pga` unless a test names another), made on first use and not selected, so the league's own
 * sync stays as the test left it.
 */
export async function mapEventToProvider(
  prisma: Pick<PrismaClient, 'sportEvent' | 'providerLeague' | 'sportLeagueProviderMapping' | 'sportEventProviderMapping'>,
  sportEventId: string,
  ref: { providerCode: ProviderCode; externalId: string },
  providerLeagueCode = 'pga',
): Promise<void> {
  const { sportLeagueId } = await prisma.sportEvent.findUniqueOrThrow({
    where: { id: sportEventId },
    select: { sportLeagueId: true },
  });
  const providerLeague = await prisma.providerLeague.findFirstOrThrow({
    where: { code: providerLeagueCode, provider: { code: ref.providerCode } },
    select: { id: true, providerId: true },
  });
  const leagueMapping = await prisma.sportLeagueProviderMapping.upsert({
    where: { sportLeagueId_providerLeagueId: { sportLeagueId, providerLeagueId: providerLeague.id } },
    create: { sportLeagueId, providerLeagueId: providerLeague.id },
    update: {},
    select: { id: true },
  });
  await prisma.sportEventProviderMapping.create({
    data: { sportEventId, providerId: providerLeague.providerId, sportLeagueProviderMappingId: leagueMapping.id, externalId: ref.externalId },
  });
}

/**
 * plans/147 — sync updates only an event already holding the provider's id for it; it never
 * creates one. This is the row a sync test starts from: an event on the fixture tour, mapped to the
 * provider's event (#2004) as the sync leaves it, already released (the column default,
 * SCHEDULED), with a four-round schedule, a round a day from the start, because a feed never
 * creates a round (#435).
 */
export async function linkedProviderEvent(
  prisma: PrismaClient,
  input: {
    providerCode: ProviderCode;
    externalId: string;
    name: string;
    startDate: Date;
    /**
     * True gives the id in the insert, as the events sync does (#2004), which needs the league's
     * events provider to be the one named; left out, the id is written after, under any provider.
     */
    asTheSyncMakesIt?: boolean;
  } & (
    /**
     * The event's sport league, the fixture tour unless named, and its Season: the one named, or
     * `championshipYear`'s (as an event a test dates on a fixed day of a given year states), or the
     * run's (`RUN_SEASON_YEAR`). Name the league's own to keep a test's events in the Season its syncs read.
     */
    | { sportLeagueId?: string; sportLeagueSeasonId?: undefined; championshipYear?: number }
    | { sportLeagueId: string; sportLeagueSeasonId: string; championshipYear?: undefined }
  ),
) {
  const edition = input.sportLeagueSeasonId !== undefined
    ? { sportLeagueId: input.sportLeagueId, sportLeagueSeasonId: input.sportLeagueSeasonId }
    : await freshEventEdition(prisma, { sportLeagueId: input.sportLeagueId, championshipYear: input.championshipYear });
  // The event's one synced slot, its four rounds played in it (#2006).
  // A Season holds one synced slot per definition, so each linked event plays a definition of its own.
  linkedEventCount += 1;
  const key = `${LINKED_EVENT_SLOT_KEY}_${String(randomInt(1, 1_000_000))}_${String(linkedEventCount)}`;
  const seasonSlotId = await seasonSlotOfDefinition(prisma, edition, await keyedSlotDefinitionId(prisma, edition.sportLeagueId, key), {
    isTestData: false, label: key, dates: { startsAt: input.startDate, endsAt: null },
  });
  const providerRef = { providerCode: input.providerCode, externalId: input.externalId };
  const event = await createEventOnSlots(prisma, { ...edition, name: input.name, seasonSlotIds: [seasonSlotId], rounds: LINKED_EVENT_ROUNDS, ...(input.asTheSyncMakesIt === true && { providerRef }) });
  if (input.asTheSyncMakesIt !== true) await mapEventToProvider(prisma, event.id, providerRef);
  return event;
}

/**
 * Makes every template of the league cover every slot its events play (#2010), putting an event
 * that plays none in a test slot of one definition (TEST_TOURNAMENT) first. Templates are offered
 * by the slots an event plays, and until the sync gives events their slots (slice 8) a test's
 * loaded events play none, or only the test slot they were made on.
 */
export async function coverLeagueEventsWithTestSlot(prisma: PrismaClient, sportLeagueId: string): Promise<void> {
  const definitionId = await keyedSlotDefinitionId(prisma, sportLeagueId, 'TEST_TOURNAMENT');
  const unslotted = await prisma.sportEvent.findMany({ where: { sportLeagueId, slots: { none: {} } }, select: { id: true } });
  for (const event of unslotted) await putEventInSlot(prisma, event.id, definitionId);
  const played = await prisma.sportLeagueSeasonCompetitionSlot.findMany({
    where: { sportLeagueId, eventSlot: { isNot: null } },
    select: { sportLeagueCompetitionSlotId: true },
    distinct: ['sportLeagueCompetitionSlotId'],
  });
  const templates = await prisma.contestConfigTemplate.findMany({ where: { sportLeagueId }, select: { id: true } });
  await prisma.contestConfigTemplateSlot.createMany({
    data: templates.flatMap((template) => played.map((slot) => ({ sportLeagueId, templateId: template.id, sportLeagueCompetitionSlotId: slot.sportLeagueCompetitionSlotId }))),
    skipDuplicates: true,
  });
}

/** A round's slot as `eventRoundSlots` makes it: a definition of the league, keyed by its kind unless `key` is given. */
export interface TestRoundSlot {
  slotKind: PrismaSlotKind;
  /** A WEEK slot's number in its season; none for any other kind. */
  weekNumber?: number;
  key?: string;
  name?: string;
  pairing?: PrismaSlotPairing;
  seriesGames?: number;
  /** How a match of more Games is won; a best-of series unless given (#3839). */
  seriesFormat?: PrismaSeriesFormat;
  /** Whether a game of it can end level; not unless given. */
  canEndTied?: boolean;
  /** What its games are played in (#2047): four quarters a football game; none unless given. */
  periods?: { unit: PeriodUnit; count: number };
  /** Whether its games are played at a neutral site (#2154); at home unless given. */
  isNeutralSite?: boolean;
  /** Whether it takes squares (#2476); not unless given. */
  squaresEligible?: boolean;
}

/** A round's slot with its dates, as `createEventOnRoundSlots` makes it. */
export type DatedRoundSlot = TestRoundSlot & { startsAt: Date; endsAt?: Date | null };

/**
 * An event playing a round in each of these slots (#2006), each a Season slot of a postseason
 * definition of its league made on first use, in the order given (a bracket: its FINAL last), with
 * the dates given. Its dates and rounds are worked out from them as an event's are
 * (`createEventOnSlots`). Answers the event and each round's SportEventSlot id, round 1 first.
 */
export async function createEventOnRoundSlots(
  prisma: PrismaClient,
  event: Omit<SlottedEventInput, 'slots' | 'rounds' | 'isTestData'>,
  slots: readonly DatedRoundSlot[],
  /** Synced slots (false) make an event the sync made; test slots are the default. */
  options: { isTestData?: boolean } = {},
): Promise<{ event: SportEvent; eventSlotIds: string[] }> {
  const isTestData = options.isTestData ?? true;
  const seasonSlotIds: string[] = [];
  for (const slot of slots) {
    const definitionId = await keyedSlotDefinitionId(prisma, event.sportLeagueId, slot.key ?? slot.slotKind, { phase: 'POSTSEASON', ...slot });
    seasonSlotIds.push(await seasonSlotOfDefinition(prisma, event, definitionId, {
      isTestData, label: uniqueTestSlotLabel(), dates: { startsAt: slot.startsAt, endsAt: slot.endsAt ?? null },
    }));
  }
  const created = await createEventOnSlots(prisma, { ...event, seasonSlotIds, rounds: slots.length });
  const eventSlots = await prisma.sportEventSlot.findMany({ where: { sportEventId: created.id }, select: { id: true, sportLeagueSeasonCompetitionSlotId: true } });
  const eventSlotOf = new Map(eventSlots.map((row) => [row.sportLeagueSeasonCompetitionSlotId, row.id]));
  return { event: created, eventSlotIds: seasonSlotIds.map((id) => { const eventSlotId = eventSlotOf.get(id); if (eventSlotId === undefined) throw new Error(`Season slot ${id} is not the event's.`); return eventSlotId; }) };
}

/**
 * Puts the event in one Season slot per round (#2006), each of a postseason definition of its
 * league made on first use, in the order given (a bracket: its FINAL last). Answers each round's
 * SportEventSlot id, round 1 first, for rounds written straight to the database.
 */
export async function eventRoundSlots(
  prisma: PrismaClient | Prisma.TransactionClient,
  sportEventId: string,
  slots: readonly TestRoundSlot[],
  /** Synced slots (false) keep a synced event synced; test slots are the default. */
  options: { isTestData?: boolean } = {},
): Promise<string[]> {
  const { sportLeagueId } = await prisma.sportEvent.findUniqueOrThrow({ where: { id: sportEventId }, select: { sportLeagueId: true } });
  const ids: string[] = [];
  for (const slot of slots) {
    const definitionId = await keyedSlotDefinitionId(prisma, sportLeagueId, slot.key ?? slot.slotKind, { phase: 'POSTSEASON', ...slot });
    const seasonSlotId = await putEventInSlot(prisma, sportEventId, definitionId, options);
    ids.push((await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId, sportLeagueSeasonCompetitionSlotId: seasonSlotId }, select: { id: true } })).id);
  }
  return ids;
}
