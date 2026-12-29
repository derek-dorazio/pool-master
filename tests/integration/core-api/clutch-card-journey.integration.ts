import { testDomainEvents } from '../../support/domain-events';
/**
 * A Clutch Card end to end over HTTP against real Postgres (#2030, #2681): a commissioner makes a
 * Clutch Card from their sport league's setup on a released playoff, opens it once the semifinal's
 * player tier set is built, a member enters and picks one player from each tier, the feed's box
 * score sync writes the semifinals' box scores, the leaderboard adds each picked player's composite
 * score, and the contest settles when the semifinal completes. Only the event's fixture rows (what
 * the sync and the roster sync would write) are inserted, and only the provider's box score answer
 * is stood in for; everything else goes through the routes, the sync and the app's own jobs. No
 * mocks of the database.
 */
import { expect } from '@jest/globals';
import { automaticResettlesDueNow } from '../../support/automatic-resettle';
import { randomUUID } from 'node:crypto';
import { ContestStatus, ContestType, ParticipantType, ProviderCode, ProviderSyncFindingKind, ProviderSyncFindingStatus, ScoringDefinition, SeasonSlotStatus, Sport, SportEventStatus, SportStat, TemplateCoverageMode, TierSetKind, ValuationSource } from '@poolmaster/shared/domain';
import { adaptersOver, seedUnit } from '../../support/adapters-over';
import { API_ROUTES } from '@poolmaster/shared/api-routes';
import { type ContestResponse, type ContestEntryResponse, type LeagueContextResponse, type ContestLeaderboardResponse } from '@poolmaster/shared/dto';
import { zErrorEnvelope } from '@poolmaster/contract/sdk/schemas';
import { PrismaSportEventRoundMatchRepository } from '../../../packages/core-api/src/adapters/prisma-match-repositories';
import { PrismaUnitOfWork } from '../../../packages/core-api/src/adapters/prisma-unit-of-work';
import { PrismaSportLeagueRepository } from '../../../packages/core-api/src/adapters/prisma-sport-catalog-repositories';
import { JOB_UNIT_OF_WORK } from '../../../packages/core-api/src/core/unit-of-work';
import type { ProviderPlayerGameStats } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { GameBoxScoreSync } from '../../../packages/core-api/src/modules/ingestion/stats/game-box-score-sync';
import { readingThenWriting } from '../../support/fetch-then-write';
import { calledVia, viaJobHandler } from '../../support/in-memory-background-jobs';
import { eventsReadBy } from '../../support/event-read-id';
import { rowLocksOver } from '../../support/lock-code';
import { createPlayerTierSetService } from '../../../packages/core-api/src/modules/events/wiring';
import { createEventOnRoundSlots, freshEventEdition } from '../../support/event-edition';
import { passSlotKickoffs } from '../../support/clock-passes';
import { expectDefined } from '../../support/expect-defined';
import { syncLeagueTo } from '../../support/league-sync';
import { createMatchRow } from '../../support/match-rows';
import { contestOnEvents } from '../../support/contest-rows';
import { newRulesConfigurationId } from '../../support/rules-configuration';
import { newScoringConfigurationId } from '../../support/scoring-configuration';
import { COVERING_TEMPLATE_KEY } from '../../support/sync-slots';
import { insertTestSportLeague } from '../../support/test-sport-league';
import { scoreOfText } from '../../support/score-text';
import { integrationOwners,
  buildCreateLeaguePayload,
  cleanupTestData,
  createTestUser,
  drainBackgroundJobs,
  getApp,
  getAppPrisma, getPrisma,
  integrationSettlementWiring,
  integrationAdminSlotStatuses,
  setupIntegrationTests,
  teardownIntegrationTests,
  type TestUserResult,
  withoutJsonBodyHeaders, integrationAdapters, integrationBoxScoreScoring, integrationSyncFindings } from '../helpers';
import { createSlottedEvent } from '../../support/slotted-events';

const YEAR = 2026;
const TEAMS = 4;
/** Enough players that each of the six star tiers holds some: five in each of the first five, the rest in the last. */
const PLAYERS_PER_TEAM = 8;
/** The REDZONE composite: a point a reception and a point per ten receiving yards. */
const SCORING_PROFILE = 'REDZONE';

let providerHadPlayerStats = false;

