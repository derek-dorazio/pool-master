/**
 * A synced best-of-series postseason played through the API (test code), the same way for every
 * league whose playoffs are series: the league's playoff field seated on the Season's bracket seats
 * (loaded from the standings where the vendor sends seeds, keyed in by the root admin where it does
 * not), the playoffs' event released, and a bracket, a playoff survivor and a random draw played
 * wave by wave. Each wave is the earliest round's matches whose two teams are known: from the seats
 * for the first, then from the event's bracket as winners move on (a bye seat's team, a play-in's
 * winner and loser). The better seed hosts and wins every game (side 1 where the seeds are level),
 * so every series is a sweep. A row file names the league; see `README.md` for how a run is built.
 */
import {
  getEventBracket,
  listEvents,
  getSeasonSlotBracketSeats,
  listCups,
  listEventParticipants,
  listSportLeagueConferences,
  loadSeasonSlotProviderSeeds,
  runContestDraw,
  updateIngestionSchedule,
  setSeasonSlotBracketSeats,
  type SeasonSlotBracketSeatsResponse,
} from '@poolmaster/contract/sdk';
import { awaitJobsIdle, must, sleep } from './harness';
import { addSyncedSeason, awaitJob, awaitPickRoom, championshipYearOfItsOwn, contestFromSetup, coveredSlots, enter, entrySlotOf, pickRoster, seasonCast, settledWinners, keysLeaning, kickOffNow, SCHEDULE_AHEAD_MS, type CastLeague, openFindings, pickBySeed, seasonSlots, syncAndRelease, syncEvents, syncField, syncScores, type Member, type SeasonSlot, type SyncedLeague } from './journey';
import { SeasonRun } from './run';
import { runAutoReleaseSweep } from './sweeps';
import { SeriesWorld, type SeriesDialect, type SeriesGameRow, type SeriesTeam } from './world/series-world';

const DAY_MS = 24 * 60 * 60 * 1000;
/** The busy week's day, in a calendar week that has ended; the run's Season starts before it (#3265, #3278). */
const BUSY_WEEK_DAYS_AGO = 10;
const SEASON_STARTS_DAYS_AGO = 14;

/** The slot kinds a postseason plays, in the order it plays them: a wave is one kind's matches. */
const ROUND_ORDER: readonly SeasonSlot['slotKind'][] = ['PLAY_IN', 'ROUND_OF_64', 'ROUND_OF_32', 'ROUND_OF_16', 'QUARTERFINAL', 'SEMIFINAL', 'FINAL'];

export interface SeriesPostseason {
  dialect: SeriesDialect;
  /** Teams in the world, split evenly between the two conferences: enough for every seat. */
  teamCount: number;
  /**
   * The opening night of each reference Season the league has begun before the run (by the
   * vendor's season number): the first-game read dates their calendar weeks from it, so the world
   * lists a regular-season game on it before the run starts.
   */
  referenceOpeners: ReadonlyArray<readonly [number, string]>;
  /** The league's team roster setups (tiered, budget), each set up in both leagues once the first round's teams are decided; none where the league offers none. */
  rosterSetups: readonly string[];
  /**
   * The league's Clutch Cards by the round each covers (`nba-clutch-card-finals` on the FINAL), each
   * set up in both leagues once its round's teams are decided; none where the league has none. A
   * league with any rosters players (its dialect lists them) and reads their box scores.
   */
  clutchCards?: Partial<Record<SeasonSlot['slotKind'], string>>;
}

/** One match to play: its two teams, the better seed first, and the games a sweep of it takes. */
interface WaveMatch {
  slotKind: SeasonSlot['slotKind'];
  seasonSlotId: string;
  /** Its number in its round. */
  matchNumber: number;
  winner: Entrant;
  loser: Entrant;
  games: number;
}

interface Entrant {
  team: SeriesTeam;
  seed: number | null;
}

type Seats = SeasonSlotBracketSeatsResponse['slot'];

const sweepOf = (seriesGames: number) => Math.ceil(seriesGames / 2);
/** The better of two seeds wins; level seeds (two conferences' champions) go to side 1. */
const bySeed = (side1: Entrant, side2: Entrant) =>
  (side2.seed ?? Number.MAX_SAFE_INTEGER) < (side1.seed ?? Number.MAX_SAFE_INTEGER) ? { winner: side2, loser: side1 } : { winner: side1, loser: side2 };

