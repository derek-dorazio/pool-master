import { entrySlotPath } from '../support/entry-slots';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  acceptInvitation,
  createContest,
  enterContest,
  generateInviteLink,
  getContest,
  getContestLeaderboard,
  getEventBracket,
  listContestConfigTemplates,
  listEventParticipants,
  listSportLeagues,
  openContest,
  saveGameSideLine,
  recordEventMatchResult,
  loadEventBracket,
  updateEventBracketMatch,
  cancelEventMatch,
  setEventRoundMatchups,
  applyEventGolfRoundScores,
  updateEventParticipantGolfRoundScore,
  applyEventRaceResults,
  autoAssignEventSlotTiers,
  writeEventGameBoxScore,
  submitContestEntry,
  selectContestPick,
} from '@poolmaster/contract/sdk';
import { ContestFormat, ContestStatus, ContestType, Sport } from '@poolmaster/shared/domain';
import { LoadMode } from '../../packages/core-api/scripts/seed-golf/load-report';
import { loadSportData } from '../../packages/core-api/scripts/seed-golf/seed-golf';
import { parseSportDataFile } from '../../packages/core-api/scripts/seed-golf/sport-data-file';
import { buildLeagueWithCommissioner, buildRegisteredUser, inCurrentSeason, promoteToRootAdmin, seasonEvents, setEventSlotsStatus } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, getFunctionalPrisma } from './setup';
import { expectDefined } from '../support/expect-defined';
import { EVERY_GAME_PLAYED, tagBoxScores, withoutTestDataRoster } from '../support/sport-test-seed';
import { sportRowKeys } from '../support/sport-rows';
import { bracketMatch, matchup, resultBody, sideLineBody, withHomeAwayRead } from '../support/match-requests';
import { MatchSide, sideNumberOfMatchSide } from '../support/match-sides';
import { tierSetSlotPath } from './tier-set-slot';
import { deleteRunParticipants } from './season-seats';

// American football end to end over HTTP (#702): the NFL playoffs test seed loads into the seeded
// NFL sport league, played out, with its Divisional round placed by the reseed. A commissioner
// runs a contest from the NFL's default template (one team from each seed line's tier, round
// values doubling 1, 2, 4, 8), a member picks a lineup, and the settled contest scores each team
// for the games it won, a bye counting as a win.

const RUN = `nfl-${Date.now()}`;
const ANY_UUID = '00000000-0000-4000-8000-000000000000';
const SEED_FILE = join(__dirname, '../../packages/core-api/scripts/seed-golf/american-football-2026-nfl-playoffs-test.json');

const created = { sportEventIds: new Set<string>() };

async function cleanup(): Promise<void> {
  const db = getFunctionalPrisma();
  const eventIds = [...created.sportEventIds];
  // The run's players, read before its fields go (the loader finds a player by name, #2040), and
  // the box score players its Games name (#2031), who are on no field.
  const runParticipantIds = [
    ...(await db.sportEventParticipant.findMany({ where: { sportEventId: { in: eventIds } }, select: { participantId: true } })),
    ...(await db.sportEventRoundMatchGamePlayerStat.findMany({ where: { game: { sportEventId: { in: eventIds } } }, select: { participantId: true } })),
  ].map((row) => row.participantId);
  if (eventIds.length) {
    await db.contestEntryPick.deleteMany({ where: { sportEventParticipant: { sportEventId: { in: eventIds } } } });
    await db.sportEventRoundMatch.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventParticipantStanding.deleteMany({ where: { sportEventParticipant: { sportEventId: { in: eventIds } } } });
    await db.sportEventSlotParticipantValuation.deleteMany({ where: { sportEventParticipant: { sportEventId: { in: eventIds } } } });
    await db.sportEventParticipant.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventRound.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventSlotTier.deleteMany({ where: { slot: { sportEventId: { in: eventIds } } } });
    await db.sportEvent.deleteMany({ where: { id: { in: eventIds } } });
  }
  // Only those no other event's field still holds.
  await deleteRunParticipants(db, runParticipantIds, { unfieldedOnly: true });
}

afterAll(async () => {
  await cleanupFunctionalData();
  await cleanup();
  await disconnectFunctionalPrisma();
});

