import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  BackgroundJobType,
  HomeAway,
  JobTrigger,
  LEAGUE_PLAY_BY_SCORING_FAMILY,
  MatchSideOutcome,
  ProviderSyncFindingKind,
  ProviderSyncFindingStatus,
  SeasonCompetitionStatus,
  SeasonSlotStatus,
  SlotKind,
  Sport,
} from '@poolmaster/shared/domain';
import {
  PrismaBackgroundJobRepository,
  PrismaSportEventParticipantRepository,
  PrismaSportEventRepository,
  PrismaSportEventRoundMatchRepository,
  PrismaSportEventRoundRepository,
} from '../../../packages/core-api/src/adapters';
import { PrismaSeasonCompetitionStatusRepository } from '../../../packages/core-api/src/adapters/prisma-season-competition-status-repository';
import { DomainEventType } from '../../../packages/core-api/src/modules/domain-events';
import { SeasonCompetitionRefreshOf } from '../../../packages/core-api/src/modules/events/season-competition-status-job-requests';
import { competitionFor, seasonCompetitionFor } from '../../support/competitions';
import { testDomainEvents } from '../../support/domain-events';
import { fixtureSeasonId } from '../../support/event-edition';
import { expectDefined } from '../../support/expect-defined';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { createSportEventRow } from '../../support/sport-event-rows';
import { sportPlay } from '../../support/sport-play';
import { sportRowKeys } from '../../support/sport-rows';
import { uniqueTestSlotLabel } from '../../support/test-slots';
import {
  cleanupTestData,
  getAppPrisma,
  getPrisma,
  integrationBackgroundJobs,
  integrationSeasonCompetitionStatuses,
  setupIntegrationTests,
  teardownIntegrationTests,
} from '../helpers';

// A Season competition's and phase's status and the champion (#2158) against real Postgres: real
// slots move their competition, competitions their phase, the FINAL's result names the champion,
// and each move is a guarded write carrying the next refresh. No mocks.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const KICKOFF = new Date('2027-01-10T18:00:00.000Z');
const MIGRATION = join(__dirname, '../../../packages/core-api/prisma/migrations/20271218044330_season_competition_status/migration.sql');

/**
 * A football league's 2027 Season with a PLAYOFFS competition in its postseason (its slots made by
 * `slot`) beside a BOWLS competition with no slot, and a REGULAR competition in its regular season.
 */
