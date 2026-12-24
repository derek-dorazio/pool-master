import { CALCULATED_TIERS, CALCULATED_PRICES } from '../../support/calculated-writes';
import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
import { expect } from '@jest/globals';
import { testCurrentJobStart } from '../../support/in-memory-background-jobs';
import { randomUUID } from 'node:crypto';
import { StartPrecision, sportEventEndsBy, AdminOverrideFact, AdminOverrideKind, AdminOverrideStatus, BackgroundJobType, CompetitionFormat, ContestStatus, EventGrouping, GameSideStatus, MatchStatus, ParticipantStandingStatus, SportEventParticipantStatus, ProviderCode, SeasonSlotStatus, Sport, SportEventStatus, TierSetKind, TierSpread } from '@poolmaster/shared/domain';
import type { FieldSideWrite, FieldStandingWrite } from '@poolmaster/shared/db';
import {
  PrismaFieldGameRepository,
  PrismaParticipantProviderMappingRepository,
  PrismaParticipantRepository,
  PrismaSportEventParticipantRepository,
  PrismaSportEventSlotParticipantValuationRepository,
  PrismaSportEventRepository,
  PrismaSportEventRoundMatchRepository,
  PrismaSportEventRoundRepository,
  PrismaSportEventSlotTierRepository,
  PrismaBackgroundJobRepository,
} from '../../../packages/core-api/src/adapters';
import { createSportEventParticipantService } from '../../../packages/core-api/src/modules/events/wiring';
import { testDomainEvents } from '../../support/domain-events';
import { BackgroundJobQueue } from '../../../packages/core-api/src/modules/background-jobs';
import { SportEventAutoReleaseScheduler } from '../../../packages/core-api/src/modules/events/sport-event-auto-release-scheduler';
import {
  cleanupTestData,
  createTestUser,
  getAppPrisma,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests, integrationAdapters, integrationPlayerFieldRows,
  integrationEventFieldCache,
  viaRootAdminWriteRoute,
  integrationSyncFindings,
  integrationEventDerivations,
  asWriteRoute,
  eachCallAsWriteRoute,
  integrationJobUnitOfWork,
} from '../helpers';
import { findUnindexedScans } from '../index-check';
import { expectAtMostStatements, recordStatements, statementShape } from '../statement-log';
import { createMatchRow } from '../../support/match-rows';
import { expectSameStatementCount } from '../query-scaling';
import { createRoundRows, createSportEventRow, createTierRows, newEventIds } from '../../support/sport-event-rows';
import { freshEventEdition, linkedProviderEvent, mapEventToProvider, fixtureSeasonId } from '../../support/event-edition';
import { standardPricingIn } from '../../support/budget-pricing';
import { tierSetSlot } from '../../support/event-tier-sets';
import { refreshEventLocks } from '../event-locks';
import { expectDefined } from '../../support/expect-defined';
import { TEST_DATA_FIELD_FACTS } from '../../support/fed-facts';
import { createFieldRows } from '../../support/field-row-seeds';
import { setSlotStatusByHand } from '../../support/slot-status-by-hand';
import { dateSyncedSlot, linkTestSlot, testSlotIdIn } from '../../support/test-slots';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { syncLeagueTo, syncMappingIdOf } from '../../support/league-sync';
import { PrismaProviderSettingsRepository } from '../../../packages/core-api/src/adapters/prisma-provider-settings-repository';
import { insertTestSportLeague } from '../../support/test-sport-league';
import { participantLeagueId } from '../../support/participant-league';
import { sportRowKeys } from '../../support/sport-rows';
import { sportPlay } from '../../support/sport-play';
import { contestOnEvents, entrySlotsCreate } from '../../support/contest-rows';
import { newScoringConfigurationId, newScoringConfigurationIds } from '../../support/scoring-configuration';
import { moveEventStatus } from '../../support/sport-event-status';
import { newRulesConfigurationId, testRules } from '../../support/rules-configuration';
import { runnableSweep } from '../../support/runnable-sweep';
import { dueRowClaimsOver, rowLocksOver } from '../../support/lock-code';
import { roundInAnotherEventsSlot } from '../../support/unreachable-states';

// The event-core write ports and the FIELD Game port (#236, #2008) against real Postgres:
// what each write leaves in the tables, that "all or none" is all or none, and that
// removal takes an event's or a field row's children with it. No mocks.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const TIERS = [
  { tierKey: 'tier-1', tierNumber: 1 },
  { tierKey: 'tier-2', tierNumber: 2 },
];

/** The event's one slot, whose set its tiers and valuations are in (#2044); linked now when it has none. */
function slotOf(event: { id: string }) {
  return tierSetSlot(getPrisma(), event.id);
}

function repos() {
  return {
    events: eachCallAsWriteRoute(new PrismaSportEventRepository(getAppPrisma()), ['delete', 'edit', 'moveStatus', 'writeFacts']),
    rounds: eachCallAsWriteRoute(new PrismaSportEventRoundRepository(getAppPrisma()), ['createMany', 'reschedule']),
    field: eachCallAsWriteRoute(new PrismaSportEventParticipantRepository(getAppPrisma()), ['createMany', 'delete']),
    tiers: eachCallAsWriteRoute(new PrismaSportEventSlotTierRepository(getAppPrisma()), ['createMany']),
    valuations: new PrismaSportEventSlotParticipantValuationRepository(getAppPrisma()),
    fieldGames: new PrismaFieldGameRepository(getAppPrisma()),
    participants: new PrismaParticipantRepository(getAppPrisma(), rowLocksOver(getAppPrisma())),
    mappings: new PrismaParticipantProviderMappingRepository(getAppPrisma()),
  };
}

async function golfSportId(): Promise<string> {
  const sport = await getPrisma().sport.upsert({
    where: { sport: Sport.GOLF },
    create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) },
    update: {},
  });
  return sport.id;
}

const ROUND_1_DONE = new Date('2026-06-04T22:00:00.000Z');

/** A golfer's finished round as the stroke-play writer sends it. */
function golferSide(sportEventParticipantId: string, strokes: number, scoreToPar: number): FieldSideWrite {
  return { sportEventParticipantId, score: strokes, scoreToPar, periodsCompleted: 18, position: null, startPosition: null, status: GameSideStatus.FINISHED };
}

/** A golfer's standing once their event is complete. */
function golferStanding(sportEventParticipantId: string, total: number, scoreToPar: number): FieldStandingWrite {
  return { sportEventParticipantId, position: null, displayPosition: null, status: ParticipantStandingStatus.COMPLETE, asOf: new Date(), total, scoreToPar };
}

async function createEvent(name = 'Repository Open', championshipYear?: number, startDate = new Date('2026-06-04T12:00:00.000Z')) {
  return createSportEventRow(repos().events, {
    ...(await freshEventEdition(getPrisma(), { championshipYear })),
    name,
    venue: 'Harbour Links',
    startDate,
    end: { at: new Date(startDate.getTime() + 3 * 24 * 60 * 60 * 1000), precision: StartPrecision.DATE_TIME },
    status: 'SCHEDULED',
    autoLifecycleEnabled: true,
  });
}

/** Tier settings a calculated write records: any platform tier profile, as the slot's FK needs one. */
async function anyTierSettings() {
  const profile = await getPrisma().platformTierProfile.findFirstOrThrow({ select: { id: true } });
  return { platformTierProfileId: profile.id, tierSize: 4, spread: TierSpread.FIXED_SIZE };
}

async function createParticipants(names: string[]) {
  const sportLeagueId = await participantLeagueId(getPrisma(), await golfSportId());
  return Promise.all(names.map((name) => getPrisma().participant.create({
    data: { sportLeagueId, name, participantType: 'INDIVIDUAL' },
  })));
}

/** An event with one scored, standing, valued golfer on its field, two rounds and two tiers. */
async function createPopulatedEvent() {
  const { rounds, field, tiers, valuations, fieldGames } = repos();
  const event = await createEvent();
  const [golfer] = await createParticipants(['Populated Golfer']);
  await createRoundRows(getPrisma(), rounds, event, [
    { roundNumber: 1, scheduledDate: new Date('2026-06-04T12:00:00.000Z') },
    { roundNumber: 2, scheduledDate: new Date('2026-06-05T12:00:00.000Z') },
  ]);
  await createTierRows(tiers, (await slotOf(event)).id, TIERS);
  await createFieldRows(field, event.id, [{ participantId: golfer.id, seedNumber: 1 }]);
  const [entry] = await field.findBySportEvent(event.id);
  const [tier] = await tiers.findBySlot((await slotOf(event)).id, TierSetKind.FIELD);
  await valuations.assignTiers(await slotOf(event), [{ sportEventParticipantId: entry.id, sportEventSlotTierId: tier.id, tierOrderIndex: 1 }]);
  await fieldGames.applyResults(event.id, { standingsBefore: await fieldGames.findStandings(event.id),
    writtenAt: new Date(),
    games: [{ roundNumber: 1, status: MatchStatus.COMPLETED, completedAt: ROUND_1_DONE, sides: [golferSide(entry.id, 70, -2)] }],
    standings: [golferStanding(entry.id, 70, -2)],
  });
  return { event, entry, golfer };
}

