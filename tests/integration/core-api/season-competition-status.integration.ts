import { LEAGUE_PLAY_BY_SCORING_FAMILY } from '../../support/league-play';
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import {
  HomeAway,
  MatchSideOutcome,
  MatchStatus,
  ProviderSyncFindingKind,
  ProviderSyncFindingStatus,
  SeasonCompetitionStatus,
  SeasonSlotStatus,
  SlotKind,
  Sport,
  StartPrecision,
} from '@poolmaster/shared/domain';
import {
  PrismaSportEventParticipantRepository,
  PrismaSportEventRepository,
  PrismaSportEventRoundMatchRepository,
  PrismaSportEventRoundRepository,
} from '../../../packages/core-api/src/adapters';
import { RowLocks } from '../../../packages/core-api/src/adapters/row-locks';
import { SeasonCompetitionStatusService } from '../../../packages/core-api/src/modules/events/season-competition-status-service';
import { moveMatchStatus } from '../../../packages/core-api/src/adapters/match-status';
import { asOwnerClient } from '../../support/prisma-double';
import { moveSeasonCompetitionStatus, moveSeasonPhaseStatus, updateSeasonCompetitionsWhere } from '../../../packages/core-api/src/adapters/season-competition-status';
import { competitionFor, seasonCompetitionFor } from '../../support/competitions';
import { fixtureSeasonId } from '../../support/event-edition';
import { expectDefined } from '../../support/expect-defined';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { createSportEventRow } from '../../support/sport-event-rows';
import { sportPlay } from '../../support/sport-play';
import { sportRowKeys } from '../../support/sport-rows';
import { uniqueTestSlotLabel } from '../../support/test-slots';
import { decideMatch } from '../../support/match-rows';
import { setSlotStatusByHand } from '../../support/slot-status-by-hand';
import { expectSecondRunWritesNothing } from '../run-twice';
import { recordStatements, statementCounts } from '../statement-log';
import {
  cleanupTestData,
  createTestUser,
  getAppPrisma,
  getPrisma,
  integrationEventDerivations,
  integrationSeasonCompetitionStatuses,
  integrationSyncFindings,
  integrationAdapters,
  setupIntegrationTests,
  teardownIntegrationTests,
  asJobUnit,
  asWriteRoute,
  asWriteRouteCalls,
  eachCallAsWriteRoute,
} from '../helpers';
import { feedWrite } from '../../support/feed-bracket-load';

// A Season competition's and phase's status and the champion (#2158) against real Postgres: real
// slots move their competition, competitions their phase, the FINAL's result names the champion,
// and each move is a guarded write carrying the next refresh. No mocks.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(async () => {
  await cleanupTestData();
  rootAdminId = undefined;
});

const KICKOFF = new Date('2027-01-10T18:00:00.000Z');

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
  const bowls = await competition('POSTSEASON', 'BOWLS', 2);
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
  return { sportLeagueId, sportLeagueSeasonId, playoffs: playoffs.id, bowls, regular, slot, phaseOf: (competitionId: string) => phaseIdOf(competitionId) };
}

/**
 * The status service as the app wires it, each call run as a write route, whose read of a
 * competition waits until a second unit's read of another has come too (#3888): neither has
 * committed when the other reads, so under READ COMMITTED each sees only its own moves unless a
 * later lock makes them take turns.
 */
function racingStatuses() {
  const bothRead = twoPartyBarrier();
  const prisma = getAppPrisma();
  const repository = integrationAdapters(prisma).seasonCompetitionStatuses;
  const heldAfterRead = new Proxy(repository, {
    get(target, name, receiver): unknown {
      if (name !== 'findCompetition') return Reflect.get(target, name, receiver);
      return async (seasonCompetitionId: string) => {
        const state = await target.findCompetition(seasonCompetitionId);
        await bothRead();
        return state;
      };
    },
  });
  return asWriteRouteCalls(new SeasonCompetitionStatusService({ statuses: heldAfterRead, slotPlays: integrationAdapters(prisma).slotPlays, findings: integrationSyncFindings(prisma) }));
}

/** Resolves each caller once two have called: each waits for the other. */
function twoPartyBarrier(): () => Promise<void> {
  let arrived = 0;
  let release: () => void = () => undefined;
  const bothHere = new Promise<void>((resolve) => { release = resolve; });
  return async () => {
    arrived += 1;
    if (arrived === 2) release();
    await bothHere;
  };
}