export async function playSeriesPostseason(spec: SeriesPostseason): Promise<SeasonRun> {
  const { dialect } = spec;
  const world = new SeriesWorld(dialect, spec.teamCount);
  if (spec.clutchCards) world.rosterPlayers();
  for (const [season, opener] of spec.referenceOpeners) world.finish(world.schedule(season, 'regular', world.teams[0], world.teams[1], new Date(opener)), 80, 70);
  const active = await SeasonRun.start([dialect.code], () => world.routes());
  try {
    await playOn(active, world, spec);
  } catch (error) {
    await active.stop();
    throw error;
  }
  return active;
}

/** One league's part in a postseason: its contests, and its survivor's entries and slots picked so far. */
interface LeaguePlay {
  castLeague: CastLeague;
  contests: Array<{ id: string; name: string }>;
  cards: Array<{ id: string; name: string }>;
  survivor?: string;
  drawn?: string;
  entries: Map<Member, string>;
  picked: Set<string>;
}

async function playOn(active: SeasonRun, world: SeriesWorld, { dialect, rosterSetups, clutchCards = {} }: SeriesPostseason): Promise<void> {
  const year = await championshipYearOfItsOwn(active.admin);
  // The Season's teams are the teams its games name (#2907), and a series league's slate is its
  // postseason: the vendor lists a regular-season game for every team, which the run's Season
  // (moved to start two weeks back) holds.
  // A minute ago, so the playoffs usually start in the same calendar week as the last regular-season
  // games, as the NHL's and WNBA's 2025 playoffs did. The vendor marks each playoff game postseason,
  // so none lands in that week's event (#3214), and the row waits for no week to end.
  const regularSeasonDay = new Date(Date.now() - 60 * 1000);
  // Each team against the next, the last against the first, so an odd count leaves no team out.
  for (const [index, team] of world.teams.entries()) {
    if (index % 2 === 0 || index === world.teams.length - 1) {
      world.finish(world.schedule(year, 'regular', team, world.teams[(index + 1) % world.teams.length], regularSeasonDay), 80, 70);
    }
  }
  // A week of games is not a knockout (#3265): ten days back, a calendar week the run's Season holds
  // and that has ended, the first two teams meet twice and the second plays the third, so in that
  // week's event a pair meets twice and a team plays three times. A Clutch Card league reads a
  // finished week's Games for its players' ratings, so a later events sync makes the week's event,
  // still a draft, and its Games take the feed's finals (#3278).
  const busyDay = new Date(Date.now() - BUSY_WEEK_DAYS_AGO * DAY_MS);
  const [first, second, third] = world.teams;
  const busyWeek = [[first, second], [second, first], [second, third]].map(([home, visitor], index) => world.schedule(year, 'regular', home, visitor, new Date(busyDay.getTime() + index * 60 * 60 * 1000)));
  for (const game of busyWeek) world.finish(game, 80, 70);
  const picksPlayers = Object.keys(clutchCards).length > 0;
  // The roster and box score syncs every minute, so a Clutch Card's players and stats are read in time.
  if (picksPlayers) await must(updateIngestionSchedule({ client: active.admin, body: { ROSTER: { intervals: { IN_SEASON: { intervalMinutes: 1 } } }, BOX_SCORES: { enabled: true, intervals: { IN_SEASON: { intervalMinutes: 1 } } } } }), 'Sync rosters and box scores every minute');
  const league = await addSyncedSeason(active, dialect.code, dialect.code, year, { startsDaysAgo: SEASON_STARTS_DAYS_AGO });
  const seriesGamesOf = (slot: SeasonSlot) => league.slots.find((each) => each.key === slot.key)?.seriesGames ?? 1;

  // The vendor names no round, so a series is placed by the bracket match its two teams hold: the
  // first sync maps the teams, the root admin seats the playoff field (or loads the vendor's seeds),
  // and the next sync places the first wave's games, which makes the playoffs' event.
  const rosterSince = new Date();
  await syncAndRelease(active, league, async () => undefined);
  if (picksPlayers) {
    // The roster sync reads the players once the events sync has mapped their teams.
    await awaitJob(active.admin, 'SYNC_LEAGUE_ROSTER', rosterSince);
    await awaitJobsIdle(active.admin, rosterSince);
  }
  const seats = await seatTheField(active, world, league, year);
  const slots = await seasonSlots(active.admin, league);
  // The better a team's seed, the bigger its players' stat lines, and a first conference team's a
  // little bigger than the second's of its seed, so the two 1 seeds in the final differ. A team a
  // play-in seats plays at the least strength.
  for (const { seats: seated, teams } of seats.values()) {
    for (const seat of seated) {
      const name = teams.find((team) => team.participantId === seat.participantId)?.name;
      if (name === undefined || seat.seed === null) continue;
      const team = world.teamNamed(name);
      world.strength(team, 2 * (world.teams.length - seat.seed) + (team.conference === dialect.conferences[0] ? 1 : 0));
    }
  }

  const cast = await seasonCast(active, 'Season Suite Series');
  let playoffEventId: string | undefined;
  /** Each league's contests: its bracket at release; its survivor and random draw past any play-in; each Clutch Card at its round. */
  const plays: LeaguePlay[] = cast.map((castLeague) => ({ castLeague, contests: [], cards: [], entries: new Map(), picked: new Set() }));

  /** Each league's survivor picks for a slot the first time a wave plays it; a member out after the first is refused. */
  const pickSurvivor = async (own: LeaguePlay, seasonSlotId: string) => {
    const league = own.castLeague;
    if (own.survivor === undefined || own.picked.has(seasonSlotId)) return;
    const covered = (await coveredSlots(league.commissioner.client, own.survivor)).find((slot) => slot.seasonSlotId === seasonSlotId);
    if (!covered) return;
    const first = own.picked.size === 0;
    own.picked.add(seasonSlotId);
    for (const [member, lean] of league.leans) {
      const picking = pickBySeed(member, own.survivor, own.entries.get(member) ?? '', covered.contestSeasonSlotId, lean);
      // The worse seed is swept, so a member picking it goes out in the first slot and picks no later one.
      if (!first && lean === 'WORST') await expect(picking).rejects.toThrow('PREDICTION_ENTRY_ELIMINATED');
      else await picking;
    }
  };

  let released = false;
  let corrected = false;
  /** When the last wave's scores were read: a Clutch Card's tier set is built after it. */
  let scoredAt = new Date();
  let wave = earliest(seatedMatches(world, slots, seats, seriesGamesOf));
  /**
   * The first game of each series of the round a play-in feeds whose two teams are already seated:
   * the vendor lists it with the play-in, as the league publishes it, so the round has a lock and
   * the bracket filled before the play-in takes entries until then. Its wave plays it as game 1.
   */
  const listedEarly = new Map<string, SeriesGameRow>();
  const seriesKey = (match: Pick<WaveMatch, 'seasonSlotId' | 'matchNumber'>) => `${match.seasonSlotId}#${match.matchNumber}`;
  while (wave.length > 0) {
    const clutchCard = clutchCards[wave[0].slotKind];
    // A Clutch Card on a later round picks from a tier set built once the round before has completed,
    // its Games' final box scores are read and its players rated again: until then a card on it
    // cannot open (CONTEST_PICKS_NOT_TIERED). The wave is scheduled once the set is built.
    if (clutchCard !== undefined && released) await awaitJob(active.admin, 'BUILD_PLAYER_TIER_SETS', scoredAt);
    const startsAt = new Date(Date.now() + SCHEDULE_AHEAD_MS);
    const games = wave.flatMap((match) => {
      // A series listed early plays its later games after its Game 1: the feed numbers a series' games in the order they start.
      const listed = listedEarly.get(seriesKey(match));
      const first = listed?.at ?? startsAt;
      return Array.from({ length: match.games }, (_, game) => (game === 0 && listed) || world.schedule(year, match.slotKind === 'PLAY_IN' ? 'playIn' : 'postseason', match.winner.team, match.loser.team, new Date(first.getTime() + game * 1000)));
    });
    if (wave[0].slotKind === 'PLAY_IN') {
      for (const match of earliest(seatedMatches(world, slots, seats, seriesGamesOf).filter((each) => each.slotKind !== 'PLAY_IN'))) {
        listedEarly.set(seriesKey(match), world.schedule(year, 'postseason', match.winner.team, match.loser.team, new Date(startsAt.getTime() + 60_000)));
      }
    }
    await syncEvents(active, league);

    if (playoffEventId === undefined) {
      const seasonSlot = (await seasonSlots(active.admin, league)).find((slot) => slot.id === wave[0].seasonSlotId);
      playoffEventId = seasonSlot?.sportEventId ?? undefined;
    }
    if (playoffEventId === undefined) throw new Error(`The postseason has no event; open findings: ${JSON.stringify(await openFindings(active.admin))}`);
    if (!released) {
      await syncField(active, playoffEventId);
      const since = new Date();
      await active.whileStopped(runAutoReleaseSweep);
      await awaitJobsIdle(active.admin, since);
      expect(await openFindings(active.admin)).toEqual([]);
      released = true;

      // In each league, a bracket filled before the first wave: each member the better or the worse seed of every series.
      for (const { castLeague, contests } of plays) {
        const bracket = await contestFromSetup(castLeague.commissioner.client, castLeague.leagueId, league.id, `${dialect.code}-bracket-straight-up`, [playoffEventId], `${castLeague.name} Bracket`);
        const [bracketSlot] = await coveredSlots(castLeague.commissioner.client, bracket.id);
        for (const [member, lean] of castLeague.leans) expect((await pickBySeed(member, bracket.id, await enter(member, bracket.id), bracketSlot.contestSeasonSlotId, lean)).status).toBe('SUBMITTED');
        contests.push(bracket);
      }
    } else {
      // The field sync places each new series by the match its two teams hold.
      await syncField(active, playoffEventId);
    }
    for (const own of plays) {
      const { castLeague } = own;
      if (own.drawn === undefined && wave[0].slotKind !== 'PLAY_IN') {
        // A random draw deals its first round's teams and a survivor picks from its games, so both
        // are set up once a play-in has decided them. The survivor is picked a slot at a time.
        const survivor = await contestFromSetup(castLeague.commissioner.client, castLeague.leagueId, league.id, `${dialect.code}-playoff-survivor`, [playoffEventId], `${castLeague.name} Survivor`);
        own.survivor = survivor.id;
        for (const [member] of castLeague.leans) own.entries.set(member, await enter(member, survivor.id));
        const drawn = await contestFromSetup(castLeague.commissioner.client, castLeague.leagueId, league.id, `${dialect.code}-random-draw-straight-up`, [playoffEventId], `${castLeague.name} random draw`);
        own.drawn = drawn.id;
        for (const member of castLeague.members) await enter(member, drawn.id);
        await must(runContestDraw({ client: castLeague.commissioner.client, path: { contestId: drawn.id } }), 'Run the draw');
        own.contests.push(survivor, drawn);
        // Team rosters: each member the best seeds or the worst.
        for (const templateKey of rosterSetups) {
          const roster = await contestFromSetup(castLeague.commissioner.client, castLeague.leagueId, league.id, templateKey, [playoffEventId], `${castLeague.name} ${templateKey}`);
          const entrySlotId = await entrySlotOf(castLeague.commissioner.client, roster.id);
          for (const [member, lean] of castLeague.leans) await pickRoster(member, roster.id, await enter(member, roster.id), entrySlotId, lean);
          own.contests.push(roster);
        }
      }
      await pickSurvivor(own, wave[0].seasonSlotId);
      if (clutchCard !== undefined) {
        // A Clutch Card on the round: once its tier set is built, a BEST member picks the best-rated players, a WORST member the worst.
        const card = await contestFromSetup(castLeague.commissioner.client, castLeague.leagueId, league.id, clutchCard, [playoffEventId], `${castLeague.name} ${clutchCard}`);
        const entrySlotId = await entrySlotOf(castLeague.commissioner.client, card.id);
        for (const [member, lean] of castLeague.leans) {
          const entryId = await enter(member, card.id);
          await awaitPickRoom(member, card.id, entryId);
          await pickRoster(member, card.id, entryId, entrySlotId, lean);
        }
        own.cards.push(card);
      }
    }

    // The vendor brings the wave forward to start now; the better seed wins every game.
    await kickOffNow(active, league, [playoffEventId], (to) => world.bringForward(games, to));
    for (const game of games) world.finish(game, 5, 2);
    scoredAt = new Date();
    await syncScores(active, [playoffEventId]);
    if (!corrected && wave[0].slotKind !== 'PLAY_IN') {
      // A correction mid-postseason: once the first round past any play-in is final (its slot
      // COMPLETED, its contests settled on it), the vendor corrects its first series' first game's
      // score, the winner standing. A series' result is its wins, which did not change, so the
      // sync stores the corrected score and raises nothing: no settled result moved. Nor does any
      // live contest: the bracket, survivor and team rosters all score series wins, never game scores.
      corrected = true;
      const [first] = wave;
      expect((await seasonSlots(active.admin, league)).find((slot) => slot.id === first.seasonSlotId)?.status).toBe('COMPLETED');
      world.finish(games[0], 6, 2);
      await syncScores(active, [playoffEventId]);
      const { matches } = await must(getEventBracket({ client: active.admin, path: { eventId: playoffEventId } }), 'Read the bracket');
      const series = matches.find((match) => match.slot.seasonSlotId === first.seasonSlotId && match.matchNumber === first.matchNumber);
      expect(series?.games.find((game) => game.gameNumber === 1)?.sideResults.find((side) => side.homeAway === 'HOME')?.score).toBe(6);
      expect(await openFindings(active.admin)).toEqual([]);
    }
    wave = earliest(await bracketMatches(active, world, playoffEventId, await seasonSlots(active.admin, league), seriesGamesOf));
  }

  expect(active.vendor.unscripted).toEqual([]);
  expect(active.vendor.violations).toEqual([]);
  expect(active.vendor.failures).toEqual([]);
  await expectWeekPlayedInDraft(active, league, busyWeek.length);
  // The row plays only the postseason: the Season's regular-season slots never get an event, so
  // once every slot an event plays has finished, the root admin is asked whether the Season's
  // schedule is complete (#2644), on the findings check's next run, which may or may not have come
  // yet. It is not complete, and the row leaves the question open.
  const askedAboutSchedule = (finding: { kind: string; sportLeagueSeason?: { id: string } | null }) => finding.kind === 'SEASON_SCHEDULE_NOT_COMPLETE' && finding.sportLeagueSeason?.id === league.seasonId;
  expect((await openFindings(active.admin)).filter((finding) => !askedAboutSchedule(finding))).toEqual([]);
  for (const { castLeague, contests, cards, drawn } of plays) {
    if (drawn === undefined) throw new Error('No wave played a round the random draw covers');
    expect(cards.length).toBe(Object.keys(clutchCards).length);
    // A Clutch Card settles only once its Games' final box scores are read, a minute or two after the last game.
    const winners = await settledWinners(castLeague, year, [...contests, ...cards].map((contest) => contest.id), cards.length > 0 ? 300_000 : 120_000);
    // The bracket, survivor and team rosters go to every member who picked the better seeds, and
    // each Clutch Card to every member who picked the best-rated players: shared where two did.
    const decided = [...contests.filter((contest) => contest.id !== drawn), ...cards];
    expect(decided.map((contest) => [contest.name, winners(contest.id)])).toEqual(decided.map((contest) => [contest.name, keysLeaning(castLeague, 'BEST')]));
    const drawWinners = winners(drawn) ?? [];
    expect(drawWinners.length).toBeGreaterThan(0);
    for (const winner of drawWinners) expect(castLeague.members.map((member) => member.key)).toContain(winner);
    if (cards.length === 0) continue;

    // The league's Clutch Cards make its Clutch Cup. The cup covers every slot of the Season, so it
    // crowns only once the regular season, which this row does not play, is over too: here it
    // stands open, a BEST member leading.
    const { cups } = await must(listCups({ client: castLeague.commissioner.client, path: { id: castLeague.leagueId }, query: { championshipYear: year } }), `List ${castLeague.name}'s cups`);
    const clutchCup = cups.find((cup) => cup.nameKind === 'CLUTCH');
    expect(clutchCup?.status).toBe('OPEN');
    expect(clutchCup?.contests.map((contest) => contest.contestId).sort()).toEqual(cards.map((card) => card.id).sort());
    // Every squad in first place (a shared lead included) leans BEST.
    const leaders = (clutchCup?.standings ?? []).filter((row) => row.position === 1).map((row) => castLeague.members.find((member) => member.squadId === row.squadId)?.key);
    expect(leaders.length).toBeGreaterThan(0);
    for (const leader of leaders) expect(keysLeaning(castLeague, 'BEST')).toContain(leader);
  }
}

