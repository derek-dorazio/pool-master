import { eventPagesClearJob } from '../../support/event-pages-jobs';
import { testDomainEvents } from '../../support/domain-events';
/**
 * Player tier sets (#2030) against real Postgres: a slot's team (FIELD) and player (PLAYER) sets
 * side by side, the key that keeps a player valuation out of a team tier, which players a set
 * covers as a playoff goes on, the set kept as built once ratings move, the league's player tier
 * profile, and a build whose statements do not grow with the field. No mocks of the database.
 */
import { adaptersOver, seedUnit } from '../../support/adapters-over';
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { AppDatabase } from '../../../packages/core-api/src/core/unit-of-work';
import { BackgroundJobType, ContestType, ParticipantType, SeasonSlotStatus, Sport, SportEventStatus, TierSetKind, ValuationSource } from '@poolmaster/shared/domain';
import { PrismaPlayerTierSetRepository, PrismaSportEventParticipantRepository, PrismaSportEventRepository, PrismaSportEventSlotParticipantValuationRepository, PrismaSportEventSlotTierRepository } from '../../../packages/core-api/src/adapters';
import { createPlayerTierSetService } from '../../../packages/core-api/src/modules/events/wiring';
import { freshEventEdition, createEventOnRoundSlots } from '../../support/event-edition';
import { createMatchRow } from '../../support/match-rows';
import { playerPickTemplate } from '../../support/player-pick-template';
import { insertTestSportLeague } from '../../support/test-sport-league';
import { expectSameStatementCount } from '../query-scaling';
import { recordStatements, statementShape } from '../statement-log';
import { asJobUnit, asRootAdminRequest, cleanupTestData, createTestUser, endJobAnswer, getAppPrisma, getPrisma, integrationAdapters, integrationEventLifecycle, integrationSettlementWiring, integrationSportEventServices, integrationTiers, setupIntegrationTests, teardownIntegrationTests, viaJobUnit } from '../helpers';
import { mapSportEventToDto } from '../../../packages/core-api/src/mappers/sport-events.mapper';
import { PrismaSportLeaguePageReader } from '../../../packages/core-api/src/adapters/prisma-sport-league-page-reader';
import { BuildPlayerTierSetsJobPayloadSchema, buildPlayerTierSetsJobHandler } from '../../../packages/core-api/src/modules/events/player-tier-sets-job';
import { DISCARD_BACKGROUND_JOB, RunAgainLater } from '../../../packages/core-api/src/modules/background-jobs/background-job-outcome';
import { expectSecondRunWritesNothing } from '../run-twice';
import { setSlotStatusByHand } from '../../support/slot-status-by-hand';
import { calledVia, SYSTEM_START, viaJobHandler } from '../../support/in-memory-background-jobs';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

// The playoff kicks off a month from the run, so its slots are still ahead whatever the date, in
// the Season of the run's year.
const KICKOFF = new Date(Math.floor((Date.now() + 30 * 24 * 60 * 60 * 1000) / 3_600_000) * 3_600_000);
const YEAR = new Date().getUTCFullYear();

/**
 * A released football playoff of a league with the CLUTCH_CARD_STARS player profile: a semifinal
 * round, where team 2k plays team 2k+1, and a final, both listed by an active Clutch Card template,
 * so each holds a player set. Each team has `playersPerTeam` rostered players, each rated; a
 * player's rating is higher the lower their index, so the order is known. With `onBye`, one more
 * team sits the semifinal out. With `synced`, its slots are real ones, whose Games wait on their
 * final box scores (#2688).
 */