async function phaseIdOf(seasonCompetitionId: string): Promise<string> {
  return (await getPrisma().sportLeagueSeasonCompetition.findUniqueOrThrow({ where: { id: seasonCompetitionId }, select: { seasonPhase: { select: { id: true } } } })).seasonPhase.id;
}

/**
 * One event playing the given slots, a round each in the order given with one Match of two teams
 * of their own. Answers the event, each Match's id and the participant on each of its sides.
 */
async function bracketEvent(sportLeague: { sportLeagueId: string; sportLeagueSeasonId: string }, seasonSlotIds: readonly string[], options: { firstSideTwoOpen?: boolean } = {}) {
  const prisma = getPrisma();
  const event = await asWriteRoute(() => createSportEventRow(new PrismaSportEventRepository(getAppPrisma()), {
    sportLeagueId: sportLeague.sportLeagueId, sportLeagueSeasonId: sportLeague.sportLeagueSeasonId, name: `Final ${randomUUID()}`, startDate: KICKOFF, status: 'SCHEDULED', autoLifecycleEnabled: true,
  }));
  for (const seasonSlotId of seasonSlotIds) {
    await prisma.sportEventSlot.create({ data: { sportEventId: event.id, sportLeagueSeasonId: sportLeague.sportLeagueSeasonId, sportLeagueSeasonCompetitionSlotId: seasonSlotId } });
  }
  await asWriteRoute(() => new PrismaSportEventRoundRepository(getAppPrisma()).createMany(seasonSlotIds.map((seasonSlotId, index) => ({ sportEventId: event.id, seasonSlotId, roundNumber: index + 1, scheduledDate: KICKOFF }))));
  const teams = await Promise.all(seasonSlotIds.flatMap((_, index) => [0, 1].map((side) => prisma.sportLeagueParticipant.create({
    data: { sportLeagueId: sportLeague.sportLeagueId, name: `Team ${String(index)}-${String(side)} ${randomUUID().slice(0, 6)}`, participantType: 'TEAM' },
  }))));
  const field = new PrismaSportEventParticipantRepository(getAppPrisma());
  await asWriteRoute(() => field.createMany(event.id, teams.map((team) => ({ participantId: team.id }))));
  const rows = await field.findBySportEvent(event.id);
  const rowOf = (index: number) => expectDefined(rows.find((each) => each.participantId === teams[index]?.id), 'field row').id;
  const matches = seasonSlotIds.map((_, index) => ({ id: randomUUID(), sides: [expectDefined(teams[index * 2], 'team').id, expectDefined(teams[index * 2 + 1], 'team').id] }));
  await asWriteRoute(() => new PrismaSportEventRoundMatchRepository(getAppPrisma()).replaceBracket(event.id, feedWrite(matches.map((match, index) => ({
    id: match.id, roundNumber: index + 1, matchNumber: 1,
    sides: [
      { sideNumber: 1, sportEventParticipantId: rowOf(index * 2), homeAway: HomeAway.NONE },
      { sideNumber: 2, sportEventParticipantId: options.firstSideTwoOpen === true && index === 0 ? null : rowOf(index * 2 + 1), homeAway: HomeAway.NONE },
    ],
    isNeutralSite: true, scheduledDate: KICKOFF, scheduledDatePrecision: StartPrecision.DATE_TIME, advancesToMatchId: null, advancesToSideNumber: null, loserAdvancesToMatchId: null, loserAdvancesToSideNumber: null, seedGroupId: null, gameOneLock: null,
  })))));
  return { event, matches };
}

/** Writes a Match's result as the feed states it, through the result writer: `winnerSide` WON, the other LOST. */
const decide = (matchId: string, winnerSide: 1 | 2) => decideMatch(getPrisma(), matchId, winnerSide);

let rootAdminId: string | undefined;
/** Sets a slot's status as a root admin does (`setSlotStatusByHand`): the competition status rule's input. */
const setSlot = async (id: string, status: SeasonSlotStatus) => {
  rootAdminId ??= (await createTestUser({ isRootAdmin: true })).user.id;
  await setSlotStatusByHand(getPrisma(), [id], status, rootAdminId);
};
const competitionRow = (id: string) => getPrisma().sportLeagueSeasonCompetition.findUniqueOrThrow({ where: { id }, select: { status: true, championParticipantId: true } });
const phaseStatus = async (id: string) => (await getPrisma().sportLeagueSeasonPhase.findUniqueOrThrow({ where: { id }, select: { status: true } })).status;
const findings = (seasonSlotId: string, kind: ProviderSyncFindingKind) => getPrisma().providerSyncFinding.findMany({ where: { seasonSlotId, kind }, select: { status: true } });
const statuses = () => asWriteRouteCalls(integrationSeasonCompetitionStatuses(getAppPrisma()));

