/**
 * College football's playoff (test code): a fixed twelve-team bracket whose four best seeds skip the
 * first round, placed by the date windows a root admin sets on its rounds, seeded by the root admin
 * (the vendor sends no seeds), released, and every contest it offers set up in both of the cast's
 * leagues: a bracket, a playoff survivor, tiered and budget rosters, a random draw, squares on a
 * first-round game, a playoff pick'em, a Clutch Card over the whole playoff picked before its first
 * round, and Clutch Cards on the semifinals and the championship, each once its round's teams are
 * known and its players rated on the rounds before (#2930). Each round's games are scheduled from the bracket as it stands, the better seed
 * hosting and winning. See `season.season.ts` for what the suite proves and `README.md` for how a
 * run is built.
 */
import {
  claimSquaresBox,
  drawSquaresNumbers,
  getEventSchedule,
  getSeasonSlotBracketSeats,
  getSquaresBoard,
  listEventParticipants,
  listEventSquaresGames,
  runContestDraw,
  setSeasonSlotBracketSeats,
  setSeasonSlotWindow,
  updateIngestionSchedule,
} from '@poolmaster/contract/sdk';
import { awaitJobsIdle, must } from './harness';
import { addSyncedSeason, asksAboutSchedule, awaitJob, awaitOpenFinding, awaitPickRoom, championshipYearOfItsOwn, contestFromSetup, coveredSlots, enter, entrySlotOf, keysLeaning, kickOffNow, lateTomorrowUtc, openFindings, pickBySeed, pickRoster, seasonCast, seasonSlots, settledWinners, syncAndRelease, syncEvents, syncField, syncScores, type CastLeague, type Member, type SeasonSlot, survivorEndedOnFirstSlot } from './journey';
import { SeasonRun } from './run';
import { runAutoReleaseSweep } from './sweeps';
import { NcaafWorld, type NcaafGameRow, type NcaafTeam } from './world/ncaaf-world';

/** The playoff's rounds, in order, by their slots' keys. */
const ROUNDS = ['ROUND_OF_16', 'QUARTERFINAL', 'SEMIFINAL', 'FINAL'] as const;
/** Each round's window as first set, one after another. */
const WINDOW_MS = 5 * 60 * 1000;
/** A round's games are scheduled this long into its window. */
const KICKOFF_INTO_WINDOW_MS = 20_000;
/**
 * Once a round is picked, the root admin moves its window to now, and the vendor its games into it:
 * the window it is moved to, from now, short enough to end before the next round's is moved.
 */
const MOVED_WINDOW_MS = 60_000;
/** Each round's games, in round order: the first round's four (seeds 1 to 4 on a bye), the quarter-finals' four, the semi-finals' two and the championship. */
const PICK_EM_GAMES_BY_ROUND = [4, 4, 2, 1] as const;
/** The vendor's week number the playoff's games carry: one no slot maps, so only their windows place them. */
const PLAYOFF_WEEK = 17;
/** Every game's final score: the better seed, at home, wins 28 (7 a quarter) to 12 (3 a quarter). */
const FINAL_SCORE = [28, 12] as const;
/** The Clutch Card over every round, the league's default card. */
const WHOLE_PLAYOFF_CARD = 'ncaamf-clutch-card-playoff';
/** The Clutch Cards, by the round (its index in `ROUNDS`) each covers. */
const CLUTCH_CARDS: ReadonlyMap<number, string> = new Map([[2, 'ncaamf-clutch-card-semifinals'], [3, 'ncaamf-clutch-card-championship']]);

let run: SeasonRun | undefined;

afterAll(async () => {
  await run?.stop();
});

/** One game of a round to schedule: the better seed at home. */
interface RoundGame {
  better: NcaafTeam;
  worse: NcaafTeam;
}

/** One league's contests on the playoff. */
interface LeaguePlay {
  castLeague: CastLeague;
  bracket: { id: string; name: string };
  rosters: Array<{ id: string; name: string }>;
  drawn: { id: string; name: string };
  squares: { id: string; name: string };
  survivor: { id: string; name: string };
  survivorSlots: Awaited<ReturnType<typeof coveredSlots>>;
  survivorEntries: Map<Member, string>;
  pickEm: { id: string; name: string };
  pickEmSlots: Awaited<ReturnType<typeof coveredSlots>>;
  pickEmEntries: Map<Member, string>;
  cards: Array<{ id: string; name: string }>;
}

