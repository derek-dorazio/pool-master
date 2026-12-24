import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
/**
 * The root admin's sport league overview (#1847) against real Postgres: what the reader gathers
 * for each sport league, and that a sport event keeps its latest automatic release check. No mocks.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { AutoReleaseCheckOutcome, ContestType, PositionProviderCodeMeaning, ProviderSyncFindingKind, ProviderSyncFindingSeverity, ProviderSyncKind, ReleaseCheckKey, SeasonSlotStatus, Sport, ProviderCode, StartPrecision } from '@poolmaster/shared/domain';
import { SportLeagueOverviewListResponseSchema } from '@poolmaster/shared/dto/sport-catalog.dto';
import { PrismaSportEventRepository } from '../../../packages/core-api/src/adapters';
import { PrismaSportLeagueOverviewReader } from '../../../packages/core-api/src/adapters/prisma-sport-league-overview-reader';
import { asJobUnit, cleanupTestData, createTestUser, eachCallAsWriteRoute, getApp, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { findUnindexedScans } from '../index-check';
import { expectAtMostStatements, recordStatements } from '../statement-log';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { syncLeagueTo } from '../../support/league-sync';
import { sportRowKeys } from '../../support/sport-rows';
import { fixtureSeasonId } from '../../support/event-edition';
import { sportPlay } from '../../support/sport-play';
import { setEventSlotsStatusByHand, setSlotStatusByHand } from '../../support/slot-status-by-hand';
import { dateSyncedSlot, linkTestSlot, linkUndatedSyncedSlot } from '../../support/test-slots';
import { makeSeasonCurrent } from '../../support/current-season';
import { copyContestSetups } from '../../support/contest-setups';
import { expectDefined } from '../../support/expect-defined';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const NOW = new Date('2027-04-15T12:00:00.000Z');
/**
 * The overview's reads with every relation it reads present, however many leagues, events, runs and
 * findings there are; each league's sync provider is its events sync row (#3288), that row's
 * mapping, its provider league and that league's provider, one read each (#3366). The day-only
 * slots near now come first, so the next start passes over one whose day has begun (#3097). The next
 * start reads each precision's earliest slot apart, one read each on the (precision, start) index,
 * so a day-only slot is judged by its local day, not its stored 00:00 UTC (#3537). The leagues
 * whose roster and box score syncs run are one read each (#3478).
 */
const STATEMENTS = 18;
const DAY_MS = 24 * 60 * 60 * 1000;
const days = (count: number) => new Date(NOW.getTime() + count * DAY_MS);

async function sportId(sport: Sport): Promise<string> {
  const row = await getPrisma().sport.upsert({
    where: { sport },
    create: { sport, ...sportRowKeys(sport) },
    update: {},
  });
  return row.id;
}

/** A golf league (a basketball one if `sport` says so); `synced` maps it to BALLDONTLIE's PGA TOUR (NBA) and selects that mapping. */
async function sportLeague(name: string, { synced = false, sport = Sport.GOLF }: { synced?: boolean; sport?: typeof Sport.GOLF | typeof Sport.BASKETBALL } = {}) {
  const league = await getPrisma().sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(getPrisma())), ...sportPlay(sport), sportId: await sportId(sport), name: `${name} ${randomUUID().slice(0, 8)}` },
  });
  if (synced) await syncLeagueTo(getPrisma(), league.id, sport === Sport.GOLF ? 'pga' : 'nba');
  return league;
}

/**
 * An event of the league with its one synced Season slot, starting with it, as the sync leaves one:
 * the slot is decided or called off with its event, else still to be played.
 */