describe('SportEventRepository — writes', () => {
  it('creates an event, finds it by the provider\'s id for it within its sport league only, and clears nullable fields with null but leaves undefined ones alone', async () => {
    const { events } = repos();
    const event = await createEvent();
    const externalId = `repo-${randomUUID()}`;
    await mapEventToProvider(getPrisma(), event.id, { providerCode: ProviderCode.BALLDONTLIE, externalId });

    await expect(events.findByProviderRefs(ProviderCode.BALLDONTLIE, event.sportLeagueId, [externalId])).resolves.toMatchObject([{ id: event.id, providerMappings: [{ providerCode: ProviderCode.BALLDONTLIE, providerName: 'BALLDONTLIE', externalId }] }]);
    await expect(events.findByProviderRefs(ProviderCode.BALLDONTLIE, randomUUID(), [externalId])).resolves.toEqual([]);
    await expect(events.findByProviderRefs(ProviderCode.BALLDONTLIE, event.sportLeagueId, ['nobody'])).resolves.toEqual([]);

    const updated = await events.edit(event.id, { venue: null, end: null, name: 'Renamed Open', location: undefined });

    expect(updated).toMatchObject({ name: 'Renamed Open', venue: undefined, roundCount: 0 });
    expect(updated.endDate).toBeUndefined();
  });

  it('writes an event\'s day-only end with its precision and reads it back over by the end of that day in its league\'s zone; a timed end over at its instant; clearing the end clears both (#3570)', async () => {
    const { events } = repos();
    const event = await createEvent();
    const { timeZone } = await getPrisma().sportLeague.findUniqueOrThrow({ where: { id: event.sportLeagueId }, select: { timeZone: true } });
    const lastDay = new Date('2026-06-07T00:00:00.000Z');

    const dayOnly = await events.edit(event.id, { end: { at: lastDay, precision: StartPrecision.DATE } });
    expect(dayOnly).toMatchObject({ endDate: lastDay, endDatePrecision: StartPrecision.DATE, endsBy: sportEventEndsBy({ endDate: lastDay, endDatePrecision: StartPrecision.DATE }, timeZone) });
    expect(dayOnly.endsBy?.getTime()).toBeGreaterThan(lastDay.getTime());

    const timed = new Date('2026-06-07T22:30:00.000Z');
    await expect(events.edit(event.id, { end: { at: timed, precision: StartPrecision.DATE_TIME } })).resolves.toMatchObject({ endDate: timed, endDatePrecision: StartPrecision.DATE_TIME, endsBy: timed });

    const cleared = await events.edit(event.id, { end: null });
    expect([cleared.endDate, cleared.endDatePrecision, cleared.endsBy]).toEqual([undefined, undefined, undefined]);
  });

  it('refuses an event end stored without its precision, or a precision with no end', async () => {
    const event = await createEvent();

    await expect(getPrisma().sportEvent.update({ where: { id: event.id }, data: { endDatePrecision: null } })).rejects.toThrow(/sport_events_end_date_precision_check/);
    await expect(getPrisma().sportEvent.update({ where: { id: event.id }, data: { endDate: null } })).rejects.toThrow(/sport_events_end_date_precision_check/);
  });

  it("lists one Season's events through an index that leads on the Season, not by reading every event", async () => {
    const { events } = repos();
    const thisSeason = await createEvent('Season Open', 2031);
    await createEvent('Last Season Open', 2030);

    const { result, statements } = await recordStatements(() => events.findBySeason(thisSeason.sportLeagueSeasonId));

    expect(result.map((row) => row.id)).toEqual([thisSeason.id]);
    expect(statements.map((statement) => statementShape(statement.sql)).join('\n'))
      .toMatch(/"(public"\."sport_events|t0)"\."sport_league_season_id" = \$\?/);
    await expect(findUnindexedScans(statements.map(({ sql }) => ({ sql, test: 'findAll by Season' })))).resolves.toEqual([]);
  });

  it('deletes an event that has rounds, tiers and a scored, valued field — which a bare event delete could not', async () => {
    const { events } = repos();
    const { event } = await createPopulatedEvent();

    await events.delete(event.id);

    const prisma = getPrisma();
    await expect(events.findById(event.id)).resolves.toBeNull();
    await expect(prisma.sportEventRound.count({ where: { sportEventId: event.id } })).resolves.toBe(0);
    await expect(prisma.sportEventSlotTier.count({ where: { slot: { sportEventId: event.id } } })).resolves.toBe(0);
    await expect(prisma.sportEventSlotParticipantValuation.count({ where: { sportEventId: event.id } })).resolves.toBe(0);
    await expect(prisma.sportEventParticipant.count({ where: { sportEventId: event.id } })).resolves.toBe(0);
    await expect(prisma.sportEventRoundMatchGameSideResult.count({ where: { game: { sportEventId: event.id } } })).resolves.toBe(0);
    await expect(prisma.sportEventParticipantStanding.count({ where: { sportEventParticipant: { sportEventId: event.id } } })).resolves.toBe(0);
  });

  it('reads who names an event from its one competition in one joined statement: a nameless competition\'s event as the feed\'s, and a named one\'s by the competition, and none for no event (#3285)', async () => {
    const { events } = repos();
    const prisma = getPrisma();
    const linked = await linkedProviderEvent(prisma, { providerCode: ProviderCode.BALLDONTLIE, externalId: `shape-${randomUUID()}`, name: 'Shape Open', startDate: new Date('2026-06-04T12:00:00.000Z') });

    const { result: fed, statements } = await recordStatements(() => events.findNameShape(linked.id));
    const { slots } = await prisma.sportEvent.findUniqueOrThrow({ where: { id: linked.id }, select: { slots: { select: { seasonSlot: { select: { seasonCompetition: { select: { competition: { select: { id: true } } } } } } } } } });
    await prisma.sportLeagueCompetition.updateMany({ where: { id: { in: slots.map(({ seasonSlot }) => seasonSlot.seasonCompetition.competition.id) } }, data: { name: 'The Shape Championship' } });

    expect(fed).toEqual({ handEntry: { testEvent: false, fedKinds: [] }, eventGrouping: EventGrouping.ONE_EVENT, competitionName: null });
    expect(statements.filter(({ sql }) => sql.startsWith('SELECT'))).toHaveLength(1);
    await expect(events.findNameShape(linked.id)).resolves.toEqual({ handEntry: { testEvent: false, fedKinds: [] }, eventGrouping: EventGrouping.ONE_EVENT, competitionName: 'The Shape Championship' });
    await expect(events.findNameShape(randomUUID())).resolves.toBeNull();
  });

  it('writes an event\'s own name and venue as sent, a venue cleared with null and an omitted fact left alone, and applies the write\'s override effects with it (#3285)', async () => {
    const { events } = repos();
    const event = await createEvent();
    const at = new Date('2026-06-01T12:00:00.000Z');

    await events.writeFacts({ sportEventId: event.id, values: { name: 'Written Open' }, enterableFacts: { source: { kind: 'UNFED', userId: 'admin-1' }, at, overrideEffects: [] } });
    await events.writeFacts({ sportEventId: event.id, values: { venue: null }, enterableFacts: { source: { kind: 'UNFED', userId: 'admin-1' }, at, overrideEffects: [] } });

    await expect(getPrisma().sportEvent.findUniqueOrThrow({ where: { id: event.id }, select: { name: true, venue: true } })).resolves.toEqual({ name: 'Written Open', venue: null });
  });

  it('deletes an event a root admin\'s correction of its own venue stands on, removing the override first, which its key would otherwise refuse (#3285)', async () => {
    const { events } = repos();
    const event = await createEvent();
    const admin = await createTestUser({ isRootAdmin: true });
    await getPrisma().adminOverride.create({ data: { fact: AdminOverrideFact.EVENT_VENUE, sportEventId: event.id, kind: AdminOverrideKind.CORRECTION, enteredByUserId: admin.user.id, enteredAt: new Date(), note: 'The course moved.' } });

    await events.delete(event.id);

    await expect(events.findById(event.id)).resolves.toBeNull();
    await expect(getPrisma().adminOverride.count({ where: { sportEventId: event.id } })).resolves.toBe(0);
  });

  it('counts tiers per event slot and contests per event, zero where there are none', async () => {
    const { events, tiers } = repos();
    const withTiers = await createEvent('With Tiers');
    const bare = await createEvent('Bare');
    const [tieredSlot, bareSlot] = [await slotOf(withTiers), await slotOf(bare)];
    await createTierRows(tiers, tieredSlot.id, TIERS);
    const fixture = await createContestFixture(withTiers.id);

    expect(await events.countTiers([tieredSlot.id, bareSlot.id], [TierSetKind.FIELD, TierSetKind.PLAYER])).toEqual(new Map([
      [TierSetKind.FIELD, new Map([[tieredSlot.id, 2], [bareSlot.id, 0]])],
      [TierSetKind.PLAYER, new Map([[tieredSlot.id, 0], [bareSlot.id, 0]])],
    ]));
    expect(await events.countContests([withTiers.id, bare.id])).toEqual(new Map([[withTiers.id, 1], [bare.id, 0]]));
    expect(fixture.contestId).toBeDefined();
  });

  it('lists, in tier order, the numbers of the tiers no active participant is in — a tier holding only a withdrawn one counts as empty', async () => {
    const { events, tiers, field, valuations } = repos();
    const event = await createEvent('Empty Tiers');
    const bare = await createEvent('No Tiers');
    await createTierRows(tiers, (await slotOf(event)).id, [...TIERS, { tierKey: 'tier-3', tierNumber: 3 }]);
    const [active, withdrawn] = await createParticipants(['Active Golfer', 'Withdrawn Golfer']);
    await field.createMany(event.id, [{ participantId: active.id }, { participantId: withdrawn.id }]);
    await getPrisma().sportEventParticipant.updateMany({ where: { participantId: withdrawn.id }, data: { status: 'WITHDRAWN' } });
    const entries = await field.findBySportEvent(event.id);
    const [tier1, tier2] = await tiers.findBySlot((await slotOf(event)).id, TierSetKind.FIELD);
    await valuations.assignTiers(await slotOf(event), entries.map((entry) => ({
      sportEventParticipantId: entry.id,
      sportEventSlotTierId: entry.participantId === active.id ? tier1.id : tier2.id,
      tierOrderIndex: 1,
      source: 'MANUAL',
    })));

    const [slot, bareSlot] = [await slotOf(event), await slotOf(bare)];
    expect(await events.findEmptyTierNumbers([slot.id, bareSlot.id])).toEqual(new Map([[slot.id, [2, 3]], [bareSlot.id, []]]));
  });

  it('finds the events the lifecycle sweep queues a go-live job for: under way, or scheduled with its start passed, held or not, that an open or draft contest covers, and completed ones an open contest still covers, in one statement with no unindexed scan', async () => {
    const { events } = repos();
    const now = new Date('2026-06-05T12:00:00.000Z');
    const contestOn = async (sportEventId: string, status: ContestStatus) => {
      const fixture = await createContestFixture(sportEventId);
      await getPrisma().contest.update({ where: { id: fixture.contestId }, data: { status } });
    };
    const inProgress = await createEvent('In Progress');
    await moveEventStatus(events, inProgress.id, SportEventStatus.IN_PROGRESS);
    await contestOn(inProgress.id, ContestStatus.OPEN);
    const started = await createEvent('Scheduled, Started');
    await contestOn(started.id, ContestStatus.DRAFT);
    const held = await createEvent('Held');
    await events.edit(held.id, { autoLifecycleEnabled: false });
    await moveEventStatus(events, held.id, SportEventStatus.IN_PROGRESS);
    await contestOn(held.id, ContestStatus.OPEN);
    const ahead = await createEvent('Scheduled, Ahead', undefined, new Date('2026-06-11T12:00:00.000Z'));
    await contestOn(ahead.id, ContestStatus.OPEN);
    const completed = await createEvent('Completed');
    await moveEventStatus(events, completed.id, SportEventStatus.COMPLETED);
    await contestOn(completed.id, ContestStatus.OPEN);
    const completedDraft = await createEvent('Completed, Draft Only');
    await moveEventStatus(events, completedDraft.id, SportEventStatus.COMPLETED);
    await contestOn(completedDraft.id, ContestStatus.DRAFT);
    const allLive = await createEvent('Only Live Contests');
    await moveEventStatus(events, allLive.id, SportEventStatus.IN_PROGRESS);
    await contestOn(allLive.id, ContestStatus.ACTIVE);
    const uncovered = await createEvent('No Contest');
    await moveEventStatus(events, uncovered.id, SportEventStatus.IN_PROGRESS);
    const created = new Set([inProgress.id, started.id, held.id, ahead.id, completed.id, completedDraft.id, allLive.id, uncovered.id]);

    const { result, statements } = await recordStatements(() => events.findIdsWithContestsAtCutoff(now, [ContestStatus.OPEN, ContestStatus.DRAFT], [ContestStatus.OPEN]));

    expect(result.filter((id) => created.has(id)).sort((a, b) => a.localeCompare(b))).toEqual([inProgress.id, started.id, held.id, completed.id].sort((a, b) => a.localeCompare(b)));
    expect(statements).toHaveLength(1);
    await expect(findUnindexedScans(statements.map(({ sql }) => ({ sql, test: 'findIdsWithContestsAtCutoff' })))).resolves.toEqual([]);
  });
  it('finds a scheduled event for its go-live job by its covered slots\' locks, not its computed start: not while its slot locks later', async () => {
    const { events } = repos();
    const now = new Date('2026-06-05T12:00:00.000Z');
    const slotOfEventWhere = (sportEventId: string) => ({ eventSlot: { sportEventId } });
    // Its computed start has passed, but its one slot (a game moved later) has not started.
    const startLater = await createEvent('Computed Start Passed, Slot Ahead');
    await createContestFixture(startLater.id);
    // The sync dates the slot later than the event's computed start (a game moved later).
    const { id: laterSlotId } = await getPrisma().sportLeagueSeasonCompetitionSlot.findFirstOrThrow({ where: slotOfEventWhere(startLater.id), select: { id: true } });
    await dateSyncedSlot(getPrisma(), laterSlotId, { startsAt: new Date('2026-06-08T12:00:00.000Z'), endsAt: new Date('2026-06-08T15:00:00.000Z') });
    // Its lock follows its start, as the lock-time job the sync's write queues moves it (#3078).
    await refreshEventLocks([startLater.id]);

    const found = await events.findIdsWithContestsAtCutoff(now, [ContestStatus.OPEN, ContestStatus.DRAFT], [ContestStatus.OPEN]);

    expect(found).not.toContain(startLater.id);
  });
});

