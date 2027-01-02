/**
 * A synced postseason's contests (test code): the NFL from the fake vendor, its playoff seeds sent
 * by the standings and loaded onto the Season's seats, the playoff event released, and a bracket,
 * a playoff survivor and the team roster contests played round by round, as the vendor schedules
 * each round's games from the last round's winners. The better seed hosts and wins every game. See
 * `season.season.ts` for what the suite proves and `README.md` for how a run is built.
 */
import { claimSquaresBox, drawSquaresNumbers, getSeasonSlotBracketSeats, getSquaresBoard, listCups, listEventSquaresGames, loadSeasonSlotProviderSeeds, runContestDraw, updateIngestionSchedule } from '@poolmaster/contract/sdk';
import { awaitJobsIdle, must } from './harness';
import { addSyncedSeason, asksAboutSchedule, awaitJob, finishSlotNoEventPlays, awaitPickRoom, championshipYearOfItsOwn, contestFromSetup, coveredSlots, enter, entrySlotOf, keysLeaning, kickOffNow, openFindings, pickBySeed, pickRoster, SCHEDULE_AHEAD_MS, seasonCast, seasonSlots, settledWinners, syncAndRelease, syncEvents, syncField, syncScores, type CastLeague, type Member, survivorEndedOnFirstSlot } from './journey';
import { SeasonRun } from './run';
import { runAutoReleaseSweep } from './sweeps';
import { NflWorld, type NflGameRow, type NflTeam } from './world/nfl-world';

let run: SeasonRun | undefined;

afterAll(async () => {
  await run?.stop();
});

/** Each seat-holding slot's seeds loaded from the feed's standings, then the event's field synced so its bracket is built from them. */
async function loadSeeds(active: SeasonRun, slotIds: readonly string[], eventId: string): Promise<void> {
  for (const seasonSlotId of slotIds) {
    const { slot } = await must(getSeasonSlotBracketSeats({ client: active.admin, path: { seasonSlotId } }), 'Read the slot\'s seats');
    if (slot.seats.length > 0) await must(loadSeasonSlotProviderSeeds({ client: active.admin, path: { seasonSlotId } }), 'Load the slot\'s seeds');
  }
  await syncField(active, eventId);
}