beforeAll(async () => {
  await setupIntegrationTests();
  const provider = await getPrisma().provider.findFirstOrThrow({ where: { code: ProviderCode.BALLDONTLIE }, select: { hasPlayerStats: true } });
  providerHadPlayerStats = provider.hasPlayerStats;
  // The Clutch Card is offered only where the league's provider sends player stats (#2030).
  await getPrisma().provider.updateMany({ where: { code: ProviderCode.BALLDONTLIE }, data: { hasPlayerStats: true } });
});
afterAll(async () => {
  // The provider row is seeded by migration and shared by every suite: put its flag back.
  await getPrisma().provider.updateMany({ where: { code: ProviderCode.BALLDONTLIE }, data: { hasPlayerStats: providerHadPlayerStats } });
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/**
 * A released football playoff of a synced league that offers the Clutch Card: a semifinal, where
 * team 0 beats team 1 and team 2 beats team 3 a week from now, and a final; the league's own
 * Clutch Card setup covering one of them, picking one player a tier with the best 4 counting.
 * Each team has eight rostered, rated players with a row on the event (as the field sync writes
 * them); a player's rating falls with their index, so the tiers are known. With `offered` false
 * the league names no player tier profile, so it does not offer the Clutch Card. `coverageMode`
 * FROM_SLOT makes the setup a whole-playoff card from the starting slot to the final.
 */
async function clutchPlayoff({ offered = true, coverageMode = TemplateCoverageMode.ONE_SLOT }: { offered?: boolean; coverageMode?: TemplateCoverageMode } = {}) {
  const prisma = getPrisma();
  const kickoff = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  const league = await insertTestSportLeague(prisma, { sport: Sport.FOOTBALL, name: `Clutch Journey ${randomUUID().slice(0, 8)}`, championshipYear: YEAR });
  await syncLeagueTo(prisma, league.id, 'nfl');
  const [scoring, rating, stars] = await Promise.all([
    prisma.platformScoringProfile.findUniqueOrThrow({ where: { code: SCORING_PROFILE }, select: { id: true } }),
    prisma.platformRatingProfile.findUniqueOrThrow({ where: { code: 'STANDARD' }, select: { id: true } }),
    prisma.platformTierProfile.findUniqueOrThrow({ where: { code: 'CLUTCH_CARD_STARS' }, select: { id: true } }),
  ]);
  await prisma.sportLeague.update({ where: { id: league.id }, data: { platformScoringProfileId: scoring.id, platformRatingProfileId: rating.id, playerPlatformTierProfileId: offered ? stars.id : null } });
  const edition = await freshEventEdition(prisma, { sport: Sport.FOOTBALL, sportLeagueId: league.id, championshipYear: YEAR });
  // The semifinals at kickoff and the final a week later, a round in each.
  const { event, eventSlotIds: [semifinalSlotId, finalSlotId] } = await createEventOnRoundSlots(prisma, { ...edition, name: `Playoffs ${randomUUID().slice(0, 8)}`, status: SportEventStatus.SCHEDULED }, [
    { slotKind: 'SEMIFINAL', startsAt: kickoff },
    { slotKind: 'FINAL', isNeutralSite: true, startsAt: new Date(kickoff.getTime() + 7 * 24 * 60 * 60 * 1000) },
  ]);
  const eventSlots = await prisma.sportEventSlot.findMany({ where: { sportEventId: event.id }, select: { id: true, sportLeagueSeasonCompetitionSlotId: true, seasonSlot: { select: { sportLeagueCompetitionSlotId: true } } } });
  const seasonSlotOf = (eventSlotId: string) => expectDefined(eventSlots.find((slot) => slot.id === eventSlotId)).sportLeagueSeasonCompetitionSlotId;

  const template = await prisma.contestConfigTemplate.create({
    data: {
      scoringConfigurationId: await newScoringConfigurationId(prisma, { scoringDefinition: ScoringDefinition.COMPOSITE_TOTAL, settings: {} }),
      sportLeagueId: league.id, contestType: ContestType.CLUTCH_CARD, templateKey: COVERING_TEMPLATE_KEY, name: 'Clutch Card',
      description: 'A test Clutch Card setup.', sortOrder: 1, coverageMode, active: true,
      rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.CLUTCH_CARD, picksPerTier: 1, countedScores: 4 }),
    },
    select: { id: true },
  });
  await prisma.contestConfigTemplateSlot.createMany({
    data: eventSlots.map((slot) => ({ sportLeagueId: league.id, templateId: template.id, sportLeagueCompetitionSlotId: slot.seasonSlot.sportLeagueCompetitionSlotId })),
  });

  const teams = await prisma.sportLeagueParticipant.createManyAndReturn({
    data: Array.from({ length: TEAMS }, (_, index) => ({ sportLeagueId: league.id, name: `Team ${String(index)}`, participantType: ParticipantType.TEAM })),
    select: { id: true },
  });
  const teamRows = await prisma.sportEventParticipant.createManyAndReturn({ data: teams.map((team) => ({ sportEventId: event.id, participantId: team.id })), select: { id: true, participantId: true } });
  const teamRowOf = (index: number) => expectDefined(teamRows.find((row) => row.participantId === teams[index]?.id)).id;
  // Each team's, player's and Game's feed id, which a box score line names them by (#2340).
  const feedTag = randomUUID().slice(0, 8);
  const provider = await prisma.provider.findUniqueOrThrow({ where: { code: ProviderCode.BALLDONTLIE }, select: { id: true } });
  const teamFeedIdOf = (index: number) => `${feedTag}-team-${String(index)}`;
  const playerFeedIdOf = (team: number, index: number) => `${feedTag}-player-${String(team)}-${String(index)}`;
  await prisma.sportLeagueParticipantProviderMapping.createMany({
    data: teams.map((team, index) => ({ participantId: team.id, sportLeagueId: league.id, participantType: ParticipantType.TEAM, providerId: provider.id, externalId: teamFeedIdOf(index) })),
  });
  const players = await prisma.sportLeagueParticipant.createManyAndReturn({
    data: teams.flatMap((_team, teamIndex) => Array.from({ length: PLAYERS_PER_TEAM }, (_, index) => ({
      sportLeagueId: league.id, name: `Player ${String(teamIndex)}-${String(index)}`, participantType: ParticipantType.INDIVIDUAL,
    }))),
    select: { id: true, name: true },
  });
  const teamIndexOf = (playerIndex: number) => Math.floor(playerIndex / PLAYERS_PER_TEAM);
  await prisma.sportLeagueParticipantProviderMapping.createMany({
    data: players.map((player, index) => ({
      participantId: player.id, sportLeagueId: league.id, participantType: ParticipantType.INDIVIDUAL, providerId: provider.id,
      externalId: playerFeedIdOf(teamIndexOf(index), index % PLAYERS_PER_TEAM),
    })),
  });
  const playerRows = await prisma.sportEventParticipant.createManyAndReturn({
    data: players.map((player, index) => ({ sportEventId: event.id, participantId: player.id, teamSportEventParticipantId: teamRowOf(teamIndexOf(index)) })),
    select: { id: true, participantId: true },
  });
  const seasonTeams = await prisma.sportLeagueSeasonTeam.createManyAndReturn({
    data: teams.map((team) => ({ sportLeagueId: league.id, sportLeagueSeasonId: edition.sportLeagueSeasonId, participantId: team.id })),
    select: { id: true, participantId: true },
  });
  const position = await prisma.sportLeaguePosition.create({ data: { sportLeagueId: league.id, code: 'WR', displayOrder: 1, isFieldEligible: true, baselineRating: 10 } });
  await prisma.sportLeagueSeasonTeamRosterPlayer.createMany({
    data: players.map((player, index) => ({
      sportLeagueId: league.id, sportLeagueSeasonId: edition.sportLeagueSeasonId, participantId: player.id,
      seasonTeamId: expectDefined(seasonTeams.find((row) => row.participantId === teams[teamIndexOf(index)]?.id)).id,
      sportLeaguePositionId: position.id, lastSeenAt: new Date(), rating: 1000 - index,
    })),
  });

  // The semifinals, as the feed will settle them: team 0 beats team 1, team 2 beats team 3.
  const semifinalRound = await prisma.sportEventRound.findUniqueOrThrow({ where: { sportEventId_roundNumber: { sportEventId: event.id, roundNumber: 1 } } });
  const games: StatGame[] = [];
  for (let pair = 0; pair < TEAMS / 2; pair += 1) {
    const providerGameId = `${feedTag}-semifinal-${String(pair + 1)}`;
    const match = await createMatchRow(prisma, {
      sportEventId: event.id, sportEventRoundId: semifinalRound.id, sportEventSlotId: semifinalSlotId, matchNumber: pair + 1,
      teams: [teamRowOf(pair * 2), teamRowOf(pair * 2 + 1)], isNeutralSite: false, scheduledDate: kickoff, result: { scores: [24, 17], winnerSideNumber: 1 },
      providerMapping: { providerCode: ProviderCode.BALLDONTLIE, externalId: providerGameId },
    });
    const game = await prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventRoundMatchId: match.id }, select: { id: true } });
    games.push({ gameId: game.id, providerGameId });
  }
  /** Player `index` of team `team`: their participant, event row and the feed ids a box score line names them by. */
  const player = (team: number, index: number) => {
    const participant = expectDefined(players[team * PLAYERS_PER_TEAM + index]);
    return {
      participantId: participant.id, name: participant.name, rowId: expectDefined(playerRows.find((row) => row.participantId === participant.id)).id,
      playerExternalId: playerFeedIdOf(team, index), teamExternalId: teamFeedIdOf(team),
    };
  };
  return {
    league, event, edition, templateId: template.id, games, player, teamRowOf, position, seasonTeams, kickoff, feedTag,
    semifinalSlotId, finalSlotId,
    semifinalSeasonSlotId: seasonSlotOf(semifinalSlotId), finalSeasonSlotId: seasonSlotOf(finalSlotId),
  };
}