async function clutchPlayoff(input: { teams: number; playersPerTeam: number; onBye?: boolean; synced?: boolean }) {
  const prisma = getPrisma();
  const league = await insertTestSportLeague(prisma, { sport: Sport.FOOTBALL, name: `Clutch ${randomUUID().slice(0, 8)}`, championshipYear: YEAR });
  const stars = await prisma.platformTierProfile.findUniqueOrThrow({ where: { code: 'CLUTCH_CARD_STARS' }, select: { id: true } });
  await prisma.sportLeague.update({ where: { id: league.id }, data: { playerPlatformTierProfileId: stars.id } });
  const edition = await freshEventEdition(prisma, { sport: Sport.FOOTBALL, sportLeagueId: league.id, championshipYear: YEAR });
  const { event, eventSlotIds: [semifinalSlotId, finalSlotId] } = await createEventOnRoundSlots(prisma, { ...edition, name: `Playoffs ${randomUUID().slice(0, 8)}`, status: SportEventStatus.SCHEDULED }, [
    { slotKind: 'SEMIFINAL', startsAt: KICKOFF },
    { slotKind: 'FINAL', isNeutralSite: true, startsAt: new Date(KICKOFF.getTime() + 7 * 24 * 60 * 60 * 1000) },
  ], { isTestData: !input.synced });
  const eventSlots = await prisma.sportEventSlot.findMany({ where: { sportEventId: event.id }, select: { id: true, sportLeagueSeasonCompetitionSlotId: true, seasonSlot: { select: { sportLeagueCompetitionSlotId: true } } } });
  const templateId = await playerPickTemplate(prisma, league.id);
  await prisma.contestConfigTemplateSlot.createMany({
    data: eventSlots.map((slot) => ({ sportLeagueId: league.id, templateId, sportLeagueCompetitionSlotId: slot.seasonSlot.sportLeagueCompetitionSlotId })),
  });
  const seasonSlotOf = (eventSlotId: string | undefined) => eventSlots.find((slot) => slot.id === eventSlotId)?.sportLeagueSeasonCompetitionSlotId ?? '';
  const semifinalRound = await prisma.sportEventRound.findUniqueOrThrow({ where: { sportEventId_roundNumber: { sportEventId: event.id, roundNumber: 1 } } });

  const teamCount = input.teams + (input.onBye ? 1 : 0);
  const teams = await prisma.sportLeagueParticipant.createManyAndReturn({
    data: Array.from({ length: teamCount }, (_, index) => ({ sportLeagueId: league.id, name: `Team ${String(index)}`, participantType: ParticipantType.TEAM })),
    select: { id: true },
  });
  const teamRows = await prisma.sportEventParticipant.createManyAndReturn({ data: teams.map((team) => ({ sportEventId: event.id, participantId: team.id })), select: { id: true, participantId: true } });
  const teamRowOf = (index: number) => teamRows.find((row) => row.participantId === teams[index]?.id)?.id ?? '';
  const players = await prisma.sportLeagueParticipant.createManyAndReturn({
    data: teams.flatMap((_team, teamIndex) => Array.from({ length: input.playersPerTeam }, (_, index) => ({
      sportLeagueId: league.id, name: `Player ${String(teamIndex)}-${String(index)}`, participantType: ParticipantType.INDIVIDUAL,
    }))),
    select: { id: true, name: true },
  });
  const teamIndexOf = (playerIndex: number) => Math.floor(playerIndex / input.playersPerTeam);
  const playerRows = await prisma.sportEventParticipant.createManyAndReturn({
    data: players.map((player, index) => ({ sportEventId: event.id, participantId: player.id, teamSportEventParticipantId: teamRowOf(teamIndexOf(index)) })),
    select: { id: true, participantId: true, teamSportEventParticipantId: true },
  });
  const seasonTeams = await prisma.sportLeagueSeasonTeam.createManyAndReturn({
    data: teams.map((team) => ({ sportLeagueId: league.id, sportLeagueSeasonId: edition.sportLeagueSeasonId, participantId: team.id })),
    select: { id: true, participantId: true },
  });
  const position = await prisma.sportLeaguePosition.create({ data: { sportLeagueId: league.id, code: 'WR', displayOrder: 1, isFieldEligible: true, baselineRating: 10 } });
  await prisma.sportLeagueSeasonTeamRosterPlayer.createMany({
    data: players.map((player, index) => ({
      sportLeagueId: league.id, sportLeagueSeasonId: edition.sportLeagueSeasonId, participantId: player.id,
      seasonTeamId: seasonTeams.find((row) => row.participantId === teams[teamIndexOf(index)]?.id)?.id ?? '',
      sportLeaguePositionId: position.id, lastSeenAt: new Date(), rating: 1000 - index,
    })),
  });

  /** The semifinals played: team 2k beat team 2k+1. */
  const playSemifinals = async () => {
    for (let pair = 0; pair < input.teams / 2; pair += 1) {
      await createMatchRow(prisma, {
        sportEventId: event.id, sportEventRoundId: semifinalRound.id, sportEventSlotId: semifinalSlotId, matchNumber: pair + 1,
        teams: [teamRowOf(pair * 2), teamRowOf(pair * 2 + 1)], isNeutralSite: false, scheduledDate: KICKOFF, result: { scores: [24, 17], winnerSideNumber: 1 },
      });
    }
    await setSlotStatusByHand(prisma, [seasonSlotOf(semifinalSlotId)], SeasonSlotStatus.COMPLETED, (await createTestUser({ isRootAdmin: true })).user.id);
  };
  /** The players of the teams knocked out in the semifinals: those of team 2k+1. */
  const losers = new Set(Array.from({ length: input.teams / 2 }, (_, pair) => teamRowOf(pair * 2 + 1)));
  return { league, edition, event, semifinalSlotId, finalSlotId, semifinalSeasonSlotId: seasonSlotOf(semifinalSlotId), playerRows, losers, byeTeamRow: input.onBye ? teamRowOf(input.teams) : null, playSemifinals };
}

/** `prisma`, and the id of each sport event its `sportEvent.findMany` calls load, as they come. */
function watchingEventsLoaded(prisma: AppDatabase): { client: AppDatabase; eventIdsLoaded: string[] } {
  const eventIdsLoaded: string[] = [];
  const watched = <Target extends object>(target: Target, name: string, value: () => unknown): Target =>
    new Proxy(target, { get: (over, key) => (key === name ? value() : Reflect.get(over, key, over) as unknown) });
  const findMany = async (args: Prisma.SportEventFindManyArgs) => {
    const rows = await prisma.sportEvent.findMany(args);
    eventIdsLoaded.push(...rows.map((row) => row.id));
    return rows;
  };
  return { client: watched(prisma, 'sportEvent', () => watched(prisma.sportEvent, 'findMany', () => findMany)), eventIdsLoaded };
}