test('a synced postseason\'s bracket, playoff survivor, rosters, squares and Clutch Cards are set up in two leagues, picked round by round, played and settled through the API', async () => {
  const world = new NflWorld(16);
  world.rosterPlayers();
  const active = await SeasonRun.start(['nfl'], () => world.routes());
  run = active;
  const year = await championshipYearOfItsOwn(active.admin);
  // The roster and box score syncs every minute, so a Clutch Card's players and stats are read in time.
  await must(updateIngestionSchedule({ client: active.admin, body: { ROSTER: { intervals: { IN_SEASON: { intervalMinutes: 1 } } }, BOX_SCORES: { enabled: true, intervals: { IN_SEASON: { intervalMinutes: 1 } } } } }), 'Sync rosters and box scores every minute');
  const league = await addSyncedSeason(active, 'nfl', 'nfl', year);
  const postseason = league.slots.filter((slot) => slot.place?.seasonType === 'POSTSEASON');
  const weekOf = (index: number) => postseason[index].place?.place ?? Number.NaN;

  // Seeds 1 to 7 in each conference; the Wild Card round is 2 v 7, 3 v 6 and 4 v 5, the better seed at home.
  const conferences = [world.teams.filter((team) => team.conference === 'AFC'), world.teams.filter((team) => team.conference === 'NFC')];
  const seedOf = new Map<number, number>();
  for (const conference of conferences) conference.slice(0, 7).forEach((team, index) => { world.seed(year, team, index + 1); seedOf.set(team.id, index + 1); });
  // The better a team's seed, the bigger its players' stat lines: the 1 seeds' the biggest, and an
  // AFC team's a little bigger than the NFC's of its seed, so the Super Bowl's two 1 seeds differ.
  for (const team of world.teams) world.strength(team, 2 * (8 - (seedOf.get(team.id) ?? 7)) + (team.conference === 'AFC' ? 1 : 0));
  const playRound = (games: readonly NflGameRow[]) => { for (const game of games) world.play(game, 'final', 27, 13); };
  // The Season's teams are the teams its games name (#2907): every team played its first
  // regular-season week, on the Season's first day (the run's Season was moved to start yesterday).
  const firstWeek = league.slots.find((slot) => slot.place?.seasonType === 'REGULAR_SEASON')?.place?.place;
  if (firstWeek == null) throw new Error('The NFL Season has no regular-season week');
  const regularSeasonDay = new Date(Date.now() - 12 * 60 * 60 * 1000);
  // Each team against the next, the last against the first, so an odd count leaves no team out.
  for (const [index, team] of world.teams.entries()) {
    if (index % 2 === 0 || index === world.teams.length - 1) {
      world.play(world.schedule(year, { postseason: false, week: firstWeek }, team, world.teams[(index + 1) % world.teams.length], regularSeasonDay), 'final', 20, 17);
    }
  }
  const scheduleRound = (round: number, pairs: ReadonlyArray<readonly [NflTeam, NflTeam]>, at: Date) => pairs.map(([home, visitor]) => world.schedule(year, { postseason: true, week: weekOf(round) }, home, visitor, at));
  let round = scheduleRound(0, conferences.flatMap((conference) => [[conference[1], conference[6]], [conference[2], conference[5]], [conference[3], conference[4]]] as const), new Date(Date.now() + SCHEDULE_AHEAD_MS));
  // The vendor posts the Super Bowl's kickoff before anyone knows who plays in it (#3252).
  const superBowlKickoff = new Date(Date.now() + 6 * 60 * 60 * 1000);
  const listedSuperBowl = world.listBeforeTeams(year, { postseason: true, week: weekOf(postseason.length - 1) }, superBowlKickoff);

  await syncAndRelease(active, league, async () => undefined);
  // The roster sync reads the players once the events sync has mapped their teams, and their ratings follow.
  const rosterSince = new Date();
  await awaitJob(active.admin, 'SYNC_LEAGUE_ROSTER', rosterSince);
  await awaitJobsIdle(active.admin, rosterSince);
  const slots = await seasonSlots(active.admin, league);
  const playoffEventId = slots.find((slot) => slot.key === postseason[0].key)?.sportEventId;
  if (!playoffEventId) throw new Error('The postseason has no event');
  await loadSeeds(active, slots.filter((slot) => postseason.some((each) => each.key === slot.key)).map((slot) => slot.id), playoffEventId);
  const since = new Date();
  await active.whileStopped(runAutoReleaseSweep);
  await awaitJobsIdle(active.admin, since);
  // Week 1 was played before the league was synced, so the import made no event for it: once its
  // games' end has passed it is a slot no event plays, raised as SLOT_NOT_PLAYED on the findings
  // check's next run, and only a root admin finishes it (#2644). Its move resolves the finding.
  const weekOneKey = league.slots.find((slot) => slot.place?.seasonType === 'REGULAR_SEASON' && slot.place.place === firstWeek)?.key;
  const weekOne = slots.find((slot) => slot.key === weekOneKey);
  if (!weekOne) throw new Error('The NFL Season has no first week');
  const notPlayed = (finding: { kind: string; seasonSlot?: { id: string } | null }) => finding.kind === 'SLOT_NOT_PLAYED' && finding.seasonSlot?.id === weekOne.id;
  expect((await openFindings(active.admin)).filter((finding) => !notPlayed(finding))).toEqual([]);
  await finishSlotNoEventPlays(active, league, weekOne.id);
  expect(await openFindings(active.admin)).toEqual([]);

  const cast = await seasonCast(active, 'Season Suite Playoffs');

  /** One league's contests on the playoffs, set up and picked by its own members. */
  interface LeaguePlay {
    castLeague: CastLeague;
    bracket: { id: string; name: string };
    rosters: Array<{ id: string; name: string }>;
    drawn: { id: string; name: string };
    squares: { id: string; name: string };
    wholePlayoffCard: { id: string; name: string };
    roundCards: Array<{ id: string; name: string }>;
    survivor: { id: string; name: string };
    survivorSlots: Awaited<ReturnType<typeof coveredSlots>>;
    survivorEntries: Map<Member, string>;
  }
  // Squares opens on the Super Bowl from the start: its one match takes the kickoff the vendor posted
  // before its teams are known, so its Game has a lock and is the default, the final's coming first (#3252).
  const squaresGames = await must(listEventSquaresGames({ client: cast[0].commissioner.client, path: { eventId: playoffEventId } }), 'List the squares games');
  const squaresGameId = squaresGames.defaultSportEventRoundMatchGameId;
  if (squaresGameId === null) throw new Error('The playoffs offer no squares game');
  expect(squaresGames.games.length).toBeGreaterThan(0);
  const [superBowlChoice] = squaresGames.games;
  expect([superBowlChoice.sportEventRoundMatchGameId, superBowlChoice.scheduledDate, superBowlChoice.roundNumber, superBowlChoice.sides.map((side) => side.sportEventParticipantId)])
    .toEqual([squaresGameId, superBowlKickoff.toISOString(), postseason.length, [null, null]]);

  // Clutch Cards: the whole playoffs picked now, the conference finals and the Super Bowl each
  // once its round is set. A BEST member picks the best-rated players, a WORST member the worst.
  const clutch = async (castLeague: CastLeague, templateKey: string) => {
    const card = await contestFromSetup(castLeague.commissioner.client, castLeague.leagueId, league.id, templateKey, [playoffEventId], `${castLeague.name} ${templateKey}`);
    const entrySlotId = await entrySlotOf(castLeague.commissioner.client, card.id);
    for (const [member, lean] of castLeague.leans) {
      const entryId = await enter(member, card.id);
      await awaitPickRoom(member, card.id, entryId);
      await pickRoster(member, card.id, entryId, entrySlotId, lean);
    }
    return card;
  };

  // Every contest type the playoffs offer, set up in both leagues on the one event.
  const plays: LeaguePlay[] = [];
  for (const castLeague of cast) {
    const { commissioner: { client: commissioner }, leagueId, leans, members } = castLeague;
    // A bracket filled before the Wild Card round: the better seed of every game, or the worse.
    const bracket = await contestFromSetup(commissioner, leagueId, league.id, 'nfl-bracket-straight-up', [playoffEventId], `${castLeague.name} Bracket`);
    const [bracketSlot] = await coveredSlots(commissioner, bracket.id);
    for (const [member, lean] of leans) expect((await pickBySeed(member, bracket.id, await enter(member, bracket.id), bracketSlot.contestSeasonSlotId, lean)).status).toBe('SUBMITTED');

    // Team rosters: the best seeds or the worst; and a random draw every member enters.
    const rosters = [];
    for (const templateKey of ['nfl-tiered-pick-3', 'nfl-budget-pick-3']) {
      const contest = await contestFromSetup(commissioner, leagueId, league.id, templateKey, [playoffEventId], `${castLeague.name} ${templateKey}`);
      const entrySlotId = await entrySlotOf(commissioner, contest.id);
      for (const [member, lean] of leans) await pickRoster(member, contest.id, await enter(member, contest.id), entrySlotId, lean);
      rosters.push(contest);
    }
    const drawn = await contestFromSetup(commissioner, leagueId, league.id, 'nfl-random-draw-straight-up', [playoffEventId], `${castLeague.name} random draw`);
    for (const member of members) await enter(member, drawn.id);
    await must(runContestDraw({ client: commissioner, path: { contestId: drawn.id } }), 'Run the draw');

    // Squares on the Super Bowl before its teams are known, in both leagues: each member claims a
    // row of ten boxes, then the commissioner draws the digits, which closes claiming.
    const squares = await contestFromSetup(commissioner, leagueId, league.id, 'nfl-squares', [playoffEventId], `${castLeague.name} Squares`, { squaresGameId });
    for (const [row, member] of members.entries()) {
      const contestEntryId = await enter(member, squares.id);
      for (let column = 0; column < 10; column += 1) {
        await must(claimSquaresBox({ client: member.client, path: { contestId: squares.id, rowIndex: row, columnIndex: column }, body: { contestEntryId } }), `${member.key} claims a box`);
      }
    }
    expect((await must(drawSquaresNumbers({ client: commissioner, path: { contestId: squares.id } }), 'Draw the squares digits')).digits).not.toBeNull();

    const wholePlayoffCard = await clutch(castLeague, 'nfl-clutch-card-playoffs');

    // A playoff survivor, picked a round at a time as each round's games are known.
    const survivor = await contestFromSetup(commissioner, leagueId, league.id, 'nfl-playoff-survivor', [playoffEventId], `${castLeague.name} Survivor`);
    const survivorSlots = await coveredSlots(commissioner, survivor.id);
    const survivorEntries = new Map<Member, string>();
    for (const [member] of leans) survivorEntries.set(member, await enter(member, survivor.id));
    plays.push({ castLeague, bracket, rosters, drawn, squares, wholePlayoffCard, roundCards: [], survivor, survivorSlots, survivorEntries });
  }
  const pickSurvivorRound = async (index: number) => {
    for (const { castLeague, survivor, survivorSlots, survivorEntries } of plays) {
      if (index > 0 && await survivorEndedOnFirstSlot(castLeague, survivor.id)) continue;
      for (const [member, lean] of castLeague.leans) {
        const picking = pickBySeed(member, survivor.id, survivorEntries.get(member) ?? '', survivorSlots[index].contestSeasonSlotId, lean);
        // A WORST member picks the worse seed, who loses, so they go out in the first round and pick no later one.
        if (index > 0 && lean === 'WORST') await expect(picking).rejects.toThrow('PREDICTION_ENTRY_ELIMINATED');
        else await picking;
      }
    }
  };
  await pickSurvivorRound(0);

  // Each round: the vendor brings its games forward to kick off now, the better seed wins, the sync reads it, and the vendor
  // schedules the next round from the winners: the 1 seed hosts the worst seed left.
  const winnersOf = (games: readonly NflGameRow[]) => games.map((game) => game.home);
  let left = conferences.map((conference) => [conference[0]]);
  for (let index = 0; index < postseason.length; index += 1) {
    await kickOffNow(active, league, [playoffEventId], (to) => world.bringForward(round, to));
    playRound(round);
    await syncScores(active, [playoffEventId]);
    if (index === postseason.length - 1) break;
    left = left.map((teams, conference) => [...teams, ...winnersOf(round).filter((team) => team.conference === conferences[conference][0].conference)].sort((a, b) => (seedOf.get(a.id) ?? 99) - (seedOf.get(b.id) ?? 99)));
    const pairs: Array<readonly [NflTeam, NflTeam]> = left.every((teams) => teams.length === 1)
      ? [[left[0][0], left[1][0]]]
      : left.flatMap((teams) => Array.from({ length: teams.length / 2 }, (_, pair) => [teams[pair], teams[teams.length - 1 - pair]] as const));
    left = left.map(() => []);
    // The Super Bowl's listed game takes its teams under the same id; every other round is scheduled new.
    round = index + 1 === postseason.length - 1
      ? [world.nameTeams(listedSuperBowl, pairs[0][0], pairs[0][1], new Date(Date.now() + SCHEDULE_AHEAD_MS))]
      : scheduleRound(index + 1, pairs, new Date(Date.now() + SCHEDULE_AHEAD_MS));
    // The events sync reads the new games, and the field sync places the reseeded round from them.
    await syncEvents(active, league);
    await syncField(active, playoffEventId);
    await pickSurvivorRound(index + 1);
    for (const play of plays) {
      if (index + 1 === postseason.length - 2) play.roundCards.push(await clutch(play.castLeague, 'nfl-clutch-card-conference-finals'));
      if (index + 1 === postseason.length - 1) play.roundCards.push(await clutch(play.castLeague, 'nfl-clutch-card-super-bowl'));
    }
  }

  expect(active.vendor.unscripted).toEqual([]);
  expect(active.vendor.violations).toEqual([]);
  expect(active.vendor.failures).toEqual([]);
  // The row plays only the postseason: the root admin may already be asked about its schedule (#2644, #3667).
  expect((await openFindings(active.admin)).filter((finding) => !asksAboutSchedule(league.seasonId)(finding))).toEqual([]);
  for (const { castLeague, bracket, rosters, drawn, squares, wholePlayoffCard, roundCards, survivor } of plays) {
    // A Clutch Card settles only once its Games' final box scores are read, a minute or two after the final whistle.
    const winners = await settledWinners(castLeague, year, [bracket, survivor, ...rosters, ...roundCards, wholePlayoffCard, drawn].map((contest) => contest.id), 300_000);
    // Every contest the results decide is won by the league's BEST members: alone in South, tied
    // (each sharing first place) in North.
    const contests = [bracket, survivor, ...rosters, ...roundCards];
    expect(contests.map((contest) => [contest.name, winners(contest.id)])).toEqual(contests.map((contest) => [contest.name, keysLeaning(castLeague, 'BEST')]));
    const drawWinners = winners(drawn.id) ?? [];
    expect(drawWinners.length).toBeGreaterThan(0);
    for (const winner of drawWinners) expect(castLeague.members.map((member) => member.key)).toContain(winner);
    // The whole-playoff card is picked at the Wild Card round, when the tier order comes from ratings
    // with no earlier season behind them rather than the world's strengths, and it counts every round
    // a player's team plays (the 1 seeds' players miss the Wild Card on a bye): no member is sure
    // to lead it, so it is only checked to settle with a winner.
    expect(winners(wholePlayoffCard.id)?.length ?? 0).toBeGreaterThan(0);

    // The two single-round Clutch Cards make each league's Clutch Cup; the card over the whole
    // playoffs does not count. The cup covers every slot of the Season, so it crowns only once the
    // regular season, which this row does not play, is over too: here it stands open, a BEST member leading.
    const { cups } = await must(listCups({ client: castLeague.commissioner.client, path: { id: castLeague.leagueId }, query: { championshipYear: year } }), `List ${castLeague.name}'s cups`);
    const clutchCup = cups.find((cup) => cup.nameKind === 'CLUTCH');
    expect(clutchCup?.status).toBe('OPEN');
    expect(clutchCup?.contests.map((contest) => contest.contestId).sort()).toEqual(roundCards.map((card) => card.id).sort());
    expect(keysLeaning(castLeague, 'BEST')).toContain(castLeague.members.find((member) => member.squadId === clutchCup?.standings[0]?.squadId)?.key);

    // The squares grid settled on the game's quarter scores, side 1's team down the side and side
    // 2's across the top: the home team 27 in quarters of 6, the visitor 13 in quarters of 3. Each
    // moment is won by the box at those last digits: the member holding it, or nobody when it is unclaimed.
    const board = await must(getSquaresBoard({ client: castLeague.commissioner.client, path: { contestId: squares.id } }), 'Read the squares grid');
    expect(board.contestStatus).toBe('COMPLETED');
    const named = (team: NflTeam, name: string | null) => name === team.full_name || name === team.name;
    const squaresGame = world.games.find((game) => [game.home, game.visitor].some((team) => named(team, board.rowTeamName)) && [game.home, game.visitor].some((team) => named(team, board.columnTeamName)));
    if (squaresGame === undefined) throw new Error(`No game between ${String(board.rowTeamName)} and ${String(board.columnTeamName)}`);
    const quarters = (perQuarter: number, total: number) => [perQuarter, perQuarter * 2, perQuarter * 3, total];
    const [rows, columns] = named(squaresGame.home, board.rowTeamName) ? [quarters(6, 27), quarters(3, 13)] : [quarters(3, 13), quarters(6, 27)];
    expect(board.winners.map((moment) => [moment.periodNumber, moment.rowScore, moment.columnScore])).toEqual([1, 2, 3, 4].map((period, index) => [period, rows[index], columns[index]]));
    const digits = board.digits;
    if (digits === null) throw new Error('The squares digits were never drawn');
    for (const moment of board.winners) {
      const row = digits.rowDigits.indexOf((moment.rowScore ?? Number.NaN) % 10);
      const column = digits.columnDigits.indexOf((moment.columnScore ?? Number.NaN) % 10);
      // Every digit is drawn once on each side, so a missing one is a broken draw, not an empty box.
      expect([row, column].every((index) => index >= 0)).toBe(true);
      const holder = board.boxes.find((box) => box.rowIndex === row && box.columnIndex === column);
      expect(moment.contestEntryId).toBe(holder?.contestEntryId ?? null);
    }
  }
});