/**
 * The box score sync's read and write of the playoff's Games (#2026), with only the provider's
 * answer stood in for: each Game's lines as given, a player's line rewriting only their own rows.
 */
async function feedBoxScores(playoff: Playoff, boxScores: readonly [StatGame, StatLine[]][]) {
  const appPrisma = getAppPrisma();
  const lines: ProviderPlayerGameStats[] = boxScores.flatMap(([game, gameLines]) => gameLines.map((line) => ({ ...line, providerGameId: game.providerGameId })));
  const sync = calledVia(readingThenWriting(new GameBoxScoreSync({
    mappings: integrationAdapters().participantProviderMappings, playerPickContests: integrationAdapters().playerPickContests,
    years: integrationAdapters().championshipYears,
    now: () => new Date(),
    sportLeagues: new PrismaSportLeagueRepository(appPrisma, rowLocksOver(appPrisma)),
    sportEvents: eventsReadBy(playoff.feedTag),
    boxScoreSource: { listBoxScores: async () => lines },
    stats: integrationOwners(appPrisma).events.gamePlayerStats,
    overrides: integrationAdapters(appPrisma).adminOverrides,
    findings: integrationSyncFindings(appPrisma),
    ...integrationBoxScoreScoring(appPrisma),
  }), new PrismaUnitOfWork(appPrisma, JOB_UNIT_OF_WORK)), viaJobHandler);
  const result = await sync.syncGames(playoff.league.id, playoff.event.id, boxScores.map(([game]) => game.gameId));
  expect(result.planHasStats).toBe(true);
}

