import { entrySlotPath } from '../support/entry-slots';
import {
  acceptInvitation,
  addEventParticipants,
  autoAssignEventSlotPrices,
  autoAssignEventSlotTiers,
  createContest,
  createParticipant,
  enterContest,
  generateInviteLink,
  getContest,
  getContestLeaderboard,
  getEventBracket,
  getGamePicks,
  getPickEmLeaderboard,
  listContestConfigTemplates,
  listEventParticipants,
  loadEventBracket,
  openContest,
  recordEventMatchResult,
  getEvent,
  releaseEvent,
  runContestDraw,
  saveGamePicks,
  submitGamePicks,
} from '@poolmaster/contract/sdk';
import { ContestEntryStatus, ContestStatus, ContestType, isAtPlace, Sport, type MatchPlace } from '@poolmaster/shared/domain';
import { GamePicksResponseSchema, PickEmLeaderboardResponseSchema, SportEventBracketResponseSchema } from '@poolmaster/shared/dto';
import { buildLeagueWithCommissioner, buildRegisteredUser, createTestEvent, promoteToRootAdmin, type RegisteredUserContext, setEventSlotsStatus } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, getFunctionalPrisma } from './setup';
import { expectDefined } from '../support/expect-defined';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { sportRowKeys } from '../support/sport-rows';
import { unlinkContestsFromSportEvents } from '../support/contest-event-links';
import { bracketMatch, resultBody } from '../support/match-requests';
import { setFieldRows } from './field-rows';
import { tierSetSlotPath } from './tier-set-slot';
import { standardPricingFor } from './standard-pricing';
import { deleteRunParticipants } from './season-seats';
import { putBackCurrentSeasons } from '../support/current-season';
import { MatchSide } from '../support/match-sides';
import { scoreOfText } from '../support/score-text';

// A soccer tournament as one event (#2241): the FIFA World Cup's group matchday and its knockout
// rounds are one event of its one competition, as its feed fields them. The event here plays the
// World Cup's own slot definitions (group matchday 1, the semifinals and the final) in a test
// Season, and a commissioner runs two of the World Cup's seeded setups on it:
//
// - its sweepstakes (1 point a win), drawn before the group stage, which deals every team of the
//   field, scores a team's knockout wins only, and nothing for a group-stage win;
// - its matchday pick'em straight up, a contest of one slot on the tournament's event, whose games
//   are matchday 1's alone. There are no draw picks (#2016): a pick on a drawn game earns nothing.

const RUN = `soccer-tournament-${Date.now()}`;
const WORLD_CUP = 'world-cup';

/** Four teams; group matchday 1 pairs Atlas with Borealis (a draw) and Cobalt with Dune (Cobalt wins). */
const TEAMS = ['Atlas', 'Borealis', 'Cobalt', 'Dune'] as const;
type Team = (typeof TEAMS)[number];

// The group matchday's games kick off together, at the tournament's start: a game with no kickoff takes no pick (#3078).
const GROUP_KICKOFF = '2099-06-11T16:00:00.000Z';
const GROUP_ROUND = 1;
const SEMIFINAL_ROUND = 2;
const FINAL_ROUND = 3;

const created = { sportEventIds: new Set<string>(), participantIds: new Set<string>() };
/** The World Cup's current Season before the test made its test Season current, put back after. */
let originalSeason: { sportLeagueId: string; currentSeasonId: string | null } | null = null;