function playerSetOf(sportEventSlotId: string) {
  return getPrisma().sportEventSlotParticipantValuation.findMany({
    where: { sportEventSlotId, setKind: TierSetKind.PLAYER },
    orderBy: { tierOrderIndex: 'asc' },
    select: { sportEventParticipantId: true, tierOrderIndex: true, tierAssignedSource: true, tier: { select: { tierNumber: true, setKind: true } } },
  });
}

describe('Player tier sets (#2030)', () => {
  it('builds a released playoff\'s first player set at once: every player best-rated first, five to a tier, the last tier taking everyone left', async () => {
    const playoff = await clutchPlayoff({ teams: 4, playersPerTeam: 8 });

    expect(await calledVia(createPlayerTierSetService(integrationAdapters(), { ...integrationSettlementWiring(), domainEvents: testDomainEvents() }), viaJobUnit).buildDue(playoff.league.id, null)).toMatchObject({ sportEventSlotIds: [playoff.semifinalSlotId] });

    const set = await playerSetOf(playoff.semifinalSlotId);
    expect(set.map((row) => row.sportEventParticipantId)).toEqual(playoff.playerRows.map((row) => row.id));
    expect([1, 2, 3, 4, 5, 6].map((tierNumber) => set.filter((row) => row.tier?.tierNumber === tierNumber).length)).toEqual([5, 5, 5, 5, 5, 7]);
    expect(set.every((row) => row.tierAssignedSource === ValuationSource.AUTO_RATING && row.tier?.setKind === TierSetKind.PLAYER)).toBe(true);
    expect(await playerSetOf(playoff.finalSlotId)).toEqual([]);
  });

  it('writes one build of the league\'s player sets with an event\'s release, and that build makes the first slot\'s set', async () => {
    const playoff = await clutchPlayoff({ teams: 2, playersPerTeam: 2 });
    await getPrisma().sportEvent.update({ where: { id: playoff.event.id }, data: { status: SportEventStatus.DRAFT } });

    await asRootAdminRequest(() => integrationEventLifecycle().applySportEventStatusTransition({ sportEventId: playoff.event.id, toStatus: SportEventStatus.SCHEDULED, actor: { type: 'ROOT_ADMIN' }, release: { autoReleaseCheck: null } }));

    const jobs = await getPrisma().backgroundJob.findMany({ where: { type: BackgroundJobType.BUILD_PLAYER_TIER_SETS }, select: { payload: true, dedupeKey: true } });
    expect(jobs).toEqual([{ payload: { of: 'FIRST_SLOTS' as const, sportLeagueId: playoff.league.id }, dedupeKey: `BUILD_PLAYER_TIER_SETS:${playoff.league.id}:release` }]);
    const payload = BuildPlayerTierSetsJobPayloadSchema.parse(jobs[0]?.payload);
    expect(payload.of).toBe('FIRST_SLOTS' as const);
    expect(await calledVia(createPlayerTierSetService(integrationAdapters(), { ...integrationSettlementWiring(), domainEvents: testDomainEvents() }), viaJobUnit).buildDue(payload.sportLeagueId, null)).toMatchObject({ sportEventSlotIds: [playoff.semifinalSlotId] });
  });

  it('builds the next slot\'s set once the slot before completes: the losers\' players out, a team on a bye still in', async () => {
    const playoff = await clutchPlayoff({ teams: 2, playersPerTeam: 2, onBye: true });
    const service = calledVia(createPlayerTierSetService(integrationAdapters(), { ...integrationSettlementWiring(), domainEvents: testDomainEvents() }), viaJobUnit);
    await service.buildDue(playoff.league.id, null);
    await playoff.playSemifinals();

    // Ratings from before the semifinals build nothing; the run as of the semifinal builds the final's.
    expect(await service.buildDue(playoff.league.id, null)).toMatchObject({ sportEventSlotIds: [] });
    expect(await service.buildDue(playoff.league.id, playoff.semifinalSeasonSlotId)).toMatchObject({ sportEventSlotIds: [playoff.finalSlotId] });

    const inFinal = new Set((await playerSetOf(playoff.finalSlotId)).map((row) => row.sportEventParticipantId));
    const expected = playoff.playerRows.filter((row) => !playoff.losers.has(row.teamSportEventParticipantId ?? ''));
    expect([...inFinal].sort()).toEqual(expected.map((row) => row.id).sort());
    expect(expected.some((row) => row.teamSportEventParticipantId === playoff.byeTeamRow)).toBe(true);
  });

  it('[late-data] the job after the semifinal waits while its Game\'s final box score is unread, is dropped once the read lands after its ratings, and the re-rating\'s job builds the final\'s set once', async () => {
    const playoff = await clutchPlayoff({ teams: 2, playersPerTeam: 2, synced: true });
    const answer = buildPlayerTierSetsJobHandler(createPlayerTierSetService(integrationAdapters(), { ...integrationSettlementWiring(), domainEvents: testDomainEvents() }));
    const handler = (payload: Parameters<typeof answer>[0]) => endJobAnswer(() => answer(payload));
    await handler({ of: 'FIRST_SLOTS' as const, sportLeagueId: playoff.league.id });
    await playoff.playSemifinals();
    const ratedBefore = new Date();
    const afterSemifinal = { of: 'RATINGS' as const, sportLeagueId: playoff.league.id, ratedAsOfSeasonSlotId: playoff.semifinalSeasonSlotId, ratedAt: ratedBefore.toISOString() };

    // The semifinal's Game is final but its box score not yet read after: the job runs again later.
    await expect(handler(afterSemifinal)).resolves.toBeInstanceOf(RunAgainLater);
    expect(await playerSetOf(playoff.finalSlotId)).toEqual([]);

    // The box score read after the final lands later than these ratings: the waiting job is
    // dropped, and the rating run that read queues the build.
    const readAt = new Date(ratedBefore.getTime() + 60_000);
    await getPrisma().sportEventRoundMatchGame.updateMany({ where: { sportEventId: playoff.event.id }, data: { finalBoxScoreAt: readAt } });
    await expect(asJobUnit(() => handler(afterSemifinal))).resolves.toBe(DISCARD_BACKGROUND_JOB);
    expect(await playerSetOf(playoff.finalSlotId)).toEqual([]);

    const reRated = { ...afterSemifinal, ratedAt: new Date(readAt.getTime() + 60_000).toISOString() };
    await expect(asJobUnit(() => handler(reRated))).resolves.toEqual({ changedCount: 1, result: { sportEventSlotIds: [playoff.finalSlotId] } });
    expect(await playerSetOf(playoff.finalSlotId)).not.toEqual([]);
    await expect(expectSecondRunWritesNothing(() => asJobUnit(() => handler(reRated)))).resolves.toEqual({ changedCount: 0, result: { sportEventSlotIds: [] } });
  });

  it('keeps a set as built: ratings moved since leave its order, and a second run writes nothing', async () => {
    const playoff = await clutchPlayoff({ teams: 2, playersPerTeam: 3 });
    const service = calledVia(createPlayerTierSetService(integrationAdapters(), { ...integrationSettlementWiring(), domainEvents: testDomainEvents() }), viaJobUnit);
    await service.buildDue(playoff.league.id, null);
    const before = await playerSetOf(playoff.semifinalSlotId);
    // A ratings run writes every roster row a new rating, to show the built set keeps its players.
    const rosterRows = await getPrisma().sportLeagueSeasonTeamRosterPlayer.findMany({ where: { sportLeagueId: playoff.league.id }, select: { id: true } });
    await seedUnit(getPrisma(), async () => adaptersOver(getPrisma()).playerRatings.writeRatings({ writes: rosterRows.map((row) => ({ rosterRowId: row.id, rating: 5 })), ratingAsOfSeasonSlotId: null, ratedAt: new Date(), jobs: [] }));

    expect(await service.buildDue(playoff.league.id, null)).toMatchObject({ sportEventSlotIds: [] });
    expect(await playerSetOf(playoff.semifinalSlotId)).toEqual(before);
  });

  it('builds nothing for a league with no player tier profile, or a playoff still in draft', async () => {
    const unprofiled = await clutchPlayoff({ teams: 2, playersPerTeam: 2 });
    await getPrisma().sportLeague.update({ where: { id: unprofiled.league.id }, data: { playerPlatformTierProfileId: null } });
    const drafted = await clutchPlayoff({ teams: 2, playersPerTeam: 2 });
    await getPrisma().sportEvent.update({ where: { id: drafted.event.id }, data: { status: SportEventStatus.DRAFT } });
    const service = calledVia(createPlayerTierSetService(integrationAdapters(), { ...integrationSettlementWiring(), domainEvents: testDomainEvents() }), viaJobUnit);

    expect([await service.buildDue(unprofiled.league.id, null), await service.buildDue(drafted.league.id, null)]).toMatchObject([{ sportEventSlotIds: [] }, { sportEventSlotIds: [] }]);
    expect(await getPrisma().sportEventSlotTier.count({ where: { slot: { sportEventId: { in: [unprofiled.event.id, drafted.event.id] } }, setKind: TierSetKind.PLAYER } })).toBe(0);
  });

  it('holds a team set and a player set on one slot side by side, each read by its kind alone, and refuses a player valuation in a team tier', async () => {
    const playoff = await clutchPlayoff({ teams: 2, playersPerTeam: 2 });
    await getPrisma().sportEventSlotTier.createMany({ data: [1, 2].map((tierNumber) => ({ sportEventSlotId: playoff.semifinalSlotId, setKind: TierSetKind.FIELD, tierKey: `tier-${String(tierNumber)}`, tierNumber })) });
    await calledVia(createPlayerTierSetService(integrationAdapters(), { ...integrationSettlementWiring(), domainEvents: testDomainEvents() }), viaJobUnit).buildDue(playoff.league.id, null);
    const teamTier = await getPrisma().sportEventSlotTier.findFirstOrThrow({ where: { sportEventSlotId: playoff.semifinalSlotId, setKind: TierSetKind.FIELD, tierNumber: 1 } });

    expect(await getPrisma().sportEventSlotTier.groupBy({ by: ['setKind'], where: { sportEventSlotId: playoff.semifinalSlotId, tierNumber: 1 }, _count: { _all: true } }))
      .toEqual(expect.arrayContaining([{ setKind: TierSetKind.FIELD, _count: { _all: 1 } }, { setKind: TierSetKind.PLAYER, _count: { _all: 1 } }]));
    const [tiers, valuations] = [new PrismaSportEventSlotTierRepository(getAppPrisma()), new PrismaSportEventSlotParticipantValuationRepository(getAppPrisma())];
    const [teamTiers, teamValuations, playerTiers, playerValuations] = await Promise.all([
      tiers.findBySlot(playoff.semifinalSlotId, TierSetKind.FIELD),
      valuations.findBySlot(playoff.semifinalSlotId, TierSetKind.FIELD),
      tiers.findBySlot(playoff.semifinalSlotId, TierSetKind.PLAYER),
      valuations.findBySlot(playoff.semifinalSlotId, TierSetKind.PLAYER),
    ]);
    // The player set holds the profile's six tiers, its four players all in the first.
    expect([teamTiers.map((tier) => tier.tierNumber), teamValuations.length, playerTiers.length, playerValuations.length]).toEqual([[1, 2], 0, 6, 4]);
    await expect(getPrisma().sportEventSlotParticipantValuation.update({
      where: { sportEventSlotId_sportEventParticipantId: { sportEventSlotId: playoff.semifinalSlotId, sportEventParticipantId: playoff.playerRows[0]?.id ?? '' } },
      data: { sportEventSlotTierId: teamTier.id },
    })).rejects.toThrow();
  });

  it('gives a Clutch Card\'s pick room the event\'s player rows, which the field leaves out, and its first slot\'s player set to pick them from by tier', async () => {
    const playoff = await clutchPlayoff({ teams: 2, playersPerTeam: 3 });
    await calledVia(createPlayerTierSetService(integrationAdapters(), { ...integrationSettlementWiring(), domainEvents: testDomainEvents() }), viaJobUnit).buildDue(playoff.league.id, null);
    const fieldRows = new PrismaSportEventParticipantRepository(getAppPrisma());
    const semifinalDefinition = await getPrisma().sportEventSlot.findUniqueOrThrow({
      where: { id: playoff.semifinalSlotId },
      select: { seasonSlot: { select: { sportLeagueCompetitionSlotId: true } } },
    });

    const players = await fieldRows.findPlayersBySportEvent(playoff.event.id);
    const teams = await fieldRows.findBySportEvent(playoff.event.id);
    const { tiers, valuations } = await integrationTiers().roomPickSet(playoff.event.id, players, {
      coveredSlotDefinitionIds: [semifinalDefinition.seasonSlot.sportLeagueCompetitionSlotId], setKind: TierSetKind.PLAYER,
    });

    expect(new Set(players.map((row) => row.id))).toEqual(new Set(playoff.playerRows.map((row) => row.id)));
    expect(teams.some((row) => players.some((player) => player.id === row.id))).toBe(false);
    expect(tiers).toHaveLength(6);
    expect(new Set(valuations.map((row) => row.sportEventParticipantId))).toEqual(new Set(playoff.playerRows.map((row) => row.id)));
  });

  it('reads a Clutch Card\'s player rows for its leaderboard valued in the set of its first covered slot holding one, unvalued when none of its slots holds one, and the same players to score', async () => {
    const playoff = await clutchPlayoff({ teams: 2, playersPerTeam: 2 });
    await calledVia(createPlayerTierSetService(integrationAdapters(), { ...integrationSettlementWiring(), domainEvents: testDomainEvents() }), viaJobUnit).buildDue(playoff.league.id, null);
    const fieldRows = new PrismaSportEventParticipantRepository(getAppPrisma());
    const event = { sportEventId: playoff.event.id, sportLeagueId: playoff.league.id, playsField: false };
    const finalSeasonSlotId = (await getPrisma().sportEventSlot.findUniqueOrThrow({ where: { id: playoff.finalSlotId }, select: { sportLeagueSeasonCompetitionSlotId: true } })).sportLeagueSeasonCompetitionSlotId;
    const playerTierIds = new Set((await getPrisma().sportEventSlotTier.findMany({ where: { sportEventSlotId: playoff.semifinalSlotId, setKind: TierSetKind.PLAYER }, select: { id: true } })).map((tier) => tier.id));

    const valued = await fieldRows.findPlayerFieldForEvent(event, [finalSeasonSlotId, playoff.semifinalSeasonSlotId]);
    const unvalued = await fieldRows.findPlayerFieldForEvent(event, [finalSeasonSlotId]);
    const scored = await fieldRows.findScoringPlayers(playoff.event.id);

    expect(new Set(valued.map((row) => row.entry.id))).toEqual(new Set(playoff.playerRows.map((row) => row.id)));
    expect(valued.every((row) => row.valuation !== null && playerTierIds.has(row.valuation.sportEventSlotTierId ?? ''))).toBe(true);
    expect(unvalued.map((row) => row.valuation)).toEqual(playoff.playerRows.map(() => null));
    // Settlement scores the same players, whoever they are, with no set to value them in (#3985).
    expect(new Map(scored.map((row) => [row.entry.id, row.participant.name]))).toEqual(new Map(valued.map((row) => [row.entry.id, row.participant.name])));
  });

  it('lists each slot\'s player set on the event read beside its team set, locked, never the tier-set slot and with its picks per tier, and reads a slot\'s player tiers by the slot route\'s set kind, its team tiers by default (#2054)', async () => {
    const playoff = await clutchPlayoff({ teams: 2, playersPerTeam: 3 });
    await calledVia(createPlayerTierSetService(integrationAdapters(), { ...integrationSettlementWiring(), domainEvents: testDomainEvents() }), viaJobUnit).buildDue(playoff.league.id, null);
    const services = integrationSportEventServices(getAppPrisma());

    const summary = await services.sportEvents.requireReleasedSummary(playoff.event.id);
    const semifinalDefinition = await getPrisma().sportEventSlot.findUniqueOrThrow({ where: { id: playoff.semifinalSlotId }, select: { seasonSlot: { select: { sportLeagueCompetitionSlotId: true } } } });
    const covering = { coveredSlotDefinitionIds: [semifinalDefinition.seasonSlot.sportLeagueCompetitionSlotId] };
    const counts = await Promise.all([TierSetKind.PLAYER, TierSetKind.FIELD].map((setKind) => services.tiers.countTiersOfSet(playoff.event.id, { ...covering, setKind })));
    const playerSets = summary.tierSets.filter((set) => set.setKind === TierSetKind.PLAYER);
    const playerTiers = await services.tiers.listTiers(playoff.event.id, { seasonSlotId: playoff.semifinalSeasonSlotId, setKind: TierSetKind.PLAYER });
    const teamTiers = await services.tiers.listTiers(playoff.event.id, { seasonSlotId: playoff.semifinalSeasonSlotId });

    expect(playerSets.map((set) => [set.slot.id, set.tierCount])).toEqual([[playoff.semifinalSlotId, playerTiers.length], [playoff.finalSlotId, 0]]);
    expect(playerTiers.length).toBeGreaterThan(0);
    // A contest's tier count is of its own kind of set (#3988).
    expect(counts).toEqual([playerTiers.length, teamTiers.length]);
    expect(playerTiers.some((tier) => teamTiers.some((team) => team.id === tier.id))).toBe(false);
    const dto = mapSportEventToDto(summary, new Date());
    const playerDtos = dto.tierSets.filter((set) => set.setKind === TierSetKind.PLAYER);
    expect(playerDtos.map((set) => [set.isTierSetSlot, set.tiersLocked])).toEqual([[false, true], [false, true]]);
    // The built set offers a Clutch Card its picks per tier; the final's, not built yet, offers none.
    expect(playerDtos.map((set) => (set.tieredRosterChoices ?? []).length > 0)).toEqual([true, false]);
    expect(dto.tierSets.filter((set) => set.setKind === TierSetKind.FIELD).every((set) => set.tieredRosterChoices === null)).toBe(true);
  });

  it('gives each player row its tier in the named slot\'s player set on the player field read, and no tier without a slot or in a slot with no set built yet (#2054)', async () => {
    const playoff = await clutchPlayoff({ teams: 2, playersPerTeam: 3 });
    await calledVia(createPlayerTierSetService(integrationAdapters(), { ...integrationSettlementWiring(), domainEvents: testDomainEvents() }), viaJobUnit).buildDue(playoff.league.id, null);
    const reader = new PrismaSportLeaguePageReader(getAppPrisma());
    const finalSeasonSlot = await getPrisma().sportEventSlot.findUniqueOrThrow({ where: { id: playoff.finalSlotId }, select: { sportLeagueSeasonCompetitionSlotId: true } });
    const set = await playerSetOf(playoff.semifinalSlotId);

    const inSemifinal = await reader.readEventPlayerField(playoff.event.id, playoff.semifinalSeasonSlotId);
    const noSlot = await reader.readEventPlayerField(playoff.event.id);
    const inFinal = await reader.readEventPlayerField(playoff.event.id, finalSeasonSlot.sportLeagueSeasonCompetitionSlotId);

    expect(new Map(inSemifinal?.map((row) => [row.sportEventParticipantId, row.tierNumber]))).toEqual(new Map(set.map((row) => [row.sportEventParticipantId, row.tier?.tierNumber ?? null])));
    expect(inSemifinal?.every((row) => row.tierNumber !== null)).toBe(true);
    expect([noSlot, inFinal].map((rows) => rows?.every((row) => row.tierNumber === null))).toEqual([true, true]);
  });

  it('builds a set in the same statements for 2 teams as for 20', async () => {
    await expectSameStatementCount({
      seed: async (teams) => clutchPlayoff({ teams: teams % 2 === 0 ? teams : teams + 1, playersPerTeam: 2 }),
      call: (playoff) => calledVia(createPlayerTierSetService(integrationAdapters(), { ...integrationSettlementWiring(), domainEvents: testDomainEvents() }), viaJobUnit).buildDue(playoff.league.id, null).then(() => playerSetOf(playoff.semifinalSlotId)),
      rowsShown: (set) => set.length,
    });
  });
});