async function event(sportLeagueId: string, { championshipYear, ...input }: { championshipYear: number; startDate: Date; endDate?: Date; status?: 'DRAFT' | 'SCHEDULED' | 'COMPLETED' | 'CANCELLED' }) {
  const prisma = getPrisma();
  const sportLeagueSeasonId = await fixtureSeasonId(prisma, sportLeagueId, championshipYear);
  const created = await prisma.sportEvent.create({
    data: { sportLeagueId: sportLeagueId, sportLeagueSeasonId, name: `Event ${randomUUID().slice(0, 8)}`, ...input, ...(input.endDate === undefined ? {} : { endDatePrecision: StartPrecision.DATE_TIME }) },
  });
  const slotId = await linkTestSlot(prisma, created, false);
  const slotStatus: Record<NonNullable<typeof input.status>, SeasonSlotStatus> = { DRAFT: SeasonSlotStatus.SCHEDULED, SCHEDULED: SeasonSlotStatus.SCHEDULED, COMPLETED: SeasonSlotStatus.COMPLETED, CANCELLED: SeasonSlotStatus.CANCELLED };
  // These events have no Games to move their slot, so a root admin moves it where they would have.
  await setSlotStatusByHand(prisma, [slotId], slotStatus[input.status ?? 'SCHEDULED'], (await createTestUser({ isRootAdmin: true })).user.id);
  return created;
}