describe('SportEventRoundRepository — writes', () => {
  it('creates every round in one write, keeping each round\'s own end time or none', async () => {
    const { rounds } = repos();
    const event = await createEvent();
    const seasonSlotId = await linkTestSlot(getPrisma(), event);

    await rounds.createMany([
      { sportEventId: event.id, seasonSlotId, roundNumber: 1, scheduledDate: new Date('2026-06-04T12:00:00.000Z'), scheduledEndAt: new Date('2026-06-04T22:00:00.000Z') },
      { sportEventId: event.id, seasonSlotId, roundNumber: 2, scheduledDate: new Date('2026-06-05T12:00:00.000Z') },
    ]);

    const created = await rounds.findBySportEvent(event.id);
    expect(created.map((round) => [round.roundNumber, round.scheduledEndAt ?? null])).toEqual([
      [1, new Date('2026-06-04T22:00:00.000Z')],
      [2, null],
    ]);
  });

  it('reads each round with the slot it is played in, its name and kind from the slot\'s definition', async () => {
    const { rounds } = repos();
    const event = await createEvent();
    const seasonSlotId = await linkTestSlot(getPrisma(), event);
    await rounds.createMany([{ sportEventId: event.id, seasonSlotId, roundNumber: 1, scheduledDate: new Date('2026-06-04T12:00:00.000Z') }]);

    const [round] = await rounds.findBySportEvent(event.id);

    expect(round.slot).toMatchObject({ seasonSlotId, slotKind: expect.any(String), seriesGames: 1, pairing: 'FIXED' });
  });

  it('refuses a round in a slot that is not one of its own event\'s: the composite key keeps every round in its event\'s slots', async () => {
    const { rounds } = repos();
    const [event, other] = [await createEvent('Round Slot Owner'), await createEvent('Round Slot Other')];
    const othersSlotId = await linkTestSlot(getPrisma(), other);
    const { id: othersEventSlotId } = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId: other.id }, select: { id: true } });

    await expect(rounds.createMany([{ sportEventId: event.id, seasonSlotId: othersSlotId, roundNumber: 1, scheduledDate: event.startDate }])).rejects.toThrow();
    await expect(roundInAnotherEventsSlot(getPrisma(), { sportEventId: event.id, sportEventSlotId: othersEventSlotId, roundNumber: 1, scheduledDate: event.startDate })).rejects.toThrow();
    await expect(rounds.findBySportEvent(event.id)).resolves.toEqual([]);
  });

  it('reschedules all or none: an unknown round number leaves every round where it was', async () => {
    const { rounds } = repos();
    const event = await createEvent();
    await createRoundRows(getPrisma(), rounds, event, [{ roundNumber: 1, scheduledDate: new Date('2026-06-04T12:00:00.000Z') }]);

    await expect(rounds.reschedule(event.id, [
      { roundNumber: 1, scheduledDate: new Date('2026-06-05T12:00:00.000Z') },
      { roundNumber: 9, scheduledDate: new Date('2026-06-06T12:00:00.000Z') },
    ])).rejects.toBeDefined();

    const [round] = await rounds.findBySportEvent(event.id);
    expect(round.scheduledDate).toEqual(new Date('2026-06-04T12:00:00.000Z'));
  });
});

describe('SportEventRoundRepository.countCalledOffRounds (#3679)', () => {
  it('counts, per event in one statement, the rounds whose every Game is called off: a round played, one with a Game still to play or none at all is not', async () => {
    const { rounds, fieldGames } = repos();
    const [golf, draw, untouched] = [await createEvent('Called Off Open'), await createEvent('Called Off Draw'), await createEvent('Called Off None')];
    await createRoundRows(getPrisma(), rounds, golf, [1, 2, 3].map((roundNumber) => ({ roundNumber, scheduledDate: new Date(golf.startDate.getTime() + (roundNumber - 1) * 86_400_000) })));
    await fieldGames.applyResults(golf.id, { standingsBefore: [], writtenAt: new Date(), standings: [], games: [
      { roundNumber: 1, status: MatchStatus.COMPLETED, completedAt: ROUND_1_DONE, sides: [] },
      { roundNumber: 2, status: MatchStatus.CANCELLED, completedAt: null, sides: [] },
    ] });
    await createRoundRows(getPrisma(), rounds, draw, [{ roundNumber: 1, scheduledDate: draw.startDate }]);
    const { id: drawRoundId } = await getPrisma().sportEventRound.findFirstOrThrow({ where: { sportEventId: draw.id }, select: { id: true } });
    const { id: drawSlotId } = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId: draw.id }, select: { id: true } });
    const first = await createMatchRow(getPrisma(), { sportEventId: draw.id, sportEventRoundId: drawRoundId, sportEventSlotId: drawSlotId, matchNumber: 1, teams: [null, null], isNeutralSite: true });
    await createMatchRow(getPrisma(), { sportEventId: draw.id, sportEventRoundId: drawRoundId, sportEventSlotId: drawSlotId, matchNumber: 2, teams: [null, null], isNeutralSite: true });
    // Set-up below the repositories: the status the score sync or the Game status entry writes.
    await getPrisma().sportEventRoundMatch.update({ where: { id: first.id }, data: { status: MatchStatus.CANCELLED } });

    const oneCancelled = await recordStatements(() => rounds.countCalledOffRounds([golf.id, draw.id, untouched.id]));
    await getPrisma().sportEventRoundMatch.updateMany({ where: { sportEventId: draw.id }, data: { status: MatchStatus.CANCELLED } });
    const bothCancelled = await rounds.countCalledOffRounds([golf.id, draw.id, untouched.id]);

    expect(oneCancelled.result).toEqual(new Map([[golf.id, 1]]));
    expect(oneCancelled.statements).toHaveLength(1);
    expect(bothCancelled).toEqual(new Map([[golf.id, 1], [draw.id, 1]]));
  });
});

describe('SportEventParticipantRepository — the field', () => {
  it('adds a field in one write, all or none: a participant named twice leaves the field empty', async () => {
    const { field } = repos();
    const event = await createEvent();
    const [ana, ben] = await createParticipants(['Ana', 'Ben']);

    await expect(field.createMany(event.id, [
      { participantId: ana.id },
      { participantId: ben.id },
      { participantId: ana.id },
    ])).rejects.toBeDefined();

    expect(await field.findBySportEvent(event.id)).toEqual([]);
  });

  it('adds rows ACTIVE with no ranking, seed or odds: a row\'s values come from its feed or an entry (#3286)', async () => {
    const { field } = repos();
    const event = await createEvent();
    const [ana, ben] = await createParticipants(['Ana', 'Ben']);

    await field.createMany(event.id, [{ participantId: ana.id }, { participantId: ben.id }]);

    const rows = await field.findBySportEvent(event.id);
    expect(rows.map((row) => [row.participantId, row.status, row.ranking, row.seedNumber, row.oddsToWin])).toEqual([
      [ana.id, SportEventParticipantStatus.ACTIVE, undefined, undefined, undefined],
      [ben.id, SportEventParticipantStatus.ACTIVE, undefined, undefined, undefined],
    ]);
  });

  it('orders the field by seed with unseeded participants last', async () => {
    const { field } = repos();
    const event = await createEvent();
    const [ana, ben, cal] = await createParticipants(['Ana', 'Ben', 'Cal']);
    await createFieldRows(field, event.id, [
      { participantId: ana.id },
      { participantId: ben.id, seedNumber: 2 },
      { participantId: cal.id, seedNumber: 1 },
    ]);

    const rows = await field.findBySportEvent(event.id);
    expect(rows.map((row) => [row.participantId, row.seedNumber])).toEqual([[cal.id, 1], [ben.id, 2], [ana.id, undefined]]);
  });

  it('counts each participant once across several events\' fields, leaving out events not asked for', async () => {
    const { field } = repos();
    const [week1, week2, other] = [await createEvent('Week 1'), await createEvent('Week 2'), await createEvent('Other')];
    const [ana, ben, cal, dee] = await createParticipants(['Ana', 'Ben', 'Cal', 'Dee']);
    await field.createMany(week1.id, [{ participantId: ana.id }, { participantId: ben.id }]);
    await field.createMany(week2.id, [{ participantId: ben.id }, { participantId: cal.id }]);
    await field.createMany(other.id, [{ participantId: dee.id }]);

    expect(await field.countDistinctParticipants([week1.id, week2.id])).toBe(3);
    expect(await field.countDistinctParticipants([])).toBe(0);
  });

  it('counts a team once over a group stage and a knockout whose field is some of the same teams, so a whole-Season survivor\'s team count is the Season\'s teams (#2971 slice E)', async () => {
    const { field } = repos();
    const [groupStage, knockout] = [await createEvent('Group stage'), await createEvent('Knockout')];
    const teams = await createParticipants(['Ana', 'Ben', 'Cal', 'Dee']);
    await field.createMany(groupStage.id, teams.map((team) => ({ participantId: team.id })));
    await field.createMany(knockout.id, teams.slice(0, 2).map((team) => ({ participantId: team.id })));

    expect(await field.countDistinctParticipants([groupStage.id, knockout.id])).toBe(4);
  });

  it('reads several events\' fields as the provider\'s ids for their players in the same statements for 2 events as for 20, each event keyed to its own ids', async () => {
    await expectSameStatementCount({
      seed: async (rows) => {
        const golfers = await createParticipants(Array.from({ length: rows }, (_, index) => `Feed Golfer ${index + 1} ${randomUUID()}`));
        const eventIds: string[] = [];
        for (const [index, golfer] of golfers.entries()) {
          const event = await createEvent(`Feed Open ${index + 1}`);
          eventIds.push(event.id);
          await getPrisma().sportEventParticipant.create({ data: { sportEventId: event.id, participantId: golfer.id } });
          await getPrisma().participantProviderMapping.create({
            data: { participantId: golfer.id, sportLeagueId: golfer.sportLeagueId, providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'INDIVIDUAL', externalId: `feed-${golfer.id}` },
          });
        }
        return { eventIds, golfers, sportLeagueId: expectDefined(golfers[0]).sportLeagueId };
      },
      call: async ({ eventIds, golfers, sportLeagueId }) => ({ eventIds, golfers, fields: await repos().events.findFieldFeedIds(ProviderCode.BALLDONTLIE, sportLeagueId, eventIds) }),
      // Each event's field read as its own golfer's id alone.
      rowsShown: ({ eventIds, golfers, fields }) => eventIds.filter((eventId, index) => [...(fields.get(eventId) ?? [])].join() === `feed-${expectDefined(golfers[index]).id}`).length,
    });
  });

  it('reads events\' links by id, just the id, name, sport league and provider, in one statement that joins their slots, Seasons, leagues and events sync rows and asks whether a provider naming our keys can name each (#3288, #3290), leaving out an id with no event', async () => {
    const { events } = repos();
    const [week1, week2] = [await createEvent('Week 1'), await createEvent('Week 2')];

    const { result: links, statements } = await recordStatements(() => events.findLinks([week1.id, week2.id, randomUUID()]));

    expect([...links].sort((left, right) => String(left.name).localeCompare(String(right.name)))).toEqual([
      { id: week1.id, name: 'Week 1', weekName: null, sportLeagueId: week1.sportLeagueId, providerCode: null },
      { id: week2.id, name: 'Week 2', weekName: null, sportLeagueId: week2.sportLeagueId, providerCode: null },
    ]);
    expect(statements).toHaveLength(1);
    expect(await events.findLinks([])).toEqual([]);
  });

  it('reads field rows by id, leaving out an id with no row, and several events\' fields at once, each by seed, leaving out events not asked for', async () => {
    const { field } = repos();
    const [week1, week2, other] = [await createEvent('Week 1'), await createEvent('Week 2'), await createEvent('Other')];
    const [ana, ben, cal, dee] = await createParticipants(['Ana', 'Ben', 'Cal', 'Dee']);
    await createFieldRows(field, week1.id, [{ participantId: ana.id }, { participantId: ben.id, seedNumber: 1 }]);
    await field.createMany(week2.id, [{ participantId: cal.id }]);
    await field.createMany(other.id, [{ participantId: dee.id }]);
    const [benRow, anaRow] = await field.findBySportEvent(week1.id);

    const byId = await field.findByIds([anaRow.id, benRow.id, randomUUID()]);
    expect(byId.map((row) => row.participantId).sort()).toEqual([ana.id, ben.id].sort());
    expect(await field.findByIds([])).toEqual([]);

    const both = await field.findBySportEvents([week1.id, week2.id]);
    expect(both.filter((row) => row.sportEventId === week1.id).map((row) => row.participantId)).toEqual([ben.id, ana.id]);
    expect(both.filter((row) => row.sportEventId === week2.id).map((row) => row.participantId)).toEqual([cal.id]);
    expect(both).toHaveLength(3);
    expect(await field.findBySportEvents([])).toEqual([]);
  });

  it('patches rows and hand prices all or none; undefined leaves a column, null clears it', async () => {
    const { field, valuations } = repos();
    const event = await createEvent();
    const [ana] = await createParticipants(['Ana']);
    await createFieldRows(field, event.id, [{ participantId: ana.id, ranking: 5, seedNumber: 1 }]);
    const [entry] = await field.findBySportEvent(event.id);

    const slot = await slotOf(event);
    await field.updateMany({ enterableFacts: TEST_DATA_FIELD_FACTS, entries: [{ id: entry.id, updates: { ranking: null, oddsToWin: 12.5 }, valuation: { slot, price: 9.5 } }] });
    await expect(field.updateMany({ enterableFacts: TEST_DATA_FIELD_FACTS, entries: [
      { id: entry.id, updates: { seedNumber: 7 } },
      { id: randomUUID(), updates: { seedNumber: 8 } },
    ] })).rejects.toBeDefined();

    const [after] = await field.findBySportEvent(event.id);
    expect(after).toMatchObject({ ranking: undefined, oddsToWin: 12.5, seedNumber: 1 });
    const [valuation] = await valuations.findBySlot((await slotOf(event)).id, TierSetKind.FIELD);
    // A hand price writes no source (#3287).
    expect(valuation).toMatchObject({ price: 9.5, priceAssignedSource: null, sportEventSlotTierId: null });
  });

  it('removes a field row with its valuation, standing and scored rounds, and counts picks', async () => {
    const { field } = repos();
    const { event, entry } = await createPopulatedEvent();

    await expect(field.countPicks(entry.id)).resolves.toBe(0);
    await field.delete(entry.id);

    await expect(field.findBySportEvent(event.id)).resolves.toEqual([]);
    await expect(getPrisma().sportEventSlotParticipantValuation.count()).resolves.toBe(0);
    await expect(getPrisma().sportEventParticipantStanding.count()).resolves.toBe(0);
    // Its side in the round's FIELD Game goes with it, its result too; the Game stays.
    await expect(getPrisma().sportEventRoundMatchSide.count({ where: { sportEventId: event.id } })).resolves.toBe(0);
    await expect(getPrisma().sportEventRoundMatchGameSideResult.count({ where: { game: { sportEventId: event.id } } })).resolves.toBe(0);
  });

  it('counts the contest-entry picks made of a field row', async () => {
    const { field } = repos();
    const event = await createEvent();
    const [ana] = await createParticipants(['Ana']);
    await field.createMany(event.id, [{ participantId: ana.id }]);
    const [entry] = await field.findBySportEvent(event.id);
    const fixture = await createContestFixture(event.id);
    await getPrisma().contestEntryPick.create({
      data: { entryId: fixture.entryId, sportEventParticipantId: entry.id, isAutoPicked: false },
    });

    await expect(field.countPicks(entry.id)).resolves.toBe(1);
  });
});

