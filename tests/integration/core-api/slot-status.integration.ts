import { calledVia, viaJobHandler } from '../../support/in-memory-background-jobs';
import { expect } from '@jest/globals';
import type { MatchStatusWrite } from '@poolmaster/shared/db';
import { randomUUID } from 'node:crypto';
import { BackgroundJobType, ContestStatus, ContestType, HomeAway, MatchStatus, matchStatusMoveTo, ProviderSyncFindingKind, ProviderSyncFindingSeverity, ProviderSyncFindingStatus, SeasonSlotStatus, SlotWindowStatus, Sport, SportEventStatus, StartPrecision } from '@poolmaster/shared/domain';
import { asOwnerClient } from '../../support/prisma-double';
import { moveGamesWhere, moveGameStatus, moveMatchesWhere, moveMatchStatus, updateGamesWhere, updateMatchesWhere, updateSideResultsWhere } from '../../../packages/core-api/src/adapters/match-status';
import { moveSeasonSlotStatus, moveSlotWindowStatus, updateSeasonSlotsWhere, writeSlotWindow } from '../../../packages/core-api/src/adapters/season-slot-status';
import { DomainEventType } from '../../../packages/core-api/src/modules/domain-events';
import { SlotStatusService } from '../../../packages/core-api/src/modules/events/slot-status-service';
import { EventWrite } from '../../../packages/core-api/src/modules/events/event-derivations';
import { linkTestSlot, uniqueTestSlotLabel } from '../../support/test-slots';
import { refreshEventLockRows } from '../../support/lock-rows';
import { testDomainEvents } from '../../support/domain-events';
import { expectDefined } from '../../support/expect-defined';
import { fixtureSeasonId } from '../../support/event-edition';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { createRoundRows, createSportEventRow } from '../../support/sport-event-rows';
import { sportPlay } from '../../support/sport-play';
import { sportRowKeys } from '../../support/sport-rows';
import { cleanupTestData, createTestUser, getApp, getAppPrisma, getPrisma, eachCallAsWriteRoute, holdingBackgroundJobs, integrationEventLifecycle, integrationSyncFindings, setupIntegrationTests, teardownIntegrationTests, integrationSeasonCompetitionStatuses, integrationEventDerivations, asWriteRoute, viaJobUnit, integrationAdapters, integrationOwners } from '../helpers';
import { PrismaUnitOfWork } from '../../../packages/core-api/src/adapters/prisma-unit-of-work';
import { SportEventResponseSchema, type ReleaseEventResponse, type SetSlotStatusResponse, type SlotStatusMovesResponse } from '@poolmaster/shared/dto';
import { zErrorEnvelope } from '@poolmaster/contract/sdk/schemas';
import { contestOnEvents } from '../../support/contest-rows';
import { expectSameStatementCount } from '../query-scaling';
import { recordStatements, statementCounts, statementParams, statementsOn, StatementVerb, type RecordedStatement } from '../statement-log';
import { expectSecondRunWritesNothing } from '../run-twice';
import { cancelMatches, createMatchRow, decideMatches, readMatchRow, rowSideTeam } from '../../support/match-rows';
import { feedWrite } from '../../support/feed-bracket-load';
import { JOB_UNIT_OF_WORK } from '../../support/system-config';

// Status bubbling (#2013) against real Postgres: Matches move their Season slot, and slots move
// their event through the event lifecycle, each a guarded write carrying the next refresh. No mocks.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

// The week kicks off a month from the run at 18:00 UTC, so its start is still ahead whatever the
// date, and every other moment here is told from it.
const KICKOFF = (() => {
  const day = new Date(Date.now() + 30 * 24 * 60 * 60_000);
  return new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), 18));
})();
/** `minutes` after the kickoff (before it, when negative). */
const afterKickoff = (minutes: number) => new Date(KICKOFF.getTime() + minutes * 60_000);

