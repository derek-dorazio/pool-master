/**
 * College basketball's conference tournaments (test code, #3864): a competition scoped to one
 * conference, its field seated by the root admin from the conference's own teams, its rounds placed
 * by the date windows the root admin sets, and its byes spread over the rounds: the better seeds
 * enter later. Two tournaments stand for the shapes the reference rows give the five: the ACC's, whose
 * first round is a play-in whose winners are linked into the next round's seats, its top seeds
 * waiting two rounds; and the Big 12's, a first round of seeded games with byes into two later
 * rounds and no play-in. A bracket contest on each is filled before the first round in both of the
 * cast's leagues, the better seed of every game or the worse, and the better seed wins every game
 * (at home, 75 to 60). See `season.season.ts` for what the suite proves and `README.md` for how a
 * run is built.
 */
import { getEventSchedule, getSeasonSlotBracketSeats, listEventParticipants, listSportLeagueSeasons, setSeasonSlotBracketSeats, setSeasonSlotWindow } from '@poolmaster/contract/sdk';
import { must } from './harness';
import { addSyncedSeason, asksAboutSchedule, awaitOpenFinding, championshipYearOfItsOwn, contestFromSetup, coveredSlots, enter, keysLeaning, kickOffNow, lateTomorrowUtc, openFindings, pickBySeed, seasonCast, seasonSlots, settledWinners, syncAndRelease, syncEvents, syncField, syncScores, type CastLeague, type SeasonSlot, type SyncedLeague } from './journey';
import { REFERENCE_OPENERS } from './ncaa-tournament';
import { SeasonRun } from './run';
import { runAutoReleaseSweep } from './sweeps';
import { NCAAB_VENDOR, NcaaTournamentWorld, type NcaaGameRow, type NcaaTeam } from './world/ncaa-tournament-world';

/**
 * The tournaments the row plays: each competition's code, the vendor's id of its conference as the
 * reference rows map it, how many teams it seats, and the setup its bracket contest is made from.
 */
const TOURNAMENTS = [
  { code: 'ACC_TOURNAMENT', vendorConference: 1, teams: 15, bracket: 'acc-tournament-bracket-doubling' },
  { code: 'BIG_12_TOURNAMENT', vendorConference: 6, teams: 16, bracket: 'big-12-tournament-bracket-straight-up' },
] as const;
/** A vendor conference no tournament here seats: the two teams that open the reference Seasons. */
const OTHER_CONFERENCE = 24;
/** The order a tournament's rounds are played in, by their slot kinds. */
const ROUND_ORDER: readonly SeasonSlot['slotKind'][] = ['PLAY_IN', 'ROUND_OF_32', 'ROUND_OF_16', 'QUARTERFINAL', 'SEMIFINAL', 'FINAL'];
/** Each round's window as first set, one after another. */
const WINDOW_MS = 5 * 60 * 1000;
/** A round's games are scheduled this long into its window. */
const TIP_OFF_INTO_WINDOW_MS = 20_000;
/** Once a round is picked, the root admin moves its window to now: the window it is moved to, from now. */
const MOVED_WINDOW_MS = 60_000;
/** Every game's final score: the better seed, at home, wins. */
const FINAL_SCORE = [75, 60] as const;

let run: SeasonRun | undefined;

afterAll(async () => {
  await run?.stop();
});

/** One tournament as the row plays it: its round slots in order, its teams by seed, and each league's bracket. */
interface TournamentPlay {
  code: string;
  rounds: SeasonSlot[];
  teamOfSeed: ReadonlyMap<number, NcaaTeam>;
  seedOf: ReadonlyMap<number, number>;
  eventId?: string;
  /** Every game the vendor scheduled for the tournament. */
  games: NcaaGameRow[];
  brackets: Array<{ castLeague: CastLeague; id: string; name: string }>;
}