async function cleanup(): Promise<void> {
  const db = getFunctionalPrisma();
  const eventIds = [...created.sportEventIds];
  if (eventIds.length) {
    const field = { sportEventParticipant: { sportEventId: { in: eventIds } } };
    await db.contestEntryRoundMatchPrediction.deleteMany({ where: { sportEventRoundMatch: { sportEventId: { in: eventIds } } } });
    await db.contestEntryPick.deleteMany({ where: field });
    await unlinkContestsFromSportEvents(db, eventIds);
    await db.sportEventRoundMatch.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventParticipantStanding.deleteMany({ where: field });
    await db.sportEventSlotParticipantValuation.deleteMany({ where: field });
    await db.sportEventParticipant.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventRound.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventSlotTier.deleteMany({ where: { slot: { sportEventId: { in: eventIds } } } });
    await db.sportEvent.deleteMany({ where: { id: { in: eventIds } } });
  }
  await deleteRunParticipants(db, [...created.participantIds], { unfieldedOnly: true });
  if (originalSeason !== null) {
    await putBackCurrentSeasons(db, new Map([[originalSeason.sportLeagueId, originalSeason.currentSeasonId]]));
  }
}

afterAll(async () => {
  await cleanupFunctionalData();
  await cleanup();
  await disconnectFunctionalPrisma();
});

/** A released World Cup event of group matchday 1, the semifinals and the final, on a field of four. */
async function releasedTournament(admin: RegisteredUserContext) {
  const a = admin.client;
  const db = getFunctionalPrisma();
  // The migration's reference row, restored in case an earlier suite cleared the sports table.
  await db.sport.upsert({ where: { sport: Sport.SOCCER }, create: { sport: Sport.SOCCER, ...sportRowKeys(Sport.SOCCER) }, update: {} });
  const worldCup = await db.sportLeague.findUniqueOrThrow({ where: { urlSegment: WORLD_CUP }, select: { id: true, currentSeasonId: true } });
  originalSeason = { sportLeagueId: worldCup.id, currentSeasonId: worldCup.currentSeasonId };
  const sportLeagueId = worldCup.id;

  const event = await createTestEvent({
    client: a,
    body: {
      sportLeagueId,
      championshipYear: 2099,
      name: `World Cup ${RUN}`,
      startDate: '2099-06-11T16:00:00.000Z',
      // The World Cup's own definitions, found by key: a group matchday, then two knockout rounds.
      roundSlots: [{ slotKind: 'WEEK', weekNumber: 1, key: 'WEEK_1' }, { slotKind: 'SEMIFINAL', key: 'SEMIFINAL' }, { slotKind: 'FINAL', key: 'FINAL' }],
      autoLifecycleEnabled: false,
    },
  });
  const eventId = expectDefined(event.data, JSON.stringify(event.error)).event.id;
  created.sportEventIds.add(eventId);

  const teamIds: string[] = [];
  for (const team of TEAMS) {
    const participant = await createParticipant({ throwOnError: false, client: a, body: { sportLeagueId, participantType: 'TEAM', name: `${team} ${RUN}` } });
    const id = expectDefined(participant.data, JSON.stringify(participant.error)).participant.id;
    created.participantIds.add(id);
    teamIds.push(id);
  }
  expect((await addEventParticipants({ client: a, path: { eventId }, body: { participantIds: teamIds } })).data.added).toBe(TEAMS.length);
  await setFieldRows({ client: a, path: { eventId }, body: { rows: TEAMS.map((team, index) => ({ playerName: `${team} ${RUN}`, ranking: index + 1, seedNumber: index + 1, oddsToWin: (index + 1) * 4 })) } });
  expect((await autoAssignEventSlotTiers({ throwOnError: false, client: a, path: await tierSetSlotPath(a, eventId), body: { tierSize: 1 } })).response?.status).toBe(200);
  expect((await autoAssignEventSlotPrices({ throwOnError: false, client: a, path: await tierSetSlotPath(a, eventId), body: await standardPricingFor(a) })).response?.status).toBe(200);

  const field = expectDefined((await listEventParticipants({ client: a, path: { eventId } })).data).participants;
  const rowOf = (team: Team) => expectDefined(field.find((row) => row.participant.name === `${team} ${RUN}`), team).id;
  const teamOf = (rowId: string) => expectDefined(TEAMS.find((team) => rowOf(team) === rowId), rowId);

  // Group matchday 1's games send their winners nowhere: the group table, not one game, decides
  // who goes through. Each team plays once in the group round and once in the knockout's first.
  const loaded = await loadEventBracket({
    throwOnError: false,
    client: a,
    path: { eventId },
    body: {
      matches: [
        bracketMatch({ matchNumber: 1, roundNumber: GROUP_ROUND, homeSportEventParticipantId: rowOf('Atlas'), awaySportEventParticipantId: rowOf('Borealis'), isNeutralSite: true, scheduledDate: GROUP_KICKOFF, advancesTo: null }),
        bracketMatch({ matchNumber: 2, roundNumber: GROUP_ROUND, homeSportEventParticipantId: rowOf('Cobalt'), awaySportEventParticipantId: rowOf('Dune'), isNeutralSite: true, scheduledDate: GROUP_KICKOFF, advancesTo: null }),
        bracketMatch({ matchNumber: 1, roundNumber: SEMIFINAL_ROUND, homeSportEventParticipantId: rowOf('Atlas'), awaySportEventParticipantId: rowOf('Dune'), isNeutralSite: true, scheduledDate: null, advancesTo: { roundNumber: FINAL_ROUND, matchNumber: 1, side: MatchSide.HOME } }),
        bracketMatch({ matchNumber: 2, roundNumber: SEMIFINAL_ROUND, homeSportEventParticipantId: rowOf('Cobalt'), awaySportEventParticipantId: rowOf('Borealis'), isNeutralSite: true, scheduledDate: null, advancesTo: { roundNumber: FINAL_ROUND, matchNumber: 1, side: MatchSide.AWAY } }),
        bracketMatch({ matchNumber: 1, roundNumber: FINAL_ROUND, homeSportEventParticipantId: null, awaySportEventParticipantId: null, isNeutralSite: true, scheduledDate: null, advancesTo: null }),
      ],
    },
  });
  expect([loaded.error, loaded.response?.status]).toEqual([undefined, 200]);
  const released = await releaseEvent({ throwOnError: false, client: a, path: { eventId } });
  expect([released.error, (await getEvent({ client: a, path: { eventId } })).data.event.status]).toEqual([undefined, 'SCHEDULED']);

  const bracket = expectMatchesSchema(SportEventBracketResponseSchema, (await getEventBracket({ client: a, path: { eventId } })).data).matches;
  const gameId = (place: MatchPlace) => expectDefined(bracket.find((match) => isAtPlace(match, place)), JSON.stringify(place)).id;
  return { eventId, sportLeagueId, rowOf, teamOf, gameId };
}