describe('SportEventRepository.findPlayerSetDue (#4010)', () => {
  type Playoff = Awaited<ReturnType<typeof clutchPlayoff>>;
  const due = (playoff: Playoff, ratedAsOfSeasonSlotId: string | null, now = new Date()) =>
    new PrismaSportEventRepository(getAppPrisma()).findPlayerSetDue(playoff.league.id, ratedAsOfSeasonSlotId, now);

  /** Another released event of the playoff's league, on one slot: the semifinal's definition, which the Clutch Card template lists, unless another kind is asked for. */
  async function otherEvent(playoff: Playoff, input: { slotKind?: 'SEMIFINAL' | 'QUARTERFINAL'; status?: SportEventStatus; daysAfterKickoff?: number } = {}) {
    const { event, eventSlotIds: [slotId] } = await createEventOnRoundSlots(getPrisma(), { ...playoff.edition, name: `Other ${randomUUID().slice(0, 8)}`, status: input.status ?? SportEventStatus.SCHEDULED }, [
      { slotKind: input.slotKind ?? 'SEMIFINAL', startsAt: new Date(KICKOFF.getTime() + (input.daysAfterKickoff ?? 1) * 24 * 60 * 60 * 1000) },
    ]);
    return { id: event.id, slotId };
  }

  it('answers the slot right after the rated one with the slots before it, never the rated slot nor, before that slot completes, a later one', async () => {
    const playoff = await clutchPlayoff({ teams: 2, playersPerTeam: 1 });
    const semifinal = { id: playoff.semifinalSlotId, sportEventId: playoff.event.id, earlierSeasonSlotIds: [] };

    // Nothing played: the first slot is due whatever the ratings are as of, and the final is not.
    expect([await due(playoff, null), await due(playoff, playoff.semifinalSeasonSlotId)]).toEqual([[semifinal], [semifinal]]);
    await calledVia(createPlayerTierSetService(integrationAdapters(), { ...integrationSettlementWiring(), domainEvents: testDomainEvents() }), viaJobUnit).buildDue(playoff.league.id, null);
    expect(await due(playoff, playoff.semifinalSeasonSlotId)).toEqual([]);

    await playoff.playSemifinals();
    expect(await due(playoff, null)).toEqual([]);
    expect(await due(playoff, playoff.semifinalSeasonSlotId)).toEqual([{ id: playoff.finalSlotId, sportEventId: playoff.event.id, earlierSeasonSlotIds: [playoff.semifinalSeasonSlotId] }]);
  });

  it('answers the first slot of every released event of the league still without a set, by start, and none of another league', async () => {
    const playoff = await clutchPlayoff({ teams: 2, playersPerTeam: 1 });
    const later = await otherEvent(playoff, { daysAfterKickoff: 2 });
    const sooner = await otherEvent(playoff, { daysAfterKickoff: -2 });
    await clutchPlayoff({ teams: 2, playersPerTeam: 1 });

    expect((await due(playoff, null)).map((slot) => slot.id)).toEqual([sooner.slotId, playoff.semifinalSlotId, later.slotId]);
  });

  it('leaves out an event that is a draft, completed or cancelled, a slot no player-pick template lists, a slot whose lock has passed and a cancelled slot', async () => {
    const playoff = await clutchPlayoff({ teams: 2, playersPerTeam: 1 });
    for (const status of [SportEventStatus.DRAFT, SportEventStatus.COMPLETED, SportEventStatus.CANCELLED]) await otherEvent(playoff, { status });
    await otherEvent(playoff, { slotKind: 'QUARTERFINAL' });
    const locked = await otherEvent(playoff);
    const cancelled = await otherEvent(playoff);
    const now = new Date();
    await getPrisma().sportLeagueSeasonCompetitionSlot.updateMany({ where: { eventSlot: { sportEventId: locked.id } }, data: { locksAt: now, lockSource: 'START_TIME' } });
    await getPrisma().sportLeagueSeasonCompetitionSlot.updateMany({ where: { eventSlot: { sportEventId: cancelled.id } }, data: { status: SeasonSlotStatus.CANCELLED } });

    expect((await due(playoff, null, now)).map((slot) => slot.id)).toEqual([playoff.semifinalSlotId]);
  });

  it('building a slot\'s player tier set reads no other event of the league: the build loads the event due a set alone, in the same statements beside ten events whose set is built as beside none', async () => {
    const build = async (otherEvents: number) => {
      const playoff = await clutchPlayoff({ teams: 2, playersPerTeam: 1 });
      for (let index = 0; index < otherEvents; index += 1) {
        const built = await otherEvent(playoff);
        await getPrisma().sportEventSlotTier.create({ data: { sportEventSlotId: built.slotId, setKind: TierSetKind.PLAYER, tierKey: 'tier-1', tierNumber: 1 } });
      }
      const { client, eventIdsLoaded } = watchingEventsLoaded(getAppPrisma());
      const service = calledVia(createPlayerTierSetService(integrationAdapters(client), { ...integrationSettlementWiring(), domainEvents: testDomainEvents() }), viaJobUnit);
      const { result, statements } = await recordStatements(() => service.buildDue(playoff.league.id, null));
      expect(result.sportEventSlotIds).toEqual([playoff.semifinalSlotId]);
      expect(eventIdsLoaded).toEqual([playoff.event.id]);
      return statements.map(({ sql }) => statementShape(sql));
    };

    expect(await build(10)).toEqual(await build(0));
  });
});