describe('a Season competition\'s and phase\'s status (#2158)', () => {
  it('steps a competition SCHEDULED, IN_PROGRESS, COMPLETED as its slots start and finish, each move moving its phase in the same call with no phase refresh queued, and a retry writes nothing', async () => {
    const fixture = await season();
    const semi = await fixture.slot(SlotKind.SEMIFINAL);
    const final = await fixture.slot(SlotKind.FINAL);
    const phaseId = await fixture.phaseOf(fixture.playoffs);
    await bracketEvent(fixture, [final]).then(({ matches }) => decide(expectDefined(matches[0], 'final').id, 1));

    await expectSecondRunWritesNothing(() => statuses().refreshCompetition(fixture.playoffs));
    expect((await competitionRow(fixture.playoffs)).status).toBe(SeasonCompetitionStatus.SCHEDULED);

    await setSlot(semi, SeasonSlotStatus.IN_PROGRESS);
    await statuses().refreshCompetition(fixture.playoffs);
    expect((await competitionRow(fixture.playoffs)).status).toBe(SeasonCompetitionStatus.IN_PROGRESS);
    expect(await phaseStatus(phaseId)).toBe(SeasonCompetitionStatus.IN_PROGRESS);
    await expectSecondRunWritesNothing(() => statuses().refreshCompetition(fixture.playoffs));

    await setSlot(semi, SeasonSlotStatus.COMPLETED);
    await setSlot(final, SeasonSlotStatus.COMPLETED);
    await statuses().refreshCompetition(fixture.playoffs);
    expect((await competitionRow(fixture.playoffs)).status).toBe(SeasonCompetitionStatus.COMPLETED);
    // BOWLS has no slot, so PLAYOFFS completing completes the phase, in the same call.
    expect(await phaseStatus(phaseId)).toBe(SeasonCompetitionStatus.COMPLETED);
  });

  it('writes nothing when another writer moved the competition between the read and the write', async () => {
    const fixture = await season();
    const semi = await fixture.slot(SlotKind.SEMIFINAL);
    await setSlot(semi, SeasonSlotStatus.IN_PROGRESS);

    const moved = await asWriteRoute(() => integrationAdapters(getAppPrisma()).seasonCompetitionStatuses.moveCompetitionStatus(
      fixture.playoffs,
      { status: { from: [SeasonCompetitionStatus.IN_PROGRESS], to: SeasonCompetitionStatus.COMPLETED }, champion: { from: null, to: null } },
    ));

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
    await expectSecondRunWritesNothing(() => statuses().refreshCompetition(fixture.playoffs));

    await setSlot(final, SeasonSlotStatus.COMPLETED);
    await setSlot(testFinal, SeasonSlotStatus.COMPLETED);
    await statuses().refreshCompetition(fixture.playoffs);

    expect(await competitionRow(fixture.playoffs)).toEqual({ status: SeasonCompetitionStatus.COMPLETED, championParticipantId: expectDefined(real.matches[0], 'final').sides[1] });
  });

  it('completes a phase only once every competition with a real slot has, a competition with none never holding it open, and takes it back when a new slot joins one', async () => {
    const fixture = await season();
    const semi = await fixture.slot(SlotKind.SEMIFINAL);
    const quarter = await fixture.slot(SlotKind.QUARTERFINAL);
    const phaseId = await fixture.phaseOf(fixture.playoffs);
    // The competition's refresh moves its phase with it (#3830).
    const refreshAll = () => statuses().refreshCompetition(fixture.playoffs);

    await setSlot(quarter, SeasonSlotStatus.COMPLETED);
    await refreshAll();
    expect(await phaseStatus(phaseId)).toBe(SeasonCompetitionStatus.IN_PROGRESS);

    // BOWLS has no slot, so PLAYOFFS completing completes the phase.
    await setSlot(semi, SeasonSlotStatus.COMPLETED);
    await refreshAll();
    expect(await phaseStatus(phaseId)).toBe(SeasonCompetitionStatus.COMPLETED);

    // The sync adds a round the competition had not scheduled yet.
    await fixture.slot(SlotKind.FINAL);
    await refreshAll();
    expect(await phaseStatus(phaseId)).toBe(SeasonCompetitionStatus.IN_PROGRESS);
  });


  it('completes the phase when two of its competitions finish at the same moment, each in its own unit, both read before either commits (#3888)', async () => {
    const fixture = await season();
    const playoffsFinal = await fixture.slot(SlotKind.FINAL);
    const bowlGame = await fixture.slot(SlotKind.FINAL, { in: fixture.bowls });
    const phaseId = await fixture.phaseOf(fixture.playoffs);
    await setSlot(playoffsFinal, SeasonSlotStatus.IN_PROGRESS);
    await setSlot(bowlGame, SeasonSlotStatus.IN_PROGRESS);
    await statuses().refreshCompetition(fixture.playoffs);
    await statuses().refreshCompetition(fixture.bowls.id);
    expect(await phaseStatus(phaseId)).toBe(SeasonCompetitionStatus.IN_PROGRESS);

    await setSlot(playoffsFinal, SeasonSlotStatus.COMPLETED);
    await setSlot(bowlGame, SeasonSlotStatus.COMPLETED);
    const racing = racingStatuses();
    await Promise.all([racing.refreshCompetition(fixture.playoffs), racing.refreshCompetition(fixture.bowls.id)]);

    expect((await competitionRow(fixture.playoffs)).status).toBe(SeasonCompetitionStatus.COMPLETED);
    expect((await competitionRow(fixture.bowls.id)).status).toBe(SeasonCompetitionStatus.COMPLETED);
    expect(await phaseStatus(phaseId)).toBe(SeasonCompetitionStatus.COMPLETED);
  });
  it('completes the competition when two of its slots, in different events, finish at the same moment, each in its own unit, both read before either commits (#3888)', async () => {
    const fixture = await season();
    const semi = await fixture.slot(SlotKind.SEMIFINAL);
    const final = await fixture.slot(SlotKind.FINAL);
    const phaseId = await fixture.phaseOf(fixture.playoffs);
    await setSlot(semi, SeasonSlotStatus.IN_PROGRESS);
    await setSlot(final, SeasonSlotStatus.IN_PROGRESS);
    await statuses().refreshCompetition(fixture.playoffs);
    expect((await competitionRow(fixture.playoffs)).status).toBe(SeasonCompetitionStatus.IN_PROGRESS);
    rootAdminId ??= (await createTestUser({ isRootAdmin: true })).user.id;
    const admin = rootAdminId;

    // Each unit finishes its own slot, as an event's derivation does, and refreshes the competition
    // only once the other has finished its slot too: neither has committed when either reads.
    const bothFinished = twoPartyBarrier();
    const refreshing = integrationSeasonCompetitionStatuses(getAppPrisma());
    const finish = (seasonSlotId: string) => asWriteRoute(async () => {
      await setSlotStatusByHand(getAppPrisma(), [seasonSlotId], SeasonSlotStatus.COMPLETED, admin);
      await bothFinished();
      await refreshing.refreshCompetition(fixture.playoffs);
    });
    await Promise.all([finish(semi), finish(final)]);

    expect((await competitionRow(fixture.playoffs)).status).toBe(SeasonCompetitionStatus.COMPLETED);
    // BOWLS has no slot, so PLAYOFFS completing completes the phase.
    expect(await phaseStatus(phaseId)).toBe(SeasonCompetitionStatus.COMPLETED);
  });
});