test('two conference tournaments, one opening with a linked play-in, the other with seeded byes into two later rounds, are seated from their conferences\' teams, placed by date windows, filled in as brackets before their first round in two leagues, played and settled through the API', async () => {
  const counts = TOURNAMENTS.map((tournament) => tournament.teams);
  const conferenceOf = (index: number) => {
    let first = 0;
    for (const [at, count] of counts.entries()) {
      if (index < first + count) return TOURNAMENTS[at].vendorConference;
      first += count;
    }
    return OTHER_CONFERENCE;
  };
  const total = counts.reduce((sum, count) => sum + count, 0);
  const world = new NcaaTournamentWorld(total + 2, NCAAB_VENDOR, conferenceOf);
  for (const [season, opener] of REFERENCE_OPENERS) world.regularSeason(season, world.teams[total], world.teams[total + 1], new Date(opener), 70, 60);
  const active = await SeasonRun.start([NCAAB_VENDOR.prefix], () => world.routes());
  run = active;
  const year = await championshipYearOfItsOwn(active.admin);
  // A Season's teams are those its games name (#2907): every team plays a regular-season game the
  // day before, each against the next, the last against the first.
  const regularSeasonDay = new Date(Date.now() - 12 * 60 * 60 * 1000);
  for (const [index, team] of world.teams.entries()) {
    if (index % 2 === 0 || index === world.teams.length - 1) world.regularSeason(year, team, world.teams[(index + 1) % world.teams.length], regularSeasonDay, 70, 60);
  }
  const league = await addSyncedSeason(active, 'ncaamb', NCAAB_VENDOR.prefix, year);
  // The first sync maps the league's teams and their conferences, so the root admin can seat them.
  await syncAndRelease(active, league, async () => undefined);

  // Each tournament's rounds get windows one after another, late tomorrow, each tournament after the last.
  const firstWindow = lateTomorrowUtc().getTime();
  let windowsSet = 0;
  const windowOf = new Map<string, { startsAt: Date; endsAt: Date }>();
  const plays: TournamentPlay[] = [];
  let firstTeam = 0;
  for (const tournament of TOURNAMENTS) {
    const rounds = await roundsOf(active, league, tournament.code);
    for (const slot of rounds) {
      const window = { startsAt: new Date(firstWindow + windowsSet * WINDOW_MS), endsAt: new Date(firstWindow + (windowsSet + 1) * WINDOW_MS) };
      windowsSet += 1;
      windowOf.set(slot.id, window);
      await must(setSeasonSlotWindow({ client: active.admin, path: { seasonSlotId: slot.id }, body: { startsAt: window.startsAt.toISOString(), endsAt: window.endsAt.toISOString(), status: 'CONFIRMED' } }), `Set ${slot.key}'s window`);
    }
    // Seed n is the conference's nth team, seated wherever the reference rows put seed n.
    const conference = world.teams.slice(firstTeam, firstTeam + tournament.teams);
    firstTeam += tournament.teams;
    const teamOfSeed = new Map(conference.map((team, index) => [index + 1, team]));
    const seedOf = new Map(conference.map((team, index) => [team.id, index + 1]));
    await seatTheField(active, rounds, teamOfSeed);
    plays.push({ code: tournament.code, rounds, teamOfSeed, seedOf, games: [], brackets: [] });
  }
  const tipOffOf = (slot: SeasonSlot) => new Date((windowOf.get(slot.id)?.startsAt.getTime() ?? Number.NaN) + TIP_OFF_INTO_WINDOW_MS);

  // Each tournament's first round: the games of its first seated round's seat pairs, the better seed
  // at home. The events sync makes each tournament's event on its windows, the field sync seats its
  // field, and the next events sync places the games by their window and teams; then they are released.
  const roundGames = new Map<string, NcaaGameRow[]>();
  for (const play of plays) {
    const [opening] = play.rounds;
    const pairs = await openingPairs(active, opening, play.teamOfSeed);
    const games = pairs.map(([better, worse]) => world.schedule(year, null, null, { team: better, seed: play.seedOf.get(better.id) ?? 0 }, { team: worse, seed: play.seedOf.get(worse.id) ?? 0 }, tipOffOf(opening)));
    play.games.push(...games);
    roundGames.set(play.code, games);
  }
  await syncAndRelease(active, league, async () => undefined);
  const events = await syncAndRelease(active, league, runAutoReleaseSweep);
  for (const play of plays) {
    const slots = await seasonSlots(active.admin, league);
    play.eventId = slots.find((slot) => slot.id === play.rounds[0].id)?.sportEventId ?? undefined;
    const event = events.find((each) => each.id === play.eventId);
    if (play.eventId === undefined || !event || event.status === 'DRAFT') throw new Error(`${play.code} was never released (${JSON.stringify(events.map((each) => [each.name, each.status]))}); open findings: ${JSON.stringify(await openFindings(active.admin))}`);
  }

  // A bracket on each tournament in both leagues, filled before its first round: a BEST member
  // picks the better seed of every game, a WORST member the worse, a play-in-fed spot picked as its seat.
  const cast = await seasonCast(active, 'Season Suite Conference');
  for (const [index, play] of plays.entries()) {
    const eventId = play.eventId ?? '';
    for (const castLeague of cast) {
      const { commissioner: { client: commissioner }, leagueId, leans } = castLeague;
      const bracket = await contestFromSetup(commissioner, leagueId, league.id, TOURNAMENTS[index].bracket, [eventId], `${castLeague.name} ${play.code}`);
      const [bracketSlot] = await coveredSlots(commissioner, bracket.id);
      for (const [member, lean] of leans) expect((await pickBySeed(member, bracket.id, await enter(member, bracket.id), bracketSlot.contestSeasonSlotId, lean)).status).toBe('SUBMITTED');
      play.brackets.push({ castLeague, id: bracket.id, name: bracket.name });
    }
  }

  // Round by round: the root admin moves the round's window to now and the vendor brings its games
  // into it, the better seed wins, the scores sync reads it, and the vendor schedules the next
  // round's games from the bracket as it now stands (a bye seed's first game). Two windows of a
  // tournament never overlap, so a round's moved window starts once the last one's ends.
  let lastWindowEnd = 0;
  const roundCount = Math.max(...plays.map((play) => play.rounds.length));
  for (let round = 0; round < roundCount; round += 1) {
    // The tournaments play side by side: each one's round of this place in its order, at once.
    const playing = plays.filter((play) => round < play.rounds.length);
    const moved = Math.max(Date.now(), lastWindowEnd);
    lastWindowEnd = moved + MOVED_WINDOW_MS;
    for (const play of playing) {
      const slot = play.rounds[round];
      await must(setSeasonSlotWindow({ client: active.admin, path: { seasonSlotId: slot.id }, body: { startsAt: new Date(moved).toISOString(), endsAt: new Date(moved + MOVED_WINDOW_MS).toISOString(), status: 'CONFIRMED' } }), `Move ${slot.key}'s window to now`);
    }
    const eventIds = playing.map((play) => play.eventId ?? '');
    const rounds = playing.map((play) => roundGames.get(play.code) ?? []);
    const games = rounds.flat();
    // Each tournament's round is brought forward on its own: their first windows were set apart.
    await kickOffNow(active, league, eventIds, (to) => new Date(Math.max(...rounds.map((each) => world.bringForward(each, to).getTime()))), new Date(moved + TIP_OFF_INTO_WINDOW_MS));
    for (const game of games) world.finish(game, ...FINAL_SCORE);
    await syncScores(active, eventIds);
    const continuing = playing.filter((play) => round + 1 < play.rounds.length);
    for (const play of continuing) {
      const next = play.rounds[round + 1];
      const scheduledNext = (await nextRound(active, world, play.eventId ?? '', play.seedOf, play.games)).map(([better, worse]) => world.schedule(year, null, null, { team: better, seed: play.seedOf.get(better.id) ?? 0 }, { team: worse, seed: play.seedOf.get(worse.id) ?? 0 }, tipOffOf(next)));
      play.games.push(...scheduledNext);
      roundGames.set(play.code, scheduledNext);
    }
    if (continuing.length === 0) continue;
    // The events sync places the new games by their window and teams, and the field sync seats them.
    await syncEvents(active, league);
    for (const play of continuing) await syncField(active, play.eventId ?? '');
  }

  await awaitOpenFinding(active.admin, asksAboutSchedule(league.seasonId), 'asking whether the Season\'s schedule is complete');
  expect([active.vendor.unscripted, active.vendor.violations, active.vendor.failures]).toEqual([[], [], []]);
  for (const play of plays) {
    // Every game the vendor sent for the tournament is a final match of its bracket.
    const { matches } = await must(getEventSchedule({ client: active.admin, path: { eventId: play.eventId ?? '' } }), `Read ${play.code}'s bracket`);
    expect([matches.length, matches.every((match) => match.isFinal)]).toEqual([play.games.length, true]);
  }
  const allSlots = new Set(plays.flatMap((play) => play.rounds.map((slot) => slot.id)));
  expect(unexpected(await openFindings(active.admin), league.id, allSlots, league.seasonId)).toEqual([]);
  for (const castLeague of cast) {
    const brackets = plays.flatMap((play) => play.brackets.filter((bracket) => bracket.castLeague === castLeague));
    const winners = await settledWinners(castLeague, year, brackets.map((bracket) => bracket.id), 120_000);
    // Each bracket goes to the league's BEST members, who picked every winner: shared where two did.
    expect(brackets.map((bracket) => [bracket.name, winners(bracket.id)])).toEqual(brackets.map((bracket) => [bracket.name, keysLeaning(castLeague, 'BEST')]));
  }
});