describe('SportEventSlotTierRepository and valuations', () => {
  it('replaces tiers: swaps numbers without a unique clash, and a removed tier\'s valuations lose their tier (#3287)', async () => {
    const { tiers, valuations, field } = repos();
    const event = await createEvent();
    const [ana] = await createParticipants(['Ana']);
    await createTierRows(tiers, (await slotOf(event)).id, [...TIERS, { tierKey: 'tier-3', tierNumber: 3 }]);
    await field.createMany(event.id, [{ participantId: ana.id }]);
    const [entry] = await field.findBySportEvent(event.id);
    const tier3 = (await tiers.findBySlot((await slotOf(event)).id, TierSetKind.FIELD))[2];
    await valuations.assignTiers(await slotOf(event), [{ sportEventParticipantId: entry.id, sportEventSlotTierId: tier3.id, tierOrderIndex: 4 }]);

    await tiers.replace((await slotOf(event)).id, [
      { tierKey: 'tier-1', tierNumber: 2 },
      { tierKey: 'tier-2', tierNumber: 1 },
    ]);

    const after = await tiers.findBySlot((await slotOf(event)).id, TierSetKind.FIELD);
    expect(after.map((tier) => [tier.tierKey, tier.tierNumber])).toEqual([['tier-2', 1], ['tier-1', 2]]);
    const [valuation] = await valuations.findBySlot((await slotOf(event)).id, TierSetKind.FIELD);
    expect(valuation).toMatchObject({ sportEventSlotTierId: null, tierOrderIndex: null });
  });

  it('leaves a removed tier\'s valuations without a tier or a tier source when no target is named, so release counts them untiered', async () => {
    const { tiers, valuations, field } = repos();
    const event = await createEvent();
    const [ana] = await createParticipants(['Ana']);
    await createTierRows(tiers, (await slotOf(event)).id, TIERS);
    await field.createMany(event.id, [{ participantId: ana.id }]);
    const [entry] = await field.findBySportEvent(event.id);
    const [, tier2] = await tiers.findBySlot((await slotOf(event)).id, TierSetKind.FIELD);
    await valuations.assignTiers(await slotOf(event), [{ sportEventParticipantId: entry.id, sportEventSlotTierId: tier2.id, tierOrderIndex: 1 }]);

    await tiers.replace((await slotOf(event)).id, [TIERS[0]]);

    await expect(valuations.findBySlot((await slotOf(event)).id, TierSetKind.FIELD)).resolves.toEqual([expect.objectContaining({ sportEventSlotTierId: null, tierAssignedSource: null })]);
    await expect(repos().events.countUntieredActiveParticipants([await slotOf(event)])).resolves.toEqual(new Map([[(await slotOf(event)).id, 1]]));
  });

  it('counts the valuations in each tier of the slots asked for in one grouped read of only those slots\' valuations, not every valuation of every event', async () => {
    const { tiers, valuations, field } = repos();
    const [event, other] = [await createEvent('Counted'), await createEvent('Other')];
    const [ana, ben, cal] = await createParticipants(['Ana', 'Ben', 'Cal']);
    for (const created of [event, other]) await createTierRows(tiers, (await slotOf(created)).id, TIERS);
    await field.createMany(event.id, [{ participantId: ana.id }, { participantId: ben.id }]);
    await field.createMany(other.id, [{ participantId: cal.id }]);
    const [tier1] = await tiers.findBySlot((await slotOf(event)).id, TierSetKind.FIELD);
    const [otherTier1] = await tiers.findBySlot((await slotOf(other)).id, TierSetKind.FIELD);
    const [anaRow, benRow] = await field.findBySportEvent(event.id);
    const [calRow] = await field.findBySportEvent(other.id);
    await valuations.assignTiers(await slotOf(event), [
      { sportEventParticipantId: anaRow.id, sportEventSlotTierId: tier1.id, tierOrderIndex: 1 },
      { sportEventParticipantId: benRow.id, sportEventSlotTierId: tier1.id, tierOrderIndex: 2 },
    ]);
    await valuations.assignTiers(await slotOf(other), [
      { sportEventParticipantId: calRow.id, sportEventSlotTierId: otherTier1.id, tierOrderIndex: 1 },
    ]);

    const countedSlot = await slotOf(event);
    const { result, statements } = await recordStatements(() => tiers.countValuations([countedSlot.id], [TierSetKind.FIELD]));

    expect(result).toEqual([{ sportEventSlotId: countedSlot.id, setKind: TierSetKind.FIELD, sportEventSlotTierId: tier1.id, count: 2 }]);
    const otherSlot = await slotOf(other);
    await expect(tiers.countValuations([countedSlot.id, otherSlot.id], [TierSetKind.FIELD])).resolves.toEqual(expect.arrayContaining([
      { sportEventSlotId: countedSlot.id, setKind: TierSetKind.FIELD, sportEventSlotTierId: tier1.id, count: 2 },
      { sportEventSlotId: otherSlot.id, setKind: TierSetKind.FIELD, sportEventSlotTierId: otherTier1.id, count: 1 },
    ]));
    await expect(tiers.countValuations([], [TierSetKind.FIELD])).resolves.toEqual([]);
    expect(statements).toHaveLength(1);
    expect(statements.map((statement) => statementShape(statement.sql)).join('\n'))
      .not.toContain('FROM "public"."sport_event_slot_participant_valuations" WHERE 1=1');
    await expect(findUnindexedScans(statements.map(({ sql }) => ({ sql, test: 'countValuations' })))).resolves.toEqual([]);
  });

  it('counts only the rows still in the field in a tier, leaving a withdrawn row out though it keeps its place in the tier (#3708)', async () => {
    const { tiers, valuations, field } = repos();
    const event = await createEvent('Withdrawn counted');
    const [ana, ben] = await createParticipants(['Ana', 'Ben']);
    await createTierRows(tiers, (await slotOf(event)).id, TIERS);
    await field.createMany(event.id, [{ participantId: ana.id }, { participantId: ben.id }]);
    const [tier1] = await tiers.findBySlot((await slotOf(event)).id, TierSetKind.FIELD);
    const rows = await field.findBySportEvent(event.id);
    await valuations.assignTiers(await slotOf(event), rows.map((row, index) => ({ sportEventParticipantId: row.id, sportEventSlotTierId: tier1.id, tierOrderIndex: index + 1 })));
    // Ben withdraws after the tiers were placed.
    await getPrisma().sportEventParticipant.updateMany({ where: { sportEventId: event.id, participantId: ben.id }, data: { status: SportEventParticipantStatus.WITHDRAWN } });

    await expect(tiers.countValuations([(await slotOf(event)).id], [TierSetKind.FIELD])).resolves.toEqual([{ sportEventSlotId: (await slotOf(event)).id, setKind: TierSetKind.FIELD, sportEventSlotTierId: tier1.id, count: 1 }]);
    expect((await valuations.findBySlot((await slotOf(event)).id, TierSetKind.FIELD)).map((row) => row.sportEventSlotTierId)).toEqual([tier1.id, tier1.id]);
  });

  it('reads several slots\' tiers, each in tier order, and their valuations at once, leaving out slots not asked for', async () => {
    const { tiers, valuations, field } = repos();
    const [first, second, other] = [await createEvent('First'), await createEvent('Second'), await createEvent('Other')];
    const [ana, ben, cal] = await createParticipants(['Ana', 'Ben', 'Cal']);
    for (const event of [first, second, other]) await createTierRows(tiers, (await slotOf(event)).id, [TIERS[1], TIERS[0]]);
    await field.createMany(first.id, [{ participantId: ana.id }]);
    await field.createMany(second.id, [{ participantId: ben.id }]);
    await field.createMany(other.id, [{ participantId: cal.id }]);
    const assign = async (event: { id: string }) => {
      const slot = await slotOf(event);
      const [entry] = await field.findBySportEvent(event.id);
      const [tier] = await tiers.findBySlot(slot.id, TierSetKind.FIELD);
      await valuations.assignTiers(slot, [{ sportEventParticipantId: entry.id, sportEventSlotTierId: tier.id, tierOrderIndex: 1 }]);
      return entry;
    };
    const [anaRow, benRow] = [await assign(first), await assign(second)];
    await assign(other);
    const slotIds = [(await slotOf(first)).id, (await slotOf(second)).id];

    const read = await tiers.findBySlots(slotIds, TierSetKind.FIELD);
    for (const slotId of slotIds) {
      expect(read.filter((tier) => tier.sportEventSlotId === slotId).map((tier) => tier.tierNumber)).toEqual([1, 2]);
    }
    expect(read).toHaveLength(4);
    expect((await valuations.findBySlots(slotIds, TierSetKind.FIELD)).map((row) => row.sportEventParticipantId).sort())
      .toEqual([anaRow.id, benRow.id].sort());
    expect(await tiers.findBySlots([], TierSetKind.FIELD)).toEqual([]);
    expect(await valuations.findBySlots([], TierSetKind.FIELD)).toEqual([]);
  });

  it('sets tier and price independently, each leaving the other in place', async () => {
    const { tiers, valuations, field } = repos();
    const event = await createEvent();
    const [ana] = await createParticipants(['Ana']);
    await createTierRows(tiers, (await slotOf(event)).id, TIERS);
    await field.createMany(event.id, [{ participantId: ana.id }]);
    const [entry] = await field.findBySportEvent(event.id);
    const [tier1] = await tiers.findBySlot((await slotOf(event)).id, TierSetKind.FIELD);

    await valuations.assignTiers(await slotOf(event), [{ sportEventParticipantId: entry.id, sportEventSlotTierId: tier1.id, tierOrderIndex: 1 }]);
    await valuations.assignSlotPrices({ write: CALCULATED_PRICES,
      slot: await slotOf(event),
      pricing: await standardPricingIn(getPrisma()),
      assignments: [{ sportEventParticipantId: entry.id, price: 15, source: 'AUTO_ODDS' }],
    });

    await expect(valuations.findBySlot((await slotOf(event)).id, TierSetKind.FIELD)).resolves.toEqual([expect.objectContaining({
      sportEventSlotTierId: tier1.id, tierAssignedSource: null, price: 15, priceAssignedSource: 'AUTO_ODDS',
    })]);
  });

  it('tiers a field and records the tier profile, size and spread on its slot in one write, read back typed (#1844, #1867)', async () => {
    const { tiers, valuations, field } = repos();
    const event = await createEvent();
    const [ana, ben] = await createParticipants(['Ana', 'Ben']);
    await createTierRows(tiers, (await slotOf(event)).id, TIERS);
    await field.createMany(event.id, [{ participantId: ana.id }, { participantId: ben.id }]);
    const [first, second] = await field.findBySportEvent(event.id);
    const [tier1] = await tiers.findBySlot((await slotOf(event)).id, TierSetKind.FIELD);
    const profile = await getPrisma().platformTierProfile.findFirstOrThrow({ where: { type: 'EQUAL_GROUPS' }, orderBy: { code: 'asc' } });

    await valuations.assignSlotTiers({ write: CALCULATED_TIERS,
      slot: await slotOf(event),
      tierSettings: { platformTierProfileId: profile.id, tierSize: 1, spread: TierSpread.FIXED_SIZE },
      assignments: [
        { sportEventParticipantId: first.id, sportEventSlotTierId: tier1.id, tierOrderIndex: 1, source: 'AUTO_ODDS' },
        { sportEventParticipantId: second.id, sportEventSlotTierId: null, tierOrderIndex: 2, source: 'AUTO_ODDS' },
      ],
    });

    const [read] = expectDefined((await tiers.findTierSlots([event.id])).get(event.id), 'the event\'s slots');
    expect(read.tierLayout).toMatchObject({ platformTierProfileId: profile.id, type: 'EQUAL_GROUPS', tierSize: 1, spread: TierSpread.FIXED_SIZE });
    await expect(valuations.findBySlot((await slotOf(event)).id, TierSetKind.FIELD)).resolves.toEqual(expect.arrayContaining([
      expect.objectContaining({ sportEventParticipantId: first.id, sportEventSlotTierId: tier1.id }),
      expect.objectContaining({ sportEventParticipantId: second.id, sportEventSlotTierId: null, tierAssignedSource: 'AUTO_ODDS' }),
    ]));
  });

  it('counts an active participant with no tier as untiered, but not one auto-tiering left beyond a capped last tier, nor a withdrawn one (#1844)', async () => {
    const { events, tiers, valuations, field } = repos();
    const event = await createEvent();
    const [ana, ben, cal, dee] = await createParticipants(['Ana', 'Ben', 'Cal', 'Dee']);
    await createTierRows(tiers, (await slotOf(event)).id, TIERS);
    await createFieldRows(field, event.id, [
      { participantId: ana.id },
      { participantId: ben.id },
      { participantId: cal.id },
      { participantId: dee.id, status: SportEventParticipantStatus.WITHDRAWN },
    ]);
    const rows = await field.findBySportEvent(event.id);
    const entryOf = (participantId: string) => expectDefined(rows.find((row) => row.participantId === participantId)).id;
    const [tier1] = await tiers.findBySlot((await slotOf(event)).id, TierSetKind.FIELD);
    // The calculation's write: Ben left beyond a capped last tier, with the basis that left him there.
    await valuations.assignSlotTiers({ write: CALCULATED_TIERS, slot: await slotOf(event), tierSettings: await anyTierSettings(), assignments: [
      { sportEventParticipantId: entryOf(ana.id), sportEventSlotTierId: tier1.id, tierOrderIndex: 1, source: 'AUTO_ODDS' },
      { sportEventParticipantId: entryOf(ben.id), sportEventSlotTierId: null, tierOrderIndex: 2, source: 'AUTO_ODDS' },
    ] });

    await expect(events.countUntieredActiveParticipants([await slotOf(event)])).resolves.toEqual(new Map([[(await slotOf(event)).id, 1]]));
  });
});