/** A football week of `games` single games in one slot, scheduled unless `status` says otherwise, its lifecycle automatic. */
async function week(games: number, status: 'SCHEDULED' | 'DRAFT' = 'SCHEDULED', options: { testSlot?: boolean } = {}) {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({
    where: { sport: Sport.FOOTBALL },
    create: { sport: Sport.FOOTBALL, ...sportRowKeys(Sport.FOOTBALL) },
    update: {},
  });
  const sportLeague = await prisma.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Status league ${randomUUID()}` },
  });
  const event = await asWriteRoute(async () => createSportEventRow(integrationOwners().events.sportEvents, {
    sportLeagueId: sportLeague.id,
    sportLeagueSeasonId: await fixtureSeasonId(prisma, sportLeague.id, KICKOFF.getUTCFullYear()),
    name: 'Week 18',
    startDate: KICKOFF,
    status,
    autoLifecycleEnabled: true,
  }));
  if (options.testSlot === true) await linkTestSlot(prisma, event);
  await asWriteRoute(() => createRoundRows(prisma, integrationOwners().events.sportEventRounds, event, [{ roundNumber: 1, scheduledDate: KICKOFF }]));
  const teams = await Promise.all(Array.from({ length: games * 2 }, (_, index) => prisma.sportLeagueParticipant.create({ data: { sportLeagueId: sportLeague.id, name: `Team ${index}`, participantType: 'TEAM' } })));
  const field = integrationOwners().events.sportEventParticipants;
  await asWriteRoute(() => field.createMany(event.id, teams.map((team) => ({ participantId: team.id }))));
  const rows = await field.findBySportEvent(event.id);
  const row = (index: number) => expectDefined(rows.find((each) => each.participantId === teams[index]?.id), 'field row').id;
  const matches = integrationOwners().events.sportEventRoundMatches;
  const matchIds = Array.from({ length: games }, () => randomUUID());
  await asWriteRoute(() => matches.replaceBracket(event.id, feedWrite(matchIds.map((id, index) => ({
    id, roundNumber: 1, matchNumber: index + 1,
    sides: [
      { sideNumber: 1, sportEventParticipantId: row(index * 2 + 1), homeAway: HomeAway.AWAY },
      { sideNumber: 2, sportEventParticipantId: row(index * 2), homeAway: HomeAway.HOME },
    ],
    isNeutralSite: false, scheduledDate: KICKOFF, scheduledDatePrecision: StartPrecision.DATE_TIME, advancesToMatchId: null, advancesToSideNumber: null, loserAdvancesToMatchId: null, loserAdvancesToSideNumber: null, seedGroupId: null, gameOneLock: null,
  })))));
  // The Games lock from their kickoffs, as the job the bracket's write queues locks them (#3078).
  await refreshEventLockRows(prisma, [event.id]);
  const slot = await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { sportLeagueSeasonCompetitionSlotId: true } });
  return { event, matchIds, seasonSlotId: slot.sportLeagueSeasonCompetitionSlotId };
}

/** The slot statuses, as the writer's derivation runs them in a sync job (#3414). */
function service() {
  return calledVia(new SlotStatusService({
    now: () => new Date(),
    slots: integrationAdapters().slotStatuses,
    slotPlays: integrationAdapters().slotPlays,
    sportEvents: integrationOwners().events.sportEvents,
    eventLifecycle: integrationEventLifecycle(),
    domainEvents: testDomainEvents(),
    findings: integrationSyncFindings(),
    competitions: integrationSeasonCompetitionStatuses(),
    unitOfWork: new PrismaUnitOfWork(getAppPrisma(), JOB_UNIT_OF_WORK),
  }), viaJobUnit);
}

/** The slots' own rows, each move in a unit of work as a job's or a route's is. */
const slotRows = () => eachCallAsWriteRoute(integrationAdapters().slotStatuses, ['moveStatus', 'cancelUnplayed']);

/** Moves Matches as the feed's live statuses do; the tests derive the event's statuses by hand. */
async function setMatches(statuses: readonly MatchStatusWrite[]) {
  await integrationOwners().events.sportEventRoundMatches.applyStatuses(statuses, []);
}

const seasonSlotStatus = async (id: string) => (await getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id }, select: { status: true } })).status;
const eventStatus = async (id: string) => (await getPrisma().sportEvent.findUniqueOrThrow({ where: { id }, select: { status: true } })).status;
const queuedTypes = async (sportEventId: string) => (await getPrisma().backgroundJob.findMany({ where: { sportEventId, status: 'QUEUED' }, select: { type: true } })).map((job) => job.type).sort();

describe('status bubbling from Matches to the Season slot to the event (#2013)', () => {
  it('a Match going live queues nothing; the event\'s one derivation starts the slot and the event in one unit of work, and a second moves nothing (#3111)', async () => {
    const { event, matchIds, seasonSlotId } = await week(2);

    await setMatches([{ id: expectDefined(matchIds[0], 'match'), status: MatchStatus.IN_PROGRESS }]);
    await setMatches([{ id: expectDefined(matchIds[0], 'match'), status: MatchStatus.IN_PROGRESS }]);
    // A status move queues no lock refresh either: the derivation works the locks out (#3117).
    expect(await queuedTypes(event.id)).toEqual([]);

    await expect(viaJobHandler(() => integrationEventDerivations().afterWrite([event.id], []))).resolves.toMatchObject({ slotStatuses: 1, eventStatus: 1 });
    expect(await seasonSlotStatus(seasonSlotId)).toBe(SeasonSlotStatus.IN_PROGRESS);
    expect(await eventStatus(event.id)).toBe(SportEventStatus.IN_PROGRESS);

    await expect(viaJobHandler(() => integrationEventDerivations().afterWrite([event.id], []))).resolves.toMatchObject({ slotStatuses: 0, eventStatus: 0 });
  });

  it('completes the slot once every game is decided, then completes the event, and a refresh with nothing moved writes nothing', async () => {
    const { event, matchIds, seasonSlotId } = await week(2);
    await decideMatches(getAppPrisma(), [expectDefined(matchIds[0], 'match')]);
    await cancelMatches(getAppPrisma(), [expectDefined(matchIds[1], 'match')]);

    const refreshed = await service().refreshSlots([event.id]);
    expect(await seasonSlotStatus(seasonSlotId)).toBe(SeasonSlotStatus.COMPLETED);
    await viaJobUnit(() => refreshed.followEvents());
    expect(await eventStatus(event.id)).toBe(SportEventStatus.COMPLETED);

    const again = await service().refreshSlots([event.id]);
    expect(again).toMatchObject({ changedCount: 0, movedCompetitionIds: [] });
    await expect(again.followEvents()).resolves.toEqual({ changedCount: 0 });
  });

  it('a slot the sync keeps, completing, writes one rating of its league\'s players with the move; a test slot completing writes none', async () => {
    const ratingJobs = (sportLeagueId: string) => getPrisma().backgroundJob.count({ where: { type: BackgroundJobType.RATE_LEAGUE_PLAYERS, sportLeagueId } });
    for (const isTestData of [false, true]) {
      const { event, matchIds, seasonSlotId } = await week(1);
      await getPrisma().sportLeagueSeasonCompetitionSlot.update({ where: { id: seasonSlotId }, data: { isTestData, label: isTestData ? uniqueTestSlotLabel() : null } });
      await decideMatches(getAppPrisma(), matchIds);

      await service().refreshSlots([event.id]);

      expect(await seasonSlotStatus(seasonSlotId)).toBe(SeasonSlotStatus.COMPLETED);
      expect(await ratingJobs(event.sportLeagueId)).toBe(isTestData ? 0 : 1);
    }
  });

  it('keeps a completed slot COMPLETED when the feed adds an unplayed game to it late, and raises one open late-change finding for the event however often it is refreshed', async () => {
    const { event, matchIds, seasonSlotId } = await week(2);
    await decideMatches(getAppPrisma(), matchIds);
    await service().refreshSlots([event.id]);
    expect(await seasonSlotStatus(seasonSlotId)).toBe(SeasonSlotStatus.COMPLETED);
    const lateChangeFindings = () => getPrisma().providerSyncFinding.findMany({
      where: { kind: ProviderSyncFindingKind.SLOT_CHANGED_AFTER_COMPLETED, sportEventId: event.id },
      select: { status: true, severity: true, sportLeagueId: true },
    });
    expect(await lateChangeFindings()).toEqual([]);

    // The feed adds a game to the week after it completed: the slot's Matches no longer complete it.
    const played = await readMatchRow(getPrisma(), expectDefined(matchIds[0], 'match'));
    await createMatchRow(getPrisma(), {
      sportEventId: event.id, sportEventRoundId: played.sportEventRoundId, sportEventSlotId: (await getPrisma().sportEventRound.findUniqueOrThrow({ where: { id: played.sportEventRoundId }, select: { sportEventSlotId: true } })).sportEventSlotId, matchNumber: matchIds.length + 1, isNeutralSite: false,
      teams: [rowSideTeam(played, 1), rowSideTeam(played, 2)],
    });
    await expect(service().refreshSlots([event.id])).resolves.toMatchObject({ changedCount: 0, movedCompetitionIds: [] });
    await service().refreshSlots([event.id]);

    expect(await seasonSlotStatus(seasonSlotId)).toBe(SeasonSlotStatus.COMPLETED);
    expect(await lateChangeFindings()).toEqual([{ status: ProviderSyncFindingStatus.OPEN, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId: event.sportLeagueId }]);
  });

  it('a slot write that loses its guard to another writer writes no follow-up job', async () => {
    const { event, seasonSlotId } = await week(1);

    const moved = await slotRows().moveStatus(
      seasonSlotId,
      { from: [SeasonSlotStatus.IN_PROGRESS], to: SeasonSlotStatus.COMPLETED, movedAt: new Date() },
      [(await viaJobHandler(() => testDomainEvents().collect({ type: DomainEventType.SEASON_SLOT_STATUS_CHANGED, sportEventId: event.id, seasonSlotId, seasonCompetitionId: randomUUID(), sportLeagueId: event.sportLeagueId, isTestSlot: false, from: SeasonSlotStatus.IN_PROGRESS, to: SeasonSlotStatus.COMPLETED, changedAt: new Date() }))).jobs].flat(),
    );

    expect(moved).toBe(false);
    expect(await seasonSlotStatus(seasonSlotId)).toBe(SeasonSlotStatus.SCHEDULED);
    expect(await queuedTypes(event.id)).toEqual([]);
  });

  it('[leaves-others] PrismaSlotStatusRepository.moveStatus with startsNow moves a test slot\'s posted start to that moment, and PrismaSlotPlayWriter.startPlayNow its first Match and its Games as a timed kickoff, leaving its later Match and Games and another event\'s', async () => {
    const test = await week(2, 'SCHEDULED', { testSlot: true });
    const other = await week(1, 'SCHEDULED', { testSlot: true });
    const LATER = new Date(KICKOFF.getTime() + 24 * 60 * 60_000);
    const [firstMatchId, laterMatchId] = [expectDefined(test.matchIds[0], 'first match'), expectDefined(test.matchIds[1], 'later match')];
    await getPrisma().sportEventRoundMatch.update({ where: { id: laterMatchId }, data: { scheduledDate: LATER } });
    await getPrisma().sportEventRoundMatchGame.updateMany({ where: { sportEventRoundMatchId: laterMatchId }, data: { scheduledDate: LATER } });
    const kickoffs = async (matchId: string) => ({
      match: await getPrisma().sportEventRoundMatch.findUniqueOrThrow({ where: { id: matchId }, select: { scheduledDate: true, scheduledDatePrecision: true } }),
      games: await getPrisma().sportEventRoundMatchGame.findMany({ where: { sportEventRoundMatchId: matchId }, select: { scheduledDate: true } }),
    });
    const laterBefore = await kickoffs(laterMatchId);
    const otherMatchId = expectDefined(other.matchIds[0], 'other match');
    const otherBefore = await kickoffs(otherMatchId);
    const now = new Date();

    expect(await slotRows().moveStatus(test.seasonSlotId, { from: [SeasonSlotStatus.SCHEDULED], to: SeasonSlotStatus.IN_PROGRESS, movedAt: now, startsNow: now }, [])).toBe(true);
    await asWriteRoute(() => integrationAdapters().slotPlayWriter.startPlayNow({ sportEventId: test.event.id, seasonSlotId: test.seasonSlotId }, now));

    expect((await getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: test.seasonSlotId }, select: { startsAt: true } })).startsAt).toEqual(now);
    const first = await kickoffs(firstMatchId);
    expect(first.match).toEqual({ scheduledDate: now, scheduledDatePrecision: StartPrecision.DATE_TIME });
    expect(first.games.length).toBeGreaterThan(0);
    for (const game of first.games) expect(game.scheduledDate).toEqual(now);
    expect(await kickoffs(laterMatchId)).toEqual(laterBefore);
    expect(await kickoffs(otherMatchId)).toEqual(otherBefore);
  });

  it('PrismaSlotStatusRepository.moveStatus with startsNow moves no start of a real slot, nor a test slot\'s posted start already behind that moment, nor does PrismaSlotPlayWriter.startPlayNow a kickoff behind it, or a real slot\'s kickoff still ahead', async () => {
    const real = await week(1);
    const test = await week(1, 'SCHEDULED', { testSlot: true });
    const slots = slotRows();
    const now = new Date(KICKOFF.getTime() + 60 * 60_000);
    const starts = async (seasonSlotId: string, matchId: string) => ({
      slot: (await getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: seasonSlotId }, select: { startsAt: true } })).startsAt,
      match: (await getPrisma().sportEventRoundMatch.findUniqueOrThrow({ where: { id: matchId }, select: { scheduledDate: true } })).scheduledDate,
    });
    const realBefore = await starts(real.seasonSlotId, expectDefined(real.matchIds[0], 'match'));
    const testBefore = await starts(test.seasonSlotId, expectDefined(test.matchIds[0], 'match'));

    expect(await slots.moveStatus(real.seasonSlotId, { from: [SeasonSlotStatus.SCHEDULED], to: SeasonSlotStatus.IN_PROGRESS, movedAt: new Date(), startsNow: new Date() }, [])).toBe(true);
    expect(await slots.moveStatus(test.seasonSlotId, { from: [SeasonSlotStatus.SCHEDULED], to: SeasonSlotStatus.COMPLETED, movedAt: now, startsNow: now }, [])).toBe(true);
    await asWriteRoute(() => integrationAdapters().slotPlayWriter.startPlayNow({ sportEventId: test.event.id, seasonSlotId: test.seasonSlotId }, now));
    await asWriteRoute(() => integrationAdapters().slotPlayWriter.startPlayNow({ sportEventId: real.event.id, seasonSlotId: real.seasonSlotId }, new Date(KICKOFF.getTime() - 60 * 60_000)));

    expect(await starts(real.seasonSlotId, expectDefined(real.matchIds[0], 'match'))).toEqual(realBefore);
    expect(testBefore.match).toEqual(KICKOFF);
    expect(await starts(test.seasonSlotId, expectDefined(test.matchIds[0], 'match'))).toEqual(testBefore);
  });

  it('[leaves-others] PrismaSlotStatusRepository.moveStatus moves its own slot from the status it was read in, leaving another event\'s slot', async () => {
    const mine = await week(1);
    const other = await week(1);
    const slots = slotRows();

    expect(await slots.moveStatus(mine.seasonSlotId, { from: [SeasonSlotStatus.SCHEDULED], to: SeasonSlotStatus.IN_PROGRESS, movedAt: new Date() }, [])).toBe(true);

    expect([await seasonSlotStatus(mine.seasonSlotId), await seasonSlotStatus(other.seasonSlotId)]).toEqual([SeasonSlotStatus.IN_PROGRESS, SeasonSlotStatus.SCHEDULED]);
  });

  it('PrismaSlotStatusRepository.moveStatus with startsNow moves a slot no event plays and writes no start', async () => {
    const { seasonSlotId: played } = await week(1);
    const prisma = getPrisma();
    const row = await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({
      where: { id: played },
      select: { sportLeagueId: true, sportLeagueSeasonId: true, sportLeagueSeasonCompetitionId: true, sportLeagueCompetitionSlotId: true, seriesFormat: true, seriesGames: true, pairing: true, startsAt: true, startsAtPrecision: true },
    });
    const definition = await prisma.sportLeagueCompetitionSlot.findUniqueOrThrow({
      where: { id: row.sportLeagueCompetitionSlotId },
      select: { sportLeagueId: true, sportLeagueCompetitionId: true, slotKind: true, awardsTrophy: true, squaresEligible: true, isNeutralSite: true, seriesFormat: true, seriesGames: true, pairing: true, matchFormat: true, canEndTied: true },
    });
    const { id: nextWeek } = await prisma.sportLeagueCompetitionSlot.create({ data: { ...definition, key: `UNPLAYED_${randomUUID().replaceAll('-', '_').toUpperCase()}` }, select: { id: true } });
    const { id: unplayed, startsAt } = await prisma.sportLeagueSeasonCompetitionSlot.create({ data: { ...row, sportLeagueCompetitionSlotId: nextWeek, isTestData: true, label: uniqueTestSlotLabel() }, select: { id: true, startsAt: true } });

    const moved = await slotRows().moveStatus(unplayed, { from: [SeasonSlotStatus.SCHEDULED], to: SeasonSlotStatus.IN_PROGRESS, movedAt: afterKickoff(-(9 * 24 + 18) * 60), startsNow: afterKickoff(-(9 * 24 + 18) * 60) }, []);

    expect(moved).toBe(true);
    expect(await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: unplayed }, select: { status: true, startsAt: true } })).toEqual({ status: SeasonSlotStatus.IN_PROGRESS, startsAt });
  });

  it('[leaves-others] PrismaSlotStatusRepository.cancelUnplayed cancels a real scheduled slot no event plays once, leaving the competition\'s played slot, and refuses a slot an event plays or one already cancelled', async () => {
    const { seasonSlotId: played } = await week(1);
    const prisma = getPrisma();
    const row = await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({
      where: { id: played },
      select: { sportLeagueId: true, sportLeagueSeasonId: true, sportLeagueSeasonCompetitionId: true, sportLeagueCompetitionSlotId: true, seriesFormat: true, seriesGames: true, pairing: true },
    });
    // A second week of the same competition, with a Season slot no event plays.
    const definition = await prisma.sportLeagueCompetitionSlot.findUniqueOrThrow({
      where: { id: row.sportLeagueCompetitionSlotId },
      select: { sportLeagueId: true, sportLeagueCompetitionId: true, slotKind: true, awardsTrophy: true, squaresEligible: true, isNeutralSite: true, seriesFormat: true, seriesGames: true, pairing: true, matchFormat: true, canEndTied: true },
    });
    const { id: nextWeek } = await prisma.sportLeagueCompetitionSlot.create({ data: { ...definition, key: `UNPLAYED_${randomUUID().replaceAll('-', '_').toUpperCase()}` }, select: { id: true } });
    const { id: unplayed } = await prisma.sportLeagueSeasonCompetitionSlot.create({ data: { ...row, sportLeagueCompetitionSlotId: nextWeek, isTestData: false }, select: { id: true } });
    const slots = slotRows();

    const candidate = await slots.findUnplayedCandidate(unplayed);
    const cancelled = await slots.cancelUnplayed(unplayed, new Date());
    const cancelledAgain = await slots.cancelUnplayed(unplayed, new Date());

    expect(candidate).toEqual({ seasonSlotId: unplayed, sportLeagueId: row.sportLeagueId, seasonCompetitionId: row.sportLeagueSeasonCompetitionId });
    expect([cancelled, cancelledAgain]).toEqual([true, false]);
    expect(await seasonSlotStatus(unplayed)).toBe(SeasonSlotStatus.CANCELLED);
    expect(await seasonSlotStatus(played)).toBe(SeasonSlotStatus.SCHEDULED);
    expect(await slots.findUnplayedCandidate(played)).toBeNull();
    expect(await slots.cancelUnplayed(played, new Date())).toBe(false);
    expect(await seasonSlotStatus(played)).toBe(SeasonSlotStatus.SCHEDULED);
  });

  it('reads an event\'s slots and Matches in the same statements for 2 games as for 20', async () => {
    const small = await week(2);
    const large = await week(20);

    const counted = async (sportEventId: string) => statementCounts((await recordStatements(() => service().refreshSlots([sportEventId]))).statements);

    // Pinned: the event, its slots with their Season slot, and its Matches with their round; nothing written.
    expect(await counted(large.event.id)).toEqual(await counted(small.event.id));
    expect((await counted(small.event.id)).filter(([sql]) => !sql.startsWith('SELECT'))).toEqual([]);
  });

  it('PrismaSlotPlayReader.findOfEvents answers each event\'s slots with their Matches\' statuses in the same statements for several events as for one, each naming its own event, and none for no events', async () => {
    const [one, two] = [await week(2), await week(1)];
    await setMatches([{ id: expectDefined(one.matchIds[0], 'match'), status: MatchStatus.IN_PROGRESS }]);
    const { slotPlays } = integrationAdapters();

    const single = await recordStatements(() => slotPlays.findOfEvents([one.event.id]));
    const both = await recordStatements(() => slotPlays.findOfEvents([one.event.id, two.event.id]));

    const played = { sportEventId: one.event.id, seasonSlotId: one.seasonSlotId, feedFinal: false, matchStatuses: expect.arrayContaining([MatchStatus.IN_PROGRESS, MatchStatus.SCHEDULED]) };
    expect(single.result).toEqual([played]);
    expect(both.result).toHaveLength(2);
    expect(both.result).toEqual(expect.arrayContaining([played, { sportEventId: two.event.id, seasonSlotId: two.seasonSlotId, feedFinal: false, matchStatuses: [MatchStatus.SCHEDULED] }]));
    expect(statementCounts(both.statements)).toEqual(statementCounts(single.statements));
    await expect(slotPlays.findOfEvents([])).resolves.toEqual([]);
  });

  it('[leaves-others] PrismaSlotStatusRepository.raiseResultsRevision (raiseSeasonSlotResultsRevision) raises each named slot\'s results revision by one and stamps when, in one statement however many slots, leaving a slot not named, and sends nothing for no slots', async () => {
    const [one, two, unnamed] = [await week(1), await week(1), await week(1)];
    const slots = eachCallAsWriteRoute(integrationAdapters().slotStatuses, ['raiseResultsRevision']);
    const at = new Date('2026-11-01T12:00:00.000Z');
    const later = new Date('2026-11-02T12:00:00.000Z');

    const single = await recordStatements(() => slots.raiseResultsRevision([one.seasonSlotId], at));
    const both = await recordStatements(() => slots.raiseResultsRevision([one.seasonSlotId, two.seasonSlotId], later));
    const none = await recordStatements(() => slots.raiseResultsRevision([], later));

    const rows = await getPrisma().sportLeagueSeasonCompetitionSlot.findMany({ where: { id: { in: [one.seasonSlotId, two.seasonSlotId, unnamed.seasonSlotId] } }, select: { id: true, resultsRevision: true, resultsRevisedAt: true } });
    expect(new Map(rows.map((row) => [row.id, [row.resultsRevision, row.resultsRevisedAt]]))).toEqual(new Map([[one.seasonSlotId, [2, later]], [two.seasonSlotId, [1, later]], [unnamed.seasonSlotId, [0, null]]]));
    expect(statementCounts(both.statements)).toEqual(statementCounts(single.statements));
    expect(none.statements.filter((statement) => statement.sql.startsWith('UPDATE'))).toHaveLength(0);
    await expect(slots.findSettleState(one.seasonSlotId)).resolves.toEqual({ status: SeasonSlotStatus.SCHEDULED, resultsRevision: 2 });
  });

  it('PrismaSlotStatusRepository.findStates answers the slots named as they stand, leaving out one not named or unknown, and findSettleState one slot\'s status and results revision or null', async () => {
    const [mine, unnamed] = [await week(1), await week(1)];
    const slots = slotRows();

    const found = await slots.findStates([mine.seasonSlotId, randomUUID()]);

    expect(found).toEqual([expect.objectContaining({ seasonSlotId: mine.seasonSlotId, sportLeagueId: mine.event.sportLeagueId, status: SeasonSlotStatus.SCHEDULED, isTestData: false })]);
    expect(found[0]).not.toHaveProperty('sportEventId');
    await expect(slots.findStates([])).resolves.toEqual([]);
    await expect(slots.findSettleState(unnamed.seasonSlotId)).resolves.toEqual({ status: SeasonSlotStatus.SCHEDULED, resultsRevision: 0 });
    await expect(slots.findSettleState(randomUUID())).resolves.toBeNull();
  });

  it('PrismaSlotStatusRepository.findSlots answers the slots named with their status, leaving out an event\'s slot not named and a slot named under an event that does not play it, and none for no slots', async () => {
    const [one, two, unnamed] = [await week(2), await week(1), await week(1)];
    const slots = slotRows();

    const found = await slots.findSlots([
      { sportEventId: one.event.id, seasonSlotId: one.seasonSlotId },
      { sportEventId: two.event.id, seasonSlotId: two.seasonSlotId },
      { sportEventId: one.event.id, seasonSlotId: unnamed.seasonSlotId },
    ]);

    expect(found).toHaveLength(2);
    expect(found).toEqual(expect.arrayContaining([
      expect.objectContaining({ sportEventId: one.event.id, seasonSlotId: one.seasonSlotId, status: SeasonSlotStatus.SCHEDULED }),
      expect.objectContaining({ sportEventId: two.event.id, seasonSlotId: two.seasonSlotId, status: SeasonSlotStatus.SCHEDULED }),
    ]));
    await expect(slots.findSlots([])).resolves.toEqual([]);
  });

  it('PrismaSlotPlayReader.findEventOnSlot and findEventIdOnSlot name the event that plays the slot, its Season and whether it is a draft, and null for a slot no event plays', async () => {
    const [released, draft] = [await week(1), await week(1, 'DRAFT')];
    const { slotPlays } = integrationAdapters();

    await expect(slotPlays.findEventOnSlot(released.seasonSlotId)).resolves.toEqual({ id: released.event.id, sportLeagueSeasonId: released.event.sportLeagueSeasonId, isDraft: false });
    await expect(slotPlays.findEventOnSlot(draft.seasonSlotId)).resolves.toEqual({ id: draft.event.id, sportLeagueSeasonId: draft.event.sportLeagueSeasonId, isDraft: true });
    await expect(slotPlays.findEventIdOnSlot(draft.seasonSlotId)).resolves.toBe(draft.event.id);
    await expect(slotPlays.findEventOnSlot(randomUUID())).resolves.toBeNull();
    await expect(slotPlays.findEventIdOnSlot(randomUUID())).resolves.toBeNull();
  });

  it('PrismaSlotPlayReader.findEventIdsOnSlots names the event on each slot asked for, leaving out a free slot and one not asked for', async () => {
    const [first, second, other] = [await week(1), await week(1), await week(1)];
    const { slotPlays } = integrationAdapters();

    const found = await slotPlays.findEventIdsOnSlots([first.seasonSlotId, second.seasonSlotId, randomUUID()]);

    expect(found).toEqual(new Map([[first.seasonSlotId, first.event.id], [second.seasonSlotId, second.event.id]]));
    expect(found.has(other.seasonSlotId)).toBe(false);
    await expect(slotPlays.findEventIdsOnSlots([])).resolves.toEqual(new Map());
  });

  it('PrismaSlotPlayReader.findSlotsDatedByGames gives the event on each slot asked for, dated where one of its Games has a kickoff and not where none has, leaving out a free slot', async () => {
    const [played, undated] = [await week(1), await week(1)];
    await getPrisma().sportEventRoundMatchGame.updateMany({ where: { sportEventId: undated.event.id }, data: { scheduledDate: null, scheduledDatePrecision: null } });
    await getPrisma().sportEventRoundMatch.updateMany({ where: { sportEventId: undated.event.id }, data: { scheduledDate: null, scheduledDatePrecision: null } });
    const { slotPlays } = integrationAdapters();

    await expect(slotPlays.findSlotsDatedByGames([played.seasonSlotId, undated.seasonSlotId, randomUUID()])).resolves.toEqual(new Map([
      [played.seasonSlotId, { sportEventId: played.event.id, datedByGames: true }],
      [undated.seasonSlotId, { sportEventId: undated.event.id, datedByGames: false }],
    ]));
    await expect(slotPlays.findSlotsDatedByGames([])).resolves.toEqual(new Map());
  });

  it('PrismaSlotPlayReader.findSlotsDatedByGames fetches one Game of each slot from the database, however many the slot has', async () => {
    const [few, many] = [await week(2), await week(12)];
    const { slotPlays } = integrationAdapters(getAppPrisma());

    // Asked together: with one slot alone Prisma limits the statement under any strategy.
    const { statements } = await recordStatements(() => slotPlays.findSlotsDatedByGames([few.seasonSlotId, many.seasonSlotId]));

    const gameReads = statements.filter(({ sql }) => sql.includes('"sport_event_round_match_games"'));
    expect(gameReads).toHaveLength(1);
    expect(gameReads[0].sql).toMatch(/LEFT JOIN LATERAL[\s\S]*LIMIT/);
  });

  it('PrismaSlotStatusRepository.findEventSlots answers every slot of one event as it stands, leaving out another event\'s, and none for an unknown event', async () => {
    const [mine, other] = [await week(1), await week(1)];
    const secondSlotId = await linkTestSlot(getPrisma(), mine.event);
    const slots = slotRows();

    const found = await slots.findEventSlots(mine.event.id);

    expect(found.map((slot) => slot.seasonSlotId).sort()).toEqual([mine.seasonSlotId, secondSlotId].sort());
    expect(found).toEqual(expect.arrayContaining([
      expect.objectContaining({ sportEventId: mine.event.id, seasonSlotId: mine.seasonSlotId, status: SeasonSlotStatus.SCHEDULED, isTestData: false }),
      expect.objectContaining({ sportEventId: mine.event.id, seasonSlotId: secondSlotId, status: SeasonSlotStatus.SCHEDULED, isTestData: true }),
    ]));
    expect(found.map((slot) => slot.seasonSlotId)).not.toContain(other.seasonSlotId);
    await expect(slots.findEventSlots(randomUUID())).resolves.toEqual([]);
  });

  it('PrismaSlotPlayReader.findOfSlot answers the status of each Match of one slot and whether the feed called it final, none for a slot with no Match, and null for one the event does not play', async () => {
    const [mine, other] = [await week(2), await week(1)];
    const emptySlotId = await linkTestSlot(getPrisma(), mine.event);
    await setMatches([{ id: expectDefined(mine.matchIds[0], 'match'), status: MatchStatus.IN_PROGRESS }]);
    const playOf = (seasonSlotId: string) => integrationAdapters().slotPlays.findOfSlot({ sportEventId: mine.event.id, seasonSlotId });

    expect(await playOf(mine.seasonSlotId)).toEqual({ feedFinal: false, matchStatuses: expect.arrayContaining([MatchStatus.IN_PROGRESS, MatchStatus.SCHEDULED]) });
    await expect(playOf(emptySlotId)).resolves.toEqual({ feedFinal: false, matchStatuses: [] });
    await expect(playOf(other.seasonSlotId)).resolves.toBeNull();
    await getPrisma().sportEventSlot.updateMany({ where: { sportEventId: mine.event.id, sportLeagueSeasonCompetitionSlotId: mine.seasonSlotId }, data: { feedFinalAt: KICKOFF } });
    expect(await playOf(mine.seasonSlotId)).toMatchObject({ feedFinal: true });
  });

  it('PrismaSlotStatusRepository.findSlots sends the same statements for 2 slots as for 20', async () => {
    await expectSameStatementCount({
      seed: async (events) => {
        const named = [];
        for (let index = 0; index < events; index += 1) {
          const { event, seasonSlotId } = await week(1);
          named.push({ sportEventId: event.id, seasonSlotId });
        }
        return named;
      },
      call: (named) => slotRows().findSlots(named),
      rowsShown: (found) => found.length,
    });
  });

  it('derives an event whose every game is decided in the same statements for 2 games as for 20: its slot, the event and its competition each move once (#3111)', async () => {
    const derive = async (games: number) => {
      const { event, matchIds } = await week(games);
      await getAppPrisma().$transaction((tx) => moveMatchStatus(tx, matchIds, { from: [MatchStatus.SCHEDULED], to: MatchStatus.COMPLETED }));
      const { result, statements } = await recordStatements(() => viaJobHandler(() => integrationEventDerivations().afterWrite([event.id], [])));
      return { result, counts: statementCounts(statements) };
    };

    const small = await derive(2);
    const large = await derive(20);

    expect(small.result).toMatchObject({ slotStatuses: 1, eventStatus: 1 });
    expect(large.result).toEqual(small.result);
    expect(large.counts).toEqual(small.counts);
  });
});

describe('the one writer of each slot, Match and Game status (#3160)', () => {
  const matchStatuses = async (ids: readonly string[]) => (await getPrisma().sportEventRoundMatch.findMany({ where: { id: { in: [...ids] } }, select: { id: true, status: true } })).reduce((statuses, row) => statuses.set(row.id, row.status), new Map<string, MatchStatus>());
  const gamesOf = async (matchIds: readonly string[]) => getPrisma().sportEventRoundMatchGame.findMany({ where: { sportEventRoundMatchId: { in: [...matchIds] } }, select: { id: true, sportEventRoundMatchId: true, status: true, completedAt: true }, orderBy: { sportEventRoundMatchId: 'asc' } });

  it('[leaves-others] moveSeasonSlotStatus moves its own slot from a status the move starts from, answering it and whether it is a test slot, leaving another event\'s slot, and answers nothing for a slot already moved', async () => {
    const mine = await week(1);
    const other = await week(1);
    const move = { from: [SeasonSlotStatus.SCHEDULED], to: SeasonSlotStatus.IN_PROGRESS } as const;

    const moved = await getAppPrisma().$transaction((tx) => moveSeasonSlotStatus(asOwnerClient(tx), [mine.seasonSlotId], move));
    const again = await getAppPrisma().$transaction((tx) => moveSeasonSlotStatus(asOwnerClient(tx), [mine.seasonSlotId], move));

    expect([moved, again]).toEqual([[{ id: mine.seasonSlotId, isTestData: false }], []]);
    expect([await seasonSlotStatus(mine.seasonSlotId), await seasonSlotStatus(other.seasonSlotId)]).toEqual([SeasonSlotStatus.IN_PROGRESS, SeasonSlotStatus.SCHEDULED]);
  });

  describe('a settle resolves its slot\'s SLOT_NOT_SETTLED finding in its own transaction (#3301)', () => {
    /** An OPEN SLOT_NOT_SETTLED finding on the week's slot, as the findings check raises it. */
    const openNotSettled = async (slot: { event: { id: string; sportLeagueId: string }; seasonSlotId: string }) => getPrisma().providerSyncFinding.create({
      data: { kind: ProviderSyncFindingKind.SLOT_NOT_SETTLED, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId: slot.event.sportLeagueId, sportEventId: slot.event.id, seasonSlotId: slot.seasonSlotId, firstSeenAt: KICKOFF, lastSeenAt: KICKOFF, statusChangedAt: KICKOFF },
      select: { id: true },
    });
    const statusOf = async (findingId: string) => (await getPrisma().providerSyncFinding.findUniqueOrThrow({ where: { id: findingId }, select: { status: true } })).status;
    const complete = { from: [SeasonSlotStatus.SCHEDULED, SeasonSlotStatus.IN_PROGRESS], to: SeasonSlotStatus.COMPLETED } as const;

    it('[leaves-others] PrismaProviderSyncFindingRepository.resolveOpenOfSlotFinish: a move to COMPLETED resolves its own slot\'s finding at the move\'s time, leaving another slot\'s finding open', async () => {
      const mine = await week(1);
      const other = await week(1);
      const [mineFinding, otherFinding] = [await openNotSettled(mine), await openNotSettled(other)];
      const movedAt = afterKickoff(8 * 60);

      await asWriteRoute(() => integrationAdapters().slotStatuses.moveStatus(mine.seasonSlotId, { ...complete, movedAt }, []));

      expect(await getPrisma().providerSyncFinding.findUniqueOrThrow({ where: { id: mineFinding.id }, select: { status: true, statusChangedAt: true } })).toEqual({ status: ProviderSyncFindingStatus.RESOLVED, statusChangedAt: movedAt });
      expect(await statusOf(otherFinding.id)).toBe(ProviderSyncFindingStatus.OPEN);
    });

    it('a settle that rolls back leaves the finding open with the slot unsettled', async () => {
      const mine = await week(1);
      const finding = await openNotSettled(mine);

      await expect(asWriteRoute(async () => {
        await integrationAdapters().slotStatuses.moveStatus(mine.seasonSlotId, { ...complete, movedAt: new Date() }, []);
        throw new Error('a later write of the settle failed');
      })).rejects.toThrow('a later write of the settle failed');

      expect([await statusOf(finding.id), await seasonSlotStatus(mine.seasonSlotId)]).toEqual([ProviderSyncFindingStatus.OPEN, SeasonSlotStatus.SCHEDULED]);
    });

    it('a move that does not settle the slot (to IN_PROGRESS), or one that lost its guard, leaves the finding open', async () => {
      const mine = await week(1);
      const finding = await openNotSettled(mine);

      await asWriteRoute(() => integrationAdapters().slotStatuses.moveStatus(mine.seasonSlotId, { from: [SeasonSlotStatus.SCHEDULED], to: SeasonSlotStatus.IN_PROGRESS, movedAt: new Date() }, []));
      await asWriteRoute(() => integrationAdapters().slotStatuses.moveStatus(mine.seasonSlotId, { from: [SeasonSlotStatus.SCHEDULED], to: SeasonSlotStatus.CANCELLED, movedAt: new Date() }, []));

      expect(await statusOf(finding.id)).toBe(ProviderSyncFindingStatus.OPEN);
    });

    it('a root admin completing the slot through setEventSlotStatus resolves it in the same request', async () => {
      const mine = await week(1);
      const finding = await openNotSettled(mine);
      const rootAdmin = await createTestUser({ isRootAdmin: true });

      const response = await getApp().inject({
        method: 'POST',
        url: `/api/v1/events/${mine.event.id}/slots/${mine.seasonSlotId}/status`,
        headers: { authorization: `Bearer ${rootAdmin.accessToken}` },
        payload: { toStatus: SeasonSlotStatus.COMPLETED },
      });

      expect(response.statusCode).toBe(200);
      expect(await statusOf(finding.id)).toBe(ProviderSyncFindingStatus.RESOLVED);
    });
  });

  it('[leaves-others] moveMatchStatus moves its own Match, and rewrites one already in the move\'s status, leaving the event\'s other Match and a Match in a status the move does not start from', async () => {
    const { matchIds } = await week(3);
    const [mine, neighbour, decided] = matchIds.map((id) => expectDefined(id, 'match'));
    await getAppPrisma().$transaction((tx) => moveMatchStatus(tx, [decided], { from: [MatchStatus.SCHEDULED], to: MatchStatus.COMPLETED }));

    const live = { from: [MatchStatus.SCHEDULED], to: MatchStatus.IN_PROGRESS } as const;
    const moved = await getAppPrisma().$transaction((tx) => moveMatchStatus(tx, [mine], live));
    const rewritten = await getAppPrisma().$transaction((tx) => moveMatchStatus(tx, [mine, decided], live));

    expect([moved, rewritten]).toEqual([[mine], [mine]]);
    expect(await matchStatuses([mine, neighbour, decided])).toEqual(new Map([[mine, MatchStatus.IN_PROGRESS], [neighbour, MatchStatus.SCHEDULED], [decided, MatchStatus.COMPLETED]]));
  });

  it('moveMatchStatus and moveGameStatus asked for no rows answer none and send no statement', async () => {
    const live = { from: [MatchStatus.SCHEDULED], to: MatchStatus.IN_PROGRESS } as const;

    const { result, statements } = await recordStatements(async () => [await moveMatchStatus(getAppPrisma(), [], live), await moveGameStatus(getAppPrisma(), [], live, new Date())]);

    expect(result).toEqual([[], []]);
    expect(statements).toEqual([]);
  });

  it('[leaves-others] moveMatchesWhere moves every Match its filter matches and nothing else, leaving another event\'s Matches', async () => {
    const mine = await week(2);
    const other = await week(1);

    const moved = await getAppPrisma().$transaction((tx) => moveMatchesWhere(tx, { sportEventId: mine.event.id }, { from: [MatchStatus.SCHEDULED], to: MatchStatus.CANCELLED }));

    expect(new Set(moved)).toEqual(new Set(mine.matchIds));
    expect(await matchStatuses([...mine.matchIds, ...other.matchIds])).toEqual(new Map([...mine.matchIds.map((id) => [id, MatchStatus.CANCELLED] as const), ...other.matchIds.map((id) => [id, MatchStatus.SCHEDULED] as const)]));
  });

  it('[leaves-others] moveGameStatus moves its own Game with its completion time, keeping the time when none is given, leaving the event\'s other Game', async () => {
    const { matchIds } = await week(2);
    const [mine, neighbour] = (await gamesOf(matchIds)).map((game) => game.id);
    const completedAt = afterKickoff(3 * 60);
    const mineId = expectDefined(mine, 'game');

    await getAppPrisma().$transaction((tx) => moveGameStatus(tx, [mineId], { from: [MatchStatus.SCHEDULED], to: MatchStatus.COMPLETED }, null, completedAt));
    await getAppPrisma().$transaction((tx) => moveGameStatus(tx, [mineId], { from: [MatchStatus.SCHEDULED], to: MatchStatus.COMPLETED }, null));

    const games = new Map((await gamesOf(matchIds)).map((game) => [game.id, { status: game.status, completedAt: game.completedAt }]));
    expect(games.get(mineId)).toEqual({ status: MatchStatus.COMPLETED, completedAt });
    expect(games.get(expectDefined(neighbour, 'game'))).toEqual({ status: MatchStatus.SCHEDULED, completedAt: null });
  });

  it('[leaves-others] moveGameStatus and its startPlayOf record play as started on entering IN_PROGRESS, keep it on a repeat and on to COMPLETED, clear it on a move back to SCHEDULED or POSTPONED, and record the next start anew, leaving the event\'s other Game with none (#3558)', async () => {
    const { matchIds } = await week(2);
    const [mine, neighbour] = (await gamesOf(matchIds)).map((game) => game.id);
    const gameId = expectDefined(mine, 'game');
    const started = afterKickoff(2 * 60);
    const move = (to: MatchStatus, at: Date | null, completedAt?: Date | null) => getAppPrisma().$transaction((tx) => moveGameStatus(tx, [gameId], matchStatusMoveTo(to), at, completedAt));
    const playStartedAt = async () => (await getPrisma().sportEventRoundMatchGame.findUniqueOrThrow({ where: { id: gameId }, select: { playStartedAt: true } })).playStartedAt;
    const seen: Array<Date | null> = [];

    await move(MatchStatus.IN_PROGRESS, started);
    seen.push(await playStartedAt());
    await move(MatchStatus.IN_PROGRESS, afterKickoff(2 * 60 + 5));
    seen.push(await playStartedAt());
    await move(MatchStatus.COMPLETED, null, afterKickoff(5 * 60));
    seen.push(await playStartedAt());
    await move(MatchStatus.SCHEDULED, null, null);
    seen.push(await playStartedAt());
    await move(MatchStatus.IN_PROGRESS, afterKickoff(7 * 60));
    seen.push(await playStartedAt());
    await move(MatchStatus.POSTPONED, null);
    seen.push(await playStartedAt());

    expect(seen).toEqual([started, started, started, null, afterKickoff(7 * 60), null]);
    expect((await getPrisma().sportEventRoundMatchGame.findUniqueOrThrow({ where: { id: expectDefined(neighbour, 'game') }, select: { status: true, playStartedAt: true } }))).toEqual({ status: MatchStatus.SCHEDULED, playStartedAt: null });
  });

  it('moveGameStatus records no play start for a Game that goes straight from SCHEDULED to COMPLETED, and refuses a move into IN_PROGRESS that names no moment (#3558)', async () => {
    const { matchIds } = await week(2);
    const [straight, unnamed] = (await gamesOf(matchIds)).map((game) => game.id);

    await getAppPrisma().$transaction((tx) => moveGameStatus(tx, [expectDefined(straight, 'game')], matchStatusMoveTo(MatchStatus.COMPLETED), new Date(), new Date()));
    const refused = getAppPrisma().$transaction((tx) => moveGameStatus(tx, [expectDefined(unnamed, 'game')], matchStatusMoveTo(MatchStatus.IN_PROGRESS), null));

    await expect(refused).rejects.toThrow('names its moment');
    const stateOf = (id: string | undefined) => getPrisma().sportEventRoundMatchGame.findUniqueOrThrow({ where: { id: expectDefined(id, 'game') }, select: { status: true, playStartedAt: true } });
    expect([await stateOf(straight), await stateOf(unnamed)]).toEqual([
      { status: MatchStatus.COMPLETED, playStartedAt: null },
      { status: MatchStatus.SCHEDULED, playStartedAt: null },
    ]);
  });

  it('refuses at the database a SCHEDULED Game that holds a play start (#3558)', async () => {
    const { matchIds } = await week(1);
    const gameId = expectDefined((await gamesOf(matchIds))[0], 'game').id;

    await expect(getPrisma().sportEventRoundMatchGame.update({ where: { id: gameId }, data: { playStartedAt: new Date() } })).rejects.toThrow(/play_started_at_check/);
  });

  it('[leaves-others] moveGamesWhere moves every Game its filter matches and nothing else, leaving another event\'s Games', async () => {
    const mine = await week(2);
    const other = await week(1);

    const moved = await getAppPrisma().$transaction((tx) => moveGamesWhere(tx, { sportEventId: mine.event.id }, { from: [MatchStatus.SCHEDULED], to: MatchStatus.CANCELLED }, null));

    expect(moved).toHaveLength(2);
    expect((await gamesOf(mine.matchIds)).map((game) => game.status)).toEqual([MatchStatus.CANCELLED, MatchStatus.CANCELLED]);
    expect((await gamesOf(other.matchIds)).map((game) => game.status)).toEqual([MatchStatus.SCHEDULED]);
  });

  // #3223: a tabled model's other columns are written only through its owner's column writers.
  const LATER = afterKickoff(24 * 60);

  it('[leaves-others] updateMatchesWhere writes the other columns of every Match its filter matches, leaving their status and another event\'s Matches', async () => {
    const mine = await week(2);
    const other = await week(1);

    await asWriteRoute(() => updateMatchesWhere(getAppPrisma(), { sportEventId: mine.event.id }, { scheduledDate: LATER }));

    const rows = await getPrisma().sportEventRoundMatch.findMany({ where: { id: { in: [...mine.matchIds, ...other.matchIds] } }, select: { id: true, status: true, scheduledDate: true } });
    expect(new Map(rows.map((row) => [row.id, [row.status, row.scheduledDate]]))).toEqual(new Map([
      ...mine.matchIds.map((id) => [id, [MatchStatus.SCHEDULED, LATER]] as const),
      ...other.matchIds.map((id) => [id, [MatchStatus.SCHEDULED, KICKOFF]] as const),
    ]));
  });

  it('[leaves-others] updateGamesWhere writes the other columns of every Game its filter matches, leaving their status and another event\'s Games', async () => {
    const mine = await week(2);
    const other = await week(1);

    await asWriteRoute(() => updateGamesWhere(getAppPrisma(), { sportEventId: mine.event.id }, { lastProviderNotificationAt: LATER }));

    const rows = await getPrisma().sportEventRoundMatchGame.findMany({ where: { sportEventRoundMatchId: { in: [...mine.matchIds, ...other.matchIds] } }, select: { sportEventId: true, status: true, lastProviderNotificationAt: true } });
    expect(rows.filter((row) => row.sportEventId === mine.event.id).map((row) => [row.status, row.lastProviderNotificationAt])).toEqual([[MatchStatus.SCHEDULED, LATER], [MatchStatus.SCHEDULED, LATER]]);
    expect(rows.filter((row) => row.sportEventId === other.event.id).map((row) => [row.status, row.lastProviderNotificationAt])).toEqual([[MatchStatus.SCHEDULED, null]]);
  });

  it('[leaves-others] updateSeasonSlotsWhere writes the other columns of the slots its filter matches, leaving their status and another event\'s slot', async () => {
    const mine = await week(1);
    const other = await week(1);
    const before = await getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: other.seasonSlotId }, select: { status: true, endsAt: true } });

    await asWriteRoute(() => updateSeasonSlotsWhere(asOwnerClient<'sportCatalog'>(getAppPrisma()), { id: mine.seasonSlotId }, { endsAt: LATER, endsAtPrecision: StartPrecision.DATE_TIME }));

    expect(await getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: mine.seasonSlotId }, select: { status: true, endsAt: true } })).toEqual({ status: before.status, endsAt: LATER });
    expect(await getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: other.seasonSlotId }, select: { status: true, endsAt: true } })).toEqual(before);
  });

  it('[leaves-others] moveSlotWindowStatus confirms the guessed windows of the slots named, leaving another slot\'s guessed window and a window set confirmed', async () => {
    const mine = await week(1);
    const other = await week(1);
    const set = await week(1);
    const window = (status: SlotWindowStatus) => ({ startsAt: KICKOFF, endsAt: LATER, status });
    await asWriteRoute(() => getAppPrisma().$transaction([
      writeSlotWindow(asOwnerClient<'sportCatalog'>(getAppPrisma()), mine.seasonSlotId, window(SlotWindowStatus.TENTATIVE)),
      writeSlotWindow(asOwnerClient<'sportCatalog'>(getAppPrisma()), other.seasonSlotId, window(SlotWindowStatus.TENTATIVE)),
      writeSlotWindow(asOwnerClient<'sportCatalog'>(getAppPrisma()), set.seasonSlotId, window(SlotWindowStatus.CONFIRMED)),
    ]));

    const { count } = await asWriteRoute(() => moveSlotWindowStatus(asOwnerClient<'sportCatalog'>(getAppPrisma()), [mine.seasonSlotId, set.seasonSlotId], { from: [SlotWindowStatus.TENTATIVE], to: SlotWindowStatus.CONFIRMED }));

    expect(count).toBe(1);
    const rows = await getPrisma().sportLeagueSeasonCompetitionSlot.findMany({ where: { id: { in: [mine.seasonSlotId, other.seasonSlotId, set.seasonSlotId] } }, select: { id: true, windowStatus: true } });
    expect(new Map(rows.map((row) => [row.id, row.windowStatus]))).toEqual(new Map([
      [mine.seasonSlotId, SlotWindowStatus.CONFIRMED],
      [other.seasonSlotId, SlotWindowStatus.TENTATIVE],
      [set.seasonSlotId, SlotWindowStatus.CONFIRMED],
    ]));
  });

  it('[leaves-others] updateSideResultsWhere writes the side results its filter matches, leaving another event\'s', async () => {
    const mine = await week(1);
    const other = await week(1);

    await asWriteRoute(() => updateSideResultsWhere(getAppPrisma(), { sportEventRoundMatchId: { in: mine.matchIds } }, { score: 7 }));

    const rows = await getPrisma().sportEventRoundMatchGameSideResult.findMany({ where: { sportEventRoundMatchId: { in: [...mine.matchIds, ...other.matchIds] } }, select: { sportEventRoundMatchId: true, score: true } });
    expect(rows.filter((row) => new Set<string>(mine.matchIds).has(row.sportEventRoundMatchId)).map((row) => row.score)).toEqual([7, 7]);
    expect(rows.filter((row) => new Set<string>(other.matchIds).has(row.sportEventRoundMatchId)).map((row) => row.score)).toEqual([null, null]);
  });
});

describe('a root admin setting a slot\'s status (#2013)', () => {
  const setStatus = async (eventId: string, seasonSlotId: string, toStatus: SeasonSlotStatus, headers: Record<string, string>) => getApp().inject({
    method: 'POST',
    url: `/api/v1/events/${eventId}/slots/${seasonSlotId}/status`,
    headers,
    payload: { toStatus },
  });
  const statusSet = async (id: string) => getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id }, select: { status: true, statusSetAt: true, statusSetByUserId: true } });

  it('completes a slot whose game the feed postponed, keeping who set it, and completes the event with it in the same request, answering what the move did', async () => {
    const admin = await createTestUser({ displayName: 'Slot Status Admin', isRootAdmin: true });
    const { event, matchIds, seasonSlotId } = await week(2);
    await decideMatches(getAppPrisma(), [expectDefined(matchIds[0], 'match')]);
    await setMatches([{ id: expectDefined(matchIds[1], 'match'), status: MatchStatus.POSTPONED }]);
    await viaJobUnit(async () => (await service().refreshSlots([event.id])).followEvents());
    expect(await eventStatus(event.id)).toBe(SportEventStatus.IN_PROGRESS);

    const res = await setStatus(event.id, seasonSlotId, SeasonSlotStatus.COMPLETED, admin.headers);

    expect(res.statusCode).toBe(200);
    expect(res.json<SetSlotStatusResponse>()).toMatchObject({ seasonSlotId, consequence: { toStatus: SeasonSlotStatus.COMPLETED, eventBecomes: SportEventStatus.COMPLETED } });
    const body = SportEventResponseSchema.parse((await getApp().inject({ method: 'GET', url: `/api/v1/events/${event.id}`, headers: admin.headers })).json());
    expect(body.event.status).toBe(SportEventStatus.COMPLETED);
    expect(body.event.slots).toEqual([expect.objectContaining({ id: seasonSlotId, status: SeasonSlotStatus.COMPLETED, statusSetAt: expect.any(String), allowedStatusMoves: [] })]);
    expect(await statusSet(seasonSlotId)).toEqual({ status: SeasonSlotStatus.COMPLETED, statusSetAt: expect.any(Date), statusSetByUserId: admin.user.id });
  });

  it('starts a slot by hand, and the slot forgets who set it once its games move it on their own', async () => {
    const admin = await createTestUser({ displayName: 'Slot Start Admin', isRootAdmin: true });
    const { event, matchIds, seasonSlotId } = await week(1);

    expect((await setStatus(event.id, seasonSlotId, SeasonSlotStatus.IN_PROGRESS, admin.headers)).statusCode).toBe(200);
    expect(await eventStatus(event.id)).toBe(SportEventStatus.IN_PROGRESS);
    expect((await statusSet(seasonSlotId)).statusSetByUserId).toBe(admin.user.id);

    await decideMatches(getAppPrisma(), matchIds);
    await service().refreshSlots([event.id]);

    expect(await statusSet(seasonSlotId)).toEqual({ status: SeasonSlotStatus.COMPLETED, statusSetAt: null, statusSetByUserId: null });
  });

  it('keeps a slot started by hand IN_PROGRESS through the move\'s own derivation, though its games have not started, and the event\'s next derivation takes it back to SCHEDULED, as only its games keep a slot started (#3389)', async () => {
    const admin = await createTestUser({ displayName: 'Slot Start Back Admin', isRootAdmin: true });
    const { event, seasonSlotId } = await week(1);

    expect((await setStatus(event.id, seasonSlotId, SeasonSlotStatus.IN_PROGRESS, admin.headers)).statusCode).toBe(200);
    expect((await statusSet(seasonSlotId)).status).toBe(SeasonSlotStatus.IN_PROGRESS);

    // Any later write to the event derives it again: a kickoff, a result, a release.
    await viaJobHandler(() => integrationEventDerivations().afterWrite([event.id], [EventWrite.MATCH_STATUS_MOVED]));

    expect(await statusSet(seasonSlotId)).toEqual({ status: SeasonSlotStatus.SCHEDULED, statusSetAt: null, statusSetByUserId: null });
  });

  it('holds a slot completed or cancelled by hand through the event\'s next derivation, though its games have not started (#3389)', async () => {
    const admin = await createTestUser({ displayName: 'Slot Hold Admin', isRootAdmin: true });
    const completed = await week(1);
    const cancelled = await week(1);

    expect((await setStatus(completed.event.id, completed.seasonSlotId, SeasonSlotStatus.COMPLETED, admin.headers)).statusCode).toBe(200);
    expect((await setStatus(cancelled.event.id, cancelled.seasonSlotId, SeasonSlotStatus.CANCELLED, admin.headers)).statusCode).toBe(200);
    await viaJobHandler(() => integrationEventDerivations().afterWrite([completed.event.id, cancelled.event.id], [EventWrite.MATCH_STATUS_MOVED]));

    expect(await statusSet(completed.seasonSlotId)).toMatchObject({ status: SeasonSlotStatus.COMPLETED, statusSetByUserId: admin.user.id });
    expect(await statusSet(cancelled.seasonSlotId)).toMatchObject({ status: SeasonSlotStatus.CANCELLED, statusSetByUserId: admin.user.id });
  });

  it('[leaves-others] moveTestSlotStart: a root admin starting a test slot moves its posted start and its first game\'s kickoff to then and passes both locks in the same request, leaving its later game\'s kickoff, while another event\'s real slot started the same way keeps its starts and its locks', async () => {
    const admin = await createTestUser({ displayName: 'Test Slot Start Admin', isRootAdmin: true });
    const test = await week(2, 'SCHEDULED', { testSlot: true });
    const LATER = new Date(KICKOFF.getTime() + 24 * 60 * 60_000);
    const laterMatchId = expectDefined(test.matchIds[1], 'later match');
    await getPrisma().sportEventRoundMatch.update({ where: { id: laterMatchId }, data: { scheduledDate: LATER } });
    await refreshEventLockRows(getPrisma(), [test.event.id]);
    const real = await week(1);
    const starts = async (seasonSlotId: string, matchId: string) => ({
      slot: await getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: seasonSlotId }, select: { startsAt: true, locksAt: true } }),
      match: await getPrisma().sportEventRoundMatch.findUniqueOrThrow({ where: { id: matchId }, select: { scheduledDate: true, scheduledDatePrecision: true } }),
      games: await getPrisma().sportEventRoundMatchGame.findMany({ where: { sportEventRoundMatchId: matchId }, select: { locksAt: true } }),
    });
    const realBefore = await starts(real.seasonSlotId, expectDefined(real.matchIds[0], 'match'));
    const before = new Date();

    expect((await setStatus(test.event.id, test.seasonSlotId, SeasonSlotStatus.IN_PROGRESS, admin.headers)).statusCode).toBe(200);
    expect((await setStatus(real.event.id, real.seasonSlotId, SeasonSlotStatus.IN_PROGRESS, admin.headers)).statusCode).toBe(200);

    const after = new Date();
    const started = await starts(test.seasonSlotId, expectDefined(test.matchIds[0], 'match'));
    expect(started.slot.startsAt?.getTime()).toBeGreaterThanOrEqual(before.getTime());
    expect(started.match).toEqual({ scheduledDate: started.slot.startsAt, scheduledDatePrecision: StartPrecision.DATE_TIME });
    expect(started.slot.locksAt?.getTime()).toBeLessThanOrEqual(after.getTime());
    expect(started.games.length).toBeGreaterThan(0);
    for (const game of started.games) expect(game.locksAt?.getTime()).toBeLessThanOrEqual(after.getTime());
    expect((await getPrisma().sportEventRoundMatch.findUniqueOrThrow({ where: { id: laterMatchId }, select: { scheduledDate: true } })).scheduledDate).toEqual(LATER);
    expect(await starts(real.seasonSlotId, expectDefined(real.matchIds[0], 'match'))).toEqual(realBefore);
  });

  /** A test event of two test slots: one game in the first, and one a week later in the second, whose lock and tiebreaker game are not worked out yet. */
  async function twoTestSlots() {
    const { event, matchIds, seasonSlotId } = await week(1, 'SCHEDULED', { testSlot: true });
    const nextWeek = afterKickoff(7 * 24 * 60);
    const otherSeasonSlotId = await linkTestSlot(getPrisma(), { ...event, startDate: nextWeek });
    const otherSlot = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id, sportLeagueSeasonCompetitionSlotId: otherSeasonSlotId }, select: { id: true } });
    const round = await getPrisma().sportEventRound.create({ data: { sportEventId: event.id, sportEventSlotId: otherSlot.id, roundNumber: 2, scheduledDate: nextWeek } });
    const played = await readMatchRow(getPrisma(), expectDefined(matchIds[0], 'match'));
    await createMatchRow(getPrisma(), {
      sportEventId: event.id, sportEventRoundId: round.id, sportEventSlotId: otherSlot.id, matchNumber: 1, isNeutralSite: false, scheduledDate: nextWeek, locks: 'queued',
      teams: [rowSideTeam(played, 1), rowSideTeam(played, 2)],
    });
    return { event, seasonSlotId, otherSeasonSlotId };
  }

  it('[leaves-others] starting one test slot by hand works out that slot\'s lock and tiebreaker game, and leaves the event\'s other slot\'s lock, tiebreaker game and Games as they were', async () => {
    const admin = await createTestUser({ displayName: 'One Slot Start Admin', isRootAdmin: true });
    const { event, seasonSlotId, otherSeasonSlotId } = await twoTestSlots();
    const slotRow = (id: string) => getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({
      where: { id },
      select: { status: true, startsAt: true, locksAt: true, eventSlot: { select: { tiebreakerGameId: true, games: { select: { id: true, scheduledDate: true, locksAt: true, updatedAt: true } } } } },
    });
    const otherBefore = await slotRow(otherSeasonSlotId);

    expect((await setStatus(event.id, seasonSlotId, SeasonSlotStatus.IN_PROGRESS, admin.headers)).statusCode).toBe(200);

    const after = new Date();
    const started = await slotRow(seasonSlotId);
    const [game] = expectDefined(started.eventSlot, 'event slot').games;
    expect(started.locksAt?.getTime()).toBeLessThanOrEqual(after.getTime());
    expect(game.locksAt?.getTime()).toBeLessThanOrEqual(after.getTime());
    expect(started.eventSlot?.tiebreakerGameId).toBe(game.id);
    // The other slot's Game has no lock and it names no tiebreaker game, which working the whole event out would give it.
    expect(otherBefore.eventSlot).toMatchObject({ tiebreakerGameId: null, games: [{ locksAt: null }] });
    expect(await slotRow(otherSeasonSlotId)).toEqual(otherBefore);
  });

  it('setting one slot\'s status reads the event once and the event\'s slots as they stand once, and reads Matches\' statuses only to complete the slot, that slot\'s alone', async () => {
    const admin = await createTestUser({ displayName: 'Read Once Slot Admin', isRootAdmin: true });
    const { event, seasonSlotId, otherSeasonSlotId } = await twoTestSlots();
    const statementsOf = async (slotId: string, status: SeasonSlotStatus) => {
      const { result, statements } = await holdingBackgroundJobs(() => recordStatements(() => setStatus(event.id, slotId, status, admin.headers)));
      expect(result.statusCode).toBe(200);
      return statements;
    };
    // The event as its play is judged names its lifecycle switch; the lock and year reads take its ids alone.
    const eventReads = (statements: readonly RecordedStatement[]) => statementsOn(statements, StatementVerb.SELECT, 'sport_events').filter(({ sql }) => sql.includes('auto_lifecycle_enabled'));
    const matchStatusReads = (statements: readonly RecordedStatement[]) => statementsOn(statements, StatementVerb.SELECT, 'sport_event_round_matches').filter(({ sql }) => !sql.includes('scheduled_date'));

    const started = await statementsOf(seasonSlotId, SeasonSlotStatus.IN_PROGRESS);
    const completed = await statementsOf(seasonSlotId, SeasonSlotStatus.COMPLETED);
    const cancelled = await statementsOf(otherSeasonSlotId, SeasonSlotStatus.CANCELLED);

    expect([started, completed, cancelled].map((statements) => eventReads(statements).length)).toEqual([1, 1, 1]);
    expect([started, completed, cancelled].map((statements) => matchStatusReads(statements).length)).toEqual([0, 1, 0]);
    const slotRounds = await getPrisma().sportEventRound.findMany({ where: { sportEventId: event.id, roundNumber: 1 }, select: { id: true } });
    expect(statementParams(expectDefined(matchStatusReads(completed).at(0), 'the Match statuses read')).filter((param) => typeof param === 'string')).toEqual(slotRounds.map((round) => round.id));
  });

  it('tells a root admin that starting a real slot takes no contest live, though an open contest covers it, and the start answers the same', async () => {
    const admin = await createTestUser({ displayName: 'Real Slot Start Admin', isRootAdmin: true });
    const { event, seasonSlotId } = await week(1);
    const league = await getPrisma().league.create({ data: { cupName: 'Real Slot Cup', leagueCode: `REAL${randomUUID().slice(0, 8).toUpperCase()}`, name: 'Real slot league' } });
    await getPrisma().contest.create({
      data: { leagueId: league.id, ...(await contestOnEvents(getPrisma(), [event.id])), name: 'Open on a real slot', status: ContestStatus.OPEN, contestType: ContestType.PICK_EM },
    });

    const read = await getApp().inject({ method: 'GET', url: `/api/v1/events/${event.id}/slots/${seasonSlotId}/status-moves`, headers: admin.headers });
    expect(read.statusCode).toBe(200);
    const start = read.json<SlotStatusMovesResponse>().moves.find((move) => move.toStatus === SeasonSlotStatus.IN_PROGRESS);
    expect(start).toEqual({ toStatus: SeasonSlotStatus.IN_PROGRESS, startsNow: false, goesLive: { contests: 0, leagues: 0 }, eventBecomes: SportEventStatus.IN_PROGRESS, undoable: false });

    const res = await setStatus(event.id, seasonSlotId, SeasonSlotStatus.IN_PROGRESS, admin.headers);
    expect(res.json<SetSlotStatusResponse>().consequence).toEqual(start);
  });

  it('cancels the event once its one slot is cancelled, then refuses any further status with 409, a slot the event does not cover with 404, and a member with 403', async () => {
    const admin = await createTestUser({ displayName: 'Slot Cancel Admin', isRootAdmin: true });
    const member = await createTestUser({ displayName: 'Slot Cancel Member' });
    const { event, seasonSlotId } = await week(1);

    expect((await setStatus(event.id, seasonSlotId, SeasonSlotStatus.CANCELLED, member.headers)).statusCode).toBe(403);
    expect((await setStatus(event.id, seasonSlotId, SeasonSlotStatus.CANCELLED, admin.headers)).statusCode).toBe(200);
    expect(await eventStatus(event.id)).toBe(SportEventStatus.CANCELLED);

    const refused = await setStatus(event.id, seasonSlotId, SeasonSlotStatus.COMPLETED, admin.headers);
    expect(refused.statusCode).toBe(409);
    expect(zErrorEnvelope.parse(refused.json()).error.code).toBe('SEASON_SLOT_STATUS_MOVE_NOT_ALLOWED');
    const elsewhere = await setStatus(event.id, randomUUID(), SeasonSlotStatus.COMPLETED, admin.headers);
    expect(elsewhere.statusCode).toBe(404);
    expect(zErrorEnvelope.parse(elsewhere.json()).error.code).toBe('SEASON_SLOT_NOT_FOUND');
  });
});

describe('a root admin releasing a draft whose slot is already under way (#2049)', () => {
  it('releases it late, and the release derives the event\'s status in the same write, so it answers the event where its slot stands', async () => {
    const admin = await createTestUser({ displayName: 'Late Release Admin', isRootAdmin: true });
    const { event, matchIds, seasonSlotId } = await week(1, 'DRAFT');
    await setMatches([{ id: expectDefined(matchIds[0], 'match'), status: MatchStatus.IN_PROGRESS }]);
    const refreshed = await service().refreshSlots([event.id]);
    expect(await seasonSlotStatus(seasonSlotId)).toBe(SeasonSlotStatus.IN_PROGRESS);
    // A draft does not follow its slots.
    await viaJobUnit(() => refreshed.followEvents());
    expect(await eventStatus(event.id)).toBe(SportEventStatus.DRAFT);
    await getPrisma().backgroundJob.deleteMany({ where: { sportEventId: event.id } });

    const offered = SportEventResponseSchema.parse((await getApp().inject({ method: 'GET', url: `/api/v1/events/${event.id}`, headers: admin.headers })).json()).event.releaseConsequence;
    const res = await getApp().inject({ method: 'POST', url: `/api/v1/events/${event.id}/release`, headers: admin.headers, payload: {} });

    expect(res.statusCode).toBe(200);
    // The read said the release lands where the slot under way puts it (#3300), and the release answers the same.
    expect(offered).toMatchObject({ eventBecomes: SportEventStatus.IN_PROGRESS, undoable: false });
    expect(res.json<ReleaseEventResponse>()).toEqual({ eventId: event.id, consequence: offered });
    // Released, then caught up with its slot in the same unit of work (#3117).
    expect(await eventStatus(event.id)).toBe(SportEventStatus.IN_PROGRESS);
  });
});

describe('an event\'s status derivation run twice (#2810)', () => {
  it('[run-twice] a second derivation after a Match going live started the slot and the event moves nothing and queues nothing', async () => {
    const { event, matchIds, seasonSlotId } = await week(2);
    await setMatches([{ id: expectDefined(matchIds[0], 'match'), status: MatchStatus.IN_PROGRESS }]);
    await expect(viaJobHandler(() => integrationEventDerivations().afterWrite([event.id], []))).resolves.toMatchObject({ slotStatuses: 1, eventStatus: 1 });
    expect(await seasonSlotStatus(seasonSlotId)).toBe(SeasonSlotStatus.IN_PROGRESS);
    expect(await eventStatus(event.id)).toBe(SportEventStatus.IN_PROGRESS);

    await expect(expectSecondRunWritesNothing(() => viaJobHandler(() => integrationEventDerivations().afterWrite([event.id], [])))).resolves.toMatchObject({ changedCount: 0 });
  });
});
