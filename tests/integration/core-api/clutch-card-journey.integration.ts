/**
 * A Clutch Card end to end over HTTP against real Postgres (#2030, #2681): a commissioner makes a
 * Clutch Card from their sport league's setup on a released playoff, opens it once the semifinal's
 * player tier set is built, a member enters and picks one player from each tier, the root admin
 * enters the semifinals' box scores, the leaderboard adds each picked player's composite score,
 * and the contest settles when the semifinal completes. Only the event's fixture rows (what the
 * sync and the roster sync would write) are inserted; everything else goes through the routes and
 * the app's own jobs. No mocks of the database.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { ContestStatus, ContestType, ParticipantType, ProviderCode, ScoringDefinition, SeasonSlotStatus, Sport, SportEventStatus, SportStat, TierSetKind } from '@poolmaster/shared/domain';
import { API_ROUTES } from '@poolmaster/shared/api-routes';
import type { ContestResponse, ContestEntryResponse, LeagueContextResponse } from '@poolmaster/shared/dto';
import { createPlayerTierSetService } from '../../../packages/core-api/src/modules/events/wiring';
import { freshEventEdition, eventRoundSlots } from '../../support/event-edition';
import { expectDefined } from '../../support/expect-defined';
import { syncLeagueTo } from '../../support/league-sync';
import { createMatchRow } from '../../support/match-rows';
import { newRulesConfigurationId } from '../../support/rules-configuration';
import { newScoringConfigurationId } from '../../support/scoring-configuration';
import { COVERING_TEMPLATE_KEY } from '../../support/sync-slots';
import { insertTestSportLeague } from '../../support/test-sport-league';
import {
  buildCreateLeaguePayload,
  cleanupTestData,
  createTestUser,
  drainBackgroundJobs,
  getApp,
  getAppPrisma,
  getPrisma,
  integrationSlotStatuses,
  setupIntegrationTests,
  teardownIntegrationTests,
  type TestUserResult,
  withoutJsonBodyHeaders,
} from '../helpers';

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
 * the league names no player tier profile, so it does not offer the Clutch Card.
 */