describe('Budget pricing on the event slot (#93, #2044)', () => {
  it('prices the field and records the pricing values on its slot in one write, read back typed with the profile\'s name', async () => {
    const { tiers, valuations, field } = repos();
    const event = await createEvent();
    const [ana, ben] = await createParticipants(['Ana', 'Ben']);
    await field.createMany(event.id, [{ participantId: ana.id }, { participantId: ben.id }]);
    const [first, second] = await field.findBySportEvent(event.id);

    await valuations.assignSlotPrices({ write: CALCULATED_PRICES,
      slot: await slotOf(event),
      pricing: await standardPricingIn(getPrisma()),
      assignments: [
        { sportEventParticipantId: first.id, price: 12000, source: 'AUTO_RANKING' },
        { sportEventParticipantId: second.id, price: 6000, source: 'AUTO_RANKING' },
      ],
    });

    const [read] = expectDefined((await tiers.findTierSlots([event.id])).get(event.id), 'the event\'s slots');
    expect(read.pricing).toEqual(await standardPricingIn(getPrisma()));
    expect((await valuations.findBySlot((await slotOf(event)).id, TierSetKind.FIELD)).map((row) => row.price)).toEqual(expect.arrayContaining([12000, 6000]));
  });

  it('writes neither the prices nor the slot\'s pricing values when one price fails', async () => {
    const { tiers, valuations, field } = repos();
    const event = await createEvent();
    const [ana] = await createParticipants(['Ana']);
    await field.createMany(event.id, [{ participantId: ana.id }]);
    const [entry] = await field.findBySportEvent(event.id);

    await expect(valuations.assignSlotPrices({ write: CALCULATED_PRICES,
      slot: await slotOf(event),
      pricing: await standardPricingIn(getPrisma()),
      assignments: [
        { sportEventParticipantId: entry.id, price: 12000, source: 'AUTO_RANKING' },
        { sportEventParticipantId: randomUUID(), price: 6000, source: 'AUTO_RANKING' },
      ],
    })).rejects.toBeDefined();

    const [read] = expectDefined((await tiers.findTierSlots([event.id])).get(event.id), 'the event\'s slots');
    expect(read.pricing).toBeNull();
    await expect(valuations.findBySlot((await slotOf(event)).id, TierSetKind.FIELD)).resolves.toEqual([]);
  });

  it('counts the active golfers with no price, skipping withdrawn ones and ones priced manually', async () => {
    const { events, valuations, field } = repos();
    const event = await createEvent();
    const [ana, ben, cal, dee] = await createParticipants(['Ana', 'Ben', 'Cal', 'Dee']);
    await createFieldRows(field, event.id, [
      { participantId: ana.id },
      { participantId: ben.id },
      { participantId: cal.id },
      { participantId: dee.id, status: SportEventParticipantStatus.WITHDRAWN },
    ]);
    const rows = await field.findBySportEvent(event.id);
    const priced = expectDefined(rows.find((row) => row.participantId === ana.id));
    await valuations.assignSlotPrices({ write: CALCULATED_PRICES,
      slot: await slotOf(event),
      pricing: await standardPricingIn(getPrisma()),
      assignments: [{ sportEventParticipantId: priced.id, price: 9000, source: 'AUTO_ODDS' }],
    });

    await expect(events.countUnpricedActiveParticipants([await slotOf(event)])).resolves.toEqual(new Map([[(await slotOf(event)).id, 2]]));
  });
});