/** Plays the tournament out: a group draw, a group win, then Atlas and Cobalt through the semifinals and Cobalt the final. */
async function playOut(admin: RegisteredUserContext, eventId: string): Promise<void> {
  const a = admin.client;
  expect((await setEventSlotsStatus(a, eventId, 'IN_PROGRESS')).data.event.status).toBe('IN_PROGRESS');
  const record = async (place: MatchPlace, result: Parameters<typeof resultBody>[0]) => {
    const recorded = await recordEventMatchResult({ throwOnError: false, client: a, path: { eventId, ...place }, body: resultBody(result) });
    expect([recorded.error, recorded.response?.status]).toEqual([undefined, 200]);
  };
  // Atlas and Borealis draw 1-1, a group game being able to end level; Cobalt beat Dune.
  await record({ roundNumber: GROUP_ROUND, matchNumber: 1 }, { winnerSide: null, homeScore: 1, awayScore: 1 });
  await record({ roundNumber: GROUP_ROUND, matchNumber: 2 }, { winnerSide: MatchSide.HOME, homeScore: 2, awayScore: 0 });
  await record({ roundNumber: SEMIFINAL_ROUND, matchNumber: 1 }, { winnerSide: MatchSide.HOME, homeScore: 1, awayScore: 0 });
  await record({ roundNumber: SEMIFINAL_ROUND, matchNumber: 2 }, { winnerSide: MatchSide.HOME, homeScore: 3, awayScore: 1 });
  await record({ roundNumber: FINAL_ROUND, matchNumber: 1 }, { winnerSide: MatchSide.AWAY, homeScore: 0, awayScore: 2 });
  expect((await setEventSlotsStatus(a, eventId, 'COMPLETED')).data.event.status).toBe('COMPLETED');
}