async function clutchPlayoff({ offered = true }: { offered?: boolean } = {}) {
  const prisma = getPrisma();
  const kickoff = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  const league = await insertTestSportLeague(prisma, { sport: Sport.FOOTBALL, name: `Clutch Journey ${randomUUID().slice(0, 8)}`, championshipYear: YEAR });
  await syncLeagueTo(prisma, league.id, 'nfl');
  const [scoring, stars] = await Promise.all([
    prisma.platformScoringProfile.findUniqueOrThrow({ where: { code: SCORING_PROFILE }, select: { id: true } }),
    prisma.platformTierProfile.findUniqueOrThrow({ where: { code: 'CLUTCH_CARD_STARS' }, select: { id: true } }),
  ]);
  await prisma.sportLeague.update({ where: { id: league.id }, data: { platformScoringProfileId: scoring.id, playerPlatformTierProfileId: offered ? stars.id : null } });
  const edition = await freshEventEdition(prisma, { sport: Sport.FOOTBALL, sportLeagueId: league.id, championshipYear: YEAR });
  const event = await prisma.sportEvent.create({ data: { ...edition, name: `Playoffs ${randomUUID().slice(0, 8)}`, startDate: kickoff, status: SportEventStatus.SCHEDULED } });
  const [semifinalSlotId, finalSlotId] = await eventRoundSlots(prisma, event.id, [{ slotKind: 'SEMIFINAL' }, { slotKind: 'FINAL', isNeutralSite: true }]);
  const eventSlots = await prisma.sportEventSlot.findMany({ where: { sportEventId: event.id }, select: { id: true, sportLeagueSeasonCompetitionSlotId: true, seasonSlot: { select: { sportLeagueCompetitionSlotId: true } } } });
  const seasonSlotOf = (eventSlotId: string) => expectDefined(eventSlots.find((slot) => slot.id === eventSlotId)).sportLeagueSeasonCompetitionSlotId;

  const template = await prisma.contestConfigTemplate.create({
    data: {
      scoringConfigurationId: await newScoringConfigurationId(prisma, { scoringDefinition: ScoringDefinition.COMPOSITE_TOTAL, settings: {} }),
      sportLeagueId: league.id, contestType: ContestType.CLUTCH_CARD, templateKey: COVERING_TEMPLATE_KEY, name: 'Clutch Card',
      description: 'A test Clutch Card setup.', sortOrder: 1, coverageMode: 'ONE_SLOT', active: true,
      rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.CLUTCH_CARD, picksPerTier: 1, countedScores: 4 }),
    },
    select: { id: true },
  });
  await prisma.contestConfigTemplateSlot.createMany({
    data: eventSlots.map((slot) => ({ sportLeagueId: league.id, templateId: template.id, sportLeagueCompetitionSlotId: slot.seasonSlot.sportLeagueCompetitionSlotId })),
  });

  const teams = await prisma.participant.createManyAndReturn({
    data: Array.from({ length: TEAMS }, (_, index) => ({ sportLeagueId: league.id, name: `Team ${String(index)}`, participantType: ParticipantType.TEAM })),
    select: { id: true },
  });
  const teamRows = await prisma.sportEventParticipant.createManyAndReturn({ data: teams.map((team) => ({ sportEventId: event.id, participantId: team.id })), select: { id: true, participantId: true } });
  const teamRowOf = (index: number) => expectDefined(teamRows.find((row) => row.participantId === teams[index]?.id)).id;
  const players = await prisma.participant.createManyAndReturn({
    data: teams.flatMap((_team, teamIndex) => Array.from({ length: PLAYERS_PER_TEAM }, (_, index) => ({
      sportLeagueId: league.id, name: `Player ${String(teamIndex)}-${String(index)}`, participantType: ParticipantType.INDIVIDUAL,
    }))),
    select: { id: true, name: true },
  });
  const teamIndexOf = (playerIndex: number) => Math.floor(playerIndex / PLAYERS_PER_TEAM);
  const playerRows = await prisma.sportEventParticipant.createManyAndReturn({
    data: players.map((player, index) => ({ sportEventId: event.id, participantId: player.id, teamSportEventParticipantId: teamRowOf(teamIndexOf(index)) })),
    select: { id: true, participantId: true },
  });
  const seasonTeams = await prisma.sportLeagueSeasonTeam.createManyAndReturn({
    data: teams.map((team) => ({ sportLeagueId: league.id, sportLeagueSeasonId: edition.sportLeagueSeasonId, participantId: team.id })),
    select: { id: true, participantId: true },
  });
  const position = await prisma.sportLeaguePosition.create({ data: { sportLeagueId: league.id, code: 'WR', displayOrder: 1, isFieldEligible: true, baselineRating: 10 } });
  await prisma.sportLeagueSeasonParticipantTeam.createMany({
    data: players.map((player, index) => ({
      sportLeagueId: league.id, sportLeagueSeasonId: edition.sportLeagueSeasonId, participantId: player.id,
      seasonTeamId: expectDefined(seasonTeams.find((row) => row.participantId === teams[teamIndexOf(index)]?.id)).id,
      sportLeaguePositionId: position.id, lastSeenAt: new Date(), rating: 1000 - index,
    })),
  });

  // The semifinals, as the feed will settle them: team 0 beats team 1, team 2 beats team 3.
  const semifinalRound = await prisma.sportEventRound.create({ data: { sportEventId: event.id, sportEventSlotId: semifinalSlotId, roundNumber: 1, scheduledDate: kickoff } });
  const games: { gameId: string; teams: [string, string] }[] = [];
  for (let pair = 0; pair < TEAMS / 2; pair += 1) {
    // poolmaster-allow-query-in-loop: fixture matches
    const match = await createMatchRow(prisma, {
      sportEventId: event.id, sportEventRoundId: semifinalRound.id, sportEventSlotId: semifinalSlotId, matchNumber: pair + 1,
      teams: [teamRowOf(pair * 2), teamRowOf(pair * 2 + 1)], isNeutralSite: false, scheduledDate: kickoff, result: { scores: [24, 17], winnerSideNumber: 1 },
    });
    // poolmaster-allow-query-in-loop: fixture matches
    const game = await prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventRoundMatchId: match.id }, select: { id: true } });
    games.push({ gameId: game.id, teams: [expectDefined(teams[pair * 2]).id, expectDefined(teams[pair * 2 + 1]).id] });
  }
  /** Player `index` of team `team`: their participant, team and event row. */
  const player = (team: number, index: number) => {
    const participant = expectDefined(players[team * PLAYERS_PER_TEAM + index]);
    return { participantId: participant.id, name: participant.name, teamId: expectDefined(teams[team]).id, rowId: expectDefined(playerRows.find((row) => row.participantId === participant.id)).id };
  };
  return {
    league, event, templateId: template.id, games, player,
    semifinalSeasonSlotId: seasonSlotOf(semifinalSlotId), finalSeasonSlotId: seasonSlotOf(finalSlotId),
  };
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