describe('the Season competition status reads and writes (#2158)', () => {
  const repository = () => eachCallAsWriteRoute(integrationAdapters(getAppPrisma()).seasonCompetitionStatuses, ['moveCompetitionStatus', 'movePhaseStatus']);

  it('reads no competition for an id that has none', async () => {
    await expect(repository().findCompetition(randomUUID())).resolves.toBeNull();
  });

  it('names a competition\'s FINAL slot, and PrismaSlotPlayReader.findFinals answers what was played in it: nothing for a slot not yet on an event, and a side with no team yet with no participant', async () => {
    const fixture = await season();
    const unplaced = await fixture.slot(SlotKind.FINAL);
    await expect(repository().findCompetition(fixture.playoffs)).resolves.toMatchObject({ finalSlotIds: [unplaced] });
    const finals = () => integrationAdapters().slotPlays.findFinals([unplaced]);
    expect(await finals()).toEqual(new Map());

    // A final whose second team is not known yet: its seat is loaded empty.
    const { event } = await bracketEvent(fixture, [unplaced], { firstSideTwoOpen: true });

    expect(await finals()).toEqual(new Map([[unplaced, { sportEventId: event.id, matches: [{ sides: [{ outcome: MatchSideOutcome.PENDING, participantId: expect.any(String) }, { outcome: MatchSideOutcome.PENDING, participantId: null }] }] }]]));
  });

  it('reads phases under their locks, in id order, with the statuses of their played competitions only: a competition of the phase with no real slot is left out (#3888)', async () => {
    const fixture = await season();
    await fixture.slot(SlotKind.FINAL);
    await fixture.slot(SlotKind.WEEK, { in: fixture.regular });
    const phaseIds = [await fixture.phaseOf(fixture.playoffs), await fixture.phaseOf(fixture.regular.id)].sort();

    const phases = await asWriteRoute(() => repository().lockPhases(phaseIds));

    expect(phases).toEqual(phaseIds.map((seasonPhaseId) => ({
      seasonPhaseId, sportLeagueId: fixture.sportLeagueId, sportLeagueSeasonId: fixture.sportLeagueSeasonId, status: SeasonCompetitionStatus.SCHEDULED, playedCompetitionStatuses: [SeasonCompetitionStatus.SCHEDULED],
    })));
  });

  it('refuses any other row lock in a unit of work once it has taken a Season competition or phase, the last locks of the order (#3888)', async () => {
    const fixture = await season();
    const locks = new RowLocks(getAppPrisma());

    await expect(asWriteRoute(async () => {
      await repository().lockCompetitions([fixture.playoffs]);
      await locks.sportLeagueSeason(fixture.sportLeagueSeasonId);
    })).rejects.toThrow('last in the lock order');
    await expect(asWriteRoute(async () => {
      await locks.sportLeagueSeason(fixture.sportLeagueSeasonId);
      await repository().lockCompetitions([fixture.playoffs]);
      await repository().lockPhases([await fixture.phaseOf(fixture.playoffs)]);
    })).resolves.toBeUndefined();
  });

  it('writes nothing when another writer moved the phase between the read and the write', async () => {
    const fixture = await season();
    const phaseId = await fixture.phaseOf(fixture.playoffs);

    await expect(repository().movePhaseStatus(phaseId, { from: [SeasonCompetitionStatus.IN_PROGRESS], to: SeasonCompetitionStatus.COMPLETED })).resolves.toBe(false);

    expect(await phaseStatus(phaseId)).toBe(SeasonCompetitionStatus.SCHEDULED);
  });

  it('[leaves-others] PrismaSeasonCompetitionStatusRepository.moveCompetitionStatus moves its own competition, leaving the Season\'s other competition', async () => {
    const fixture = await season();

    expect(await repository().moveCompetitionStatus(fixture.playoffs, { status: { from: [SeasonCompetitionStatus.SCHEDULED], to: SeasonCompetitionStatus.IN_PROGRESS }, champion: { from: null, to: null } })).toBe(true);

    const statuses = await getPrisma().sportLeagueSeasonCompetition.findMany({ where: { id: { in: [fixture.playoffs, fixture.regular.id] } }, select: { id: true, status: true } });
    expect(new Map(statuses.map((row) => [row.id, row.status]))).toEqual(new Map([[fixture.playoffs, SeasonCompetitionStatus.IN_PROGRESS], [fixture.regular.id, SeasonCompetitionStatus.SCHEDULED]]));
  });

  it('[leaves-others] [moves] moveSeasonCompetitionStatus moves its own competition by a declared move, leaving the Season\'s other competition, and writes nothing once another writer moved it', async () => {
    const fixture = await season();
    const move = { status: { from: [SeasonCompetitionStatus.SCHEDULED], to: SeasonCompetitionStatus.IN_PROGRESS }, champion: { from: null, to: null } } as const;

    const moved = await getAppPrisma().$transaction((tx) => moveSeasonCompetitionStatus(asOwnerClient(tx), fixture.playoffs, move));
    const again = await getAppPrisma().$transaction((tx) => moveSeasonCompetitionStatus(asOwnerClient(tx), fixture.playoffs, move));

    expect([moved, again]).toEqual([true, false]);
    const statuses = await getPrisma().sportLeagueSeasonCompetition.findMany({ where: { id: { in: [fixture.playoffs, fixture.regular.id] } }, select: { id: true, status: true } });
    expect(new Map(statuses.map((row) => [row.id, row.status]))).toEqual(new Map([[fixture.playoffs, SeasonCompetitionStatus.IN_PROGRESS], [fixture.regular.id, SeasonCompetitionStatus.SCHEDULED]]));
  });

  it('[keeps] moveSeasonCompetitionStatus writes a competition that keeps its status only while it still has that status', async () => {
    const fixture = await season();
    const keep = (status: SeasonCompetitionStatus) => getAppPrisma().$transaction((tx) => moveSeasonCompetitionStatus(asOwnerClient(tx), fixture.playoffs, { status: { keeps: status }, champion: { from: null, to: null } }));

    expect([await keep(SeasonCompetitionStatus.SCHEDULED), await keep(SeasonCompetitionStatus.IN_PROGRESS)]).toEqual([true, false]);
    expect((await getPrisma().sportLeagueSeasonCompetition.findUniqueOrThrow({ where: { id: fixture.playoffs }, select: { status: true } })).status).toBe(SeasonCompetitionStatus.SCHEDULED);
  });

  it('[leaves-others] moveSeasonPhaseStatus moves its own phase, answering its id, leaving the Season\'s other phase', async () => {
    const fixture = await season();
    const mine = await fixture.phaseOf(fixture.playoffs);
    const other = await fixture.phaseOf(fixture.regular.id);

    const moved = await getAppPrisma().$transaction((tx) => moveSeasonPhaseStatus(asOwnerClient(tx), [mine], { from: [SeasonCompetitionStatus.SCHEDULED], to: SeasonCompetitionStatus.IN_PROGRESS }));

    expect(moved).toEqual([mine]);
    expect([await phaseStatus(mine), await phaseStatus(other)]).toEqual([SeasonCompetitionStatus.IN_PROGRESS, SeasonCompetitionStatus.SCHEDULED]);
  });

  it('[leaves-others] PrismaSeasonCompetitionStatusRepository.movePhaseStatus moves its own phase, leaving the Season\'s other phase', async () => {
    const fixture = await season();
    const mine = await fixture.phaseOf(fixture.playoffs);
    const other = await fixture.phaseOf(fixture.regular.id);

    expect(await repository().movePhaseStatus(mine, { from: [SeasonCompetitionStatus.SCHEDULED], to: SeasonCompetitionStatus.IN_PROGRESS })).toBe(true);

    expect([await phaseStatus(mine), await phaseStatus(other)]).toEqual([SeasonCompetitionStatus.IN_PROGRESS, SeasonCompetitionStatus.SCHEDULED]);
  });

  it('[leaves-others] updateSeasonCompetitionsWhere writes the other columns of the competitions its filter matches, leaving their status and the Season\'s other competition', async () => {
    const fixture = await season();
    const firstGameAt = new Date('2027-01-10T18:00:00.000Z');

    await asWriteRoute(() => updateSeasonCompetitionsWhere(asOwnerClient<'sportCatalog'>(getAppPrisma()), { id: fixture.playoffs, firstGameAt: null }, { firstGameAt }));

    const rows = await getPrisma().sportLeagueSeasonCompetition.findMany({ where: { id: { in: [fixture.playoffs, fixture.regular.id] } }, select: { id: true, status: true, firstGameAt: true } });
    expect(new Map(rows.map((row) => [row.id, [row.status, row.firstGameAt]]))).toEqual(new Map([
      [fixture.playoffs, [SeasonCompetitionStatus.SCHEDULED, firstGameAt]],
      [fixture.regular.id, [SeasonCompetitionStatus.SCHEDULED, null]],
    ]));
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
    await statuses().refreshCompetition(fixture.playoffs);
    await statuses().refreshCompetition(fixture.regular.id);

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

    // The feed's result for the final comes in after all; the slot stays as the admin set it.
    await decide(expectDefined(matches[0], 'final').id, 1);
    await statuses().refreshCompetition(fixture.playoffs);
    expect((await competitionRow(fixture.playoffs)).championParticipantId).toBe(expectDefined(matches[0], 'final').sides[0]);
    expect(await findings(final, ProviderSyncFindingKind.CHAMPION_UNDETERMINED)).toEqual([{ status: ProviderSyncFindingStatus.RESOLVED }]);
  });

  it('clears the champion when a new slot reopens the competition', async () => {
    const fixture = await season();
    const final = await fixture.slot(SlotKind.FINAL);
    const { matches } = await bracketEvent(fixture, [final]);
    await decide(expectDefined(matches[0], 'final').id, 1);
    await setSlot(final, SeasonSlotStatus.COMPLETED);
    await statuses().refreshCompetition(fixture.playoffs);

    // The sync adds a round the competition had not scheduled yet.
    await fixture.slot(SlotKind.SEMIFINAL);
    await statuses().refreshCompetition(fixture.playoffs);

    expect(await competitionRow(fixture.playoffs)).toEqual({ status: SeasonCompetitionStatus.IN_PROGRESS, championParticipantId: null });
  });

  it('moves the champion when the feed corrects a completed FINAL no contest covers, found from the event, raising CHAMPION_CHANGED; a refresh with the same winner writes nothing', async () => {
    const fixture = await season();
    const final = await fixture.slot(SlotKind.FINAL);
    const { event, matches } = await bracketEvent(fixture, [final]);
    const finalMatch = expectDefined(matches[0], 'final');
    await decide(finalMatch.id, 1);
    await setSlot(final, SeasonSlotStatus.COMPLETED);
    const read = expectDefined(await new PrismaSportEventRepository(getAppPrisma()).findPlay(event.id), 'event');
    const fromEvent = () => statuses().refreshOfEvents([read], []);
    await fromEvent();
    await expectSecondRunWritesNothing(() => fromEvent());
    expect(await findings(final, ProviderSyncFindingKind.CHAMPION_CHANGED)).toEqual([]);

    await decide(finalMatch.id, 2);
    await fromEvent();

    expect(await competitionRow(fixture.playoffs)).toEqual({ status: SeasonCompetitionStatus.COMPLETED, championParticipantId: finalMatch.sides[1] });
    expect(await findings(final, ProviderSyncFindingKind.CHAMPION_CHANGED)).toEqual([{ status: ProviderSyncFindingStatus.OPEN }]);
    // The champion's change alone moved no status, so its phase stayed as the completion left it.
    expect(await phaseStatus(await fixture.phaseOf(fixture.playoffs))).toBe(SeasonCompetitionStatus.COMPLETED);
  });

  it('finds no competition for an event that plays no FINAL slot, so its results write nothing', async () => {
    const fixture = await season();
    const semi = await fixture.slot(SlotKind.SEMIFINAL);
    const { event } = await bracketEvent(fixture, [semi]);

    const read = expectDefined(await new PrismaSportEventRepository(getAppPrisma()).findPlay(event.id), 'event');

    await expectSecondRunWritesNothing(() => statuses().refreshOfEvents([read], []));
  });

  it('reads the competitions whose real FINAL any of the events plays in one read, each once, leaving an event that plays none, and none for no events', async () => {
    const fixture = await season();
    const semi = await fixture.slot(SlotKind.SEMIFINAL);
    const final = await fixture.slot(SlotKind.FINAL);
    const semiEvent = (await bracketEvent(fixture, [semi])).event;
    const finalEvent = (await bracketEvent(fixture, [final])).event;
    const repository = integrationAdapters(getAppPrisma()).seasonCompetitionStatuses;

    const { result, statements } = await recordStatements(() => repository.findCompetitionIdsOfEventFinals([semiEvent.id, finalEvent.id]));

    expect(result).toEqual([fixture.playoffs]);
    expect(statements).toHaveLength(1);
    await expect(repository.findCompetitionIdsOfEventFinals([semiEvent.id])).resolves.toEqual([]);
    await expect(repository.findCompetitionIdsOfEventFinals([])).resolves.toEqual([]);
  });
});