/** The tournament's round slots in the order they are played. */
async function roundsOf(active: SeasonRun, league: SyncedLeague, code: string): Promise<SeasonSlot[]> {
  const { seasons } = await must(listSportLeagueSeasons({ client: active.admin, path: { sportLeagueId: league.id } }), 'List the Seasons');
  const competition = seasons.find((season) => season.id === league.seasonId)?.phases.flatMap((phase) => phase.competitions).find((each) => each.code === code);
  if (!competition) throw new Error(`The Season has no ${code}`);
  return [...competition.slots].sort((left, right) => ROUND_ORDER.indexOf(left.slotKind) - ROUND_ORDER.indexOf(right.slotKind));
}

/**
 * The root admin seats every seated round of the tournament: each seat takes the conference's team
 * of its seed, but a seat a play-in match's winner fills (by the reference rows' play-in links), which holds no team of its own.
 */
async function seatTheField(active: SeasonRun, rounds: readonly SeasonSlot[], teamOfSeed: ReadonlyMap<number, NcaaTeam>): Promise<void> {
  const read = async (slot: SeasonSlot) => (await must(getSeasonSlotBracketSeats({ client: active.admin, path: { seasonSlotId: slot.id } }), `Read ${slot.key}'s seats`)).slot;
  const seated = rounds.filter((each) => each.bracketSeatCount > 0);
  const fed = new Set<string>();
  for (const slot of seated) for (const link of (await read(slot)).playInLinks) if (link.toSeatId !== null) fed.add(link.toSeatId);
  for (const slot of seated) {
    const seats = await read(slot);
    const choices = seats.seats.filter((seat) => !fed.has(seat.id)).map((seat) => {
      const team = seat.seed === null ? undefined : teamOfSeed.get(seat.seed);
      const listed = seats.teams.find((each) => each.name === team?.full_name);
      if (!listed) throw new Error(`Seed ${String(seat.seed)} of ${slot.key} is not one of the conference's teams`);
      return { seatId: seat.id, participantId: listed.participantId };
    });
    await must(setSeasonSlotBracketSeats({ client: active.admin, path: { seasonSlotId: slot.id }, body: { seats: choices } }), `Seat ${slot.key}`);
  }
}