/**
 * Seats the playoff field on every seated slot: each seat of a conference's group takes that
 * conference's team of its seed (the league's whole list for a league-wide group). Where the vendor
 * sends seeds, the world's standings send them and the root admin loads them; elsewhere the root
 * admin keys them in. A seat a play-in fills takes no team. Answers each slot's seats as they stand.
 */
async function seatTheField(active: SeasonRun, world: SeriesWorld, league: SyncedLeague, year: number): Promise<Map<string, Seats>> {
  const { conferences } = await must(listSportLeagueConferences({ client: active.admin, path: { sportLeagueId: league.id } }), 'List the conferences');
  const vendorConference = new Map(conferences.map((conference) => [conference.id, conference.providerCodes.find((code) => code.providerLeagueCode === world.dialect.code)?.providerCode]));
  const seated = (await seasonSlots(active.admin, league)).filter((slot) => slot.bracketSeatCount > 0);
  const read = async (slot: SeasonSlot) => (await must(getSeasonSlotBracketSeats({ client: active.admin, path: { seasonSlotId: slot.id } }), `Read ${slot.key}'s seats`)).slot;
  const bySlot = new Map<string, Seats>();
  for (const slot of seated) bySlot.set(slot.id, await read(slot));
  const fedByPlayIn = new Set([...bySlot.values()].flatMap((seats) => seats.playInLinks.flatMap((link) => (link.toSeatId === null ? [] : [link.toSeatId]))));

  for (const [seasonSlotId, seats] of bySlot) {
    const slot = seated.find((each) => each.id === seasonSlotId);
    const choices: Array<{ seatId: string; team: SeriesTeam }> = [];
    for (const seat of seats.seats) {
      if (fedByPlayIn.has(seat.id) || seat.seed === null || seat.seedGroupId === null) continue;
      const group = seats.groups.find((each) => each.id === seat.seedGroupId);
      const conference = group?.conferenceId ? vendorConference.get(group.conferenceId) : null;
      const candidates = conference ? world.teams.filter((team) => team.conference === conference) : world.teams;
      const team = candidates.at(seat.seed - 1);
      if (!team) throw new Error(`The world has no seed ${String(seat.seed)} for ${group?.code ?? 'the league'}`);
      choices.push({ seatId: seat.id, team });
    }
    if (seats.providerSeeds === 'SENT') {
      for (const { team, seatId } of choices) world.seed(year, team, seats.seats.find((seat) => seat.id === seatId)?.seed ?? 0);
      await must(loadSeasonSlotProviderSeeds({ client: active.admin, path: { seasonSlotId } }), `Load ${slot?.key ?? seasonSlotId}'s seeds`);
    } else {
      const participantOf = (team: SeriesTeam) => {
        const listed = seats.teams.find((each) => each.name === team.full_name);
        if (!listed) throw new Error(`${team.full_name} is not one of the Season's teams`);
        return listed.participantId;
      };
      await must(setSeasonSlotBracketSeats({ client: active.admin, path: { seasonSlotId }, body: { seats: choices.map(({ seatId, team }) => ({ seatId, participantId: participantOf(team) })) } }), `Seat ${slot?.key ?? seasonSlotId}`);
    }
    bySlot.set(seasonSlotId, (await must(getSeasonSlotBracketSeats({ client: active.admin, path: { seasonSlotId } }), 'Read the seats')).slot);
  }
  return bySlot;
}