async function commissionerLeague() {
  const commissioner = await createTestUser({ displayName: 'Clutch Commissioner' });
  const created = await getApp().inject({ method: 'POST', url: API_ROUTES.leagues.create, headers: commissioner.headers, payload: buildCreateLeaguePayload(`Clutch Pool ${randomUUID().slice(0, 8)}`) });
  expect(created.statusCode).toBe(201);
  return { commissioner, leagueId: created.json<LeagueContextResponse>().league.id };
}

function createContest(viewer: TestUserResult, leagueId: string, body: Record<string, unknown>) {
  return getApp().inject({ method: 'POST', url: `/api/v1/leagues/${leagueId}/contests/`, headers: viewer.headers, payload: body });
}

const errorCode = (response: { json: () => unknown }) => zErrorEnvelope.parse(response.json()).error.code;

/** A Game of the playoff and the id its provider names it by. */
interface StatGame { gameId: string; providerGameId: string }
/** A box score line as the provider sends it, but for the Game it is read with. */
type StatLine = Omit<ProviderPlayerGameStats, 'providerGameId'>;

type Playoff = Awaited<ReturnType<typeof clutchPlayoff>>;
type PlayerRef = ReturnType<Playoff['player']>;

/**
 * One player from each of the six tiers. Ratings fall across the teams in order (team 0's eight,
 * then team 1's), so tier n holds the five players ranked 5(n-1)+1 to 5n, and the last tier the
 * rest: ranks 1, 10, 15, 20, 25 and 32 fall in tiers 1 to 6. Teams 1 and 3 lose their semifinals.
 */
const lineupOf = (playoff: Playoff): PlayerRef[] => [playoff.player(0, 0), playoff.player(1, 1), playoff.player(1, 6), playoff.player(2, 3), playoff.player(3, 0), playoff.player(3, 7)];

/** A box score line of receptions and receiving yards, which REDZONE scores as a point a catch and a point per ten yards. */
const catches = (who: PlayerRef, receptions: number, yards: number): StatLine => ({
  playerExternalId: who.playerExternalId, playerName: who.name, teamExternalId: who.teamExternalId,
  stats: [{ stat: SportStat.RECEPTIONS, value: receptions }, { stat: SportStat.RECEIVING_YARDS, value: yards }],
});

/** The semifinals' box scores: 6+8 = 14, 2+1 = 3, 5+5 = 10, 1+0 = 1, 4+3 = 7, 3+2 = 5 for the lineup in order. */
const semifinalBoxScores = (playoff: Playoff): [StatGame, StatLine[]][] => {
  const [gameOne, gameTwo] = playoff.games;
  return [
    [expectDefined(gameOne), [catches(playoff.player(0, 0), 6, 80), catches(playoff.player(1, 1), 2, 10), catches(playoff.player(1, 6), 5, 50)]],
    [expectDefined(gameTwo), [catches(playoff.player(2, 3), 1, 0), catches(playoff.player(3, 0), 4, 30), catches(playoff.player(3, 7), 3, 20)]],
  ];
};

/**
 * A Clutch Card a commissioner made from the league's setup at `startingSlotId` and opened once the
 * semifinal's stars are tiered (as a released event's player tier set build does), with one entry
 * of theirs; and the calls a test makes on it.
 */