describe('PrismaSportLeagueOverviewReader', () => {
  it('gathers the leagues that have synced, each league\'s failed syncs, held drafts, open findings, the current Season\'s span and next start, in a fixed number of indexed reads', async () => {
    const prisma = getPrisma();
    const tour = await sportLeague('Overview Tour', { synced: true });
    const other = await sportLeague('No Season Tour');
    await makeSeasonCurrent(prisma, tour.id, await fixtureSeasonId(prisma, tour.id, 2027));
    const currentSeason = await prisma.sportLeagueSeason.findFirstOrThrow({ where: { sportLeagueId: tour.id, championshipYear: 2027 } });
    await event(tour.id, { championshipYear: 2026, startDate: days(-200), endDate: days(-196), status: 'COMPLETED' });
    await event(tour.id, { championshipYear: 2027, startDate: days(-20), endDate: days(-17), status: 'COMPLETED' });
    await event(tour.id, { championshipYear: 2027, startDate: days(10), endDate: days(13) });
    // Another series starting at the same time keeps the same next start.
    await event(tour.id, { championshipYear: 2027, startDate: days(10), endDate: days(12) });
    await event(tour.id, { championshipYear: 2027, startDate: days(5), status: 'CANCELLED' });
    // The next start is the earliest across all of the league's Seasons, here one in a later Season.
    const earliest = await event(tour.id, { championshipYear: 2028, startDate: days(8) });
    await event(tour.id, { championshipYear: 2029, startDate: days(760) });
    const held = await event(tour.id, { championshipYear: 2027, startDate: days(30), status: 'DRAFT' });
    await asJobUnit(() => new PrismaSportEventRepository(getAppPrisma()).recordAutoReleaseCheck(held.id, { checkedAt: NOW, outcome: AutoReleaseCheckOutcome.HELD, failedChecks: [ReleaseCheckKey.TIERS_ASSIGNED] }));
    const run = (kind: 'EVENTS' | 'FIELD' | 'SCORES', status: 'COMPLETED' | 'FAILED', createdAt: Date, errorMessage: string | null = null) => ({
      kind, trigger: 'SCHEDULE' as const, providerId: BALLDONTLIE_TEST_PROVIDER_ID, sportLeagueId: tour.id, status, createdAt, errorMessage,
    });
    await prisma.providerSyncRun.createMany({
      data: [
        run('EVENTS', 'COMPLETED', days(-2)),
        run('FIELD', 'COMPLETED', days(-1)),
      ],
    });
    const failedEvents = await prisma.providerSyncRun.create({ data: run('EVENTS', 'FAILED', days(-1), 'The provider timed out.') });
    // A failed run with no error message reads as none.
    const failedScores = await prisma.providerSyncRun.create({ data: run('SCORES', 'FAILED', days(-1)) });
    const finding = (input: { syncKind: 'EVENTS' | 'FIELD' | 'SCORES' | null; syncRunId?: string; kind?: ProviderSyncFindingKind; status?: 'OPEN' | 'RESOLVED'; lastSeenAt?: Date }) => ({
      kind: input.kind ?? ProviderSyncFindingKind.SYNC_FAILED,
      severity: ProviderSyncFindingSeverity.ERROR,
      status: input.status ?? 'OPEN' as const,
      sportLeagueId: tour.id,
      providerId: BALLDONTLIE_TEST_PROVIDER_ID,
      syncKind: input.syncKind,
      syncRunId: input.syncRunId ?? null,
      providerValue: randomUUID(),
      firstSeenAt: days(-1),
      lastSeenAt: input.lastSeenAt ?? days(-1),
      statusChangedAt: days(-1),
    });
    await prisma.providerSyncFinding.createMany({
      data: [
        finding({ syncKind: 'EVENTS', syncRunId: failedEvents.id }),
        finding({ syncKind: 'SCORES', syncRunId: failedScores.id, lastSeenAt: days(-2) }),
        // Its run is cleared: the Findings count holds it.
        finding({ syncKind: 'FIELD' }),
        // Completed since: resolved, so neither list has it.
        finding({ syncKind: 'FIELD', status: 'RESOLVED' }),
        finding({ syncKind: null, kind: ProviderSyncFindingKind.SEASON_MISSING }),
      ],
    });

    const { result: facts, statements } = await recordStatements(() => new PrismaSportLeagueOverviewReader(getAppPrisma()).readFacts(NOW));

    expect(facts.leagues).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: tour.id, sport: Sport.GOLF, sportUrlSegment: 'golf', sportDisplayOrder: 5, name: tour.name, syncProviderCode: ProviderCode.BALLDONTLIE, syncProviderName: 'BALLDONTLIE', isActive: true }),
    ]));
    // Each sync kind's provider comes in the same read as the league (#3478).
    const tourRow = facts.leagues.find((league) => league.id === tour.id);
    const kinds = Object.values(ProviderSyncKind);
    expect(tourRow?.syncProviders.map((each) => [each.syncKind, each.mapping.providerCode])).toEqual(expect.arrayContaining(kinds.map((kind) => [kind, ProviderCode.BALLDONTLIE])));
    expect(tourRow?.syncProviders).toHaveLength(kinds.length);
    expect(facts.leaguesWithSyncRuns.has(tour.id)).toBe(true);
    expect(facts.leaguesWithSyncRuns.has(other.id)).toBe(false);
    expect(facts.failedSyncs.filter((sync) => sync.sportLeagueId === tour.id).sort((left, right) => left.syncKind.localeCompare(right.syncKind))).toEqual([
      { sportLeagueId: tour.id, syncKind: ProviderSyncKind.EVENTS, lastFailedAt: days(-1), run: { id: failedEvents.id, errorMessage: 'The provider timed out.' } },
      { sportLeagueId: tour.id, syncKind: ProviderSyncKind.FIELD, lastFailedAt: days(-1), run: null },
      { sportLeagueId: tour.id, syncKind: ProviderSyncKind.SCORES, lastFailedAt: days(-2), run: { id: failedScores.id, errorMessage: null } },
    ]);
    // The failed syncs with a kept run are the Sync chip's; the cleared one and the other kind are counted.
    expect(facts.openFindings.filter((count) => count.sportLeagueId === tour.id)).toEqual([{ sportLeagueId: tour.id, severity: ProviderSyncFindingSeverity.ERROR, count: 2 }]);
    expect(facts.heldEvents).toEqual([{ id: held.id, sportLeagueId: tour.id, name: held.name, weekName: null, checkedAt: NOW, failedChecks: [ReleaseCheckKey.TIERS_ASSIGNED] }]);
    expect(facts.eventCounts.get(tour.id)).toBe(8);
    // The season is the current Season's own span, set by migration, not one drawn from its events (#2003).
    expect(facts.currentSeasonSpans.get(tour.id)).toEqual({ start: currentSeason.startsAt, end: currentSeason.endsAt });
    expect(facts.currentSeasonSpans.has(other.id)).toBe(false);
    // The cancelled event is not the next start.
    expect(facts.nextEventStarts.get(tour.id)).toEqual({ at: earliest.startDate, precision: StartPrecision.DATE_TIME });
    expectAtMostStatements(statements, STATEMENTS);
    await expect(findUnindexedScans(statements.map(({ sql }) => ({ sql, test: 'PrismaSportLeagueOverviewReader.readFacts' })))).resolves.toEqual([]);
  });

  it('reads a league\'s next start from its slots still to come: one whose posted start passed an hour ago has started and is not next, the later one is (#2977)', async () => {
    const tour = await sportLeague('Late Tour');
    await event(tour.id, { championshipYear: 2027, startDate: new Date(NOW.getTime() - 60 * 60 * 1000) });
    const next = await event(tour.id, { championshipYear: 2027, startDate: days(8) });
    await event(tour.id, { championshipYear: 2027, startDate: days(-3), status: 'COMPLETED' });

    const facts = await new PrismaSportLeagueOverviewReader(getAppPrisma()).readFacts(NOW);

    expect(facts.nextEventStarts.get(tour.id)).toEqual({ at: next.startDate, precision: StartPrecision.DATE_TIME });
  });

  it('reads a league\'s next start from a slot the feed calls under way before its posted start, since it has not started (#3010)', async () => {
    const tour = await sportLeague('Early Feed Tour');
    const feedEarly = await event(tour.id, { championshipYear: 2027, startDate: days(2) });
    // The slot is called under way early (here by a root admin's move); the reader must go by its posted start.
    await setEventSlotsStatusByHand(getPrisma(), feedEarly.id, SeasonSlotStatus.IN_PROGRESS, (await createTestUser({ isRootAdmin: true })).user.id);
    await event(tour.id, { championshipYear: 2027, startDate: days(8) });

    const facts = await new PrismaSportLeagueOverviewReader(getAppPrisma()).readFacts(NOW);

    expect(facts.nextEventStarts.get(tour.id)).toEqual({ at: feedEarly.startDate, precision: StartPrecision.DATE_TIME });
  });

  it("reads a New York league's next start as a timed slot at 02:00 UTC ahead of a slot whose start came as that day only, which is due at its local midnight, not its stored 00:00 UTC (#3537)", async () => {
    const prisma = getPrisma();
    const tour = await sportLeague('Day Only Tour');
    await prisma.sportLeague.update({ where: { id: tour.id }, data: { timeZone: 'America/New_York' } });
    const dayOnly = await event(tour.id, { championshipYear: 2027, startDate: new Date('2027-04-20T16:00:00Z') });
    const dayOnlySlot = await prisma.sportLeagueSeasonCompetitionSlot.findFirstOrThrow({ where: { eventSlot: { sportEventId: dayOnly.id } }, select: { id: true } });
    await dateSyncedSlot(prisma, dayOnlySlot.id, { startsAt: new Date('2027-04-20T00:00:00Z'), startsAtPrecision: StartPrecision.DATE, endsAt: days(6) });
    const timed = await event(tour.id, { championshipYear: 2027, startDate: new Date('2027-04-20T02:00:00Z') });

    const facts = await new PrismaSportLeagueOverviewReader(getAppPrisma()).readFacts(NOW);

    expect(facts.nextEventStarts.get(tour.id)).toEqual({ at: timed.startDate, precision: StartPrecision.DATE_TIME });
  });

  it("reads a league's next start that came as a day only with its precision DATE, so its stored 00:00 UTC is never shown as a time (#3599)", async () => {
    const prisma = getPrisma();
    const tour = await sportLeague('Day Only Next Tour');
    await prisma.sportLeague.update({ where: { id: tour.id }, data: { timeZone: 'America/New_York' } });
    const dayOnly = await event(tour.id, { championshipYear: 2027, startDate: new Date('2027-04-20T16:00:00Z') });
    const dayOnlySlot = await prisma.sportLeagueSeasonCompetitionSlot.findFirstOrThrow({ where: { eventSlot: { sportEventId: dayOnly.id } }, select: { id: true } });
    await dateSyncedSlot(prisma, dayOnlySlot.id, { startsAt: new Date('2027-04-20T00:00:00Z'), startsAtPrecision: StartPrecision.DATE, endsAt: days(6) });

    const facts = await new PrismaSportLeagueOverviewReader(getAppPrisma()).readFacts(NOW);

    expect(facts.nextEventStarts.get(tour.id)).toEqual({ at: new Date('2027-04-20T00:00:00Z'), precision: StartPrecision.DATE });
  });

  it("reads a New York league's next start as the timed slot when it is due at the same moment as a slot whose start came as that day only, since the timed start names the time (#3537)", async () => {
    const prisma = getPrisma();
    const tour = await sportLeague('Tied Tour');
    await prisma.sportLeague.update({ where: { id: tour.id }, data: { timeZone: 'America/New_York' } });
    const dayOnly = await event(tour.id, { championshipYear: 2027, startDate: new Date('2027-04-20T16:00:00Z') });
    const dayOnlySlot = await prisma.sportLeagueSeasonCompetitionSlot.findFirstOrThrow({ where: { eventSlot: { sportEventId: dayOnly.id } }, select: { id: true } });
    await dateSyncedSlot(prisma, dayOnlySlot.id, { startsAt: new Date('2027-04-20T00:00:00Z'), startsAtPrecision: StartPrecision.DATE, endsAt: days(6) });
    // New York's 20 April begins at 04:00 UTC.
    const timed = await event(tour.id, { championshipYear: 2027, startDate: new Date('2027-04-20T04:00:00Z') });

    const facts = await new PrismaSportLeagueOverviewReader(getAppPrisma()).readFacts(NOW);

    expect(facts.nextEventStarts.get(tour.id)).toEqual({ at: timed.startDate, precision: StartPrecision.DATE_TIME });
  });

  it('reads a test slot by its event: one whose event starts in 5 days is next, one whose event is cancelled is not', async () => {
    const prisma = getPrisma();
    // A root admin's test slot is made with its start (`createTestSlot`), the event's.
    const testEvent = async (sportLeagueId: string, input: { startDate: Date; status?: 'SCHEDULED' | 'CANCELLED' }) => {
      const created = await prisma.sportEvent.create({
        data: { sportLeagueId, sportLeagueSeasonId: await fixtureSeasonId(prisma, sportLeagueId, 2027), name: `Event ${randomUUID().slice(0, 8)}`, ...input },
      });
      await linkTestSlot(prisma, created);
      return created;
    };
    const upcomingTour = await sportLeague('Test Upcoming Tour');
    const upcoming = await testEvent(upcomingTour.id, { startDate: days(5) });
    const cancelledTour = await sportLeague('Test Cancelled Tour');
    await testEvent(cancelledTour.id, { startDate: days(5), status: 'CANCELLED' });

    const facts = await new PrismaSportLeagueOverviewReader(getAppPrisma()).readFacts(NOW);

    expect(facts.nextEventStarts.get(upcomingTour.id)).toEqual({ at: upcoming.startDate, precision: StartPrecision.DATE_TIME });
    expect(facts.nextEventStarts.has(cancelledTour.id)).toBe(false);
  });

  it('reads no next start for a league whose only slot still to be played has no start yet', async () => {
    const tour = await sportLeague('Unscheduled Tour');
    // Its first round started 20 days ago; its next is a slot the sync has not dated, its first Game not placed yet.
    const played = await event(tour.id, { championshipYear: 2027, startDate: days(-20) });
    await linkUndatedSyncedSlot(getPrisma(), played);

    const facts = await new PrismaSportLeagueOverviewReader(getAppPrisma()).readFacts(NOW);

    expect(facts.nextEventStarts.has(tour.id)).toBe(false);
  });

  it('reads a league\'s roster sync as run when its mapping names a position code and its box score sync as run when it offers an active player-pick contest, and neither for a league with none (#3478)', async () => {
    const prisma = getPrisma();
    const runsBoth = await sportLeague('Runs Both League', { synced: true, sport: Sport.BASKETBALL });
    const runsNeither = await sportLeague('Runs Neither League', { synced: true, sport: Sport.BASKETBALL });
    const mapping = await prisma.sportLeagueProviderMapping.findFirstOrThrow({ where: { sportLeagueId: runsBoth.id }, select: { id: true } });
    const position = await prisma.sportLeaguePosition.create({ data: { sportLeagueId: runsBoth.id, code: 'G', displayOrder: 1, isFieldEligible: true } });
    await prisma.sportLeaguePositionProviderMapping.create({ data: { sportLeagueId: runsBoth.id, meaning: PositionProviderCodeMeaning.NAMES_POSITION, sportLeaguePositionId: position.id, sportLeagueProviderMappingId: mapping.id, providerCode: 'G' } });
    // Both get the player-pick setups; the other's is retired, so its box score sync does not run.
    for (const sportLeagueId of [runsBoth.id, runsNeither.id]) await copyContestSetups(prisma, { fromSportLeagueName: 'NBA', toSportLeagueId: sportLeagueId });
    await prisma.contestConfigTemplate.updateMany({ where: { sportLeagueId: runsNeither.id, contestType: ContestType.CLUTCH_CARD }, data: { active: false } });
    try {
      const facts = await new PrismaSportLeagueOverviewReader(getAppPrisma()).readFacts(NOW);

      expect(facts.leagues.find((league) => league.id === runsBoth.id)).toMatchObject({ syncsRoster: true, readsBoxScores: true });
      expect(facts.leagues.find((league) => league.id === runsNeither.id)).toMatchObject({ syncsRoster: false, readsBoxScores: false });
    } finally {
      await prisma.sportLeaguePositionProviderMapping.deleteMany({ where: { sportLeagueId: runsBoth.id } });
      await prisma.sportLeaguePosition.deleteMany({ where: { sportLeagueId: runsBoth.id } });
      await prisma.contestConfigTemplate.deleteMany({ where: { sportLeagueId: { in: [runsBoth.id, runsNeither.id] } } });
    }
  });

  it('reads no league as synced and no failed sync when no run names a sport league', async () => {
    await sportLeague('Quiet Tour');

    const facts = await new PrismaSportLeagueOverviewReader(getAppPrisma()).readFacts(NOW);

    expect(facts.leaguesWithSyncRuns.size).toBe(0);
    expect(facts.failedSyncs).toEqual([]);
  });
  it('reads the leagues in the platform\'s order: a placed league before unplaced ones, unplaced ones by name', async () => {
    const later = await sportLeague('Order Late');
    const earlier = await sportLeague('Order Early');
    const placed = await sportLeague('Order Zed');
    await getPrisma().sportLeague.update({ where: { id: placed.id }, data: { displayOrder: 1 } });

    const facts = await new PrismaSportLeagueOverviewReader(getAppPrisma()).readFacts(NOW);
    // A place among its sport's leagues keeps a league from the cleanup: this test's goes.
    await getPrisma().sportLeague.update({ where: { id: placed.id }, data: { displayOrder: null } });

    const ours = [placed.id, earlier.id, later.id];
    expect(facts.leagues.map((league) => league.id).filter((id) => ours.includes(id))).toEqual(ours);
  });
});