/** The first wave, before the playoffs' event exists: each seated match whose two seats both hold a team. */
function seatedMatches(world: SeriesWorld, slots: readonly SeasonSlot[], bySlot: ReadonlyMap<string, Seats>, seriesGamesOf: (slot: SeasonSlot) => number): WaveMatch[] {
  return [...bySlot].flatMap(([seasonSlotId, seats]) => {
    const slot = slots.find((each) => each.id === seasonSlotId);
    if (!slot) return [];
    const entrant = (matchNumber: number, side: number): Entrant | null => {
      const seat = seats.seats.find((each) => each.matchNumber === matchNumber && each.startingSideNumber === side);
      const name = seats.teams.find((team) => team.participantId === seat?.participantId)?.name;
      return seat && name !== undefined ? { team: world.teamNamed(name), seed: seat.seed } : null;
    };
    const matchNumbers = [...new Set(seats.seats.flatMap((seat) => (seat.matchNumber === null ? [] : [seat.matchNumber])))];
    return matchNumbers.flatMap((matchNumber) => {
      const [side1, side2] = [entrant(matchNumber, 1), entrant(matchNumber, 2)];
      if (!side1 || !side2) return [];
      return [{ slotKind: slot.slotKind, seasonSlotId, matchNumber, games: sweepOf(seriesGamesOf(slot)), ...bySeed(side1, side2) }];
    });
  });
}