describe('The player tier set store (#2030)', () => {
  /** The store over the semifinal of a 2-team playoff, and a write of its set: one tier, the first player in it and the second in none. */
  async function storeOverSemifinal() {
    const playoff = await clutchPlayoff({ teams: 2, playersPerTeam: 1 });
    const slot = { id: playoff.semifinalSlotId, sportEventId: playoff.event.id, seasonSlotId: playoff.semifinalSeasonSlotId, slotDefinitionId: 'unused', seasonSlotStatus: SeasonSlotStatus.SCHEDULED, holdsTierSet: false, isTierSetSlot: false, holdsPlayerSet: true, tierLayout: null, pricing: null };
    const [first, second] = playoff.playerRows.map((row) => row.id);
    const input = {
      slot,
      tiers: [{ tierKey: 'tier-1', tierNumber: 1 }],
      placements: [
        { sportEventParticipantId: first, tierNumber: 1, tierOrderIndex: 1, source: ValuationSource.AUTO_RATING },
        { sportEventParticipantId: second, tierNumber: null, tierOrderIndex: 2, source: ValuationSource.AUTO_RATING },
      ],
      // What follows the set being built, written with it (#3921).
      jobs: [eventPagesClearJob(SYSTEM_START)],
    };
    return { playoff, input, store: new PrismaPlayerTierSetRepository(getAppPrisma()) };
  }

  it('asks nothing for no slots, and names a slot as built once its set is written, a player placed in no tier kept in the set untiered', async () => {
    const { playoff, input, store } = await storeOverSemifinal();

    expect(await store.findBuiltSlotIds([])).toEqual(new Set());
    expect(await store.writeSet(input)).toBe(true);
    expect(await store.findBuiltSlotIds([playoff.semifinalSlotId, playoff.finalSlotId])).toEqual(new Set([playoff.semifinalSlotId]));
    expect((await playerSetOf(playoff.semifinalSlotId)).map((row) => row.tier?.tierNumber ?? null)).toEqual([1, null]);
  });

  it('answers false to a second write of a slot\'s set, leaving the first as written, and throws a write naming a field row that does not exist', async () => {
    const { playoff, input, store } = await storeOverSemifinal();
    const clears = () => getPrisma().backgroundJob.count({ where: { type: BackgroundJobType.CLEAR_EVENT_PAGES } });
    await getPrisma().backgroundJob.deleteMany({ where: { type: BackgroundJobType.CLEAR_EVENT_PAGES } });
    await store.writeSet(input);
    const written = await playerSetOf(playoff.semifinalSlotId);
    const clearedOnce = await clears();
    await getPrisma().backgroundJob.deleteMany({ where: { type: BackgroundJobType.CLEAR_EVENT_PAGES } });

    expect(await store.writeSet(input)).toBe(false);
    expect(await playerSetOf(playoff.semifinalSlotId)).toEqual(written);
    // The set's jobs land with it, and a refused second write writes none (#3921).
    expect([clearedOnce, await clears()]).toEqual([1, 0]);
    await expect(store.writeSet({
      ...input,
      slot: { ...input.slot, id: playoff.finalSlotId },
      placements: [{ sportEventParticipantId: randomUUID(), tierNumber: 1, tierOrderIndex: 1, source: ValuationSource.AUTO_RATING }],
    })).rejects.toThrow();
    expect(await store.findBuiltSlotIds([playoff.finalSlotId])).toEqual(new Set());
  });
});