describe('SDK Functional: American football', () => {
  it('scores and settles an entry on the played NFL playoffs from the NFL\'s default tiered template, a bye counting as a win', async () => {
    // The migration's reference row, restored in case an earlier suite cleared the sports table.
    await getFunctionalPrisma().sport.upsert({
      where: { sport: Sport.FOOTBALL },
      create: { sport: Sport.FOOTBALL, ...sportRowKeys(Sport.FOOTBALL) },
      update: {},
    });
    const admin = await buildRegisteredUser({ displayName: 'Playoff Director' });
    await promoteToRootAdmin(admin);
    const a = admin.client;

    // --- The test seed, its teams and event tagged with this run --------------------------------
    const file = parseSportDataFile(JSON.parse(readFileSync(SEED_FILE, 'utf8')) as unknown);
    const tagged = (key: string | null) => (key === null ? null : `${RUN}-${key}`);
    const [playoffs] = file.sportLeagues[0].events;
    playoffs.name = `NFL Playoffs ${RUN}`;
    for (const player of file.sportLeagues[0].players) player.key = expectDefined(tagged(player.key));
    for (const entry of playoffs.field) entry.player = expectDefined(tagged(entry.player));
    for (const match of playoffs.matches ?? []) match.sides = match.sides.map((side) => ({ ...side, player: tagged(side.player) }));
    tagBoxScores(file.sportLeagues[0], (key) => expectDefined(tagged(key)));
    withoutTestDataRoster(file.sportLeagues[0]);
    // The loader makes the event in the NFL's current Season; another suite may have moved it.
    await inCurrentSeason((await getFunctionalPrisma().sportLeague.findFirstOrThrow({ where: { name: 'NFL', displayOrder: { not: null } }, select: { id: true } })).id, 2026);
    // Release refuses an event that has started by the server's clock, so the seed is dated from today.
    await loadSportData(file, { getClient: () => Promise.resolve(a), now: new Date(), mode: LoadMode.APPLY, resultsThrough: EVERY_GAME_PLAYED });

    const nfl = expectDefined(expectDefined((await listSportLeagues({ client: a, query: { sport: Sport.FOOTBALL } })).data).sportLeagues
      .find((league) => league.name === 'NFL'));
    const event = expectDefined((await seasonEvents(a, nfl.id, 2026))
      .find((row) => row.name === playoffs.name));
    created.sportEventIds.add(event.id);
    expect([event.status, event.roundCount]).toEqual(['SCHEDULED', 4]);
    const field = expectDefined((await listEventParticipants({ client: a, path: { eventId: event.id } })).data).participants;
    // Its field size is counted over its field rows on each read (#2047): the playoff teams, none of the league's players.
    expect([event.participantCount, field.length]).toEqual([playoffs.field.length, playoffs.field.length]);
    const rowOf = (team: string) => expectDefined(field.find((row) => row.participant.name === team), team).id;

    // --- The NFL's tiers are seed ranges (#2160): a per-event tier size has no meaning there -------
    // Tiers are edited only before release, so the event is a draft for this one call.
    await getFunctionalPrisma().sportEvent.update({ where: { id: event.id }, data: { status: 'DRAFT' } });
    const sized = await autoAssignEventSlotTiers({ throwOnError: false, client: a, path: await tierSetSlotPath(a, event.id), body: { tierSize: 4 } });
    expect([sized.response?.status, sized.error?.error.code]).toEqual([422, 'TIER_SIZE_NOT_FOR_RANGES']);
    await getFunctionalPrisma().sportEvent.update({ where: { id: event.id }, data: { status: 'SCHEDULED' } });

    // --- The Super Bowl's quarter scores (#772): Seattle, the away side, 3-0, 9-0 and 12-0 --------
    const superBowlOf = async () => withHomeAwayRead(expectDefined(expectDefined((await getEventBracket({ client: a, path: { eventId: event.id } })).data).matches
      .find((match) => match.roundNumber === 4 && match.matchNumber === 1)));
    const superBowl = await superBowlOf();
    expect([superBowl.awaySportEventParticipantId, superBowl.awayScore, superBowl.homeScore]).toEqual([rowOf('Seattle Seahawks'), 29, 13]);
    const asLoaded = [
      { periodNumber: 1, homeScore: 0, awayScore: 3 },
      { periodNumber: 2, homeScore: 0, awayScore: 9 },
      { periodNumber: 3, homeScore: 0, awayScore: 12 },
    ];
    expect(superBowl.periodScores).toEqual(asLoaded);

    // --- The box scores (#2031): each decided Game's lines, through the test box score route --------
    const bracketOf = async () => expectDefined((await getEventBracket({ client: a, path: { eventId: event.id } })).data).matches;
    const superBowlGameId = expectDefined(superBowl.games[0], 'the Super Bowl\'s Game').id;
    const statLines = await getFunctionalPrisma().sportEventRoundMatchGamePlayerStat.findMany({
      where: { sportEventRoundMatchGameId: { in: (await bracketOf()).flatMap((match) => match.games.map((game) => game.id)) } },
      select: { participantId: true, stat: true, value: true, sportEventRoundMatchGameId: true, player: { select: { name: true } } },
    });
    const gameAt = async (roundNumber: number, matchNumber: number) => expectDefined((await bracketOf()).find((match) => match.roundNumber === roundNumber && match.matchNumber === matchNumber)?.games[0]).id;
    const playersIn = async (roundNumber: number, matchNumber: number) => {
      const gameId = await gameAt(roundNumber, matchNumber);
      return new Set(statLines.filter((row) => row.sportEventRoundMatchGameId === gameId).map((row) => row.participantId)).size;
    };
    expect([await playersIn(3, 1), await playersIn(3, 2), await playersIn(4, 1)]).toEqual([18, 15, 17]);
    expect(statLines.filter((row) => row.player.name === 'Drake Maye' && row.sportEventRoundMatchGameId === superBowlGameId).map((row) => [row.stat, row.value]).sort((left, right) => String(left[0]).localeCompare(String(right[0]))))
      .toEqual([['PASSING_TOUCHDOWNS', 2], ['PASSING_YARDS', 295], ['RUSHING_YARDS', 37]]);
    // A box score player loads as the participant of their BALLDONTLIE id.
    const mayeMapping = await getFunctionalPrisma().participantProviderMapping.findFirst({ where: { externalId: '279866', participant: { name: 'Drake Maye', sportLeagueId: nfl.id } }, select: { participantId: true } });
    expect(mayeMapping?.participantId).toBe(statLines.find((row) => row.player.name === 'Drake Maye')?.participantId);
    const mayeLine = { lines: [{ participantId: expectDefined(mayeMapping).participantId, teamId: expectDefined(field.find((row) => row.participant.name === 'New England Patriots')).participantId, stats: [{ stat: 'PASSING_YARDS' as const, value: 295 }] }] };
    const otherGame = await writeEventGameBoxScore({ throwOnError: false, client: a, path: { eventId: event.id, gameId: ANY_UUID }, body: mayeLine });
    expect([otherGame.response?.status, otherGame.error?.error.code]).toEqual([404, 'BOX_SCORE_GAME_NOT_FOUND']);

    // Each round numbers its games from 1 (#2161): the Super Bowl is round 4's match 1.
    const superBowlPlace = { roundNumber: 4, matchNumber: 1 };
    // Seattle's line of the Super Bowl (#3284): its own points in each quarter but the last, as loaded.
    const seattleLine = { eventId: event.id, gameId: superBowlGameId, sideNumber: sideNumberOfMatchSide(MatchSide.AWAY) };
    // A fifth quarter of regulation is refused; a member may not enter a line.
    expect((await saveGameSideLine({ throwOnError: false, client: a, path: seattleLine, body: sideLineBody({ periods: [3, 6, 3, 0, 1] }) })).error?.error.code).toBe('MATCH_PERIOD_INVALID');
    const outsider = await buildRegisteredUser({ displayName: 'Scoreboard Stranger' });
    expect((await saveGameSideLine({ throwOnError: false, client: outsider.client, path: seattleLine, body: sideLineBody({ periods: [3] }) })).response?.status).toBe(403);
    // Entered again, the line reads as before.
    expect((await saveGameSideLine({ throwOnError: false, client: a, path: seattleLine, body: sideLineBody({ periods: [3, 6, 3] }) })).response?.status).toBe(200);
    expect((await superBowlOf()).periodScores).toEqual(asLoaded);

    // Results come only from the feed (#2074): the routes that cleared a result or a quarter's score,
    // postponed a game or replaced a withdrawn participant are gone, so even a root admin gets 404.
    const removedRoutes = await Promise.all([
      a.delete({ throwOnError: false, url: '/api/v1/events/{eventId}/bracket/rounds/{roundNumber}/matches/{matchNumber}/result', path: { eventId: event.id, ...superBowlPlace } }),
      a.delete({ throwOnError: false, url: '/api/v1/events/{eventId}/bracket/rounds/{roundNumber}/matches/{matchNumber}/periods/{periodNumber}', path: { eventId: event.id, ...superBowlPlace, periodNumber: 2 } }),
      a.post({ throwOnError: false, url: '/api/v1/events/{eventId}/bracket/rounds/{roundNumber}/matches/{matchNumber}/postpone', path: { eventId: event.id, ...superBowlPlace } }),
      a.put({
        throwOnError: false,
        url: '/api/v1/events/{eventId}/participants/{sportEventParticipantId}/replacement',
        path: { eventId: event.id, sportEventParticipantId: superBowl.homeSportEventParticipantId },
        body: {},
        headers: { 'Content-Type': 'application/json' },
      }),
    ]);
    expect(removedRoutes.map((removed) => removed.response?.status)).toEqual([404, 404, 404, 404]);
    expect((await superBowlOf()).periodScores).toEqual(asLoaded);

    // The kept admin result routes write only on a test event (#2074): the loader scored this one
    // because it covers a test slot. Cut loose from its test slot, every kept write but a side's
    // line and a golfer's round (a root admin's one-off remediation on a synced event, #2476, #3284) is 409
    // SPORT_EVENT_NOT_TEST_DATA and changes nothing; linked again, the write goes through.
    const db = getFunctionalPrisma();
    // The season already holds the synced slot beside each test one, so the event's slot links are
    // moved onto those synced slots instead: an event covering no test slot is one the feed scores.
    // Its rounds stay in the same event slots (#2006), so the links move rather than go.
    const links = await db.sportEventSlot.findMany({
      where: { sportEventId: event.id },
      select: { id: true, sportLeagueSeasonCompetitionSlotId: true, seasonSlot: { select: { sportLeagueSeasonId: true, sportLeagueCompetitionSlotId: true } } },
    });
    expect(links.length).toBeGreaterThan(0);
    const synced = await db.sportLeagueSeasonCompetitionSlot.findMany({
      where: { isTestData: false, OR: links.map(({ seasonSlot }) => seasonSlot) },
      select: { id: true, sportLeagueCompetitionSlotId: true },
    });
    const syncedOf = new Map(synced.map((slot) => [slot.sportLeagueCompetitionSlotId, slot.id]));
    const moveLinks = (to: (link: (typeof links)[number]) => string) => db.$transaction(
      links.map((link) => db.sportEventSlot.update({ where: { id: link.id }, data: { sportLeagueSeasonCompetitionSlotId: to(link) } })),
    );
    await moveLinks((link) => expectDefined(syncedOf.get(link.seasonSlot.sportLeagueCompetitionSlotId), 'the synced slot beside the test one'));
    const seahawks = rowOf('Seattle Seahawks');
    const matchPath = { eventId: event.id, ...superBowlPlace };
    const refused = await Promise.all([
      loadEventBracket({ throwOnError: false, client: a, path: { eventId: event.id }, body: { matches: [bracketMatch({ matchNumber: 1, roundNumber: 1, homeSportEventParticipantId: null, awaySportEventParticipantId: null, isNeutralSite: false, scheduledDate: null, advancesTo: null })] } }),
      updateEventBracketMatch({ throwOnError: false, client: a, path: matchPath, body: { isNeutralSite: true } }),
      recordEventMatchResult({ throwOnError: false, client: a, path: matchPath, body: resultBody({ winnerSide: 'AWAY', homeScore: 13, awayScore: 29 }) }),
      cancelEventMatch({ throwOnError: false, client: a, path: matchPath }),
      setEventRoundMatchups({ throwOnError: false, client: a, path: { eventId: event.id, roundNumber: 2 }, body: { matches: [matchup({ matchNumber: 1, homeSportEventParticipantId: seahawks, awaySportEventParticipantId: rowOf('Los Angeles Rams') })] } }),
      applyEventGolfRoundScores({ throwOnError: false, client: a, path: { eventId: event.id, roundNumber: 1 }, body: { rows: [{ participantId: ANY_UUID, strokes: 70, scoreToPar: -2, status: 'FINISHED' }] } }),
      applyEventRaceResults({ throwOnError: false, client: a, path: { eventId: event.id }, body: { isOfficial: true, rows: [{ participantId: ANY_UUID, resultStatus: 'FINISHED', finishPosition: 1, startPosition: null }] } }),
      writeEventGameBoxScore({ throwOnError: false, client: a, path: { eventId: event.id, gameId: superBowlGameId }, body: mayeLine }),
    ]);
    expect(refused.map((reply) => [reply.response?.status, reply.error?.error.code])).toEqual(refused.map(() => [409, 'SPORT_EVENT_NOT_TEST_DATA']));
    // A golfer's round is entered on a synced event too (#3284), so the NFL's is refused for its scoring family, not for being synced.
    const round = await updateEventParticipantGolfRoundScore({ throwOnError: false, client: a, path: { eventId: event.id, roundNumber: 1, sportEventParticipantId: seahawks }, body: { strokes: 70, note: 'From the signed card.' } });
    expect([round.response?.status, round.error?.error.code]).toEqual([422, 'EVENT_SCORING_FAMILY_MISMATCH']);
    expect(await superBowlOf()).toMatchObject({ isNeutralSite: superBowl.isNeutralSite, status: superBowl.status, periodScores: asLoaded });
    await moveLinks((link) => link.sportLeagueSeasonCompetitionSlotId);
    expect((await saveGameSideLine({ throwOnError: false, client: a, path: seattleLine, body: sideLineBody({ periods: [3, 6, 3] }) })).response?.status).toBe(200);

    // --- A contest from the NFL's default template ----------------------------------------------
    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Playoff Commissioner', leagueName: `Gridiron ${RUN}` });
    const member = await buildRegisteredUser({ displayName: 'Playoff Member' });
    const invite = await generateInviteLink({ client: commissioner.client, path: { id: league.id }, body: { maxUses: 1 } });
    await acceptInvitation({ client: member.client, body: { inviteCode: expectDefined(invite.data).invitation.inviteCode } });

    const nflTemplates = expectDefined((await listContestConfigTemplates({
      client: commissioner.client,
      query: { sportLeagueId: nfl.id },
    })).data).templates;
    // A bye counts as a win where a setup scores the teams an entry holds, never where it scores picks (#2170).
    const doubling = expectDefined(nflTemplates.find((template) => template.templateKey === 'nfl-random-draw-doubling'));
    expect(doubling.byeCountsAsWin).toBe(true);
    const predictions = nflTemplates.filter((template) => template.contestFormat === ContestFormat.PREDICTION);
    expect(predictions.length).toBeGreaterThan(0);
    expect(predictions.every((template) => !template.byeCountsAsWin)).toBe(true);
    const templates = nflTemplates.filter((template) => template.contestFormat === ContestFormat.ROSTER);
    expect(templates.map((template) => template.templateKey).sort()).toEqual([
      'nfl-budget-pick-3',
      'nfl-random-draw-doubling', 'nfl-random-draw-doubling-upset-bonus', 'nfl-random-draw-straight-up',
      'nfl-tiered-pick-3',
    ]);
    const tiered = expectDefined(templates.find((template) => template.isDefault && template.contestType === ContestType.TIERED), 'the NFL tiered default');
    expect(tiered.templateKey).toBe('nfl-tiered-pick-3');

    const contest = await createContest({
      throwOnError: false,
      client: commissioner.client,
      path: { id: league.id },
      body: { name: `Playoff Pool ${RUN}`, sportEventIds: [event.id], contestType: ContestType.TIERED, templateId: tiered.id },
    });
    expect(contest.response?.status).toBe(201);
    const contestId = expectDefined(contest.data).contest.id;
    expect((await openContest({ client: commissioner.client, path: { id: league.id, contestId } })).data.contest.status).toBe(ContestStatus.OPEN);

    // One team from each of the NFL's seed tiers (#2160): a 1 seed, a 2 to 4 seed, and a 5 seed or below.
    const lineup = ['Seattle Seahawks', 'New England Patriots', 'Los Angeles Rams'];
    const entryId = expectDefined((await enterContest({ client: member.client, path: { contestId } })).data).entry.id;
    for (const team of lineup) {
      expect((await selectContestPick({ throwOnError: false, client: member.client, path: { contestId, entryId, sportEventParticipantId: rowOf(team) } })).response?.status).toBe(200);
    }
    expect((await submitContestEntry({ throwOnError: false, client: member.client, path: await entrySlotPath(member.client, contestId, entryId, event.id) })).response?.status).toBe(200);

    // --- Kickoff, then settled ----------------------------------------------------------------------
    expect((await setEventSlotsStatus(a, event.id, 'IN_PROGRESS')).data.event.status).toBe('IN_PROGRESS');
    const board = expectDefined((await getContestLeaderboard({ client: member.client, path: { contestId } })).data);
    const points = Object.fromEntries(board.entries.flatMap((entry) => entry.picks)
      .map((pick) => [expectDefined(field.find((row) => row.id === pick.sportEventParticipantId)).participant.name, pick.knockout?.points]));
    // The Seahawks' bye counts as a win, 1, then 2 + 4 + 8; the Patriots 1 + 2 + 4; the Rams 1 + 2.
    expect(points).toEqual({
      'Seattle Seahawks': 15,
      'New England Patriots': 7,
      'Los Angeles Rams': 3,
    });

    expect((await setEventSlotsStatus(a, event.id, 'COMPLETED')).data.event.status).toBe('COMPLETED');
    expect(expectDefined((await getContest({ client: member.client, path: { contestId } })).data).contest.status).toBe(ContestStatus.COMPLETED);
    const settled = await getFunctionalPrisma().contestEntryStanding.findUniqueOrThrow({ where: { contestEntryId: entryId } });
    expect([settled.totalScore, settled.displayPosition]).toEqual([25, '1']);
  });
});