/** A later wave: each match of the event's bracket still to play whose two sides are known and which has no games yet. */
async function bracketMatches(active: SeasonRun, world: SeriesWorld, eventId: string, slots: readonly SeasonSlot[], seriesGamesOf: (slot: SeasonSlot) => number): Promise<WaveMatch[]> {
  const { matches } = await must(getEventBracket({ client: active.admin, path: { eventId } }), 'Read the bracket');
  const { participants } = await must(listEventParticipants({ client: active.admin, path: { eventId } }), 'List the field');
  const entrant = (fieldRowId: string | null) => {
    const row = participants.find((each) => each.id === fieldRowId);
    return row ? { team: world.teamNamed(row.participant.name), seed: row.seedNumber } : null;
  };
  // A series listed early (its first game with a play-in) is still to play: only a played one is skipped.
  const scheduled = (a: SeriesTeam, b: SeriesTeam) => world.games.some((game: SeriesGameRow) => game.kind !== 'regular' && game.state === 'final' && ((game.home === a && game.visitor === b) || (game.home === b && game.visitor === a)));
  return matches.flatMap((match) => {
    const slot = slots.find((each) => each.id === match.slot.seasonSlotId);
    const [side1, side2] = [1, 2].map((side) => entrant(match.sides.find((each) => each.sideNumber === side)?.sportEventParticipantId ?? null));
    if (!slot || match.isFinal || !side1 || !side2 || scheduled(side1.team, side2.team)) return [];
    return [{ slotKind: slot.slotKind, seasonSlotId: slot.id, matchNumber: match.matchNumber, games: sweepOf(seriesGamesOf(slot)), ...bySeed(side1, side2) }];
  });
}