test('a synced fixed playoff with first-round byes, placed by date windows, is seeded, set up in two leagues with every contest it offers, picked round by round, played and settled through the API', async () => {
  const world = new NcaafWorld(4);
  world.rosterPlayers();
  // The better a team's seed, the bigger its players' stat lines.
  for (const [index, team] of world.teams.slice(0, 12).entries()) world.strength(team, 2 * (12 - index));
  const active = await SeasonRun.start(['ncaaf'], () => world.routes());
  run = active;
  const year = await championshipYearOfItsOwn(active.admin);
  // A Season's teams are those its games name (#2907): every team plays a regular-season game the
  // day before, each against the next, the last against the first.
  const regularSeasonDay = new Date(Date.now() - 12 * 60 * 60 * 1000);
  for (const [index, team] of world.teams.entries()) {
    if (index % 2 === 0 || index === world.teams.length - 1) world.finish(world.schedule(year, 1, team, world.teams[(index + 1) % world.teams.length], regularSeasonDay), 21, 14);
  }
  // The roster and box score syncs every minute, so a Clutch Card's players and stats are read in time.
  await must(updateIngestionSchedule({ client: active.admin, body: { ROSTER: { intervals: { IN_SEASON: { intervalMinutes: 1 } } }, BOX_SCORES: { enabled: true, intervals: { IN_SEASON: { intervalMinutes: 1 } } } } }), 'Sync rosters and box scores every minute');
  const league = await addSyncedSeason(active, 'ncaamf', 'ncaaf', year);

  // The root admin sets each round's window from the published schedule, one after another.
  // Late tomorrow, so each slot locked by its window takes entries until its games lock it (`lateTomorrowUtc`).
  const firstWindow = lateTomorrowUtc().getTime();
  const windowOf = (round: number) => ({ startsAt: new Date(firstWindow + round * WINDOW_MS), endsAt: new Date(firstWindow + (round + 1) * WINDOW_MS) });
  const roundSlots = await playoffSlots(active, league);
  for (const [round, slot] of roundSlots.entries()) {
    const { startsAt, endsAt } = windowOf(round);
    await must(setSeasonSlotWindow({ client: active.admin, path: { seasonSlotId: slot.id }, body: { startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString(), status: 'CONFIRMED' } }), `Set ${slot.key}'s window`);
  }

  // The first sync maps the league's teams, so the root admin can seat them: seed n is the world's nth
  // team. The roster sync reads the players once their teams are mapped.
  const rosterSince = new Date();
  await syncAndRelease(active, league, async () => undefined);
  await awaitJob(active.admin, 'SYNC_LEAGUE_ROSTER', rosterSince);
  await awaitJobsIdle(active.admin, rosterSince);
  const seedOf = new Map(world.teams.slice(0, 12).map((team, index) => [team.id, index + 1]));
  await seatTheField(active, world, roundSlots);

  // The first round's games: each first-round match's two seats, the better seed at home. The
  // events sync makes the playoff's event on its window, the field sync seats its field, and the
  // next events sync places the games by their window and teams; then it is released.
  const kickoffOf = (round: number) => new Date(windowOf(round).startsAt.getTime() + KICKOFF_INTO_WINDOW_MS);
  let games = scheduleRound(world, year, [[8, 9], [5, 12], [6, 11], [7, 10]].map(([better, worse]) => ({ better: world.teams[better - 1], worse: world.teams[worse - 1] })), kickoffOf(0));
  await syncAndRelease(active, league, async () => undefined);
  const events = await syncAndRelease(active, league, runAutoReleaseSweep);
  const eventId = (await playoffSlots(active, league))[0].sportEventId;
  const event = events.find((each) => each.id === eventId);
  if (!eventId || !event || event.status === 'DRAFT') throw new Error(`The playoff was never released (${JSON.stringify(events.map((each) => [each.name, each.status]))})`);

  const cast = await seasonCast(active, 'Season Suite Playoff');
  const { defaultSportEventRoundMatchGameId: squaresGameId } = await must(listEventSquaresGames({ client: cast[0].commissioner.client, path: { eventId } }), 'List the squares games');
  if (squaresGameId === null) throw new Error('The playoff offers no squares game');

  // Every contest type the playoff offers, set up in both leagues on the one event.
  const plays: LeaguePlay[] = [];
  for (const castLeague of cast) {
    const { commissioner: { client: commissioner }, leagueId, leans, members } = castLeague;
    // A bracket filled before the first round: the better seed of every game, or the worse.
    const bracket = await contestFromSetup(commissioner, leagueId, league.id, 'cfp-bracket-straight-up', [eventId], `${castLeague.name} Bracket`);
    const [bracketSlot] = await coveredSlots(commissioner, bracket.id);
    for (const [member, lean] of leans) expect((await pickBySeed(member, bracket.id, await enter(member, bracket.id), bracketSlot.contestSeasonSlotId, lean)).status).toBe('SUBMITTED');

    // Team rosters: the best seeds or the worst; and a random draw every member enters.
    const rosters = [];
    for (const templateKey of ['cfp-tiered-pick-3', 'cfp-budget-pick-3']) {
      const contest = await contestFromSetup(commissioner, leagueId, league.id, templateKey, [eventId], `${castLeague.name} ${templateKey}`);
      const entrySlotId = await entrySlotOf(commissioner, contest.id);
      for (const [member, lean] of leans) await pickRoster(member, contest.id, await enter(member, contest.id), entrySlotId, lean);
      rosters.push(contest);
    }
    const drawn = await contestFromSetup(commissioner, leagueId, league.id, 'cfp-random-draw-straight-up', [eventId], `${castLeague.name} random draw`);
    for (const member of members) await enter(member, drawn.id);
    await must(runContestDraw({ client: commissioner, path: { contestId: drawn.id } }), 'Run the draw');

    // Squares on the default first-round game: each member claims a row of ten boxes, then the
    // commissioner draws the digits, which closes claiming.
    const squares = await contestFromSetup(commissioner, leagueId, league.id, 'cfp-squares', [eventId], `${castLeague.name} Squares`, { squaresGameId });
    for (const [row, member] of members.entries()) {
      const contestEntryId = await enter(member, squares.id);
      for (let column = 0; column < 10; column += 1) {
        await must(claimSquaresBox({ client: member.client, path: { contestId: squares.id, rowIndex: row, columnIndex: column }, body: { contestEntryId } }), `${member.key} claims a box`);
      }
    }
    expect((await must(drawSquaresNumbers({ client: commissioner, path: { contestId: squares.id } }), 'Draw the squares digits')).digits).not.toBeNull();

    // A playoff survivor, picked a round at a time as each round's games are known.
    const survivor = await contestFromSetup(commissioner, leagueId, league.id, 'cfp-playoff-survivor', [eventId], `${castLeague.name} Survivor`);
    const survivorSlots = await coveredSlots(commissioner, survivor.id);
    const survivorEntries = new Map<Member, string>();
    for (const [member] of leans) survivorEntries.set(member, await enter(member, survivor.id));
    // A playoff pick'em straight up (#2971 slice E): every game of each round, a round a week, picked
    // as each round's games are known: four first-round games (the four best seeds on a bye), then
    // four, two, and the championship alone.
    const pickEm = await contestFromSetup(commissioner, leagueId, league.id, 'cfp-pick-em-straight-up', [eventId], `${castLeague.name} Pick'em`);
    const pickEmSlots = await coveredSlots(commissioner, pickEm.id);
    const pickEmEntries = new Map<Member, string>();
    for (const [member] of leans) pickEmEntries.set(member, await enter(member, pickEm.id));
    plays.push({ castLeague, bracket, rosters, drawn, squares, survivor, survivorSlots, survivorEntries, pickEm, pickEmSlots, pickEmEntries, cards: [] });
  }
  const pickSurvivorRound = async (round: number) => {
    for (const { castLeague, survivor, survivorSlots, survivorEntries } of plays) {
      if (round > 0 && await survivorEndedOnFirstSlot(castLeague, survivor.id)) continue;
      for (const [member, lean] of castLeague.leans) {
        const picking = pickBySeed(member, survivor.id, survivorEntries.get(member) ?? '', survivorSlots[round].contestSeasonSlotId, lean);
        // A WORST member picks the worse seed, who loses, so they go out in the first round and pick no later one.
        if (round > 0 && lean === 'WORST') await expect(picking).rejects.toThrow('PREDICTION_ENTRY_ELIMINATED');
        else await picking;
      }
    }
    // Every member picks every game of the round in the pick'em, the better seeds or the worse.
    for (const { castLeague, pickEm, pickEmSlots, pickEmEntries } of plays) {
      for (const [member, lean] of castLeague.leans) {
        const picked = await pickBySeed(member, pickEm.id, pickEmEntries.get(member) ?? '', pickEmSlots[round].contestSeasonSlotId, lean);
        expect([picked.games.length, picked.games.every((game) => game.pick !== null), picked.status]).toEqual([PICK_EM_GAMES_BY_ROUND[round], true, 'SUBMITTED']);
      }
    }
  };
  // A Clutch Card on a round, or on the whole playoff: a BEST member picks the best-rated players, a WORST member the worst.
  const clutchCardOn = async (templateKey: string) => {
    for (const { castLeague, cards } of plays) {
      const { commissioner: { client: commissioner }, leagueId, leans } = castLeague;
      const card = await contestFromSetup(commissioner, leagueId, league.id, templateKey, [eventId], `${castLeague.name} ${templateKey}`);
      const entrySlotId = await entrySlotOf(commissioner, card.id);
      for (const [member, lean] of leans) {
        const entryId = await enter(member, card.id);
        await awaitPickRoom(member, card.id, entryId);
        await pickRoster(member, card.id, entryId, entrySlotId, lean);
      }
      cards.push(card);
    }
  };
  await pickSurvivorRound(0);
  // A Clutch Card over the whole playoff, picked before its first round: it rates and tiers every
  // team's players at once, and settles only once every covered Game's final box score is read.
  await clutchCardOn(WHOLE_PLAYOFF_CARD);

  // Each round: the root admin moves its window to now and the vendor brings its games into it, the
  // better seed wins, the scores sync reads it, and the vendor schedules the next round's games from
  // the bracket as it now stands (a bye seed's first game).
  // Two rounds' windows never overlap, so a round's moved window starts once the last one's ends.
  let lastWindowEnd = 0;
  for (let round = 0; round < ROUNDS.length; round += 1) {
    const moved = Math.max(Date.now(), lastWindowEnd);
    lastWindowEnd = moved + MOVED_WINDOW_MS;
    await must(setSeasonSlotWindow({ client: active.admin, path: { seasonSlotId: roundSlots[round].id }, body: { startsAt: new Date(moved).toISOString(), endsAt: new Date(moved + MOVED_WINDOW_MS).toISOString(), status: 'CONFIRMED' } }), `Move ${roundSlots[round].key}'s window to now`);
    const thisRound = games;
    await kickOffNow(active, league, [eventId], (to) => world.bringForward(thisRound, to), new Date(moved + KICKOFF_INTO_WINDOW_MS));
    for (const game of games) world.finish(game, ...FINAL_SCORE);
    const scoredAt = new Date();
    await syncScores(active, [eventId]);
    if (round === ROUNDS.length - 1) break;
    // A Clutch Card on the next round picks from a tier set built once this round has completed,
    // its Games' final box scores are read and its players rated again: until then a card on it
    // cannot open (CONTEST_PICKS_NOT_TIERED).
    const nextCard = CLUTCH_CARDS.get(round + 1);
    if (nextCard !== undefined) await awaitJob(active.admin, 'BUILD_PLAYER_TIER_SETS', scoredAt);
    games = scheduleRound(world, year, await nextRound(active, world, eventId, seedOf), kickoffOf(round + 1));
    // The events sync places the new games by their window and teams, and the field sync seats them.
    await syncEvents(active, league);
    await syncField(active, eventId);
    await pickSurvivorRound(round + 1);
    if (nextCard !== undefined) await clutchCardOn(nextCard);
  }

  // Every round has now been played and the feed never states the schedule complete, so
  // the findings check's next run asks the root admin whether it is (#2644, #3723). The row waits for that
  // run, so it reads its findings after it every time, not only when a tick happened to come first.
  await awaitOpenFinding(active.admin, asksAboutSchedule(league.seasonId), 'asking whether the Season\'s schedule is complete');
  expect(active.vendor.unscripted).toEqual([]);
  expect(active.vendor.violations).toEqual([]);
  expect(active.vendor.failures).toEqual([]);
  // Every playoff game the vendor sent is a final match of the event's bracket, so an unplaced-games
  // finding left open can only be the regular-season games', which no slot here places.
  const { matches } = await must(getEventSchedule({ client: active.admin, path: { eventId } }), 'Read the bracket');
  expect(matches.filter((match) => match.isFinal).length).toBe(world.games.filter((game) => game.week === PLAYOFF_WEEK).length);
  const findings = await openFindings(active.admin);
  expect(findings.filter(asksAboutSchedule(league.seasonId))).toHaveLength(1);
  expect(unexpected(findings.filter((finding) => !asksAboutSchedule(league.seasonId)(finding)), league.id, roundSlots)).toEqual([]);
  for (const { castLeague, bracket, rosters, drawn, squares, survivor, pickEm, cards } of plays) {
    expect(cards.length).toBe(CLUTCH_CARDS.size + 1);
    // A Clutch Card settles only once its Games' final box scores are read, a minute or two after the last game.
    const winners = await settledWinners(castLeague, year, [bracket, survivor, pickEm, ...rosters, ...cards, drawn].map((contest) => contest.id), 300_000);
    // Every contest the results decide is won by the league's BEST members: alone in South, tied
    // (each sharing first place) in North. A Clutch Card goes to the members who picked the best-rated players.
    const contests = [bracket, survivor, pickEm, ...rosters, ...cards];
    expect(contests.map((contest) => [contest.name, winners(contest.id)])).toEqual(contests.map((contest) => [contest.name, keysLeaning(castLeague, 'BEST')]));
    const drawWinners = winners(drawn.id) ?? [];
    expect(drawWinners.length).toBeGreaterThan(0);
    for (const winner of drawWinners) expect(castLeague.members.map((member) => member.key)).toContain(winner);

    // The squares grid settled on the game's quarter scores (the home team down the side, 28 in
    // quarters of 7; the visitor across the top, 12 in quarters of 3), each moment won by the box
    // at those last digits: the member holding it, or nobody when it is unclaimed.
    const board = await must(getSquaresBoard({ client: castLeague.commissioner.client, path: { contestId: squares.id } }), 'Read the squares grid');
    expect(board.contestStatus).toBe('COMPLETED');
    expect(board.winners.map((moment) => [moment.periodNumber, moment.rowScore, moment.columnScore])).toEqual([[1, 7, 3], [2, 14, 6], [3, 21, 9], [4, 28, 12]]);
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

/** The run's Season slots of the playoff's rounds, in round order. */
async function playoffSlots(active: SeasonRun, league: Parameters<typeof seasonSlots>[1]): Promise<SeasonSlot[]> {
  const slots = await seasonSlots(active.admin, league);
  return ROUNDS.map((key) => {
    const slot = slots.find((each) => each.key === key);
    if (!slot) throw new Error(`College football has no ${key} slot`);
    return slot;
  });
}

/** The root admin seats every seated round: each seat takes the world's team of its seed. */
async function seatTheField(active: SeasonRun, world: NcaafWorld, roundSlots: readonly SeasonSlot[]): Promise<void> {
  for (const slot of roundSlots.filter((each) => each.bracketSeatCount > 0)) {
    const { slot: seats } = await must(getSeasonSlotBracketSeats({ client: active.admin, path: { seasonSlotId: slot.id } }), `Read ${slot.key}'s seats`);
    const choices = seats.seats.map((seat) => {
      const team = seat.seed === null ? undefined : world.teams.at(seat.seed - 1);
      const listed = seats.teams.find((each) => each.name === team?.full_name);
      if (!listed) throw new Error(`Seed ${String(seat.seed)} is not one of the Season's teams`);
      return { seatId: seat.id, participantId: listed.participantId };
    });
    await must(setSeasonSlotBracketSeats({ client: active.admin, path: { seasonSlotId: slot.id }, body: { seats: choices } }), `Seat ${slot.key}`);
  }
}

/** A round's games, the better seed at home, kicking off together. */
function scheduleRound(world: NcaafWorld, year: number, round: readonly RoundGame[], at: Date): NcaafGameRow[] {
  return round.map(({ better, worse }) => world.schedule(year, PLAYOFF_WEEK, better, worse, at));
}

/** The next round: each match of the bracket still to play whose two sides are known and which has no game yet. */
async function nextRound(active: SeasonRun, world: NcaafWorld, eventId: string, seedOf: ReadonlyMap<number, number>): Promise<RoundGame[]> {
  const { matches } = await must(getEventSchedule({ client: active.admin, path: { eventId } }), 'Read the bracket');
  const { participants } = await must(listEventParticipants({ client: active.admin, path: { eventId } }), 'List the field');
  const teamOf = (fieldRowId: string | null) => {
    const name = participants.find((each) => each.id === fieldRowId)?.participant.name;
    return name === undefined ? undefined : world.teams.find((team) => team.full_name === name);
  };
  const scheduled = (a: NcaafTeam, b: NcaafTeam) => world.games.some((game) => game.week === PLAYOFF_WEEK && ((game.home === a && game.visitor === b) || (game.home === b && game.visitor === a)));
  const seed = (team: NcaafTeam) => seedOf.get(team.id) ?? Number.MAX_SAFE_INTEGER;
  const round = matches.flatMap((match) => {
    const [side1, side2] = [1, 2].map((side) => teamOf(match.sides.find((each) => each.sideNumber === side)?.sportEventParticipantId ?? null));
    if (match.isFinal || !side1 || !side2 || scheduled(side1, side2)) return [];
    return [seed(side1) < seed(side2) ? { better: side1, worse: side2 } : { better: side2, worse: side1 }];
  });
  if (round.length === 0) throw new Error('The bracket holds no next game to schedule');
  return round;
}

/**
 * The open findings the row does not expect: the league's other Seasons' window slots wait for their
 * dates (a warning about each), and the league's regular-season games, which no slot here places,
 * are reported unplaced; anything else is unexpected. The unplaced-games finding is one per Season
 * and names no game, so it cannot say which games it holds: the row checks first that every playoff
 * game is a final match of the bracket, which leaves only the regular-season games for it to hold.
 */
function unexpected(findings: Awaited<ReturnType<typeof openFindings>>, sportLeagueId: string, roundSlots: readonly SeasonSlot[]) {
  const roundSlotIds = new Set(roundSlots.map((slot) => slot.id));
  return findings.flatMap((finding) => {
    const waiting = finding.kind === 'SLOT_DATES_NEEDED' && finding.seasonSlot !== null && !roundSlotIds.has(finding.seasonSlot.id);
    const regularSeason = finding.kind === 'GAMES_UNPLACED' && finding.severity === 'INFO' && finding.sportLeague.id === sportLeagueId;
    // The row plays only the playoff: a regular-season week whose games the feed sends was over
    // before the row's Season was synced, so it is dated by them and never gets an event, and the
    // findings check says so once it has ended (#2165 gave the league its weeks).
    const pastWeek = finding.kind === 'SLOT_NOT_PLAYED' && finding.seasonSlot !== null && !roundSlotIds.has(finding.seasonSlot.id);
    return waiting || regularSeason || pastWeek ? [] : [{ kind: finding.kind, severity: finding.severity, value: finding.providerValue, names: finding.providerValueName, slot: finding.seasonSlot?.name ?? finding.seasonSlot?.id, event: finding.sportEvent?.id }];
  });
}