describe('FIELD Game repository (#2008)', () => {
  it('writes a golfer\'s round as their side in the round\'s FIELD Game, created with its first result, and rewrites it in place', async () => {
    const { fieldGames } = repos();
    const { event, entry } = await createPopulatedEvent();

    await expect(fieldGames.findResults(event.id)).resolves.toEqual([
      expect.objectContaining({ sportEventParticipantId: entry.id, roundNumber: 1, gameStatus: MatchStatus.COMPLETED, score: 70, scoreToPar: -2, periodsCompleted: 18, status: GameSideStatus.FINISHED }),
    ]);
    const game = await getPrisma().sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventId: event.id }, include: { match: true } });
    expect(game).toMatchObject({ gameNumber: 1, status: MatchStatus.COMPLETED, completedAt: ROUND_1_DONE, match: { matchNumber: 1, status: MatchStatus.COMPLETED } });

    await fieldGames.applyResults(event.id, { standingsBefore: await fieldGames.findStandings(event.id),
      writtenAt: new Date(),
      games: [{ roundNumber: 1, status: MatchStatus.COMPLETED, completedAt: ROUND_1_DONE, sides: [golferSide(entry.id, 69, -3)] }],
      standings: [],
    });

    await expect(getPrisma().sportEventRoundMatchSide.count({ where: { sportEventId: event.id } })).resolves.toBe(1);
    await expect(getPrisma().sportEventRoundMatchGameSideResult.count({ where: { game: { sportEventId: event.id } } })).resolves.toBe(1);
    await expect(fieldGames.findResults(event.id)).resolves.toEqual([expect.objectContaining({ score: 69, scoreToPar: -3 })]);
  });

  it('rewrites a side result an override holds in place with the values it is sent, keeping its id and the override: which value stands is the service\'s decision, not the write\'s (#3500, #3284)', async () => {
    const { fieldGames } = repos();
    const { event, entry } = await createPopulatedEvent();
    const held = await getPrisma().sportEventRoundMatchGameSideResult.findFirstOrThrow({ where: { game: { sportEventId: event.id } }, select: { id: true } });
    const override = await getPrisma().adminOverride.create({
      data: { fact: AdminOverrideFact.GAME_SIDE_SCORE, kind: AdminOverrideKind.CORRECTION, note: 'The card was signed for 70', enteredAt: new Date(), sportEventRoundMatchGameSideResultId: held.id },
      select: { id: true },
    });
    const rewrite = async (score: number, scoreToPar: number) => fieldGames.applyResults(event.id, { standingsBefore: await fieldGames.findStandings(event.id),
      writtenAt: new Date(),
      games: [{ roundNumber: 1, status: MatchStatus.COMPLETED, completedAt: ROUND_1_DONE, sides: [{ ...golferSide(entry.id, score, scoreToPar), periodsCompleted: 17 }] }],
      standings: [],
    });

    await rewrite(69, -3);

    await expect(getPrisma().sportEventRoundMatchGameSideResult.findMany({ where: { game: { sportEventId: event.id } }, select: { id: true, score: true, scoreToPar: true, periodsCompleted: true } }))
      .resolves.toEqual([{ id: held.id, score: 69, scoreToPar: -3, periodsCompleted: 17 }]);
    await expect(getPrisma().adminOverride.count({ where: { id: override.id } })).resolves.toBe(1);

    await getPrisma().adminOverride.update({ where: { id: override.id }, data: { status: AdminOverrideStatus.CLOSED, closedAt: new Date(), closeReason: 'RELEASED_BY_ADMIN', closedValue: { score: 70, shootoutScore: null } } });
    await rewrite(68, -4);

    await expect(fieldGames.findResults(event.id)).resolves.toEqual([expect.objectContaining({ score: 68, scoreToPar: -4 })]);
  });

  it('gives a golfer new to a round the next side number, and keeps the sides of golfers the write does not name', async () => {
    const { fieldGames, field } = repos();
    const { event, entry } = await createPopulatedEvent();
    const [second] = await createParticipants(['Second Golfer']);
    await createFieldRows(field, event.id, [{ participantId: second.id, seedNumber: 2 }]);
    const secondEntry = expectDefined((await field.findBySportEvent(event.id)).find((row) => row.participantId === second.id));

    await fieldGames.applyResults(event.id, { standingsBefore: await fieldGames.findStandings(event.id),
      writtenAt: new Date(),
      games: [{ roundNumber: 1, status: MatchStatus.COMPLETED, completedAt: ROUND_1_DONE, sides: [golferSide(secondEntry.id, 72, 0)] }],
      standings: [],
    });

    const sides = await getPrisma().sportEventRoundMatchSide.findMany({ where: { sportEventId: event.id }, orderBy: { sideNumber: 'asc' } });
    expect(sides.map((side) => [side.sideNumber, side.sportEventParticipantId])).toEqual([[1, entry.id], [2, secondEntry.id]]);
    expect((await fieldGames.findResults(event.id)).map((result) => result.score).sort((left, right) => (left ?? 0) - (right ?? 0))).toEqual([70, 72]);
  });

  it('writes several rounds in one call, reading them back by round, and a round still being played as IN_PROGRESS with no completion time', async () => {
    const { fieldGames } = repos();
    const { event, entry } = await createPopulatedEvent();

    await fieldGames.applyResults(event.id, { standingsBefore: await fieldGames.findStandings(event.id),
      writtenAt: new Date(),
      games: [
        { roundNumber: 2, status: MatchStatus.IN_PROGRESS, completedAt: null, sides: [{ ...golferSide(entry.id, 33, -3), periodsCompleted: 9, status: null }] },
        { roundNumber: 1, status: MatchStatus.COMPLETED, completedAt: ROUND_1_DONE, sides: [golferSide(entry.id, 69, -3)] },
      ],
      standings: [],
    });

    expect((await fieldGames.findResults(event.id)).map((result) => [result.roundNumber, result.gameStatus, result.score, result.periodsCompleted, result.status]))
      .toEqual([[1, MatchStatus.COMPLETED, 69, 18, GameSideStatus.FINISHED], [2, MatchStatus.IN_PROGRESS, 33, 9, null]]);
  });

  it('writes nothing when one field row in the write is unknown: results, Games and standings stay as they were', async () => {
    const { fieldGames } = repos();
    const { event, entry } = await createPopulatedEvent();

    await expect(fieldGames.applyResults(event.id, { standingsBefore: await fieldGames.findStandings(event.id),
      writtenAt: new Date(),
      games: [{ roundNumber: 2, status: MatchStatus.COMPLETED, completedAt: null, sides: [golferSide(entry.id, 72, 0), golferSide(randomUUID(), 72, 0)] }],
      standings: [golferStanding(entry.id, 142, -2)],
    })).rejects.toBeDefined();

    expect((await fieldGames.findResults(event.id)).map((result) => result.roundNumber)).toEqual([1]);
    await expect(getPrisma().sportEventRoundMatch.count({ where: { sportEventId: event.id } })).resolves.toBe(1);
    await expect(fieldGames.findStandings(event.id)).resolves.toEqual([expect.objectContaining({ total: 70, scoreToPar: -2 })]);
  });

  it('keeps a golf round\'s FIELD match out of the event\'s head-to-head matches, so a golfer with a round is no bracket\'s and leaves the field with it', async () => {
    const { event, entry } = await createPopulatedEvent();

    await expect(new PrismaSportEventRoundMatchRepository(getAppPrisma()).findBySportEvent(event.id)).resolves.toEqual([]);
    await viaRootAdminWriteRoute(() => createSportEventParticipantService(integrationAdapters(), integrationEventDerivations(), integrationPlayerFieldRows(testDomainEvents()), integrationEventFieldCache, integrationSyncFindings()).removeParticipant(event.id, entry.id));

    await expect(repos().field.findBySportEvent(event.id)).resolves.toEqual([]);
  });

  it('answers the event\'s rounds, a round called off once its FIELD Match is CANCELLED, none before the call and none once the feed scores it again (#3359, #3523)', async () => {
    const { fieldGames } = repos();
    const { event, entry } = await createPopulatedEvent();
    const round2 = async (status: MatchStatus, cancelUnfinished = false) => fieldGames.applyResults(event.id, { standingsBefore: await fieldGames.findStandings(event.id),
      writtenAt: new Date(),
      games: [{ roundNumber: 2, status, completedAt: null, sides: [{ ...golferSide(entry.id, 33, -3), periodsCompleted: 9, status: null }] }],
      standings: [],
      ...(cancelUnfinished && { cancelUnfinished }),
    });

    const calledOff = async () => (await fieldGames.findFieldRounds([event.id])).filter((round) => round.calledOff).map((round) => round.roundNumber);
    await expect(calledOff()).resolves.toEqual([]);
    await round2(MatchStatus.IN_PROGRESS, true);
    await expect(calledOff()).resolves.toEqual([2]);
    await round2(MatchStatus.COMPLETED);
    await expect(calledOff()).resolves.toEqual([]);
  });

  it('refuses a round the event does not have, naming it', async () => {
    const { fieldGames } = repos();
    const { event, entry } = await createPopulatedEvent();

    await expect(fieldGames.applyResults(event.id, { standingsBefore: await fieldGames.findStandings(event.id),
      writtenAt: new Date(),
      games: [{ roundNumber: 7, status: MatchStatus.COMPLETED, completedAt: null, sides: [golferSide(entry.id, 72, 0)] }],
      standings: [],
    })).rejects.toThrow(`Sport event ${event.id} has no round 7 to hold its results.`);
  });

  it('rewrites a standing with its totals and rank, keeping its id and when it was first written, and reads every standing of the event', async () => {
    const { fieldGames } = repos();
    const { event, entry } = await createPopulatedEvent();
    const [before] = await fieldGames.findStandings(event.id);

    await fieldGames.applyResults(event.id, { standingsBefore: await fieldGames.findStandings(event.id),
      writtenAt: new Date(),
      games: [],
      standings: [{ ...golferStanding(entry.id, 139, -5), status: ParticipantStandingStatus.ACTIVE, position: 1, displayPosition: '1' }],
    });

    await expect(fieldGames.findStandings(event.id)).resolves.toEqual([
      { id: expectDefined(before).id, sportEventParticipantId: entry.id, position: 1, displayPosition: '1', status: ParticipantStandingStatus.ACTIVE, asOf: expect.any(Date), total: 139, scoreToPar: -5, createdAt: expectDefined(before).createdAt },
    ]);
  });
});

describe('Participant and provider-mapping repositories — additions', () => {
  it('PrismaParticipantRepository.findByIds and PrismaParticipantProviderMappingRepository.findByParticipant: finds participants by ids, leaving out an unknown id, and provider mappings by participant', async () => {
    const { participants, mappings } = repos();
    const [ana] = await createParticipants(['Ana']);
    await getPrisma().participantProviderMapping.create({
      data: { participantId: ana.id, sportLeagueId: ana.sportLeagueId, providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'INDIVIDUAL', externalId: 'pg-1' },
    });

    await expect(participants.findByIds([ana.id, randomUUID()])).resolves.toEqual([expect.objectContaining({ id: ana.id })]);
    await expect(mappings.findByParticipant(ana.id)).resolves.toEqual([expect.objectContaining({ externalId: 'pg-1' })]);
  });

  it('PrismaParticipantProviderMappingRepository.findByProviderExternalIds: finds a provider\'s identifier in the league of the event asked about, leaving out the same identifier in another league', async () => {
    const { mappings } = repos();
    const event = await createEvent('Mapped Open');
    const { sportLeagueId } = await getPrisma().sportEvent.findUniqueOrThrow({ where: { id: event.id }, select: { sportLeagueId: true } });
    const eve = await getPrisma().participant.create({ data: { sportLeagueId, name: 'Eve', participantType: 'INDIVIDUAL' } });
    const otherLeague = await insertTestSportLeague(getPrisma(), { sport: Sport.GOLF, name: 'Mapping scope other tour', championshipYear: 2026 });
    const elsewhere = await getPrisma().participant.create({ data: { sportLeagueId: otherLeague.id, name: 'Eve elsewhere', participantType: 'INDIVIDUAL' } });
    for (const participant of [eve, elsewhere]) {
      await getPrisma().participantProviderMapping.create({
        data: { participantId: participant.id, sportLeagueId: participant.sportLeagueId, providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'INDIVIDUAL', externalId: 'ev-1' },
      });
    }

    await expect(mappings.findByProviderExternalIds(ProviderCode.BALLDONTLIE, { sportEventId: event.id }, ['ev-1', 'ev-2'])).resolves.toEqual([
      expect.objectContaining({ participantId: eve.id, externalId: 'ev-1' }),
    ]);
  });
});

async function createContestFixture(sportEventId: string) {
  const prisma = getPrisma();
  const { user } = await createTestUser();
  const suffix = randomUUID().slice(0, 8);
  const league = await prisma.league.create({
    data: { cupName: 'Test Cup', leagueCode: `REPO${suffix.toUpperCase()}`, name: `Repository League ${suffix}`, iconKey: 'TROPHY' },
  });
  await prisma.leagueMembership.create({
    data: { leagueId: league.id, userId: user.id, role: 'COMMISSIONER', status: 'ACTIVE', joinedAt: new Date() },
  });
  const squad = await prisma.squad.create({ data: { leagueId: league.id, name: `Repository Squad ${suffix}`, createdBy: user.id } });
  const contest = await prisma.contest.create({
    data: {
      leagueId: league.id, ...(await contestOnEvents(prisma, [sportEventId])), name: `Repository Contest ${suffix}`, status: 'OPEN',
      contestType: 'TIERED',
    },
  });
  const entry = await prisma.contestEntry.create({
    data: { contestId: contest.id, squadId: squad.id, entryNumber: 1, name: `Entry ${suffix}`, slots: await entrySlotsCreate(prisma, contest.id, { status: 'SUBMITTED', submittedAt: new Date() }) },
  });
  return { contestId: contest.id, entryId: entry.id };
}

