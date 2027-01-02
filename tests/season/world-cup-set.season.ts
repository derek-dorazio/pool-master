/**
 * The FIFA World Cup against played data (test code, #2971 slice B): the committed 2026 set is sent
 * to a fresh site as the QA load sends it, its group stage three matchday events of the league's
 * REGULAR competition and its knockout one event of the POSTSEASON competition, the round of 32
 * seated from FIFA's published bracket, the eight best third-placed teams included. A league runs
 * the World Cup's matchday pick'em straight up on matchday 1: the member backs side 1 in every game,
 * scoring a point for each game side 1 won and nothing for a draw, as a draw pick is not offered
 * (#2016). The knockout releases too: the set states FIFA's ranking before the tournament, which
 * tiers its seated field. Its sweepstake is drawn from the 32 seated teams alone (#2971 slice C):
 * each entry's team scores 1 point for a Round of 32 win, doubling each round to 16 for the final.
 * Its full-tournament sweepstake (#2971 slice D) is made on matchday 1 and covers the whole
 * Season: the draw deals each entry one of the Season's 48 teams before a ball is kicked, and the
 * team scores 1 point for each group win, then 2 for a Round of 32 win, doubling each round to 32
 * for the final. It is scored in each of the four events, and completes after the final.
 *
 * The full-tournament survivor and pick'em (#2971 slice E) are made on matchday 1 too, each covered
 * slot a week across both competitions: a survivor's eight (the third-place play-off left out), a
 * pick'em's nine. The member picks the three matchdays and the round of 32, whose seats are known
 * before a ball is kicked, and a companion's survivor entry picks the same; the commissioner's picks
 * matchday 1 alone. The group stage
 * is played first: the commissioner's entry is out, and stays out in the knockout, its round of 32
 * pick refused. Then the knockout is played, four of its matches settled by shoot-outs. The
 * survivor is over with the round of 16, which the member and the companion left without a pick after
 * four winners: nobody is left, and they share first;
 * the pick'em completes after the final, and the member's scores a point for each game
 * side 1 won, a shoot-out win included.
 *
 * Its full-tournament tiered and budget contests (#3075) are made on matchday 1 too: each entry
 * picks four of the Season's teams once, from matchday 1's tiers or prices, a swap sending it back
 * to be submitted again, and each team scores as the sweepstake's does in every event it plays,
 * every team counting in each event and the events summed.
 */
import { teamHolder } from '../support/pick-holders';
import { gameOneScores } from '../support/game-results';
import { getContest, getEvent, getEventSchedule, getGamePicks, getPickEmLeaderboard, getSelectionState, listEventRounds, releaseEvent, runContestDraw, saveGamePicks, selectContestPick, submitContestEntry, submitGamePicks } from '@poolmaster/contract/sdk';
import { ContestStatus, SurvivorWeekOutcome } from '@poolmaster/shared/domain';
import { PrismaClient } from '@prisma/client';
import { dueMomentsOf, loadCommittedSet, openFindingsLeft, playCommittedSet } from './committed-set';
import { must, SEASON_DATABASE_URL } from './harness';
import { contestFromSetup, coveredSlots, enter, entrySlotOf, pickBySeed, pickRoster, pickSlot, seasonCast } from './journey';
import { SeasonRun } from './run';
import { expectDefined } from '../support/expect-defined';
import { scoreOfText } from '../support/score-text';
import { openedLineupBoard } from '../support/opened-lineups';
import { openedPickEmBoard, openedSurvivorBoard } from '../support/opened-weekly-boards';

const SET = 'soccer-2026-fifa-world-cup/world-cup';
const MATCHDAY_ONE = 'fifa-world-cup-2026-matchday-1';
const MATCHDAYS = [MATCHDAY_ONE, 'fifa-world-cup-2026-matchday-2', 'fifa-world-cup-2026-matchday-3'] as const;
const KNOCKOUT = 'fifa-world-cup-2026';
/** The knockout's scored rounds in play order: a win in the nth scores 2^(n-1) under Escalating; the third-place match scores nothing. */
const SCORED_ROUNDS = ['ROUND_OF_32', 'ROUND_OF_16', 'QUARTERFINAL', 'SEMIFINAL', 'FINAL'] as const;
/**
 * Of matchday 1's 24 games, those side 1 won (the away side, the team the source file lists
 * second; the home side won 12) and those drawn, as openfootball's 2026 file states them.
 */
const MATCHDAY_ONE_WON_BY_SIDE_ONE = 3;
const MATCHDAY_ONE_DRAWN = 9;
/** A team that won its game in each matchday and in the round of 32, each a different one and each in the round of 32. */
const WON_BY_WEEK = ['Germany', 'Brazil', 'Netherlands', 'France'] as const;

let run: SeasonRun | undefined;

afterAll(async () => {
  await run?.stop();
});