describe('an event\'s derivation of its competitions (#3111)', () => {
  it('completes a FINAL\'s competition, its champion and its phase in the same statements whether the competition\'s other rounds were played in 2 events or 8', async () => {
    const derive = async (otherEvents: number) => {
      const fixture = await season();
      for (let index = 0; index < otherEvents; index += 1) {
        // A test slot each, as one Season holds one synced slot per definition.
        const semi = await fixture.slot(SlotKind.SEMIFINAL, { isTestData: true });
        await bracketEvent(fixture, [semi]);
        await setSlot(semi, SeasonSlotStatus.COMPLETED);
      }
      const final = await fixture.slot(SlotKind.FINAL);
      const { event, matches } = await bracketEvent(fixture, [final]);
      const finalMatch = expectDefined(matches[0], 'final');
      await decide(finalMatch.id, 1);
      await getAppPrisma().$transaction((tx) => moveMatchStatus(tx, [finalMatch.id], { from: [MatchStatus.SCHEDULED], to: MatchStatus.COMPLETED }));
      const { result, statements } = await recordStatements(() => integrationEventDerivations().afterWrite([event.id], []));
      expect(await competitionRow(fixture.playoffs)).toEqual({ status: SeasonCompetitionStatus.COMPLETED, championParticipantId: finalMatch.sides[0] });
      return { result, counts: statementCounts(statements) };
    };

    const small = await derive(2);
    const large = await derive(8);

    expect(small.result).toMatchObject({ slotStatuses: 1 });
    expect(large.result).toEqual(small.result);
    expect(large.counts).toEqual(small.counts);
  });

  it('refreshes each of two competitions once, and the phase they share once, for two derivations of one unit of work, only as the unit closes, and the same unit run again writes nothing (#4068)', async () => {
    const fixture = await season();
    const playoffsFinal = await fixture.slot(SlotKind.FINAL);
    const bowlGame = await fixture.slot(SlotKind.FINAL, { in: fixture.bowls });
    const played = [await bracketEvent(fixture, [playoffsFinal]), await bracketEvent(fixture, [bowlGame])];
    for (const { matches } of played) {
      const match = expectDefined(matches[0], 'final');
      await decide(match.id, 1);
      await getAppPrisma().$transaction((tx) => moveMatchStatus(tx, [match.id], { from: [MatchStatus.SCHEDULED], to: MatchStatus.COMPLETED }));
    }
    const competitionIds = [fixture.playoffs, fixture.bowls.id];
    const statusesRead = () => getAppPrisma().sportLeagueSeasonCompetition.findMany({ where: { id: { in: competitionIds } }, select: { status: true } });
    const deriveBoth = () => asJobUnit(async () => {
      const derivations = integrationEventDerivations();
      for (const { event } of played) await derivations.afterWrite([event.id], []);
      return statusesRead();
    });

    const { result: beforeClose, statements } = await recordStatements(deriveBoth);

    // Inside the unit both still read as they stood before it.
    expect(beforeClose).toEqual([{ status: SeasonCompetitionStatus.SCHEDULED }, { status: SeasonCompetitionStatus.SCHEDULED }]);
    const [playoffsMatch, bowlMatch] = played.map(({ matches }) => expectDefined(matches[0], 'final'));
    expect(await competitionRow(fixture.playoffs)).toEqual({ status: SeasonCompetitionStatus.COMPLETED, championParticipantId: expectDefined(playoffsMatch).sides[0] });
    expect(await competitionRow(fixture.bowls.id)).toEqual({ status: SeasonCompetitionStatus.COMPLETED, championParticipantId: expectDefined(bowlMatch).sides[0] });
    expect(await phaseStatus(await fixture.phaseOf(fixture.playoffs))).toBe(SeasonCompetitionStatus.COMPLETED);
    const updatesOf = (table: string) => statements.filter(({ sql }) => sql.startsWith('UPDATE') && sql.includes(`"${table}" SET`)).length;
    expect([updatesOf('sport_league_season_competitions'), updatesOf('sport_league_season_phases')]).toEqual([2, 1]);
    await expectSecondRunWritesNothing(deriveBoth);
  });
});

describe('a Season competition\'s and phase\'s refresh run twice (#2810)', () => {
  describe('a competition refresh', () => {
    it('[run-twice] a second refresh of the playoffs after they completed with a champion moves nothing, names no champion again and leaves its phase as it was', async () => {
      const fixture = await season();
      const semi = await fixture.slot(SlotKind.SEMIFINAL);
      const final = await fixture.slot(SlotKind.FINAL);
      const { matches } = await bracketEvent(fixture, [final]);
      await decide(expectDefined(matches[0], 'final').id, 1);
      await setSlot(semi, SeasonSlotStatus.COMPLETED);
      await setSlot(final, SeasonSlotStatus.COMPLETED);
      await statuses().refreshCompetition(fixture.playoffs);
      expect((await competitionRow(fixture.playoffs)).status).toBe(SeasonCompetitionStatus.COMPLETED);

      await expectSecondRunWritesNothing(() => statuses().refreshCompetition(fixture.playoffs));
    });
  });
});