describe('SportEventRepository — automatic release reads (#1823)', () => {
  const NOW = new Date('2026-06-01T12:00:00.000Z');
  const DAY_MS = 24 * 60 * 60 * 1000;
  const LEAGUE_PREFIX = 'Auto Release Tour';

  // A setup pins its sport league past cleanupTestData, and a sweep's jobs outlive the test.
  afterEach(async () => {
    await getPrisma().contestConfigTemplate.deleteMany({ where: { sportLeague: { name: { startsWith: LEAGUE_PREFIX } } } });
    await getPrisma().backgroundJob.deleteMany({ where: { type: BackgroundJobType.RELEASE_SPORT_EVENT } });
  });

  function sweeper() {
    const jobs = new PrismaBackgroundJobRepository(getAppPrisma(), dueRowClaimsOver(getAppPrisma()));
    return {
      jobs,
      scheduler: runnableSweep((sweeps) => new SportEventAutoReleaseScheduler({ sweeps,
        unitOfWork: integrationJobUnitOfWork(),
        sportEvents: repos().events,
        jobs: new BackgroundJobQueue({ now: () => new Date(), jobs, currentStart: testCurrentJobStart }),
        jobLock: { runExclusive: async (_key, work) => { await work(); return true; } },
        now: () => NOW,
      })),
    };
  }

  const releaseJobs = () => getPrisma().backgroundJob.findMany({ where: { type: BackgroundJobType.RELEASE_SPORT_EVENT }, orderBy: { createdAt: 'asc' } });

  /** A golf sport league of its own, synced from BALLDONTLIE's PGA TOUR unless `synced` is false, with this release window. */
  async function syncedLeague(synced: boolean, autoReleaseDaysBeforeStart: number | null = 7) {
    const league = await getPrisma().sportLeague.create({
      data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(getPrisma())), ...sportPlay(Sport.GOLF), sportId: await golfSportId(), name: `${LEAGUE_PREFIX} ${randomUUID()}`, autoReleaseDaysBeforeStart },
    });
    if (synced) await syncLeagueTo(getPrisma(), league.id, 'pga');
    return league;
  }

  /**
   * A draft in the league on a slot the sync keeps, starting with it, kept under BALLDONTLIE's id
   * for it as a sync creates one unless `linked` is false.
   */
  async function draftIn(sportLeagueId: string, daysAhead: number, status: 'DRAFT' | 'SCHEDULED' = 'DRAFT', linked = true) {
    const event = await createSportEventRow(repos().events, {
      sportLeagueId,
      sportLeagueSeasonId: await fixtureSeasonId(getPrisma(), sportLeagueId, 2026),
      ...(linked && { providerRef: { providerCode: ProviderCode.BALLDONTLIE, externalId: `auto-${randomUUID()}` } }),
      name: 'Auto Release Open',
      startDate: new Date(NOW.getTime() + daysAhead * DAY_MS),
      status,
      autoLifecycleEnabled: true,
    });
    await linkTestSlot(getPrisma(), event, false);
    return event;
  }

  /** Gives an event one more slot the sync keeps, starting `daysAhead` days from now, with this status. */
  async function addSlot(event: { id: string; sportLeagueId: string; sportLeagueSeasonId: string }, daysAhead: number, status: SeasonSlotStatus = SeasonSlotStatus.SCHEDULED) {
    const slotId = await testSlotIdIn(getPrisma(), event.sportLeagueId, event.sportLeagueSeasonId, new Date(NOW.getTime() + daysAhead * DAY_MS), null, false);
    // Each status the read must handle, as a root admin moves a slot to it.
    await setSlotStatusByHand(getPrisma(), [slotId], status, (await createTestUser({ isRootAdmin: true })).user.id);
    await getPrisma().sportEventSlot.create({ data: { sportEventId: event.id, sportLeagueSeasonId: event.sportLeagueSeasonId, sportLeagueSeasonCompetitionSlotId: slotId } });
  }

  const byId = <T extends { id: string }>(rows: T[]) => [...rows].sort((left, right) => (left.id < right.id ? -1 : 1));

  it('finds the drafts of synced leagues with automatic release on that start by the horizon, leaving out test events, with each league\'s window and sync provider, in a fixed indexed statement count', async () => {
    const synced = await syncedLeague(true, 5);
    const unsynced = await syncedLeague(false);
    const off = await syncedLeague(true, null);
    const soon = await draftIn(synced.id, 3);
    const later = await draftIn(synced.id, 20);
    await draftIn(synced.id, 40);
    await draftIn(synced.id, -1);
    await draftIn(synced.id, 3, 'SCHEDULED');
    const unlinked = await draftIn(synced.id, 4, 'DRAFT', false);
    await linkTestSlot(getPrisma(), await draftIn(synced.id, 4, 'DRAFT', false));
    await draftIn(unsynced.id, 3, 'DRAFT', false);
    await draftIn(off.id, 3);

    const { result, statements } = await recordStatements(() => repos().events.findAutoReleaseCandidates(NOW, new Date(NOW.getTime() + 30 * DAY_MS)));

    expect(result).toEqual(byId([
      { id: soon.id, nextSlotStart: soon.startDate, syncProviderCode: ProviderCode.BALLDONTLIE, autoReleaseDaysBeforeStart: 5 },
      { id: unlinked.id, nextSlotStart: unlinked.startDate, syncProviderCode: ProviderCode.BALLDONTLIE, autoReleaseDaysBeforeStart: 5 },
      { id: later.id, nextSlotStart: later.startDate, syncProviderCode: ProviderCode.BALLDONTLIE, autoReleaseDaysBeforeStart: 5 },
    ]));
    // The day-only slots near now (#3097, whose start day is due by their league's zone), the events (test
    // events left out in the same read), then their slots and those slots' timing (#2049), Seasons,
    // leagues, each league's events sync row (#3288), its mapping, the provider leagues and providers in
    // one read each, however many events there are (#3366).
    expectAtMostStatements(statements, 10);
    await expect(findUnindexedScans(statements.map(({ sql }) => ({ sql, test: 'findAutoReleaseCandidates' })))).resolves.toEqual([]);
  });

  it('finds a draft by its next slot to start by posted start, though its first slot started or the feed calls the later one under way early, and leaves out one whose later slot was cancelled (#2049, #3010)', async () => {
    const league = await syncedLeague(true, 5);
    const lateRelease = await draftIn(league.id, -1);
    await addSlot(lateRelease, 4);
    const earlyFeed = await draftIn(league.id, -1);
    await addSlot(earlyFeed, 4, SeasonSlotStatus.IN_PROGRESS);
    const cancelled = await draftIn(league.id, -1);
    await addSlot(cancelled, 4, SeasonSlotStatus.CANCELLED);

    const result = await repos().events.findAutoReleaseCandidates(NOW, new Date(NOW.getTime() + 30 * DAY_MS));

    const candidate = (id: string) => ({ id, nextSlotStart: new Date(NOW.getTime() + 4 * DAY_MS), syncProviderCode: ProviderCode.BALLDONTLIE, autoReleaseDaysBeforeStart: 5 });
    expect(result).toEqual([lateRelease.id, earlyFeed.id].sort().map(candidate));
  });

  it('counts an event\'s active participants with no seed only when asked for an event that pairs by seed, in one more statement', async () => {
    const league = await syncedLeague(true);
    const event = await draftIn(league.id, 3);
    const participants = await Promise.all(['Seeded', 'Unseeded', 'Withdrawn'].map((name) => getPrisma().participant.create({ data: { sportLeagueId: league.id, name, participantType: 'INDIVIDUAL' } })));
    await getPrisma().sportEventParticipant.createMany({
      data: [
        { sportEventId: event.id, participantId: participants[0].id, seedNumber: 1 },
        { sportEventId: event.id, participantId: participants[1].id },
        { sportEventId: event.id, participantId: participants[2].id, status: SportEventParticipantStatus.WITHDRAWN },
      ],
    });

    const fixed = await recordStatements(() => repos().events.findReleaseFacts({ id: event.id, sportLeagueId: league.id, pairsBySeed: false, format: null }));
    const reseeded = await recordStatements(() => repos().events.findReleaseFacts({ id: event.id, sportLeagueId: league.id, pairsBySeed: true, format: null }));

    expect(fixed.result.unseededParticipantCount).toBe(0);
    expect(reseeded.result.unseededParticipantCount).toBe(1);
    expect(reseeded.statements).toHaveLength(fixed.statements.length + 1);
  });

  it('says whether the league\'s selected provider scores the format asked about, in one more statement, and asks nothing with no format (#2430)', async () => {
    const league = await syncedLeague(true);
    const event = await draftIn(league.id, 3);
    const eventsMappingId = await syncMappingIdOf(getPrisma(), league.id);
    await getPrisma().sportLeagueProviderMappingScoredFormat.create({
      data: { sportLeagueId: league.id, sportLeagueProviderMappingId: expectDefined(eventsMappingId ?? undefined, 'the league\'s selected mapping'), format: CompetitionFormat.INDIVIDUAL_SCORE },
    });
    const facts = (format: CompetitionFormat | null) => recordStatements(() => repos().events.findReleaseFacts({ id: event.id, sportLeagueId: league.id, pairsBySeed: false, format }));

    const none = await facts(null);
    const scored = await facts(CompetitionFormat.INDIVIDUAL_SCORE);
    const team = await facts(CompetitionFormat.TEAM_SCORE);

    expect([none.result.formatScored, scored.result.formatScored, team.result.formatScored]).toEqual([null, true, false]);
    expect(scored.statements).toHaveLength(none.statements.length + 1);
  });

  it('finds the Season\'s events an open or live contest covers by their id at the league\'s provider mapping, leaving out uncovered, finished-contest, test, unlinked, completed and cancelled events, in two indexed statements however many (#2431)', async () => {
    const league = await syncedLeague(true);
    const eventsMappingId = await syncMappingIdOf(getPrisma(), league.id);
    const mappingId = expectDefined(eventsMappingId ?? undefined, 'the league\'s selected mapping');
    const covered = async (daysAhead: number, contestStatus: 'OPEN' | 'ACTIVE' | 'COMPLETED', options: { linked?: boolean; eventStatus?: 'DRAFT' | 'SCHEDULED'; testEvent?: boolean } = {}) => {
      const event = await draftIn(league.id, daysAhead, options.eventStatus ?? 'SCHEDULED', options.linked ?? true);
      if (options.testEvent === true) await linkTestSlot(getPrisma(), event);
      const { contestId } = await createContestFixture(event.id);
      await getPrisma().contest.update({ where: { id: contestId }, data: { status: contestStatus } });
      return event;
    };
    const open = await covered(3, 'OPEN');
    const live = await covered(5, 'ACTIVE');
    await covered(6, 'COMPLETED');
    await covered(7, 'OPEN', { linked: false });
    await covered(8, 'OPEN', { testEvent: true });
    const completed = await covered(9, 'OPEN');
    await getPrisma().sportEvent.update({ where: { id: completed.id }, data: { status: 'COMPLETED' } });
    const cancelled = await covered(10, 'OPEN');
    await getPrisma().sportEvent.update({ where: { id: cancelled.id }, data: { status: 'CANCELLED' } });
    await draftIn(league.id, 11, 'SCHEDULED');
    const externalIdOf = async (sportEventId: string) => (await getPrisma().sportEventProviderMapping.findFirstOrThrow({ where: { sportEventId }, select: { externalId: true } })).externalId;

    const { result, statements } = await recordStatements(() => repos().events.findCoveredAtProvider({ sportLeagueSeasonId: open.sportLeagueSeasonId, sportLeagueProviderMappingId: mappingId }));

    const expected = await Promise.all([open, live].map(async (event) => ({ sportEventId: event.id, externalId: await externalIdOf(event.id), startDate: event.startDate, status: 'SCHEDULED' })));
    expect([...result].sort((left, right) => left.sportEventId.localeCompare(right.sportEventId))).toEqual(expected.sort((left, right) => left.sportEventId.localeCompare(right.sportEventId)));
    // The ids with their filters, then their events in one read, however many there are.
    expect(statements).toHaveLength(2);
    await expect(findUnindexedScans(statements.map(({ sql }) => ({ sql, test: 'findCoveredAtProvider' })))).resolves.toEqual([]);
  });

  it('keeps the format the feed names on an event, and writes a new one over it (#2430)', async () => {
    const league = await syncedLeague(true);
    const event = await draftIn(league.id, 3);

    await repos().events.edit(event.id, { format: CompetitionFormat.TEAM_SCORE });

    expect(await repos().events.findById(event.id)).toEqual(expect.objectContaining({ format: CompetitionFormat.TEAM_SCORE }));
  });

  it('counts an event\'s rounds, the active setups its league offers, the active tiered or budget ones over its own slot and its bracket seats, in three statements (the setups and their slot counts read together)', async () => {
    const league = await syncedLeague(true);
    const event = await draftIn(league.id, 3);
    const { rounds } = repos();
    await createRoundRows(getPrisma(), rounds, event, [{ roundNumber: 1, scheduledDate: event.startDate }, { roundNumber: 2, scheduledDate: event.startDate }]);
    const template = { coverageMode: 'ONE_SLOT', contestType: 'TIERED', name: 'Setup', description: 'Setup', sortOrder: 1 } as const;
    const [ownScoring = '', offScoring = ''] = await newScoringConfigurationIds(getPrisma(), 2);
    await getPrisma().contestConfigTemplate.createMany({
      data: [
        { ...template, scoringConfigurationId: ownScoring, rulesConfigurationId: await newRulesConfigurationId(getPrisma(), testRules('TIERED')), sportLeagueId: league.id, templateKey: `own-${randomUUID()}` },
        { ...template, scoringConfigurationId: offScoring, rulesConfigurationId: await newRulesConfigurationId(getPrisma(), testRules('TIERED')), sportLeagueId: league.id, templateKey: `off-${randomUUID()}`, active: false },
      ],
    });

    const { result, statements } = await recordStatements(() => repos().events.findReleaseFacts({ id: event.id, sportLeagueId: league.id, pairsBySeed: false, format: null }));

    expect(result.scheduledRoundCount).toBe(2);
    // Its own active setup; the retired one is not counted.
    expect(result.contestSetupCount).toBe(1);
    // Neither covers the event's slot, so neither is one its tiers and prices serve.
    expect(result.rosterSetupCount).toBe(0);
    // A test event's slots have no bracket seats, so it has no seats check.
    expect(result.emptySeatCount).toBeNull();
    // Its rounds counted, its setups with their slot counts in one statement, and its seats.
    expectAtMostStatements(statements, 3);

    // Tiered over the event's slot counts; a pick'em over it does not.
    const { seasonSlot } = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { seasonSlot: { select: { sportLeagueCompetitionSlotId: true } } } });
    const covering = await getPrisma().contestConfigTemplate.findFirstOrThrow({ where: { sportLeagueId: league.id, active: true }, select: { id: true } });
    const pickEm = await getPrisma().contestConfigTemplate.create({ data: { scoringConfigurationId: await newScoringConfigurationId(getPrisma()), ...template, rulesConfigurationId: await newRulesConfigurationId(getPrisma(), testRules('PICK_EM')), contestType: 'PICK_EM', sportLeagueId: league.id, templateKey: `pick-${randomUUID()}` } });
    await getPrisma().contestConfigTemplateSlot.createMany({
      data: [covering.id, pickEm.id].map((templateId) => ({ sportLeagueId: league.id, templateId, sportLeagueCompetitionSlotId: seasonSlot.sportLeagueCompetitionSlotId })),
    });
    expect((await repos().events.findReleaseFacts({ id: event.id, sportLeagueId: league.id, pairsBySeed: false, format: null })).rosterSetupCount).toBe(1);
  });

  it('names a seated event\'s groups that take a name each Season and have none in its Season, in two more statements (the seed group names and the play-in links), and none once named (10h.2f)', async () => {
    const prisma = getPrisma();
    const league = await syncedLeague(true);
    const event = await draftIn(league.id, 3);
    const unseated = await recordStatements(() => repos().events.findReleaseFacts({ id: event.id, sportLeagueId: league.id, pairsBySeed: false, format: null }));
    const slot = await prisma.sportLeagueSeasonCompetitionSlot.findFirstOrThrow({
      where: { eventSlot: { sportEventId: event.id } },
      select: { id: true, sportLeagueSeasonId: true, sportLeagueCompetitionSlotId: true, sportLeagueSeasonCompetitionId: true, isTestData: true, definition: { select: { sportLeagueCompetitionId: true } } },
    });
    const sportLeagueCompetitionId = slot.definition.sportLeagueCompetitionId;
    const group = (code: string, name: string, orderIndex: number, namedPerSeason: boolean) => prisma.sportLeagueCompetitionSeedGroup.create({
      data: { sportLeagueId: league.id, sportLeagueCompetitionId, code, name, description: `The test bracket's ${name}.`, orderIndex, namedPerSeason },
    });
    const [first, second, fixed] = [await group('REGION_1', 'Region 1', 1, true), await group('REGION_2', 'Region 2', 2, true), await group('FIXED', 'Fixed', 3, false)];
    for (const seedGroup of [first, second, fixed]) {
      const definitionSeat = await prisma.sportLeagueCompetitionSlotBracketSeat.create({
        data: { sportLeagueCompetitionId, sportLeagueCompetitionSlotId: slot.sportLeagueCompetitionSlotId, seedGroupId: seedGroup.id, seed: 1, matchNumber: seedGroup.orderIndex, startingSideNumber: 1 },
      });
      await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.create({
        data: {
          sportLeagueId: league.id, sportLeagueCompetitionId, sportLeagueCompetitionSlotId: slot.sportLeagueCompetitionSlotId, sportLeagueSeasonCompetitionSlotId: slot.id, sportLeagueSeasonId: slot.sportLeagueSeasonId,
          sportLeagueSeasonCompetitionId: slot.sportLeagueSeasonCompetitionId, isTestData: slot.isTestData,
          definitionSeatId: definitionSeat.id, seedGroupId: seedGroup.id, seed: 1, matchNumber: definitionSeat.matchNumber, startingSideNumber: 1,
        },
      });
    }

    const seated = await recordStatements(() => repos().events.findReleaseFacts({ id: event.id, sportLeagueId: league.id, pairsBySeed: false, format: null }));
    expect(unseated.result.unnamedSeedGroups).toEqual([]);
    expect([seated.result.emptySeatCount, seated.result.unnamedSeedGroups]).toEqual([3, ['Region 1', 'Region 2']]);
    // A seated event reads its Season seed group names and its play-in links (10h.2f.2): two more statements.
    expect(seated.statements).toHaveLength(unseated.statements.length + 2);

    await prisma.sportLeagueSeasonCompetitionSeedGroup.create({ data: { sportLeagueSeasonCompetitionId: slot.sportLeagueSeasonCompetitionId, sportLeagueCompetitionId, seedGroupId: first.id, name: 'South' } });
    expect((await repos().events.findReleaseFacts({ id: event.id, sportLeagueId: league.id, pairsBySeed: false, format: null })).unnamedSeedGroups).toEqual(['Region 2']);
    await prisma.sportLeagueSeasonCompetitionSeedGroup.create({ data: { sportLeagueSeasonCompetitionId: slot.sportLeagueSeasonCompetitionId, sportLeagueCompetitionId, seedGroupId: second.id, name: 'East' } });
    expect((await repos().events.findReleaseFacts({ id: event.id, sportLeagueId: league.id, pairsBySeed: false, format: null })).unnamedSeedGroups).toEqual([]);
  });

  it('sweeps 20 events in its window in the same statements as 2: one candidates read and one insert of every job', async () => {
    const league = await syncedLeague(true);
    const sweep = async () => (await recordStatements(() => sweeper().scheduler.runSweep())).statements;
    // One after another: each draft's slot makes its own slot definition, which concurrent writes race for.
    for (const day of [1, 2]) await draftIn(league.id, day);
    const small = await sweep();
    await getPrisma().backgroundJob.deleteMany({ where: { type: BackgroundJobType.RELEASE_SPORT_EVENT } });
    for (let index = 0; index < 18; index += 1) await draftIn(league.id, 1 + (index % 6));

    const large = await sweep();

    expect(await releaseJobs()).toHaveLength(20);
    // The insert grows its VALUES list, never its statement count.
    expect(large).toHaveLength(small.length);
    expect(large.filter(({ sql }) => sql.startsWith('INSERT'))).toHaveLength(1);
  });

  it('queues one job per event, scoped to that event, however often it sweeps, until a worker claims it, then the next sweep queues a fresh try', async () => {
    const league = await syncedLeague(true);
    const event = await draftIn(league.id, 3);
    const { scheduler, jobs } = sweeper();

    await scheduler.runSweep();
    await scheduler.runSweep();
    expect(await releaseJobs()).toHaveLength(1);

    // A job is due from when it was written, on the real clock.
    const claimedAt = new Date();
    await jobs.claimDue({ now: claimedAt, limit: 5, leaseUntil: new Date(claimedAt.getTime() + 5 * 60 * 1000) });
    await scheduler.runSweep();

    const queued = await releaseJobs();
    expect(queued).toHaveLength(2);
    expect(queued.map((job) => job.payload)).toEqual([{ sportEventId: event.id }, { sportEventId: event.id }]);
    // Each job is scoped to its event, so Activity finds it on the event and on its league.
    expect(queued.map((job) => job.sportEventId)).toEqual([event.id, event.id]);
  });

});