test('loads the 2026 World Cup as three group matchday events and a seated knockout event that releases on its stated FIFA ranking, runs the matchday pick\'em on matchday 1, settling a point for each game side 1 won and nothing for a draw, and runs the knockout sweepstake drawn from the 32 seated teams, each team scoring 1 for a Round of 32 win, doubling each round, and the full-tournament sweepstake drawn from the Season\'s 48 teams before matchday 1, each team scoring 1 for a group win and 2 for a Round of 32 win, doubling each round, in each of the four events', async () => {
  const started = await SeasonRun.start([], () => ({}));
  run = started;
  const a = started.admin;
  const { committed, sportLeagueId, eventIdOf } = await loadCommittedSet(a, SET);
  const matchdayId = eventIdOf(MATCHDAY_ONE);
  const knockoutId = eventIdOf(KNOCKOUT);

  // Each event plays the slots of one competition: matchday 1 its WEEK_1 slot of the group stage,
  // the knockout its six rounds. No route names a slot's definition key, so it is read from the database.
  const prisma = new PrismaClient({ datasourceUrl: SEASON_DATABASE_URL });
  try {
    const slotsOf = async (sportEventId: string) => (await prisma.sportEventSlot.findMany({
      where: { sportEventId },
      select: { seasonSlot: { select: { definition: { select: { key: true, competition: { select: { phase: { select: { phase: true } } } } } } } } },
    })).map((slot) => [slot.seasonSlot.definition.competition.phase.phase, slot.seasonSlot.definition.key]).sort(([, left], [, right]) => left.localeCompare(right));
    expect(await slotsOf(matchdayId)).toEqual([['REGULAR', 'WEEK_1']]);
    expect(await slotsOf(knockoutId)).toEqual(['FINAL', 'QUARTERFINAL', 'ROUND_OF_16', 'ROUND_OF_32', 'SEMIFINAL', 'THIRD_PLACE'].map((key) => ['POSTSEASON', key]));
  } finally {
    await prisma.$disconnect();
  }
  // Before a ball is kicked the knockout's 32 seats are filled, each by a different team: the
  // round of 32's sides, and no later round's.
  const bracket = (await must(getEventSchedule({ client: a, path: { eventId: knockoutId } }), 'Read the knockout\'s bracket')).matches;
  const seated = new Set(bracket.flatMap((match) => match.sides.map((side) => side.sportEventParticipantId)).filter((id) => id !== null));
  expect(seated.size).toBe(32);

  // The three matchdays are released, and so is the knockout: its field is tiered by the ranking the
  // set states, so it is ready.
  for (const externalId of MATCHDAYS) {
    const eventId = eventIdOf(externalId);
    await must(releaseEvent({ client: a, path: { eventId } }), `Release ${externalId}`);
    expect((await must(getEvent({ client: a, path: { eventId } }), `Read ${externalId}`)).event.status).toBe('SCHEDULED');
  }
  await must(releaseEvent({ client: a, path: { eventId: knockoutId } }), 'Release the knockout');
  expect((await must(getEvent({ client: a, path: { eventId: knockoutId } }), 'Read the knockout')).event.status).toBe('SCHEDULED');

  const north = (await seasonCast(started, 'world-cup-set')).at(0);
  const commissioner = north?.commissioner;
  const member = north?.members.at(1);
  const companion = north?.members.at(2);
  if (north === undefined || commissioner === undefined || member === undefined || companion === undefined) throw new Error('The cast has no league with a member');

  // --- Matchday pick'em straight up: the member backs side 1 in every game ---------------------------
  const pickEm = await contestFromSetup(commissioner.client, north.leagueId, sportLeagueId, 'world-cup-matchday-pick-em-straight-up', [matchdayId], 'Matchday 1 Pick\'em');
  expect(pickEm.status).toBe(ContestStatus.OPEN);
  const pickEmEntryId = await enter(member, pickEm.id);
  const picked = await pickSlot(member, pickEm.id, pickEmEntryId, await entrySlotOf(member.client, pickEm.id), 'AWAY', true);
  expect(picked.games).toHaveLength(24);
  expect(picked.games.every((game) => game.pick !== null)).toBe(true);

  // --- The knockout's own tiered and budget contests: four of the 32 seated teams, picked before play --
  const knockoutRosters = [];
  for (const [templateKey, name] of [['world-cup-tiered-pick-4', 'Knockout Tiers'], ['world-cup-budget-pick-4', 'Knockout Budget']] as const) {
    const contest = await contestFromSetup(commissioner.client, north.leagueId, sportLeagueId, templateKey, [knockoutId], name);
    expect(contest.status).toBe(ContestStatus.OPEN);
    const entrySlotId = await entrySlotOf(member.client, contest.id);
    for (const [entrant, lean] of [[commissioner, 'BEST'], [member, 'WORST']] as const) await pickRoster(entrant, contest.id, await enter(entrant, contest.id), entrySlotId, lean);
    knockoutRosters.push(contest);
  }

  // --- The knockout sweepstake: the draw deals each entry one of the 32 seated teams -----------------
  const sweepstake = await contestFromSetup(commissioner.client, north.leagueId, sportLeagueId, 'world-cup-random-draw-doubling', [knockoutId], 'Knockout Sweepstake');
  expect(sweepstake.status).toBe(ContestStatus.OPEN);
  await enter(commissioner, sweepstake.id);
  await enter(member, sweepstake.id);
  const dealt = await must(runContestDraw({ client: commissioner.client, path: { contestId: sweepstake.id } }), 'Run the draw');
  expect(dealt.entries.map((entry) => entry.status)).toEqual(['SUBMITTED', 'SUBMITTED']);

  // --- The full-tournament sweepstake: made on matchday 1, dealt from the Season's 48 teams -----------
  const fullTournament = await contestFromSetup(commissioner.client, north.leagueId, sportLeagueId, 'world-cup-full-tournament-random-draw-doubling', [matchdayId], 'World Cup Sweepstake');
  expect(fullTournament.status).toBe(ContestStatus.OPEN);
  // It covers the three group matchdays and the knockout's six slots, in play order, across both competitions.
  const fullTournamentEventIds = fullTournament.sportEvents.map((event) => event.sportEventId);
  expect(fullTournamentEventIds).toEqual([...MATCHDAYS.map(eventIdOf), knockoutId]);
  await enter(commissioner, fullTournament.id);
  await enter(member, fullTournament.id);
  const dealtSeason = await must(runContestDraw({ client: commissioner.client, path: { contestId: fullTournament.id } }), 'Run the full-tournament draw');
  expect(dealtSeason.entries.map((entry) => entry.status)).toEqual(['SUBMITTED', 'SUBMITTED']);
  // Its straight-up twin, beside it in the same league once the commissioner confirms a second of the format: every win scores alike.
  const straightUp = await contestFromSetup(commissioner.client, north.leagueId, sportLeagueId, 'world-cup-full-tournament-random-draw-straight-up', [matchdayId], 'World Cup Sweepstake Straight Up', { confirmedSameFormatContestIds: [fullTournament.id] });
  await enter(commissioner, straightUp.id);
  await enter(member, straightUp.id);
  expect((await must(runContestDraw({ client: commissioner.client, path: { contestId: straightUp.id } }), 'Run the straight-up draw')).entries.map((entry) => entry.status)).toEqual(['SUBMITTED', 'SUBMITTED']);

  // --- The full-tournament survivor and pick'em: made on matchday 1, a week per covered slot --------
  const survivor = await contestFromSetup(commissioner.client, north.leagueId, sportLeagueId, 'world-cup-full-tournament-survivor', [matchdayId], 'World Cup Survivor');
  const pickEmAll = await contestFromSetup(commissioner.client, north.leagueId, sportLeagueId, 'world-cup-full-tournament-pick-em-straight-up', [matchdayId], 'World Cup Pick\'em');
  const survivorWeeks = await coveredSlots(member.client, survivor.id);
  const pickEmWeeks = await coveredSlots(member.client, pickEmAll.id);
  const KNOCKOUT_WEEKS = ['ROUND_OF_32', 'ROUND_OF_16', 'QUARTERFINAL', 'SEMIFINAL', 'FINAL'];
  expect(survivorWeeks.map((week) => week.key)).toEqual(['WEEK_1', 'WEEK_2', 'WEEK_3', ...KNOCKOUT_WEEKS]);
  expect(pickEmWeeks.map((week) => week.key)).toEqual(['WEEK_1', 'WEEK_2', 'WEEK_3', ...KNOCKOUT_WEEKS.slice(0, -1), 'THIRD_PLACE', 'FINAL']);
  expect(survivorWeeks.map((week) => week.sportEventId)).toEqual([...MATCHDAYS.map(eventIdOf), ...KNOCKOUT_WEEKS.map(() => knockoutId)]);
  const memberSurvivor = await enter(member, survivor.id);
  const companionSurvivor = await enter(companion, survivor.id);
  const commissionerSurvivor = await enter(commissioner, survivor.id);
  const memberPickEm = await enter(member, pickEmAll.id);
  // The three matchdays and the round of 32, each a team never picked before; the commissioner matchday 1 alone.
  const PICKED_WEEKS = WON_BY_WEEK.length;
  const survivorPicks: Array<{ sportEventRoundMatchId: string; sportEventParticipantId: string | null }> = [];
  for (const [index, team] of WON_BY_WEEK.entries()) {
    const week = survivorWeeks[index];
    const { games } = await must(getGamePicks({ client: member.client, path: { contestId: survivor.id, entryId: memberSurvivor, contestSeasonSlotId: week.entrySlotId } }), `Read survivor week ${week.key}`);
    const pick = expectDefined(games.flatMap((game) => game.sides.flatMap((side) => (side.team?.name === team ? [{ sportEventRoundMatchId: game.sportEventRoundMatchId, sportEventParticipantId: side.team.sportEventParticipantId }] : []))).at(0), `${team}'s ${week.key} game`);
    survivorPicks.push(pick);
    // The companion picks the same, so two are in once the commissioner is out and the pool plays on (#4625).
    for (const [entrant, entryId] of [[member, memberSurvivor], [companion, companionSurvivor]] as const) {
      const path = { contestId: survivor.id, entryId, contestSeasonSlotId: week.entrySlotId };
      await must(saveGamePicks({ client: entrant.client, path, body: { picks: [{ sportEventRoundMatchId: pick.sportEventRoundMatchId, holder: teamHolder(expectDefined(pick.sportEventParticipantId)) }] } }), `${entrant.key} picks ${team}`);
      expect((await must(submitGamePicks({ body: {}, client: entrant.client, path }), `${entrant.key} submits ${week.key}`)).status).toBe('SUBMITTED');
    }
  }
  expect(new Set(survivorPicks.map((pick) => pick.sportEventParticipantId)).size).toBe(PICKED_WEEKS);
  // Each team once across both competitions, by team and not by field row (#2971 slice E): the round
  // of 32 marks the three group weeks' teams as used, and picking one of them again there, by its
  // knockout field row, is refused.
  const memberRoundOf32Path = { contestId: survivor.id, entryId: memberSurvivor, contestSeasonSlotId: survivorWeeks[3].entrySlotId };
  const memberRoundOf32 = await must(getGamePicks({ client: member.client, path: memberRoundOf32Path }), 'Read the member\'s round of 32 survivor week');
  const usedSides = memberRoundOf32.games.flatMap((game) => game.sides.flatMap((side) => (side.usedInSlot === null ? [] : [{ game, side, usedIn: side.usedInSlot.contestSeasonSlotId }])));
  expect(usedSides.map(({ usedIn }) => usedIn).sort()).toEqual(survivorWeeks.slice(0, 3).map((week) => week.contestSeasonSlotId).sort());
  const reused = usedSides.flatMap(({ game, side }) => (side.pickHolder === null ? [] : [{ sportEventRoundMatchId: game.sportEventRoundMatchId, holder: side.pickHolder }])).at(0);
  if (reused === undefined) throw new Error('No team the member picked in a group week plays the round of 32');
  const refusedReuse = await saveGamePicks({ throwOnError: false, client: member.client, path: memberRoundOf32Path, body: { picks: [reused] } });
  expect([refusedReuse.response?.status, (refusedReuse.error as { error?: { code?: string } } | undefined)?.error?.code]).toEqual([409, 'PREDICTION_TEAM_ALREADY_USED']);
  expect((await pickBySeed(commissioner, survivor.id, commissionerSurvivor, survivorWeeks[0].entrySlotId, 'WORST')).status).toBe('SUBMITTED');
  // The pick'em: side 1 in every game of the same four weeks.
  for (const week of pickEmWeeks.slice(0, PICKED_WEEKS)) {
    const picked = await pickSlot(member, pickEmAll.id, memberPickEm, week.entrySlotId, 'AWAY', true);
    expect([picked.status, picked.games.every((game) => game.pick?.sideNumber === 1)]).toEqual(['SUBMITTED', true]);
  }

  // --- The full-tournament tiered and budget contests: four teams picked once, on matchday 1 -------
  const rosterContests = [];
  for (const [templateKey, name] of [['world-cup-full-tournament-tiered-pick-4', 'World Cup Tiers'], ['world-cup-full-tournament-budget-pick-4', 'World Cup Budget']] as const) {
    // Every one of the Season's 48 teams holds a tier and a price on matchday 1, so the setup is made.
    const contest = await contestFromSetup(commissioner.client, north.leagueId, sportLeagueId, templateKey, [matchdayId], name);
    expect(contest.status).toBe(ContestStatus.OPEN);
    expect(contest.sportEvents.map((event) => event.sportEventId)).toEqual([...MATCHDAYS.map(eventIdOf), knockoutId]);
    const commissionerEntryId = await enter(commissioner, contest.id);
    const memberEntryId = await enter(member, contest.id);
    const entrySlotId = await entrySlotOf(member.client, contest.id);
    await pickRoster(commissioner, contest.id, commissionerEntryId, entrySlotId, 'BEST');
    await pickRoster(member, contest.id, memberEntryId, entrySlotId, 'WORST');
    const room = await must(getSelectionState({ client: member.client, path: { contestId: contest.id }, query: { entryId: memberEntryId } }), 'Read the full-tournament pick room');
    // The room lists matchday 1's field, all 48 teams, and the member holds four of them.
    expect((room.selectionGroups ?? []).flatMap((group) => group.participants)).toHaveLength(48);
    expect((room.selectionGroups ?? []).flatMap((group) => group.participants).filter((row) => row.isSelected === true)).toHaveLength(4);
    if (templateKey.includes('tiered')) {
      // A pick in a full tier swaps out the tier's pick, which sends the entry back to be submitted again.
      const firstTier = expectDefined((room.selectionGroups ?? []).at(0));
      const swapIn = expectDefined(firstTier.participants.find((row) => row.isAvailable && row.isSelected !== true));
      await must(selectContestPick({ client: member.client, path: { contestId: contest.id, entryId: memberEntryId, sportEventParticipantId: swapIn.sportEventParticipantId } }), 'Swap a pick in the first tier');
      const swapped = await must(getSelectionState({ client: member.client, path: { contestId: contest.id }, query: { entryId: memberEntryId } }), 'Read the swapped pick room');
      expect(swapped.selectionGroups?.at(0)?.participants.filter((row) => row.isSelected === true).map((row) => row.sportEventParticipantId)).toEqual([swapIn.sportEventParticipantId]);
      await must(submitContestEntry({ body: {}, client: member.client, path: { contestId: contest.id, entryId: memberEntryId, contestSeasonSlotId: entrySlotId } }), 'Submit the swapped roster');
    }
    rosterContests.push(contest);
  }

  // --- The group stage is played, then the knockout --------------------------------------------------
  // The played set is sent in two parts, the group stage and then the rest: no World Cup round is
  // reseeded, so nothing waits on a round before it (#3715), and two sends of the set stay well
  // inside the root admin's request limit, where 92 sends through each due moment do not (#3227).
  const groupStageEventIds = new Set<string>(MATCHDAYS);
  const groupStagePlayedBy = committed.documents
    .filter(({ dueAt, document }) => dueAt !== null && 'eventReadId' in document && groupStageEventIds.has(document.eventReadId))
    .map(({ dueAt }) => dueAt ?? '').sort().at(-1);
  if (groupStagePlayedBy === undefined) throw new Error('The set states no group stage result');
  const groupStage = await playCommittedSet(a, committed, [groupStagePlayedBy]);
  // Both pools are live into the knockout; the commissioner's survivor entry went out in the groups,
  // at the latest on matchday 2, which it never picked, and it stays out in the knockout.
  expect((await must(getContest({ client: member.client, path: { contestId: survivor.id } }), 'Read the survivor')).contest.status).toBe(ContestStatus.ACTIVE);
  expect((await must(getContest({ client: member.client, path: { contestId: pickEmAll.id } }), 'Read the full-tournament pick\'em')).contest.status).toBe(ContestStatus.ACTIVE);
  const roundOf32Path = { contestId: survivor.id, entryId: commissionerSurvivor, contestSeasonSlotId: survivorWeeks[3].entrySlotId };
  const roundOf32 = await must(getGamePicks({ client: commissioner.client, path: roundOf32Path }), 'Read the round of 32 survivor week');
  const anyTeam = roundOf32.games.flatMap((game) => game.sides.flatMap((side) => (side.team === null ? [] : [{ sportEventRoundMatchId: game.sportEventRoundMatchId, holder: teamHolder(side.team.sportEventParticipantId) }]))).at(0);
  if (anyTeam === undefined) throw new Error('The round of 32 shows no team to pick');
  const refused = await saveGamePicks({ throwOnError: false, client: commissioner.client, path: roundOf32Path, body: { picks: [anyTeam] } });
  expect([refused.response?.status, (refused.error as { error?: { code?: string } } | undefined)?.error?.code]).toEqual([409, 'PREDICTION_ENTRY_ELIMINATED']);

  await playCommittedSet(a, committed, dueMomentsOf(committed).filter((due) => due > groupStagePlayedBy).slice(-1), groupStage);
  // Nothing is left open.
  expect(await openFindingsLeft(a)).toEqual([]);
  expect((await must(getEvent({ client: a, path: { eventId: matchdayId } }), 'Read matchday 1')).event.status).toBe('COMPLETED');
  const matches = (await must(getEventSchedule({ client: a, path: { eventId: matchdayId } }), 'Read matchday 1\'s games')).matches;
  const wonBySideOne = matches.filter((match) => match.sides.some((side) => side.sideNumber === 1 && side.outcome === 'WON')).length;
  const drawn = matches.filter((match) => match.sides.every((side) => side.outcome !== 'WON')).length;
  expect([matches.length, wonBySideOne, drawn]).toEqual([24, MATCHDAY_ONE_WON_BY_SIDE_ONE, MATCHDAY_ONE_DRAWN]);

  expect((await must(getContest({ client: member.client, path: { contestId: pickEm.id } }), 'Read the pick\'em')).contest.status).toBe(ContestStatus.COMPLETED);
  const board = await must(getPickEmLeaderboard({ client: member.client, path: { contestId: pickEm.id } }), 'Read the pick\'em leaderboard');
  expect(board.entries.map((entry) => entry.totalText)).toEqual([String(MATCHDAY_ONE_WON_BY_SIDE_ONE)]);

  // --- The knockout was played too, so the sweepstake settles ---------------------------------------
  expect((await must(getEvent({ client: a, path: { eventId: knockoutId } }), 'Read the knockout')).event.status).toBe('COMPLETED');
  const slotKindOf = new Map((await must(listEventRounds({ client: a, path: { eventId: knockoutId } }), 'Read the knockout\'s rounds')).rounds.map((round) => [round.roundNumber, round.slot.slotKind]));
  // A team's points: each win in a scored round, 1 in the Round of 32, doubling each round.
  const pointsOf = new Map<string, number>();
  for (const match of (await must(getEventSchedule({ client: a, path: { eventId: knockoutId } }), 'Read the played knockout')).matches) {
    const scoredRound = SCORED_ROUNDS.findIndex((slotKind) => slotKind === slotKindOf.get(match.roundNumber));
    const winner = match.sides.find((side) => side.outcome === 'WON')?.sportEventParticipantId;
    if (scoredRound < 0 || winner === undefined || winner === null) continue;
    pointsOf.set(winner, (pointsOf.get(winner) ?? 0) + 2 ** scoredRound);
  }
  expect(Math.max(...pointsOf.values())).toBe(31);
  expect((await must(getContest({ client: member.client, path: { contestId: sweepstake.id } }), 'Read the sweepstake')).contest.status).toBe(ContestStatus.COMPLETED);
  const sweepstakeBoard = await openedLineupBoard(member.client, sweepstake.id);
  expect(sweepstakeBoard.entries).toHaveLength(2);
  for (const entry of sweepstakeBoard.entries) {
    expect(entry.lineup.picks).toHaveLength(1);
    const [pick] = entry.lineup.picks;
    expect(seated.has(pick.sportEventParticipantId)).toBe(true);
    expect(scoreOfText(entry.totalText)).toBe(pointsOf.get(pick.sportEventParticipantId) ?? 0);
  }

  // --- The full-tournament sweepstake: each entry's one team, scored in every event ------------------
  expect((await must(getContest({ client: member.client, path: { contestId: fullTournament.id } }), 'Read the full-tournament sweepstake')).contest.status).toBe(ContestStatus.COMPLETED);
  expect((await must(getContest({ client: member.client, path: { contestId: straightUp.id } }), 'Read the straight-up sweepstake')).contest.status).toBe(ContestStatus.COMPLETED);
  const champion = [...pointsOf].find(([, points]) => points === 31)?.[0];
  /** Each entry's score in each event, and the team it holds there, by entry. */
  const scoredIn = new Map<string, { teams: Set<string>; expected: number }>();
  let fullBoard: Awaited<ReturnType<typeof readFullBoard>> | undefined;
  const readFullBoard = (sportEventId: string) => openedLineupBoard(member.client, fullTournament.id, sportEventId);
  for (const sportEventId of fullTournamentEventIds) {
    const eventBoard = await readFullBoard(sportEventId);
    fullBoard = eventBoard;
    const isKnockout = sportEventId === knockoutId;
    // A group win scores 1 point; a knockout win twice what the knockout-only sweepstake scores it.
    const groupWinsOf = new Map<string, number>();
    if (!isKnockout) {
      for (const match of (await must(getEventSchedule({ client: a, path: { eventId: sportEventId } }), 'Read the matchday\'s games')).matches) {
        const winner = match.sides.find((side) => side.outcome === 'WON')?.sportEventParticipantId;
        if (winner !== undefined && winner !== null) groupWinsOf.set(winner, (groupWinsOf.get(winner) ?? 0) + 1);
      }
    }
    expect(eventBoard.entries).toHaveLength(2);
    for (const entry of eventBoard.entries) {
      const sofar = scoredIn.get(entry.id) ?? { teams: new Set<string>(), expected: 0 };
      scoredIn.set(entry.id, sofar);
      const eventScore = scoreOfText(entry.slotResult?.totalText);
      // One dealt team, shown in each event as its own field row there. The knockout's field is
      // its 32 seated teams, so a team that went out in the groups has no row there: the entry has
      // no pick to score and so no score in that event, and its opened row lists the team apart, as out.
      const pick = entry.lineup.picks.at(0);
      if (pick === undefined) {
        expect(isKnockout).toBe(true);
        expect(eventScore).toBeNull();
        expect(entry.lineup.picksOutsideField.map((outside) => [sofar.teams.has(outside.participantId), outside.standing])).toEqual([[true, 'OUT']]);
        continue;
      }
      expect(entry.lineup.picks).toHaveLength(1);
      expect(entry.lineup.picksOutsideField).toEqual([]);
      const expected = isKnockout ? 2 * (pointsOf.get(pick.sportEventParticipantId) ?? 0) : groupWinsOf.get(pick.sportEventParticipantId) ?? 0;
      expect(scoreOfText(pick.totalText)).toBe(expected);
      expect(eventScore).toBe(expected);
      // After the final every team but the champion is out.
      if (isKnockout) expect(pick.knockout?.standing).toBe(pick.sportEventParticipantId === champion ? 'CHAMPION' : 'OUT');
      sofar.teams.add(pick.participantId);
      sofar.expected += expected;
    }
  }
  // The same team in all four events, and the contest total their sum; the two entries hold different teams.
  for (const entry of fullBoard?.entries ?? []) {
    const scored = scoredIn.get(entry.id);
    expect(scored?.teams.size).toBe(1);
    expect(scoreOfText(entry.totalText)).toBe(scored?.expected);
  }
  expect(new Set([...scoredIn.values()].flatMap((scored) => [...scored.teams])).size).toBe(2);

  // --- The full-tournament survivor and pick'em, settled week by week across both competitions -------
  // Each match's winner, the side that won after extra time or in a shoot-out: four knockout matches
  // level after extra time were settled by a shoot-out, each with its winner.
  const playedMatches = (await Promise.all([...MATCHDAYS.map(eventIdOf), knockoutId].map(async (eventId) => (await must(getEventSchedule({ client: a, path: { eventId } }), 'Read a played event')).matches))).flat();
  const knockoutMatches = playedMatches.filter((match) => match.sportEventId === knockoutId);
  const shootOuts: { match: (typeof playedMatches)[number]; scores: Awaited<ReturnType<typeof gameOneScores>> }[] = [];
  for (const match of knockoutMatches) {
    const scores = await gameOneScores(a, match);
    if (scores.homeShootoutScore !== null) shootOuts.push({ match, scores });
  }
  expect(shootOuts).toHaveLength(4);
  for (const { match, scores } of shootOuts) {
    expect(scores.homeScore).toBe(scores.awayScore);
    expect(match.sides.filter((side) => side.outcome === 'WON')).toHaveLength(1);
  }
  const winnerOf = new Map(playedMatches.map((match) => [match.id, match.sides.find((side) => side.outcome === 'WON') ?? null]));
  // The member's survivor run, and the companion's with the same picks: every pick won, and both went
  // out in the round of 16, which they left without a pick. Nobody was left then, so the pool ended
  // on that week (#4625) and the two share first.
  const { SURVIVED: S, ELIMINATED: E } = SurvivorWeekOutcome;
  const won = survivorPicks.map((pick) => winnerOf.get(pick.sportEventRoundMatchId)?.sportEventParticipantId === pick.sportEventParticipantId);
  expect(won).toEqual(WON_BY_WEEK.map(() => true));
  const outAt = PICKED_WEEKS;
  const playedWeeks = survivorWeeks.slice(0, outAt + 1);
  const expectedRun = playedWeeks.map((_, index) => (index < outAt ? S : E));
  expect((await must(getContest({ client: member.client, path: { contestId: survivor.id } }), 'Read the survivor')).contest.status).toBe(ContestStatus.COMPLETED);
  const survivorBoard = await openedSurvivorBoard(member.client, survivor.id);
  expect(survivorBoard.weeks.map((week) => week.contestSeasonSlotId)).toEqual(playedWeeks.map((week) => week.contestSeasonSlotId));
  const runOf = (entryId: string) => survivorBoard.entries.find((entry) => entry.id === entryId);
  expect(runOf(memberSurvivor)?.weeks.map((week) => week.outcome)).toEqual(expectedRun);
  for (const entryId of [memberSurvivor, companionSurvivor]) expect([runOf(entryId)?.alive, runOf(entryId)?.totalText, runOf(entryId)?.displayPosition]).toEqual([false, String(outAt), 'T1']);
  expect(runOf(commissionerSurvivor)?.alive).toBe(false);
  expect(runOf(commissionerSurvivor)?.weeks.slice(2).every((week) => week.outcome === null)).toBe(true);
  // The member's pick'em: a point for each game side 1 won in the four weeks it picked, nothing after.
  const pickedWeekSlots = new Set(pickEmWeeks.slice(0, PICKED_WEEKS).map((week) => week.seasonSlotId));
  const sideOneWins = playedMatches.filter((match) => pickedWeekSlots.has(match.slot.seasonSlotId) && winnerOf.get(match.id)?.sideNumber === 1).length;
  expect((await must(getContest({ client: member.client, path: { contestId: pickEmAll.id } }), 'Read the full-tournament pick\'em')).contest.status).toBe(ContestStatus.COMPLETED);
  const fullPickEmBoard = await openedPickEmBoard(member.client, pickEmAll.id);
  expect(fullPickEmBoard.weeks.map((week) => week.contestSeasonSlotId)).toEqual(pickEmWeeks.map((week) => week.contestSeasonSlotId));
  expect(fullPickEmBoard.entries.map((entry) => [entry.totalText, entry.weeks.map((week) => week.slotResult !== null)])).toEqual([[String(sideOneWins), pickEmWeeks.map((_, index) => index < PICKED_WEEKS)]]);

  // --- The knockout's tiered and budget contests: each entry's total is its counted picks' knockout points --
  for (const contest of knockoutRosters) {
    expect((await must(getContest({ client: member.client, path: { contestId: contest.id } }), `Read ${contest.name}`)).contest.status).toBe(ContestStatus.COMPLETED);
    const board = await openedLineupBoard(member.client, contest.id);
    expect(board.entries).toHaveLength(2);
    for (const entry of board.entries) {
      const counted = entry.lineup.picks.map((pick) => scoreOfText(pick.totalText) ?? 0).sort((left, right) => right - left).slice(0, board.countingRule.count);
      expect(scoreOfText(entry.totalText)).toBe(counted.reduce((sum, points) => sum + points, 0));
    }
    expect(board.entries.some((entry) => scoreOfText(entry.totalText) !== 0)).toBe(true);
  }

  // --- The full-tournament tiered and budget contests: four teams, all counting in each event --------
  for (const contest of rosterContests) {
    expect((await must(getContest({ client: member.client, path: { contestId: contest.id } }), `Read ${contest.name}`)).contest.status).toBe(ContestStatus.COMPLETED);
    const heldTeams = new Map<string, Set<string>>();
    const expectedTotal = new Map<string, number>();
    const readRosterBoard = (sportEventId: string) => openedLineupBoard(member.client, contest.id, sportEventId);
    let lastBoard: Awaited<ReturnType<typeof readRosterBoard>> | undefined;
    for (const sportEventId of fullTournamentEventIds) {
      const eventBoard = await readRosterBoard(sportEventId);
      lastBoard = eventBoard;
      const isKnockout = sportEventId === knockoutId;
      const groupWinsOf = new Map<string, number>();
      if (!isKnockout) {
        for (const match of (await must(getEventSchedule({ client: a, path: { eventId: sportEventId } }), 'Read the matchday\'s games')).matches) {
          const winner = match.sides.find((side) => side.outcome === 'WON')?.sportEventParticipantId;
          if (winner !== undefined && winner !== null) groupWinsOf.set(winner, (groupWinsOf.get(winner) ?? 0) + 1);
        }
      }
      expect(eventBoard.entries).toHaveLength(2);
      for (const entry of eventBoard.entries) {
        const teams = heldTeams.get(entry.id) ?? new Set<string>();
        heldTeams.set(entry.id, teams);
        // Every group matchday's field holds all 48 teams, so all four picks play there; the
        // knockout's holds the 32 seated, so a team out in the groups is listed apart, as out.
        if (!isKnockout) expect(entry.lineup.picks).toHaveLength(4);
        expect(entry.lineup.picks.length + entry.lineup.picksOutsideField.length).toBe(4);
        let eventTotal = 0;
        for (const pick of entry.lineup.picks) {
          if (sportEventId === matchdayId) teams.add(pick.participantId);
          else expect(teams.has(pick.participantId)).toBe(true);
          const expected = isKnockout ? 2 * (pointsOf.get(pick.sportEventParticipantId) ?? 0) : groupWinsOf.get(pick.sportEventParticipantId) ?? 0;
          expect(scoreOfText(pick.totalText)).toBe(expected);
          eventTotal += expected;
        }
        for (const outside of entry.lineup.picksOutsideField) {
          expect([teams.has(outside.participantId), outside.standing]).toEqual([true, 'OUT']);
        }
        // Every pick counts in each event (the best 4 of 4), and the event's score is their sum.
        expect(scoreOfText(entry.slotResult?.totalText) ?? 0).toBe(eventTotal);
        expectedTotal.set(entry.id, (expectedTotal.get(entry.id) ?? 0) + eventTotal);
      }
    }
    // The same four teams in every event, and the contest total the sum of its events.
    for (const entry of lastBoard?.entries ?? []) {
      expect(heldTeams.get(entry.id)?.size).toBe(4);
        expect(scoreOfText(entry.totalText)).toBe(expectedTotal.get(entry.id));
    }
  }
  expect([started.vendor.unscripted, started.vendor.violations, started.vendor.failures]).toEqual([[], [], []]);
}, 20 * 60 * 1000);