describe('PrismaSportEventRepository.recordAutoReleaseCheck', () => {
  it('stores a held check and reads it back, overwrites it with a release, and clears it', async () => {
    const tour = await sportLeague('Release Tour');
    const draft = await event(tour.id, { championshipYear: 2027, startDate: days(3), status: 'DRAFT' });
    const repository = eachCallAsWriteRoute(new PrismaSportEventRepository(getAppPrisma()), ['recordAutoReleaseCheck']);
    const stored = async () => getPrisma().sportEvent.findUniqueOrThrow({
      where: { id: draft.id },
      select: { autoReleaseCheckedAt: true, autoReleaseOutcome: true, autoReleaseFailedChecks: true },
    });

    await expect(repository.findAutoReleaseCheck(draft.id)).resolves.toBeNull();
    await repository.recordAutoReleaseCheck(draft.id, { checkedAt: NOW, outcome: AutoReleaseCheckOutcome.HELD, failedChecks: [ReleaseCheckKey.TIERS_ASSIGNED, ReleaseCheckKey.CONTEST_SETUPS_ON] });
    await expect(stored()).resolves.toEqual({ autoReleaseCheckedAt: NOW, autoReleaseOutcome: 'HELD', autoReleaseFailedChecks: ['TIERS_ASSIGNED', 'CONTEST_SETUPS_ON'] });
    await expect(repository.findAutoReleaseCheck(draft.id)).resolves.toEqual({
      checkedAt: NOW, outcome: AutoReleaseCheckOutcome.HELD, failedChecks: [ReleaseCheckKey.TIERS_ASSIGNED, ReleaseCheckKey.CONTEST_SETUPS_ON],
    });

    await repository.recordAutoReleaseCheck(draft.id, { checkedAt: days(1), outcome: AutoReleaseCheckOutcome.RELEASED, failedChecks: [] });
    await expect(stored()).resolves.toEqual({ autoReleaseCheckedAt: days(1), autoReleaseOutcome: 'RELEASED', autoReleaseFailedChecks: [] });

    await repository.recordAutoReleaseCheck(draft.id, null);
    await expect(stored()).resolves.toEqual({ autoReleaseCheckedAt: null, autoReleaseOutcome: null, autoReleaseFailedChecks: [] });
  });

  it('writes a release\'s check with its status: an automatic release stores RELEASED, a hand release clears a held check', async () => {
    const tour = await sportLeague('Release Write Tour');
    const auto = await event(tour.id, { championshipYear: 2027, startDate: days(3), status: 'DRAFT' });
    const byHand = await event(tour.id, { championshipYear: 2028, startDate: days(3), status: 'DRAFT' });
    const repository = eachCallAsWriteRoute(new PrismaSportEventRepository(getAppPrisma()), ['recordAutoReleaseCheck', 'moveStatus']);
    await repository.recordAutoReleaseCheck(byHand.id, { checkedAt: NOW, outcome: AutoReleaseCheckOutcome.HELD, failedChecks: [ReleaseCheckKey.TIERS_ASSIGNED] });

    await repository.moveStatus([auto.id], {
      from: ['DRAFT'], to: 'SCHEDULED',
      release: { releasedAt: NOW, autoReleaseCheck: { checkedAt: NOW, outcome: AutoReleaseCheckOutcome.RELEASED, failedChecks: [] } },
    });
    await repository.moveStatus([byHand.id], { from: ['DRAFT'], to: 'SCHEDULED', release: { releasedAt: NOW, autoReleaseCheck: null } });

    await expect(repository.findAutoReleaseCheck(auto.id)).resolves.toEqual({ checkedAt: NOW, outcome: AutoReleaseCheckOutcome.RELEASED, failedChecks: [] });
    await expect(repository.findAutoReleaseCheck(byHand.id)).resolves.toBeNull();
    await expect(getPrisma().sportEvent.findMany({ where: { id: { in: [auto.id, byHand.id] } }, select: { status: true } }))
      .resolves.toEqual([{ status: 'SCHEDULED' }, { status: 'SCHEDULED' }]);
  });

  it('refuses at the database a released check that names failed checks, and an outcome with no time', async () => {
    const tour = await sportLeague('Constraint Tour');
    const draft = await event(tour.id, { championshipYear: 2027, startDate: days(3), status: 'DRAFT' });

    await expect(getPrisma().sportEvent.update({
      where: { id: draft.id },
      data: { autoReleaseCheckedAt: NOW, autoReleaseOutcome: 'RELEASED', autoReleaseFailedChecks: ['FIELD_LOADED'] },
    })).rejects.toThrow(/sport_events_auto_release_released_has_no_failed_checks/);
    await expect(getPrisma().sportEvent.update({ where: { id: draft.id }, data: { autoReleaseOutcome: 'HELD' } }))
      .rejects.toThrow(/sport_events_auto_release_check_complete/);
  });
});