/** The opening round's games: its seats paired by match, the better seed first. */
async function openingPairs(active: SeasonRun, opening: SeasonSlot, teamOfSeed: ReadonlyMap<number, NcaaTeam>): Promise<Array<[NcaaTeam, NcaaTeam]>> {
  const { slot: seats } = await must(getSeasonSlotBracketSeats({ client: active.admin, path: { seasonSlotId: opening.id } }), `Read ${opening.key}'s seats`);
  const byMatch = new Map<number, number[]>();
  for (const seat of seats.seats) byMatch.set(seat.matchNumber ?? 0, [...(byMatch.get(seat.matchNumber ?? 0) ?? []), seat.seed ?? 0]);
  return [...byMatch.values()].map((seeds) => {
    const [better, worse] = [...seeds].sort((left, right) => left - right).map((seed) => teamOfSeed.get(seed));
    if (better === undefined || worse === undefined) throw new Error(`${opening.key} has a match without two seeded seats`);
    return [better, worse];
  });
}

/** The next round: each match of the bracket still to play whose two sides are known and which has no game among the tournament's `played` yet, the better seed first. */
async function nextRound(active: SeasonRun, world: NcaaTournamentWorld, eventId: string, seedOf: ReadonlyMap<number, number>, played: readonly NcaaGameRow[]): Promise<Array<[NcaaTeam, NcaaTeam]>> {
  const { matches } = await must(getEventSchedule({ client: active.admin, path: { eventId } }), 'Read the bracket');
  const { participants } = await must(listEventParticipants({ client: active.admin, path: { eventId } }), 'List the field');
  const teamOf = (fieldRowId: string | null) => {
    const name = participants.find((each) => each.id === fieldRowId)?.participant.name;
    return name === undefined ? undefined : world.teamNamed(name);
  };
  // Only the tournament's own games count: two teams may also have met in the regular season.
  const scheduled = (a: NcaaTeam, b: NcaaTeam) => played.some((game) => (game.home.team === a && game.away.team === b) || (game.home.team === b && game.away.team === a));
  const seed = (team: NcaaTeam) => seedOf.get(team.id) ?? Number.MAX_SAFE_INTEGER;
  const round = matches.flatMap((match): Array<[NcaaTeam, NcaaTeam]> => {
    const [side1, side2] = [1, 2].map((side) => teamOf(match.sides.find((each) => each.sideNumber === side)?.sportEventParticipantId ?? null));
    // The Season's slate is one event: a match of another tournament is not this one's.
    if (match.isFinal || !side1 || !side2 || !seedOf.has(side1.id) || !seedOf.has(side2.id) || scheduled(side1, side2)) return [];
    return [seed(side1) < seed(side2) ? [side1, side2] : [side2, side1]];
  });
  if (round.length === 0) throw new Error(`The bracket holds no next game to schedule: ${JSON.stringify(matches.map((match) => [match.roundNumber, match.isFinal, match.sides.map((side) => teamOf(side.sportEventParticipantId)?.full_name ?? null)]))}; findings ${JSON.stringify((await openFindings(active.admin)).map((finding) => [finding.kind, finding.seasonSlot?.name, finding.providerValue]))}`);
  return round;
}

/**
 * The open findings the row does not expect: the league's other window slots wait for their dates
 * and the conference tournaments this row does not play for their conferences' teams (a warning
 * about each of their slots); the regular-season games, which no slot here places, are reported
 * unplaced; the question whether the Season's schedule is complete, once the tournaments are over
 * (#2644). Anything else is unexpected.
 */
function unexpected(findings: Awaited<ReturnType<typeof openFindings>>, sportLeagueId: string, playedSlots: ReadonlySet<string>, seasonId: string) {
  return findings.flatMap((finding) => {
    const waiting = (finding.kind === 'SLOT_DATES_NEEDED' || finding.kind === 'CONFERENCE_TEAMS_MISSING') && finding.seasonSlot !== null && !playedSlots.has(finding.seasonSlot.id);
    const regularSeason = finding.kind === 'GAMES_UNPLACED' && finding.severity === 'INFO' && finding.sportLeague.id === sportLeagueId;
    return waiting || regularSeason || asksAboutSchedule(seasonId)(finding) ? [] : [{ kind: finding.kind, severity: finding.severity, value: finding.providerValue, slot: finding.seasonSlot?.name ?? finding.seasonSlot?.id, event: finding.sportEvent?.id }];
  });
}