describe('PrismaSportEventRepository.createMany: an event\'s id at a provider naming our keys (#3288 slice c)', () => {
  const LEAGUE_PREFIX = 'Our Keys Tour';
  const providerLeagueIds: string[] = [];

  // The provider leagues a test adds outlive cleanupTestData: their mappings go first.
  afterEach(async () => {
    const prisma = getPrisma();
    const ofThem = { sportLeagueProviderMapping: { providerLeagueId: { in: providerLeagueIds } } };
    await prisma.sportEventProviderMapping.deleteMany({ where: ofThem });
    await prisma.sportLeagueSyncProvider.deleteMany({ where: ofThem });
    await prisma.sportLeagueProviderMapping.deleteMany({ where: { providerLeagueId: { in: providerLeagueIds } } });
    await prisma.providerLeague.deleteMany({ where: { id: { in: providerLeagueIds.splice(0) } } });
  });

  /** A golf league whose syncs read the vendor's PGA league, its scores moved to a new PoolMaster provider league when `scoresFromDocuments`. */
  async function splitLeague(scoresFromDocuments: boolean) {
    const prisma = getPrisma();
    const league = await prisma.sportLeague.create({
      data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(Sport.GOLF), sportId: await golfSportId(), name: `${LEAGUE_PREFIX} ${randomUUID()}` },
    });
    await syncLeagueTo(prisma, league.id, 'pga');
    const poolmaster = await prisma.provider.findUniqueOrThrow({ where: { code: ProviderCode.POOLMASTER }, select: { id: true } });
    if (!scoresFromDocuments) return { league, poolmasterId: poolmaster.id };
    const code = `split-${randomUUID().slice(0, 8)}`;
    const documents = await asWriteRoute(() => new PrismaProviderSettingsRepository(getAppPrisma()).createLeague(poolmaster.id, { code, name: `Split ${code}`, sport: Sport.GOLF, quietAfterMinutes: 240, typicalGameMinutes: 300, statCorrectionHours: 120 }));
    if (documents === 'CODE_TAKEN') throw new Error('The test provider league was not made');
    providerLeagueIds.push(documents.id);
    const mapping = await prisma.sportLeagueProviderMapping.create({ data: { sportLeagueId: league.id, providerLeagueId: documents.id }, select: { id: true } });
    await prisma.sportLeagueSyncProvider.update({ where: { sportLeagueId_syncKind: { sportLeagueId: league.id, syncKind: 'SCORES' } }, data: { sportLeagueProviderMappingId: mapping.id } });
    return { league, poolmasterId: poolmaster.id, scoresMappingId: mapping.id };
  }

  it('gives a new event its events provider names, in the same insert, its own id at the provider naming our keys its scores read, beside the vendor id its ref gives it; none to a Season slate\'s event with no ref, read by its Season\'s id, nor where no sync reads such a provider', async () => {
    const prisma = getPrisma();
    const split = await splitLeague(true);
    const vendorOnly = await splitLeague(false);
    const sportLeagueSeasonId = await fixtureSeasonId(prisma, split.league.id, 2026);
    const vendorRef = `vendor-${randomUUID()}`;
    const ids = newEventIds(2);

    const made = await repos().events.createMany([
      { sportLeagueId: split.league.id, sportLeagueSeasonId, providerRef: { providerCode: ProviderCode.BALLDONTLIE, externalId: vendorRef }, name: 'Fed Open', startDate: new Date('2026-06-04T12:00:00.000Z'), autoLifecycleEnabled: true },
      { sportLeagueId: split.league.id, sportLeagueSeasonId, name: 'Slate Week', startDate: new Date('2026-06-11T12:00:00.000Z'), autoLifecycleEnabled: true },
    ], ids);
    const plainRef = `vendor-${randomUUID()}`;
    const plain = await createSportEventRow(repos().events, { sportLeagueId: vendorOnly.league.id, sportLeagueSeasonId: await fixtureSeasonId(prisma, vendorOnly.league.id, 2026), providerRef: { providerCode: ProviderCode.BALLDONTLIE, externalId: plainRef }, name: 'Vendor Open', startDate: new Date('2026-06-18T12:00:00.000Z'), autoLifecycleEnabled: true });

    const idsOf = async (sportEventId: string) => (await prisma.sportEventProviderMapping.findMany({ where: { sportEventId }, select: { externalId: true, sportLeagueProviderMappingId: true, provider: { select: { code: true } } }, orderBy: { providerId: 'asc' } }))
      .map((row) => [row.provider.code, row.externalId, row.sportLeagueProviderMappingId === split.scoresMappingId]);
    const [fed, entered] = made.map((event) => event.id);
    expect(new Map(await idsOf(fed).then((rows) => rows.map(([code, ...rest]) => [code, rest])))).toEqual(new Map([[ProviderCode.BALLDONTLIE, [vendorRef, false]], [ProviderCode.POOLMASTER, [fed, true]]]));
    expect(await idsOf(entered)).toEqual([]);
    expect(await idsOf(plain.id)).toEqual([[ProviderCode.BALLDONTLIE, plainRef, false]]);
  });

  it('keeps the id its ref gives an event at an events provider that names our keys, adding no second one there', async () => {
    const prisma = getPrisma();
    const { league, poolmasterId } = await splitLeague(false);
    const code = `docs-${randomUUID().slice(0, 8)}`;
    const documents = await asWriteRoute(() => new PrismaProviderSettingsRepository(getAppPrisma()).createLeague(poolmasterId, { code, name: `Docs ${code}`, sport: Sport.GOLF, quietAfterMinutes: 240, typicalGameMinutes: 300, statCorrectionHours: 120 }));
    if (documents === 'CODE_TAKEN') throw new Error('The test provider league was not made');
    providerLeagueIds.push(documents.id);
    await syncLeagueTo(prisma, league.id, code, ProviderCode.POOLMASTER);

    const event = await createSportEventRow(repos().events, {
      sportLeagueId: league.id, sportLeagueSeasonId: await fixtureSeasonId(prisma, league.id, 2026), providerRef: { providerCode: ProviderCode.POOLMASTER, externalId: 'the-documents-own-id' },
      name: 'Document Open', startDate: new Date('2026-06-04T12:00:00.000Z'), autoLifecycleEnabled: true,
    });

    expect(await prisma.sportEventProviderMapping.findMany({ where: { sportEventId: event.id }, select: { externalId: true } })).toEqual([{ externalId: 'the-documents-own-id' }]);
  });
});