describe('GET /api/v1/sport-leagues/overview', () => {
  it('answers a signed-in member who is not a root admin with 403, and a root admin with 200', async () => {
    const member = await createTestUser();
    const rootAdmin = await createTestUser({ isRootAdmin: true });

    const refused = await getApp().inject({ method: 'GET', url: '/api/v1/sport-leagues/overview', headers: member.headers });
    const answered = await getApp().inject({ method: 'GET', url: '/api/v1/sport-leagues/overview', headers: rootAdmin.headers });

    expect(refused.statusCode).toBe(403);
    expect(answered.statusCode).toBe(200);
  });

  it('answers each sync with its own provider and not one provider for a league whose scores sync reads another provider than its other syncs (#3478)', async () => {
    const prisma = getPrisma();
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    const tour = await sportLeague('Two Provider Tour', { synced: true });
    const poolmaster = await prisma.provider.findUniqueOrThrow({ where: { code: ProviderCode.POOLMASTER }, select: { id: true } });
    const code = `two-${randomUUID().slice(0, 8)}`;
    const loaded = await prisma.providerLeague.create({
      data: {
        provider: { connect: { id: poolmaster.id } }, code, name: `Documents ${code}`, sport: { connect: { sport: Sport.GOLF } },
        webhookEventSet: 'NONE', playoffSeeds: 'NOT_SENT', quietAfterMinutes: 240, typicalGameMinutes: 300, statCorrectionHours: 120,
      },
    });
    const loadedMapping = await prisma.sportLeagueProviderMapping.create({ data: { sportLeagueId: tour.id, providerLeagueId: loaded.id }, select: { id: true } });
    await prisma.sportLeagueSyncProvider.updateMany({ where: { sportLeagueId: tour.id, syncKind: ProviderSyncKind.SCORES }, data: { sportLeagueProviderMappingId: loadedMapping.id } });
    try {
      const response = await getApp().inject({ method: 'GET', url: '/api/v1/sport-leagues/overview', headers: rootAdmin.headers });

      expect(response.statusCode).toBe(200);
      const row = expectDefined(SportLeagueOverviewListResponseSchema.parse(response.json()).sportLeagues.find((league) => league.id === tour.id));
      expect(row.syncProviders.find((each) => each.kind === ProviderSyncKind.SCORES)?.providerCode).toBe(ProviderCode.POOLMASTER);
      expect(row.syncProviders.find((each) => each.kind === ProviderSyncKind.EVENTS)?.providerCode).toBe(ProviderCode.BALLDONTLIE);
      expect(row.hasOneSyncProvider).toBe(false);
    } finally {
      await prisma.sportLeagueSyncProvider.deleteMany({ where: { sportLeagueId: tour.id } });
      await prisma.sportLeagueProviderMapping.deleteMany({ where: { id: loadedMapping.id } });
      await prisma.providerLeague.delete({ where: { id: loaded.id } });
    }
  });
});