const errorCode = (response: { json: () => unknown }) => (response.json() as { error: { code: string } }).error.code;

describe('a Clutch Card through the API (#2030)', () => {
  it('is made from the league\'s setup on the semifinal, opened once its stars are tiered, picked one player a tier, scored by each player\'s composite from the box scores with the best 4 counting, and settled when the semifinal completes', async () => {
    const playoff = await clutchPlayoff();
    const { commissioner, leagueId } = await commissionerLeague();
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    const app = getApp();

    // The semifinal's stars, tiered by rating as a released event's player tier set build does.
    await createPlayerTierSetService(getAppPrisma()).buildDue(playoff.league.id, null);

    const created = await createContest(commissioner, leagueId, {
      name: 'Semifinal Clutch Card', sportEventIds: [playoff.event.id], contestType: ContestType.CLUTCH_CARD,
      templateId: playoff.templateId, startingSlotId: playoff.semifinalSeasonSlotId,
    });
    expect([created.statusCode, created.body]).toEqual([201, expect.any(String)]);
    const contestId = created.json<ContestResponse>().contest.id;
    const opened = await app.inject({ method: 'POST', url: `/api/v1/leagues/${leagueId}/contest-management/contests/${contestId}/open`, headers: withoutJsonBodyHeaders(commissioner.headers) });
    expect([opened.statusCode, opened.body]).toEqual([200, expect.any(String)]);

    const entered = await app.inject({ method: 'POST', url: `/api/v1/contests/${contestId}/entries/me`, headers: withoutJsonBodyHeaders(commissioner.headers) });
    expect([entered.statusCode, entered.body]).toEqual([201, expect.any(String)]);
    const entryId = entered.json<ContestEntryResponse>().entry.id;

    // One player from each of the six tiers. Ratings fall across the teams in order (team 0's
    // eight, then team 1's), so tier n holds the five players ranked 5(n-1)+1 to 5n, and the last
    // tier the rest: ranks 1, 10, 15, 20, 25 and 32 fall in tiers 1 to 6.
    const set = await getPrisma().sportEventSlotParticipantValuation.findMany({
      where: { setKind: TierSetKind.PLAYER, slot: { sportEventId: playoff.event.id } },
      select: { sportEventParticipantId: true, tier: { select: { tierNumber: true } } },
    });
    const tierOf = (rowId: string) => set.find((row) => row.sportEventParticipantId === rowId)?.tier?.tierNumber ?? null;
    const lineup = [playoff.player(0, 0), playoff.player(1, 1), playoff.player(1, 6), playoff.player(2, 3), playoff.player(3, 0), playoff.player(3, 7)];
    expect(lineup.map((pick) => tierOf(pick.rowId))).toEqual([1, 2, 3, 4, 5, 6]);
    for (const pick of lineup) {
      // poolmaster-allow-query-in-loop: one pick a request, as the pick room sends them
      const picked = await app.inject({ method: 'PUT', url: `/api/v1/selections/${contestId}/entries/${entryId}/picks/${pick.rowId}`, headers: withoutJsonBodyHeaders(commissioner.headers) });
      expect([pick.name, picked.statusCode, picked.statusCode === 200 ? '' : picked.body]).toEqual([pick.name, 200, '']);
    }
    const contestRead = await app.inject({ method: 'GET', url: `/api/v1/contests/${contestId}`, headers: commissioner.headers });
    const entrySlotId = expectDefined(contestRead.json<ContestResponse>().contest.coveredSlots[0]).entrySlotId;
    const submitted = await app.inject({ method: 'POST', url: `/api/v1/selections/${contestId}/entries/${entryId}/slots/${entrySlotId}/submit`, headers: withoutJsonBodyHeaders(commissioner.headers) });
    expect([submitted.statusCode, submitted.body]).toEqual([200, expect.any(String)]);

    // The semifinals are played. The root admin enters each Game's box score: receptions and
    // receiving yards, which REDZONE scores as a point a catch and a point per ten yards.
    const catches = (who: ReturnType<typeof playoff.player>, receptions: number, yards: number) => ({
      participantId: who.participantId, teamId: who.teamId, stats: [{ stat: SportStat.RECEPTIONS, value: receptions }, { stat: SportStat.RECEIVING_YARDS, value: yards }],
    });
    const [gameOne, gameTwo] = playoff.games;
    const boxScores: [string, ReturnType<typeof catches>[]][] = [
      [expectDefined(gameOne).gameId, [catches(playoff.player(0, 0), 6, 80), catches(playoff.player(1, 1), 2, 10), catches(playoff.player(1, 6), 5, 50)]],
      [expectDefined(gameTwo).gameId, [catches(playoff.player(2, 3), 1, 0), catches(playoff.player(3, 0), 4, 30), catches(playoff.player(3, 7), 3, 20)]],
    ];
    for (const [gameId, lines] of boxScores) {
      // poolmaster-allow-query-in-loop: one box score a Game, as the root admin enters them
      const written = await app.inject({ method: 'PUT', url: `/api/v1/events/${playoff.event.id}/games/${gameId}/box-score`, headers: rootAdmin.headers, payload: { lines } });
      expect([written.statusCode, written.statusCode === 200 ? '' : written.body]).toEqual([200, '']);
    }
    await drainBackgroundJobs();

    // Scores: 6+8 = 14, 2+1 = 3, 5+5 = 10, 1+0 = 1, 4+3 = 7, 3+2 = 5. The best 4 count: 14 + 10 + 7 + 5 = 36.
    await integrationSlotStatuses().setSlotStatus({ sportEventId: playoff.event.id, seasonSlotId: playoff.semifinalSeasonSlotId, toStatus: SeasonSlotStatus.IN_PROGRESS, actorUserId: rootAdmin.user.id });
    await drainBackgroundJobs();
    const live = await app.inject({ method: 'GET', url: `/api/v1/contests/${contestId}/leaderboard`, headers: commissioner.headers });
    expect(live.statusCode).toBe(200);
    const liveEntry = expectDefined(live.json<{ entries: { entryId: string; totalScore: number | null }[] }>().entries.find((entry) => entry.entryId === entryId));
    expect(liveEntry.totalScore).toBe(36);

    await integrationSlotStatuses().setSlotStatus({ sportEventId: playoff.event.id, seasonSlotId: playoff.semifinalSeasonSlotId, toStatus: SeasonSlotStatus.COMPLETED, actorUserId: rootAdmin.user.id });
    await drainBackgroundJobs();
    const settled = await app.inject({ method: 'GET', url: `/api/v1/contests/${contestId}`, headers: commissioner.headers });
    expect(settled.json<ContestResponse>().contest.status).toBe(ContestStatus.COMPLETED);
    const standing = await getPrisma().contestEntryStanding.findUniqueOrThrow({ where: { contestEntryId: entryId }, select: { totalScore: true, displayPosition: true } });
    expect([Number(standing.totalScore), standing.displayPosition]).toEqual([36, '1']);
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
    const other = await prisma.sportEvent.create({ data: { ...await freshEventEdition(prisma, { sport: Sport.FOOTBALL, sportLeagueId: playoff.league.id, championshipYear: YEAR }), name: `Other ${randomUUID().slice(0, 8)}`, startDate: playoff.event.startDate, status: SportEventStatus.SCHEDULED } });
    const team = await prisma.participant.create({ data: { sportLeagueId: playoff.league.id, name: 'Other Team', participantType: ParticipantType.TEAM } });
    await prisma.sportEventParticipant.create({ data: { sportEventId: other.id, participantId: team.id } });
    const { commissioner, leagueId } = await commissionerLeague();

    const refused = await createContest(commissioner, leagueId, {
      name: 'Two events', sportEventIds: [playoff.event.id, other.id], contestType: ContestType.CLUTCH_CARD,
      templateId: playoff.templateId, startingSlotId: playoff.semifinalSeasonSlotId,
    });

    expect([refused.statusCode, errorCode(refused)]).toEqual([422, 'CONTEST_CLUTCH_CARD_SINGLE_EVENT']);
  });
});