async function openedCard(playoff: Playoff, startingSlotId = playoff.semifinalSeasonSlotId) {
  const { commissioner, leagueId } = await commissionerLeague();
  const rootAdmin = await createTestUser({ isRootAdmin: true });
  const app = getApp();
  await calledVia(createPlayerTierSetService(integrationAdapters(), { ...integrationSettlementWiring(), domainEvents: testDomainEvents() }), viaJobHandler).buildDue(playoff.league.id, null);

  const created = await createContest(commissioner, leagueId, {
    name: 'Clutch Card', sportEventIds: [playoff.event.id], contestType: ContestType.CLUTCH_CARD, templateId: playoff.templateId, startingSlotId,
  });
  expect([created.statusCode, created.body]).toEqual([201, expect.any(String)]);
  const contestId = created.json<ContestResponse>().contest.id;
  const opened = await app.inject({ method: 'POST', url: `/api/v1/leagues/${leagueId}/contest-management/contests/${contestId}/open`, headers: withoutJsonBodyHeaders(commissioner.headers) });
  expect([opened.statusCode, opened.body]).toEqual([200, expect.any(String)]);
  const entered = await app.inject({ method: 'POST', url: `/api/v1/contests/${contestId}/entries/me`, headers: withoutJsonBodyHeaders(commissioner.headers) });
  expect([entered.statusCode, entered.body]).toEqual([201, expect.any(String)]);
  const entryId = entered.json<ContestEntryResponse>().entry.id;

  const pick = (rowId: string) => app.inject({ method: 'PUT', url: `/api/v1/selections/${contestId}/entries/${entryId}/picks/${rowId}`, headers: withoutJsonBodyHeaders(commissioner.headers) });
  return {
    commissioner, leagueId, rootAdmin, contestId, entryId, pick,
    /** Picks each player, one request a pick as the pick room sends them, and submits the entry. */
    async pickAndSubmit(lineup: readonly PlayerRef[]) {
      for (const player of lineup) {
        const picked = await pick(player.rowId);
        expect([player.name, picked.statusCode, picked.statusCode === 200 ? '' : picked.body]).toEqual([player.name, 200, '']);
      }
      const contestRead = await app.inject({ method: 'GET', url: `/api/v1/contests/${contestId}`, headers: commissioner.headers });
      const entrySlotId = expectDefined(contestRead.json<ContestResponse>().contest.coveredSlots[0]).entrySlotId;
      const submitted = await app.inject({ method: 'POST', url: `/api/v1/selections/${contestId}/entries/${entryId}/slots/${entrySlotId}/submit`, headers: withoutJsonBodyHeaders(commissioner.headers) });
      expect([submitted.statusCode, submitted.body]).toEqual([200, expect.any(String)]);
    },
    /** The feed's box score sync reads each Game's lines, as its provider answers them, and writes them; then the app's jobs run. */
    async enterBoxScores(boxScores: readonly [StatGame, StatLine[]][]) {
      await feedBoxScores(playoff, boxScores);
      await drainBackgroundJobs();
    },
    /** Moves a Season slot of the playoff on, as the feed's slot status would, then the app's jobs run. */
    async moveSlot(seasonSlotId: string, toStatus: SeasonSlotStatus) {
      // Play begins once the clock passes the slot's kickoffs: its card goes live at their lock (#3078).
      if (toStatus === SeasonSlotStatus.IN_PROGRESS) await passSlotKickoffs(getPrisma(), playoff.event.id, seasonSlotId);
      await integrationAdminSlotStatuses().setSlotStatus({ sportEventId: playoff.event.id, seasonSlotId, toStatus, actorUserId: rootAdmin.user.id });
      await drainBackgroundJobs();
    },
    /** The entry's total on the live leaderboard. */
    async liveTotal() {
      const live = await app.inject({ method: 'GET', url: `/api/v1/contests/${contestId}/leaderboard`, headers: commissioner.headers });
      expect(live.statusCode).toBe(200);
      return scoreOfText(expectDefined(live.json<ContestLeaderboardResponse>().entries.find((entry) => entry.entryId === entryId)).totalScoreText);
    },
    /** An entry's frozen total and place: the commissioner's unless another is named. */
    async frozen(contestEntryId = entryId) {
      const standing = await getPrisma().contestEntryStanding.findUniqueOrThrow({ where: { contestEntryId }, select: { totalScore: true, displayPosition: true } });
      return [Number(standing.totalScore), standing.displayPosition];
    },
    async status() {
      const read = await app.inject({ method: 'GET', url: `/api/v1/contests/${contestId}`, headers: commissioner.headers });
      return read.json<ContestResponse>().contest.status;
    },
  };
}

/**
 * A second member of the card's pool, with a team of their own (as joining by the league's link
 * leaves them), whose entry picks `lineup` and is submitted.
 */
async function memberEntry(card: Awaited<ReturnType<typeof openedCard>>, lineup: readonly PlayerRef[]) {
  const prisma = getPrisma();
  const member = await createTestUser({ displayName: 'Clutch Rival' });
  await prisma.leagueMembership.create({ data: { leagueId: card.leagueId, userId: member.user.id, role: 'MEMBER', status: 'ACTIVE', joinedAt: new Date() } });
  const squad = await prisma.squad.create({ data: { leagueId: card.leagueId, createdBy: member.user.id, name: 'Rival Team' }, select: { id: true } });
  await prisma.squadMembership.create({ data: { leagueId: card.leagueId, squadId: squad.id, userId: member.user.id, status: 'ACTIVE', joinedAt: new Date() } });
  const app = getApp();
  const entered = await app.inject({ method: 'POST', url: `/api/v1/contests/${card.contestId}/entries/me`, headers: withoutJsonBodyHeaders(member.headers) });
  expect([entered.statusCode, entered.body]).toEqual([201, expect.any(String)]);
  const entryId = entered.json<ContestEntryResponse>().entry.id;
  for (const player of lineup) {
    const picked = await app.inject({ method: 'PUT', url: `/api/v1/selections/${card.contestId}/entries/${entryId}/picks/${player.rowId}`, headers: withoutJsonBodyHeaders(member.headers) });
    expect([player.name, picked.statusCode, picked.statusCode === 200 ? '' : picked.body]).toEqual([player.name, 200, '']);
  }
  const contestRead = await app.inject({ method: 'GET', url: `/api/v1/contests/${card.contestId}`, headers: member.headers });
  const entrySlotId = expectDefined(contestRead.json<ContestResponse>().contest.coveredSlots[0]).entrySlotId;
  const submitted = await app.inject({ method: 'POST', url: `/api/v1/selections/${card.contestId}/entries/${entryId}/slots/${entrySlotId}/submit`, headers: withoutJsonBodyHeaders(member.headers) });
  expect([submitted.statusCode, submitted.body]).toEqual([200, expect.any(String)]);
  return { member, entryId };
}