/** The matches of the earliest round among them: one wave. */
function earliest(matches: readonly WaveMatch[]): WaveMatch[] {
  const rank = (match: WaveMatch) => ROUND_ORDER.indexOf(match.slotKind);
  const first = Math.min(...matches.map(rank));
  return matches.filter((match) => rank(match) === first);
}

/**
 * The busy week's event holds one match per game, each with its two teams, though a pair meets
 * twice and a team plays three times in it: no game is refused as a team's second (#3265). It is
 * never released, yet its Games take the feed's finals and complete its slot (#3278), so the
 * rating windows read them and no Game of it is overdue.
 */
async function expectWeekPlayedInDraft(active: SeasonRun, league: SyncedLeague, gameCount: number): Promise<void> {
  const { events } = await must(listEvents({ client: active.admin, query: { sportLeagueId: league.id } }), `List ${league.name}'s events`);
  const weeks = events.filter((event) => event.weekName !== null);
  expect(weeks).toHaveLength(1);
  const [week] = weeks;
  expect(week.status).toBe('DRAFT');
  const started = Date.now();
  for (;;) {
    const slot = (await seasonSlots(active.admin, league)).find((each) => each.sportEventId === week.id);
    if (slot?.status === 'COMPLETED') break;
    if (Date.now() - started > 240_000) throw new Error(`The busy week's slot is ${String(slot?.status)}, not COMPLETED`);
    await sleep(2_000);
  }
  const { matches } = await must(getEventBracket({ client: active.admin, path: { eventId: week.id } }), "Read the busy week's games");
  expect(matches).toHaveLength(gameCount);
  expect(matches.every((match) => match.sides.length === 2 && match.sides.every((side) => side.sportEventParticipantId !== null))).toBe(true);
  expect(matches.flatMap((match) => match.games.map((game) => game.status))).toEqual(Array.from({ length: gameCount }, () => 'COMPLETED'));
}