async function season() {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({ where: { sport: Sport.FOOTBALL }, create: { sport: Sport.FOOTBALL, ...sportRowKeys(Sport.FOOTBALL) }, update: {} });
  const sportLeague = await prisma.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Champion league ${randomUUID()}` },
  });
  const sportLeagueId = sportLeague.id;
  const sportLeagueSeasonId = await fixtureSeasonId(prisma, sportLeagueId, 2027);
  const [matchFormat] = LEAGUE_PLAY_BY_SCORING_FAMILY[sportLeague.scoringFamily].matchFormats;
  const competition = async (phase: 'POSTSEASON' | 'REGULAR', code: string, orderIndex = 1) => {
    const definition = await competitionFor(prisma, { sportLeagueId, phase, code, orderIndex });
    return { definition, id: await seasonCompetitionFor(prisma, { sportLeagueId, sportLeagueSeasonId, competition: definition }) };
  };
  const playoffs = await competition('POSTSEASON', 'PLAYOFFS');
  await competition('POSTSEASON', 'BOWLS', 2);
  const regular = await competition('REGULAR', 'REGULAR');
  // A competition holds one definition per knockout kind, so slots of one kind share it (a test
  // slot beside its synced one); weeks each get a definition of their own.
  const definitions = new Map<string, string>();
  let definitionCount = 0;
  const definitionOf = async (competitionId: string, slotKind: SlotKind) => {
    const shared = slotKind === SlotKind.WEEK ? undefined : definitions.get(`${competitionId}:${slotKind}`);
    if (shared !== undefined) return shared;
    definitionCount += 1;
    const { id } = await prisma.sportLeagueCompetitionSlot.create({
      data: {
        sportLeagueId, sportLeagueCompetitionId: competitionId, key: `${slotKind}_${String(definitionCount)}`, slotKind,
        weekNumber: slotKind === SlotKind.WEEK ? definitionCount : null,
        awardsTrophy: false, squaresEligible: slotKind !== SlotKind.WEEK, isNeutralSite: false, seriesFormat: 'SINGLE_GAME', seriesGames: 1, pairing: 'FIXED', matchFormat, canEndTied: false,
      },
      select: { id: true },
    });
    definitions.set(`${competitionId}:${slotKind}`, id);
    return id;
  };
  /** A Season slot of `slotKind` in the competition, playing its definition of that kind. */
  const slot = async (slotKind: SlotKind, options: { isTestData?: boolean; in?: typeof playoffs } = {}) => {
    const target = options.in ?? playoffs;
    const definition = { id: await definitionOf(target.definition.competitionId, slotKind) };
    const isTestData = options.isTestData ?? false;
    return (await prisma.sportLeagueSeasonCompetitionSlot.create({
      data: {
        sportLeagueId, sportLeagueSeasonId, sportLeagueSeasonCompetitionId: target.id, sportLeagueCompetitionSlotId: definition.id,
        seriesFormat: 'SINGLE_GAME', seriesGames: 1, pairing: 'FIXED', isTestData, label: isTestData ? uniqueTestSlotLabel() : null,
      },
      select: { id: true },
    })).id;
  };
  return { sportLeagueId, sportLeagueSeasonId, playoffs: playoffs.id, regular, slot, phaseOf: (competitionId: string) => phaseIdOf(competitionId) };
}

async function phaseIdOf(seasonCompetitionId: string): Promise<string> {
  return (await getPrisma().sportLeagueSeasonCompetition.findUniqueOrThrow({ where: { id: seasonCompetitionId }, select: { seasonPhase: { select: { id: true } } } })).seasonPhase.id;
}

/**
 * One event playing the given slots, a round each in the order given with one Match of two teams
 * of their own. Answers the event, each Match's id and the participant on each of its sides.
 */
async function bracketEvent(sportLeague: { sportLeagueId: string; sportLeagueSeasonId: string }, seasonSlotIds: readonly string[]) {
  const prisma = getPrisma();
  const event = await createSportEventRow(new PrismaSportEventRepository(getAppPrisma()), {
    sportLeagueId: sportLeague.sportLeagueId, sportLeagueSeasonId: sportLeague.sportLeagueSeasonId, name: `Final ${randomUUID()}`, startDate: KICKOFF, status: 'SCHEDULED', autoLifecycleEnabled: true,
  });
  for (const seasonSlotId of seasonSlotIds) {
    // poolmaster-allow-query-in-loop: a fixture's one or two slots
    await prisma.sportEventSlot.create({ data: { sportEventId: event.id, sportLeagueSeasonId: sportLeague.sportLeagueSeasonId, sportLeagueSeasonCompetitionSlotId: seasonSlotId } });
  }
  await new PrismaSportEventRoundRepository(getAppPrisma()).createMany(seasonSlotIds.map((seasonSlotId, index) => ({ sportEventId: event.id, seasonSlotId, roundNumber: index + 1, scheduledDate: KICKOFF })));
  const teams = await Promise.all(seasonSlotIds.flatMap((_, index) => [0, 1].map((side) => prisma.participant.create({
    data: { sportLeagueId: sportLeague.sportLeagueId, name: `Team ${String(index)}-${String(side)} ${randomUUID().slice(0, 6)}`, participantType: 'TEAM' },
  }))));
  const field = new PrismaSportEventParticipantRepository(getAppPrisma());
  await field.createMany(event.id, teams.map((team) => ({ participantId: team.id })));
  const rows = await field.findBySportEvent(event.id);
  const rowOf = (index: number) => expectDefined(rows.find((each) => each.participantId === teams[index]?.id), 'field row').id;
  const matches = seasonSlotIds.map((_, index) => ({ id: randomUUID(), sides: [expectDefined(teams[index * 2], 'team').id, expectDefined(teams[index * 2 + 1], 'team').id] }));
  await new PrismaSportEventRoundMatchRepository(getAppPrisma()).replaceBracket(event.id, matches.map((match, index) => ({
    id: match.id, roundNumber: index + 1, matchNumber: 1,
    sides: [
      { sideNumber: 1, sportEventParticipantId: rowOf(index * 2), homeAway: HomeAway.NONE },
      { sideNumber: 2, sportEventParticipantId: rowOf(index * 2 + 1), homeAway: HomeAway.NONE },
    ],
    isNeutralSite: true, scheduledDate: KICKOFF, advancesToMatchId: null, advancesToSideNumber: null, loserAdvancesToMatchId: null, loserAdvancesToSideNumber: null, seedGroupId: null,
  })));
  return { event, matches };
}

/** Writes a Match's result as the feed states it: `winnerSide` WON, the other LOST; null leaves both pending. */
async function decide(matchId: string, winnerSide: 1 | 2 | null) {
  const prisma = getPrisma();
  await prisma.sportEventRoundMatchSide.updateMany({ where: { sportEventRoundMatchId: matchId }, data: { outcome: MatchSideOutcome.PENDING } });
  if (winnerSide === null) return;
  await prisma.sportEventRoundMatchSide.updateMany({ where: { sportEventRoundMatchId: matchId, sideNumber: winnerSide }, data: { outcome: MatchSideOutcome.WON } });
  await prisma.sportEventRoundMatchSide.updateMany({ where: { sportEventRoundMatchId: matchId, sideNumber: winnerSide === 1 ? 2 : 1 }, data: { outcome: MatchSideOutcome.LOST } });
}

const setSlot = (id: string, status: SeasonSlotStatus) => getPrisma().sportLeagueSeasonCompetitionSlot.update({ where: { id }, data: { status } });
const competitionRow = (id: string) => getPrisma().sportLeagueSeasonCompetition.findUniqueOrThrow({ where: { id }, select: { status: true, championParticipantId: true } });
const phaseStatus = async (id: string) => (await getPrisma().sportLeagueSeasonPhase.findUniqueOrThrow({ where: { id }, select: { status: true } })).status;
const findings = (seasonSlotId: string, kind: ProviderSyncFindingKind) => getPrisma().providerSyncFinding.findMany({ where: { seasonSlotId, kind }, select: { status: true } });
const queuedPhaseRefreshes = (seasonPhaseId: string) => getPrisma().backgroundJob.findMany({
  where: { type: BackgroundJobType.REFRESH_SEASON_PHASE_STATUS, status: 'QUEUED', payload: { path: ['seasonPhaseId'], equals: seasonPhaseId } },
  select: { dedupeKey: true },
});
const statuses = () => integrationSeasonCompetitionStatuses(getAppPrisma());

describe('a Season competition\'s and phase\'s status (#2158)', () => {
  it('steps a competition SCHEDULED, IN_PROGRESS, COMPLETED as its slots start and finish, each move queuing its phase\'s refresh in the same write, and a retry writes nothing', async () => {
    const fixture = await season();
    const semi = await fixture.slot(SlotKind.SEMIFINAL);
    const final = await fixture.slot(SlotKind.FINAL);
    const phaseId = await fixture.phaseOf(fixture.playoffs);
    await bracketEvent(fixture, [final]).then(({ matches }) => decide(expectDefined(matches[0], 'final').id, 1));

    await expect(statuses().refreshCompetition(fixture.playoffs)).resolves.toEqual({ changedCount: 0 });
    expect((await competitionRow(fixture.playoffs)).status).toBe(SeasonCompetitionStatus.SCHEDULED);

    await setSlot(semi, SeasonSlotStatus.IN_PROGRESS);
    await expect(statuses().refreshCompetition(fixture.playoffs)).resolves.toEqual({ changedCount: 1 });
    expect((await competitionRow(fixture.playoffs)).status).toBe(SeasonCompetitionStatus.IN_PROGRESS);
    expect(await queuedPhaseRefreshes(phaseId)).toEqual([{ dedupeKey: `REFRESH_SEASON_PHASE_STATUS:${phaseId}` }]);
    await expect(statuses().refreshCompetition(fixture.playoffs)).resolves.toEqual({ changedCount: 0 });

    await setSlot(semi, SeasonSlotStatus.COMPLETED);
    await setSlot(final, SeasonSlotStatus.COMPLETED);
    await expect(statuses().refreshCompetition(fixture.playoffs)).resolves.toEqual({ changedCount: 1 });
    expect((await competitionRow(fixture.playoffs)).status).toBe(SeasonCompetitionStatus.COMPLETED);
    // The first refresh still waits, so the second move queued no second one.
    expect(await queuedPhaseRefreshes(phaseId)).toHaveLength(1);
  });

  it('writes nothing when another writer moved the competition between the read and the write', async () => {
    const fixture = await season();
    const semi = await fixture.slot(SlotKind.SEMIFINAL);
    await setSlot(semi, SeasonSlotStatus.IN_PROGRESS);

    const moved = await new PrismaSeasonCompetitionStatusRepository(getAppPrisma()).moveCompetition(
      fixture.playoffs,
      { from: { status: SeasonCompetitionStatus.IN_PROGRESS, championParticipantId: null }, to: { status: SeasonCompetitionStatus.COMPLETED, championParticipantId: null } },
      [],
    );

    expect(moved).toBe(false);
    expect((await competitionRow(fixture.playoffs)).status).toBe(SeasonCompetitionStatus.SCHEDULED);
  });

  it('never lets a test slot hold a real competition open or move it, and never names a test FINAL\'s winner champion', async () => {
    const fixture = await season();
    const final = await fixture.slot(SlotKind.FINAL);
    const testSemi = await fixture.slot(SlotKind.SEMIFINAL, { isTestData: true });
    const testFinal = await fixture.slot(SlotKind.FINAL, { isTestData: true });
    const real = await bracketEvent(fixture, [final]);
    const test = await bracketEvent(fixture, [testFinal]);
    await decide(expectDefined(real.matches[0], 'final').id, 2);
    await decide(expectDefined(test.matches[0], 'test final').id, 1);

    await setSlot(testSemi, SeasonSlotStatus.IN_PROGRESS);
    await expect(statuses().refreshCompetition(fixture.playoffs)).resolves.toEqual({ changedCount: 0 });

    await setSlot(final, SeasonSlotStatus.COMPLETED);
    await setSlot(testFinal, SeasonSlotStatus.COMPLETED);
    await statuses().refreshCompetition(fixture.playoffs);

    expect(await competitionRow(fixture.playoffs)).toEqual({ status: SeasonCompetitionStatus.COMPLETED, championParticipantId: expectDefined(real.matches[0], 'final').sides[1] });
  });

  it('completes a phase only once every competition with a real slot has, a competition with none never holding it open, and takes it back when one reopens', async () => {
    const fixture = await season();
    const semi = await fixture.slot(SlotKind.SEMIFINAL);
    const quarter = await fixture.slot(SlotKind.QUARTERFINAL);
    const phaseId = await fixture.phaseOf(fixture.playoffs);
    const refreshAll = async () => {
      await statuses().refreshCompetition(fixture.playoffs);
      return statuses().refreshPhase(phaseId);
    };

    await setSlot(quarter, SeasonSlotStatus.COMPLETED);
    await expect(refreshAll()).resolves.toEqual({ changedCount: 1 });
    expect(await phaseStatus(phaseId)).toBe(SeasonCompetitionStatus.IN_PROGRESS);

    // BOWLS has no slot, so PLAYOFFS completing completes the phase.
    await setSlot(semi, SeasonSlotStatus.COMPLETED);
    await expect(refreshAll()).resolves.toEqual({ changedCount: 1 });
    expect(await phaseStatus(phaseId)).toBe(SeasonCompetitionStatus.COMPLETED);
    await expect(statuses().refreshPhase(phaseId)).resolves.toEqual({ changedCount: 0 });

    await setSlot(semi, SeasonSlotStatus.IN_PROGRESS);
    await refreshAll();
    expect(await phaseStatus(phaseId)).toBe(SeasonCompetitionStatus.IN_PROGRESS);
  });

  it('queues a second refresh for a slot that moves while the competition\'s refresh is running, so no move is lost', async () => {
    const fixture = await season();
    const semi = await fixture.slot(SlotKind.SEMIFINAL);
    const moved = { type: DomainEventType.SEASON_SLOT_STATUS_CHANGED, sportEventId: randomUUID(), seasonSlotId: semi, seasonCompetitionId: fixture.playoffs, sportLeagueId: fixture.sportLeagueId, isTestSlot: false, from: SeasonSlotStatus.SCHEDULED, to: SeasonSlotStatus.IN_PROGRESS, changedAt: KICKOFF } as const;
    const queue = integrationBackgroundJobs(getAppPrisma()).queue;
    const refreshes = () => getPrisma().backgroundJob.count({ where: { type: BackgroundJobType.REFRESH_SEASON_COMPETITION_STATUS, payload: { path: ['seasonCompetitionId'], equals: fixture.playoffs } } });

    await queue.enqueueAll((await testDomainEvents().collect(moved)).jobs);
    await queue.enqueueAll((await testDomainEvents().collect(moved)).jobs);
    expect(await refreshes()).toBe(1);

    await new PrismaBackgroundJobRepository(getAppPrisma()).claimDue({ now: new Date('2099-01-01T00:00:00.000Z'), limit: 1000, leaseUntil: new Date('2099-01-01T00:05:00.000Z') });
    await queue.enqueueAll((await testDomainEvents().collect(moved)).jobs);
    expect(await refreshes()).toBe(2);
  });
});

describe('the Season competition status reads and writes (#2158)', () => {
  const repository = () => new PrismaSeasonCompetitionStatusRepository(getAppPrisma());

  it('reads no competition and no phase for an id that has none', async () => {
    await expect(repository().findCompetition(randomUUID())).resolves.toBeNull();
    await expect(repository().findPhase(randomUUID())).resolves.toBeNull();
  });

  it('reads a FINAL slot not yet on an event with no event and no Match, and a FINAL side with no team yet with no participant', async () => {
    const fixture = await season();
    const unplaced = await fixture.slot(SlotKind.FINAL);
    await expect(repository().findCompetition(fixture.playoffs)).resolves.toMatchObject({ finalSlots: [{ seasonSlotId: unplaced, sportEventId: null, matches: [] }] });

    const { event, matches } = await bracketEvent(fixture, [unplaced]);
    await getPrisma().sportEventRoundMatchSide.updateMany({ where: { sportEventRoundMatchId: expectDefined(matches[0], 'final').id, sideNumber: 2 }, data: { sportEventParticipantId: null } });

    const read = await repository().findCompetition(fixture.playoffs);
    expect(read?.finalSlots).toEqual([{ seasonSlotId: unplaced, sportEventId: event.id, matches: [{ sides: [{ outcome: MatchSideOutcome.PENDING, participantId: expect.any(String) }, { outcome: MatchSideOutcome.PENDING, participantId: null }] }] }]);
  });

  it('writes nothing and queues no job when another writer moved the phase between the read and the write', async () => {
    const fixture = await season();
    const phaseId = await fixture.phaseOf(fixture.playoffs);
    const refresh = { type: BackgroundJobType.REFRESH_SEASON_PHASE_STATUS, payload: { seasonPhaseId: phaseId }, dedupeKey: `REFRESH_SEASON_PHASE_STATUS:${phaseId}`, start: { trigger: JobTrigger.SYSTEM } };

    await expect(repository().movePhase(phaseId, { from: SeasonCompetitionStatus.IN_PROGRESS, to: SeasonCompetitionStatus.COMPLETED }, [refresh])).resolves.toBe(false);

    expect(await phaseStatus(phaseId)).toBe(SeasonCompetitionStatus.SCHEDULED);
    expect(await queuedPhaseRefreshes(phaseId)).toEqual([]);
  });
});

describe('a Season competition\'s champion (#2158)', () => {
  it('names the FINAL winner\'s participant once the competition completes, and none for a completed competition with no FINAL slot', async () => {
    const fixture = await season();
    const semi = await fixture.slot(SlotKind.SEMIFINAL);
    const final = await fixture.slot(SlotKind.FINAL);
    const week = await fixture.slot(SlotKind.WEEK, { in: fixture.regular });
    const { matches } = await bracketEvent(fixture, [final]);
    await decide(expectDefined(matches[0], 'final').id, 2);
    await setSlot(semi, SeasonSlotStatus.COMPLETED);
    await setSlot(final, SeasonSlotStatus.IN_PROGRESS);

    await statuses().refreshCompetition(fixture.playoffs);
    expect((await competitionRow(fixture.playoffs)).championParticipantId).toBeNull();

    await setSlot(final, SeasonSlotStatus.COMPLETED);
    await setSlot(week, SeasonSlotStatus.COMPLETED);
    await statuses().refreshCompetitions({ of: SeasonCompetitionRefreshOf.SEASON, sportLeagueId: fixture.sportLeagueId, sportLeagueSeasonId: fixture.sportLeagueSeasonId });

    expect(await competitionRow(fixture.playoffs)).toEqual({ status: SeasonCompetitionStatus.COMPLETED, championParticipantId: expectDefined(matches[0], 'final').sides[1] });
    expect(await competitionRow(fixture.regular.id)).toEqual({ status: SeasonCompetitionStatus.COMPLETED, championParticipantId: null });
  });

  it('names the FINAL\'s winner, not the third-place match\'s, for a competition that plays both on one event', async () => {
    const fixture = await season();
    const thirdPlace = await fixture.slot(SlotKind.THIRD_PLACE);
    const final = await fixture.slot(SlotKind.FINAL);
    const { matches } = await bracketEvent(fixture, [thirdPlace, final]);
    await decide(expectDefined(matches[0], 'third place').id, 1);
    await decide(expectDefined(matches[1], 'final').id, 1);
    await setSlot(thirdPlace, SeasonSlotStatus.COMPLETED);
    await setSlot(final, SeasonSlotStatus.COMPLETED);

    await statuses().refreshCompetition(fixture.playoffs);

    expect((await competitionRow(fixture.playoffs)).championParticipantId).toBe(expectDefined(matches[1], 'final').sides[0]);
  });

  it('leaves the champion null with a CHAMPION_UNDETERMINED finding for a cancelled FINAL, then resolves it once a refresh finds the winner', async () => {
    const fixture = await season();
    const final = await fixture.slot(SlotKind.FINAL);
    const { matches } = await bracketEvent(fixture, [final]);
    await setSlot(final, SeasonSlotStatus.CANCELLED);

    await statuses().refreshCompetition(fixture.playoffs);
    expect(await competitionRow(fixture.playoffs)).toEqual({ status: SeasonCompetitionStatus.COMPLETED, championParticipantId: null });
    expect(await findings(final, ProviderSyncFindingKind.CHAMPION_UNDETERMINED)).toEqual([{ status: ProviderSyncFindingStatus.OPEN }]);

    await setSlot(final, SeasonSlotStatus.COMPLETED);
    await decide(expectDefined(matches[0], 'final').id, 1);
    await statuses().refreshCompetition(fixture.playoffs);
    expect((await competitionRow(fixture.playoffs)).championParticipantId).toBe(expectDefined(matches[0], 'final').sides[0]);
    expect(await findings(final, ProviderSyncFindingKind.CHAMPION_UNDETERMINED)).toEqual([{ status: ProviderSyncFindingStatus.RESOLVED }]);
  });

  it('clears the champion when the competition reopens', async () => {
    const fixture = await season();
    const final = await fixture.slot(SlotKind.FINAL);
    const { matches } = await bracketEvent(fixture, [final]);
    await decide(expectDefined(matches[0], 'final').id, 1);
    await setSlot(final, SeasonSlotStatus.COMPLETED);
    await statuses().refreshCompetition(fixture.playoffs);

    await setSlot(final, SeasonSlotStatus.IN_PROGRESS);
    await expect(statuses().refreshCompetition(fixture.playoffs)).resolves.toEqual({ changedCount: 1 });

    expect(await competitionRow(fixture.playoffs)).toEqual({ status: SeasonCompetitionStatus.IN_PROGRESS, championParticipantId: null });
  });

  it('moves the champion when the feed corrects a completed FINAL no contest covers, found from the event, raising CHAMPION_CHANGED; a refresh with the same winner writes nothing', async () => {
    const fixture = await season();
    const final = await fixture.slot(SlotKind.FINAL);
    const { event, matches } = await bracketEvent(fixture, [final]);
    const finalMatch = expectDefined(matches[0], 'final');
    await decide(finalMatch.id, 1);
    await setSlot(final, SeasonSlotStatus.COMPLETED);
    const fromEvent = { of: SeasonCompetitionRefreshOf.EVENT_FINALS, sportEventId: event.id } as const;
    await statuses().refreshCompetitions(fromEvent);
    await expect(statuses().refreshCompetitions(fromEvent)).resolves.toEqual({ changedCount: 0 });
    expect(await findings(final, ProviderSyncFindingKind.CHAMPION_CHANGED)).toEqual([]);

    await decide(finalMatch.id, 2);
    await expect(statuses().refreshCompetitions(fromEvent)).resolves.toEqual({ changedCount: 1 });

    expect(await competitionRow(fixture.playoffs)).toEqual({ status: SeasonCompetitionStatus.COMPLETED, championParticipantId: finalMatch.sides[1] });
    expect(await findings(final, ProviderSyncFindingKind.CHAMPION_CHANGED)).toEqual([{ status: ProviderSyncFindingStatus.OPEN }]);
    // The champion's change alone moved no status, so no phase refresh was queued for it.
    expect(await queuedPhaseRefreshes(await fixture.phaseOf(fixture.playoffs))).toHaveLength(1);
  });

  it('finds no competition for an event that plays no FINAL slot, so its results write nothing', async () => {
    const fixture = await season();
    const semi = await fixture.slot(SlotKind.SEMIFINAL);
    const { event } = await bracketEvent(fixture, [semi]);

    await expect(statuses().refreshCompetitions({ of: SeasonCompetitionRefreshOf.EVENT_FINALS, sportEventId: event.id })).resolves.toEqual({ changedCount: 0 });
  });
});

describe('the migration that first fills the statuses (#2158)', () => {
  /** The migration's last statement: one refresh per Season with a real slot. */
  const queueStatement = () => expectDefined(readFileSync(MIGRATION, 'utf8')
    .split(/;\s*\n/)
    .map((statement) => statement.replace(/^\s*--.*$/gm, '').trim())
    .filter((statement) => statement.startsWith('INSERT INTO "background_jobs"'))
    .at(-1), 'the migration\'s job insert');

  it('queues one refresh per Season with a real slot, none for a Season with only test slots, and running it lands every competition and phase where its slots say', async () => {
    const fixture = await season();
    const semi = await fixture.slot(SlotKind.SEMIFINAL);
    const final = await fixture.slot(SlotKind.FINAL);
    const week = await fixture.slot(SlotKind.WEEK, { in: fixture.regular });
    const { matches } = await bracketEvent(fixture, [final]);
    await decide(expectDefined(matches[0], 'final').id, 2);
    await Promise.all([setSlot(semi, SeasonSlotStatus.COMPLETED), setSlot(final, SeasonSlotStatus.COMPLETED), setSlot(week, SeasonSlotStatus.IN_PROGRESS)]);
    const testOnly = await season();
    await testOnly.slot(SlotKind.FINAL, { isTestData: true });
    const prisma = getPrisma();
    await prisma.backgroundJob.deleteMany({ where: { type: BackgroundJobType.REFRESH_SEASON_COMPETITION_STATUS } });

    await prisma.$executeRawUnsafe(queueStatement());

    const jobs = await prisma.backgroundJob.findMany({
      where: { type: BackgroundJobType.REFRESH_SEASON_COMPETITION_STATUS, sportLeagueId: { in: [fixture.sportLeagueId, testOnly.sportLeagueId] } },
      select: { payload: true, dedupeKey: true, sportLeagueId: true },
    });
    expect(jobs).toEqual([{
      payload: { of: 'SEASON', sportLeagueId: fixture.sportLeagueId, sportLeagueSeasonId: fixture.sportLeagueSeasonId },
      dedupeKey: `REFRESH_SEASON_COMPETITION_STATUS:SEASON:${fixture.sportLeagueSeasonId}`,
      sportLeagueId: fixture.sportLeagueId,
    }]);

    const job = expectDefined(jobs[0], 'the Season\'s refresh');
    await statuses().refreshCompetitions(job.payload as { of: 'SEASON'; sportLeagueId: string; sportLeagueSeasonId: string });
    const phaseIds = await Promise.all([fixture.phaseOf(fixture.playoffs), fixture.phaseOf(fixture.regular.id)]);
    for (const phaseId of phaseIds) {
      // poolmaster-allow-query-in-loop: the fixture's two phases, each refreshed as its queued job would
      await statuses().refreshPhase(phaseId);
    }

    expect(await competitionRow(fixture.playoffs)).toEqual({ status: SeasonCompetitionStatus.COMPLETED, championParticipantId: expectDefined(matches[0], 'final').sides[1] });
    expect(await competitionRow(fixture.regular.id)).toEqual({ status: SeasonCompetitionStatus.IN_PROGRESS, championParticipantId: null });
    expect(await Promise.all(phaseIds.map(phaseStatus))).toEqual([SeasonCompetitionStatus.COMPLETED, SeasonCompetitionStatus.IN_PROGRESS]);
  });
});