describe('a Clutch Card through the API (#2030)', () => {
  it('is made from the league\'s setup on the semifinal, opened once its stars are tiered, picked one player a tier, scored by each player\'s composite from the box scores with the best 4 counting, and settled when the semifinal completes', async () => {
    const playoff = await clutchPlayoff();
    const card = await openedCard(playoff);

    const set = await getPrisma().sportEventSlotParticipantValuation.findMany({
      where: { setKind: TierSetKind.PLAYER, slot: { sportEventId: playoff.event.id } },
      select: { sportEventParticipantId: true, tier: { select: { tierNumber: true } } },
    });
    const tierOf = (rowId: string) => set.find((row) => row.sportEventParticipantId === rowId)?.tier?.tierNumber ?? null;
    const lineup = lineupOf(playoff);
    expect(lineup.map((pick) => tierOf(pick.rowId))).toEqual([1, 2, 3, 4, 5, 6]);
    await card.pickAndSubmit(lineup);

    // The semifinals are played and their box scores entered. The best 4 count: 14 + 10 + 7 + 5 = 36.
    await card.enterBoxScores(semifinalBoxScores(playoff));
    await card.moveSlot(playoff.semifinalSeasonSlotId, SeasonSlotStatus.IN_PROGRESS);
    expect(await card.liveTotal()).toBe(36);

    await card.moveSlot(playoff.semifinalSeasonSlotId, SeasonSlotStatus.COMPLETED);
    expect(await card.status()).toBe(ContestStatus.COMPLETED);
    expect(await card.frozen()).toEqual([36, '1']);
  });

  it('refuses a pick of a team\'s row, and of a player tiered only in another covered slot\'s set, picking only from its first covered slot\'s player set', async () => {
    const playoff = await clutchPlayoff();
    const card = await openedCard(playoff);
    // A player rostered after the semifinal's set was built, tiered only in the final's player set.
    const prisma = getPrisma();
    const late = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: playoff.league.id, name: 'Late Signing', participantType: ParticipantType.INDIVIDUAL }, select: { id: true } });
    // The late signing joins team 0's field as the player field sync adds a rostered player, and the
    // final's player set is written as its build writes one (the build itself waits on the
    // semifinals' final box scores, a run this pick refusal does not make): the late signing alone, in its first tier.
    const adapters = adaptersOver(prisma);
    await seedUnit(prisma, () => adapters.sportEventParticipants.writePlayerRows({ sportEventId: playoff.event.id, created: [{ participantId: late.id, teamSportEventParticipantId: playoff.teamRowOf(0) }], moved: [], withdrawn: [] }, []));
    const lateRow = await prisma.sportEventParticipant.findUniqueOrThrow({ where: { sportEventId_participantId: { sportEventId: playoff.event.id, participantId: late.id } }, select: { id: true } });
    await expect(adapters.playerTierSets.writeSet({
      slot: { id: playoff.finalSlotId, sportEventId: playoff.event.id },
      tiers: [{ tierKey: 'final-1', tierNumber: 1 }],
      placements: [{ sportEventParticipantId: lateRow.id, tierNumber: 1, tierOrderIndex: 1, source: ValuationSource.AUTO_RATING }],
      jobs: [],
    })).resolves.toBe(true);

    const team = await card.pick(playoff.teamRowOf(0));
    const otherSet = await card.pick(lateRow.id);

    expect([team.statusCode, errorCode(team)]).toEqual([400, 'PARTICIPANT_NOT_SELECTABLE']);
    expect([otherSet.statusCode, errorCode(otherSet)]).toEqual([400, 'TIER_MISSING']);
    await expect(prisma.contestEntryPick.count({ where: { entryId: card.entryId } })).resolves.toBe(0);
  });

  it('adds nothing more for a player whose team is out: a whole-playoff card scores the final\'s Games for the winners\' players only, and a final box score line for a beaten team\'s player writes nothing and raises BOX_SCORE_PLAYER_NOT_IN_GAME', async () => {
    const playoff = await clutchPlayoff({ coverageMode: TemplateCoverageMode.FROM_SLOT });
    const card = await openedCard(playoff);
    await card.pickAndSubmit(lineupOf(playoff));
    await card.enterBoxScores(semifinalBoxScores(playoff));
    await card.moveSlot(playoff.semifinalSeasonSlotId, SeasonSlotStatus.IN_PROGRESS);
    await card.moveSlot(playoff.semifinalSeasonSlotId, SeasonSlotStatus.COMPLETED);
    // Through the semifinals, the best 4 of 14, 3, 10, 1, 7, 5.
    expect(await card.liveTotal()).toBe(36);

    // The final: team 0 against team 2. Teams 1 and 3 are out.
    const prisma = getPrisma();
    const finalRound = await prisma.sportEventRound.findUniqueOrThrow({ where: { sportEventId_roundNumber: { sportEventId: playoff.event.id, roundNumber: 2 } } });
    const providerGameId = `${playoff.feedTag}-final`;
    const finalMatch = await createMatchRow(prisma, {
      sportEventId: playoff.event.id, sportEventRoundId: finalRound.id, sportEventSlotId: playoff.finalSlotId, matchNumber: 1,
      teams: [playoff.teamRowOf(0), playoff.teamRowOf(2)], isNeutralSite: true, scheduledDate: finalRound.scheduledDate, result: { scores: [27, 20], winnerSideNumber: 1 },
      providerMapping: { providerCode: ProviderCode.BALLDONTLIE, externalId: providerGameId },
    });
    const finalGame: StatGame = { gameId: (await prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventRoundMatchId: finalMatch.id }, select: { id: true } })).id, providerGameId };

    const beatenPlayer = playoff.player(1, 6);
    await card.enterBoxScores([[finalGame, [catches(beatenPlayer, 9, 90)]]]);
    await expect(prisma.sportEventRoundMatchGamePlayerStat.count({ where: { sportEventRoundMatchGameId: finalGame.gameId } })).resolves.toBe(0);
    await expect(prisma.providerSyncFinding.findMany({
      where: { kind: ProviderSyncFindingKind.BOX_SCORE_PLAYER_NOT_IN_GAME, sportEventId: playoff.event.id },
      select: { providerValue: true, status: true },
    })).resolves.toEqual([{ providerValue: beatenPlayer.playerExternalId, status: ProviderSyncFindingStatus.OPEN }]);

    // Team 0's player adds 2+2 = 4 (18 in all), team 2's 9+9 = 18 (19 in all). Best 4: 19 + 18 + 10 + 7 = 54.
    await card.enterBoxScores([[finalGame, [catches(playoff.player(0, 0), 2, 20), catches(playoff.player(2, 3), 9, 90)]]]);
    await card.moveSlot(playoff.finalSeasonSlotId, SeasonSlotStatus.IN_PROGRESS);
    expect(await card.liveTotal()).toBe(54);
    await card.moveSlot(playoff.finalSeasonSlotId, SeasonSlotStatus.COMPLETED);
    expect(await card.status()).toBe(ContestStatus.COMPLETED);
    expect(await card.frozen()).toEqual([54, '1']);
  });

  it('raises STATS_CHANGED_AFTER_SETTLEMENT when a settled card\'s box score is corrected, and Re-settle moves its frozen total and places to the corrected scores', async () => {
    const playoff = await clutchPlayoff();
    const card = await openedCard(playoff);
    await card.pickAndSubmit(lineupOf(playoff));
    // A rival member's entry, one player a tier too: ranks 2, 9, 11, 17, 21 and 26.
    const rival = await memberEntry(card, [playoff.player(0, 1), playoff.player(1, 0), playoff.player(1, 2), playoff.player(2, 0), playoff.player(2, 4), playoff.player(3, 1)]);
    // The pool's year stays open while another of its contests, on a later event of the year, still runs.
    const prisma = getPrisma();
    const later = await createSlottedEvent(prisma, { ...await freshEventEdition(prisma, { sport: Sport.FOOTBALL, sportLeagueId: playoff.league.id, championshipYear: YEAR }), name: `Later ${randomUUID().slice(0, 8)}`, status: SportEventStatus.SCHEDULED, isTestData: true, slots: [{ startsAt: new Date(playoff.kickoff.getTime() + 7 * 24 * 60 * 60 * 1000) }] });
    await prisma.contest.create({ data: { leagueId: card.leagueId, ...(await contestOnEvents(prisma, [later.id])), name: 'Later contest', status: ContestStatus.OPEN, contestType: ContestType.TIERED } });

    // The rival's players score 10, 6, 10 and 4: the best 4 make 30.
    const [gameOne, gameTwo] = semifinalBoxScores(playoff);
    await card.enterBoxScores([
      [gameOne[0], [...gameOne[1], catches(playoff.player(1, 0), 5, 50), catches(playoff.player(1, 2), 3, 30)]],
      [gameTwo[0], [...gameTwo[1], catches(playoff.player(2, 0), 5, 50), catches(playoff.player(3, 1), 2, 20)]],
    ]);
    await card.moveSlot(playoff.semifinalSeasonSlotId, SeasonSlotStatus.IN_PROGRESS);
    await card.moveSlot(playoff.semifinalSeasonSlotId, SeasonSlotStatus.COMPLETED);
    expect([await card.frozen(), await card.frozen(rival.entryId)]).toEqual([[36, '1'], [30, '2']]);

    // The stat correction: team 0's star had 1 catch for 5 yards, not 6 for 80 (1 point, not 14).
    await card.enterBoxScores([[gameOne[0], [catches(playoff.player(0, 0), 1, 5)]]]);
    await expect(getPrisma().providerSyncFinding.findMany({
      where: { kind: ProviderSyncFindingKind.STATS_CHANGED_AFTER_SETTLEMENT, sportEventId: playoff.event.id },
      select: { seasonSlotId: true, status: true },
    })).resolves.toEqual([{ seasonSlotId: playoff.semifinalSeasonSlotId, status: ProviderSyncFindingStatus.OPEN }]);
    // Settled, the card keeps its frozen board until the slot re-settles, by itself half an hour on (#3060).
    expect([await card.frozen(), await card.frozen(rival.entryId)]).toEqual([[36, '1'], [30, '2']]);

    await expect(automaticResettlesDueNow(getPrisma(), { sportEventId: playoff.event.id })).resolves.toBe(1);
    await drainBackgroundJobs();

    // The best 4 now: 10 + 7 + 5 + 3 = 25, behind the rival's 30.
    expect([await card.frozen(), await card.frozen(rival.entryId)]).toEqual([[25, '2'], [30, '1']]);
  });

  it('stays in Set up with 409 CONTEST_PICKS_NOT_TIERED when opened before the semifinal\'s stars are tiered, and opens once the set is built', async () => {
    const playoff = await clutchPlayoff();
    const { commissioner, leagueId } = await commissionerLeague();
    const created = await createContest(commissioner, leagueId, {
      name: 'Untiered card', sportEventIds: [playoff.event.id], contestType: ContestType.CLUTCH_CARD,
      templateId: playoff.templateId, startingSlotId: playoff.semifinalSeasonSlotId,
    });
    expect([created.statusCode, created.body]).toEqual([201, expect.any(String)]);
    const contestId = created.json<ContestResponse>().contest.id;
    const open = () => getApp().inject({ method: 'POST', url: `/api/v1/leagues/${leagueId}/contest-management/contests/${contestId}/open`, headers: withoutJsonBodyHeaders(commissioner.headers) });

    const refused = await open();
    expect([refused.statusCode, errorCode(refused)]).toEqual([409, 'CONTEST_PICKS_NOT_TIERED']);
    await calledVia(createPlayerTierSetService(integrationAdapters(), { ...integrationSettlementWiring(), domainEvents: testDomainEvents() }), viaJobHandler).buildDue(playoff.league.id, null);
    expect((await open()).statusCode).toBe(200);
  });

  it('stays in Set up with 409 CONTEST_FIELD_NOT_DECIDED when a card starting at the final is opened while a final side waits on a semifinal, and waits only for its stars\' tiers once both sides are placed', async () => {
    const playoff = await clutchPlayoff();
    const prisma = getPrisma();
    // The final, one side placed and the other still waiting on the second semifinal.
    const finalRound = await prisma.sportEventRound.findUniqueOrThrow({ where: { sportEventId_roundNumber: { sportEventId: playoff.event.id, roundNumber: 2 } } });
    const finalGame = await createMatchRow(prisma, {
      sportEventId: playoff.event.id, sportEventRoundId: finalRound.id, sportEventSlotId: playoff.finalSlotId, matchNumber: TEAMS / 2 + 1,
      teams: [playoff.teamRowOf(0), null], isNeutralSite: true, scheduledDate: finalRound.scheduledDate,
    });
    const { commissioner, leagueId } = await commissionerLeague();
    const created = await createContest(commissioner, leagueId, {
      name: 'Final card', sportEventIds: [playoff.event.id], contestType: ContestType.CLUTCH_CARD,
      templateId: playoff.templateId, startingSlotId: playoff.finalSeasonSlotId,
    });
    expect([created.statusCode, created.body]).toEqual([201, expect.any(String)]);
    const contestId = created.json<ContestResponse>().contest.id;
    const open = () => getApp().inject({ method: 'POST', url: `/api/v1/leagues/${leagueId}/contest-management/contests/${contestId}/open`, headers: withoutJsonBodyHeaders(commissioner.headers) });

    const refused = await open();
    expect([refused.statusCode, errorCode(refused)]).toEqual([409, 'CONTEST_FIELD_NOT_DECIDED']);
    expect((await getPrisma().contest.findUniqueOrThrow({ where: { id: contestId }, select: { status: true } })).status).toBe('DRAFT');
    // The second semifinal's winner is placed: the card now waits only for the final's stars' tiers.
    await new PrismaSportEventRoundMatchRepository(getAppPrisma()).placeSides([{ id: finalGame.id, sides: [{ sideNumber: 2, sportEventParticipantId: playoff.teamRowOf(2) }] }], new Date());
    const waiting = await open();
    expect([waiting.statusCode, errorCode(waiting)]).toEqual([409, 'CONTEST_PICKS_NOT_TIERED']);
  });

  it('is refused with 422 CONTEST_CLUTCH_CARD_NOT_OFFERED on a league that names no player tier profile', async () => {
    const playoff = await clutchPlayoff({ offered: false });
    const { commissioner, leagueId } = await commissionerLeague();

    const refused = await createContest(commissioner, leagueId, {
      name: 'Not offered', sportEventIds: [playoff.event.id], contestType: ContestType.CLUTCH_CARD,
      templateId: playoff.templateId, startingSlotId: playoff.semifinalSeasonSlotId,
    });

    expect([refused.statusCode, errorCode(refused)]).toEqual([422, 'CONTEST_CLUTCH_CARD_NOT_OFFERED']);
  });

  it('is refused with 422 CONTEST_CLUTCH_CARD_SINGLE_EVENT over two events: its stars are one playoff\'s', async () => {
    const playoff = await clutchPlayoff();
    const prisma = getPrisma();
    const other = await createSlottedEvent(prisma, { ...await freshEventEdition(prisma, { sport: Sport.FOOTBALL, sportLeagueId: playoff.league.id, championshipYear: YEAR }), name: `Other ${randomUUID().slice(0, 8)}`, status: SportEventStatus.SCHEDULED, slots: [{ startsAt: playoff.event.startDate }] });
    const team = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: playoff.league.id, name: 'Other Team', participantType: ParticipantType.TEAM } });
    await prisma.sportEventParticipant.create({ data: { sportEventId: other.id, participantId: team.id } });
    const { commissioner, leagueId } = await commissionerLeague();

    const refused = await createContest(commissioner, leagueId, {
      name: 'Two events', sportEventIds: [playoff.event.id, other.id], contestType: ContestType.CLUTCH_CARD,
      templateId: playoff.templateId, startingSlotId: playoff.semifinalSeasonSlotId,
    });

    expect([refused.statusCode, errorCode(refused)]).toEqual([422, 'CONTEST_CLUTCH_CARD_SINGLE_EVENT']);
  });
});