describe('The league\'s player tier profile, as seeded (#2030)', () => {
  it('orders the seeded Clutch Card stars by rating first, and every league with an active player-pick template names a profile that does', async () => {
    const prisma = getPrisma();
    const stars = await prisma.platformTierProfile.findUniqueOrThrow({ where: { code: 'CLUTCH_CARD_STARS' }, select: { type: true, tierCount: true, tierSize: true, lastTier: true, sources: { orderBy: { orderIndex: 'asc' }, select: { basis: true } } } });
    const offering = await prisma.sportLeague.findMany({
      where: { displayOrder: { not: null }, contestConfigTemplates: { some: { active: true, contestType: ContestType.CLUTCH_CARD } } },
      select: { name: true, playerPlatformTierProfile: { select: { sources: { orderBy: { orderIndex: 'asc' }, take: 1, select: { basis: true } } } } },
    });

    expect(stars).toEqual({ type: 'EQUAL_GROUPS', tierCount: 6, tierSize: 5, lastTier: 'ALL_REMAINING', sources: [{ basis: 'RATING' }] });
    expect(offering.filter((league) => league.playerPlatformTierProfile?.sources[0]?.basis !== 'RATING').map((league) => league.name)).toEqual([]);
  });
});

describe('BUILD_PLAYER_TIER_SETS job', () => {
  it('[run-twice] a second build of the same release builds no slot again and writes no tier or valuation', async () => {
    const playoff = await clutchPlayoff({ teams: 2, playersPerTeam: 3 });
    const handler = buildPlayerTierSetsJobHandler(calledVia(createPlayerTierSetService(integrationAdapters(), { ...integrationSettlementWiring(), domainEvents: testDomainEvents() }), viaJobHandler));
    const payload = { of: 'FIRST_SLOTS' as const, sportLeagueId: playoff.league.id };

    await expect(handler(payload)).resolves.toEqual({ changedCount: 1, result: { sportEventSlotIds: [playoff.semifinalSlotId] } });

    await expect(expectSecondRunWritesNothing(() => handler(payload))).resolves.toEqual({ changedCount: 0, result: { sportEventSlotIds: [] } });
  });
});