/** A league of four: the commissioner and three members. */
async function leagueOfFour() {
  const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Cup Commissioner', leagueName: `Cup Pool ${RUN}` });
  const members: RegisteredUserContext[] = [];
  for (const name of ['Cup Member One', 'Cup Member Two', 'Cup Member Three']) {
    const member = await buildRegisteredUser({ displayName: name });
    const invite = await generateInviteLink({ client: commissioner.client, path: { id: league.id }, body: { maxUses: 1 } });
    await acceptInvitation({ client: member.client, body: { inviteCode: expectDefined(invite.data).invitation.inviteCode } });
    members.push(member);
  }
  return { commissioner, league, members };
}

describe('SDK Functional: a soccer tournament\'s group matchday and knockout rounds as one event (#2241)', () => {
  it('runs the World Cup\'s sweepstakes, drawn before the group stage, dealing the whole field and scoring each team\'s knockout wins but not its group win, and its matchday pick\'em on the group matchday\'s games alone, where a pick on a drawn game earns nothing', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Cup Director' });
    await promoteToRootAdmin(admin);
    const { eventId, sportLeagueId, rowOf, teamOf, gameId } = await releasedTournament(admin);
    const { commissioner, league, members } = await leagueOfFour();
    const players = [commissioner, ...members];

    const templates = expectDefined((await listContestConfigTemplates({ client: commissioner.client, query: { sportLeagueId } })).data).templates;
    const template = (key: string) => expectDefined(templates.find((row) => row.templateKey === key), key);

    // --- The sweepstakes, drawn before a ball is kicked --------------------------------------------
    const sweepstakes = await createContest({
      throwOnError: false,
      client: commissioner.client,
      path: { id: league.id },
      body: { name: `Cup Sweepstakes ${RUN}`, sportEventIds: [eventId], contestType: ContestType.RANDOM_DRAW, templateId: template('world-cup-random-draw-straight-up').id },
    });
    expect([sweepstakes.error, sweepstakes.response?.status]).toEqual([undefined, 201]);
    const sweepstakesId = expectDefined(sweepstakes.data).contest.id;
    expect((await openContest({ client: commissioner.client, path: { id: league.id, contestId: sweepstakesId } })).data.contest.status).toBe(ContestStatus.OPEN);
    const drawEntryIds: string[] = [];
    for (const player of players) {
      drawEntryIds.push(expectDefined((await enterContest({ client: player.client, path: { contestId: sweepstakesId } })).data).entry.id);
    }
    const drawn = await runContestDraw({ client: commissioner.client, path: { contestId: sweepstakesId } });
    expect(drawn.data.entries.map((entry) => entry.status)).toEqual(players.map(() => ContestEntryStatus.SUBMITTED));
    // The draw deals the whole field, the teams a group stage will put out included.
    const dealt = await getFunctionalPrisma().contestEntryPick.findMany({ where: { entryId: { in: drawEntryIds } }, select: { entryId: true, sportEventParticipantId: true } });
    expect(dealt.map((pick) => teamOf(pick.sportEventParticipantId)).sort((left, right) => left.localeCompare(right))).toEqual([...TEAMS]);
    const teamOfEntry = new Map(dealt.map((pick) => [pick.entryId, teamOf(pick.sportEventParticipantId)]));

    // --- The matchday pick'em: a contest of matchday 1 alone ---------------------------------------
    const pickEm = await createContest({
      throwOnError: false,
      client: commissioner.client,
      path: { id: league.id },
      body: { name: `Cup Matchday Pick'em ${RUN}`, sportEventIds: [eventId], contestType: ContestType.PICK_EM, templateId: template('world-cup-matchday-pick-em-straight-up').id },
    });
    expect([pickEm.error, pickEm.response?.status]).toEqual([undefined, 201]);
    const pickEmId = expectDefined(pickEm.data).contest.id;
    expect((await openContest({ client: commissioner.client, path: { id: league.id, contestId: pickEmId } })).data.contest.status).toBe(ContestStatus.OPEN);
    const [member] = members;
    const pickEmEntryId = expectDefined((await enterContest({ client: member.client, path: { contestId: pickEmId } })).data).entry.id;
    const matchday = await entrySlotPath(member.client, pickEmId, pickEmEntryId, eventId);
    const games = expectMatchesSchema(GamePicksResponseSchema, (await getGamePicks({ client: member.client, path: matchday })).data).games;
    const drawnGame = gameId({ roundNumber: GROUP_ROUND, matchNumber: 1 });
    const decidedGame = gameId({ roundNumber: GROUP_ROUND, matchNumber: 2 });
    // The group matchday's two games, and none of the knockout's.
    expect(games.map((game) => game.sportEventRoundMatchId).sort((left, right) => left.localeCompare(right)))
      .toEqual([drawnGame, decidedGame].sort((left, right) => left.localeCompare(right)));
    // Atlas in the game that ends level, and Cobalt, who win theirs.
    const saved = await saveGamePicks({
      throwOnError: false,
      client: member.client,
      path: matchday,
      body: {
        picks: [
          { sportEventRoundMatchId: drawnGame, sportEventParticipantId: rowOf('Atlas'), confidence: null },
          { sportEventRoundMatchId: decidedGame, sportEventParticipantId: rowOf('Cobalt'), confidence: null },
        ],
        tiebreakerValue: 2,
      },
    });
    expect([saved.error, saved.data?.canSubmit]).toEqual([undefined, true]);
    expect((await submitGamePicks({ client: member.client, path: matchday })).data.status).toBe(ContestEntryStatus.SUBMITTED);

    // --- Played out and settled --------------------------------------------------------------------
    await playOut(admin, eventId);

    // Cobalt's group win scores nothing; its semifinal and final score a point each. Atlas drew its
    // group game and won its semifinal; Borealis and Dune won no knockout game.
    const knockoutWins: Record<Team, number> = { Atlas: 1, Borealis: 0, Cobalt: 2, Dune: 0 };
    expect(expectDefined((await getContest({ client: member.client, path: { contestId: sweepstakesId } })).data).contest.status).toBe(ContestStatus.COMPLETED);
    const board = expectDefined((await getContestLeaderboard({ client: member.client, path: { contestId: sweepstakesId } })).data).entries;
    expect(Object.fromEntries(board.map((entry) => [expectDefined(teamOfEntry.get(entry.entryId)), scoreOfText(entry.totalScoreText)]))).toEqual(knockoutWins);

    // The matchday pick'em settles on matchday 1 alone: a point for Cobalt, nothing for the draw.
    expect(expectDefined((await getContest({ client: member.client, path: { contestId: pickEmId } })).data).contest.status).toBe(ContestStatus.COMPLETED);
    const pickEmBoard = expectMatchesSchema(PickEmLeaderboardResponseSchema, (await getPickEmLeaderboard({ client: member.client, path: { contestId: pickEmId } })).data);
    expect(pickEmBoard.entries.map((entry) => [entry.entryId, entry.totalPoints])).toEqual([[pickEmEntryId, 1]]);
    const settled = await getFunctionalPrisma().contestEntryStanding.findUniqueOrThrow({ where: { contestEntryId: pickEmEntryId } });
    expect(settled.totalScore).toBe(1);
  });
});
