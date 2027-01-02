/**
 * A synced single-game tournament with play-ins and regions (test code): an NCAA basketball
 * tournament (the men's or the women's, by its dialect) from the fake vendor, its regions named and its field seated by the root admin from
 * the committee's bracket (the vendor's bracket order is never read), the First Four's winners
 * linked into their round-of-64 seats, and every contest the tournament offers set up in both of the
 * cast's leagues: a bracket with its tiebreaker (picked before the First Four, a play-in-fed spot
 * included), a tournament survivor, team rosters, a random draw, a second survivor started at the
 * round of 32 once the round of 64 has begun, squares on the championship game, and Clutch Cards on
 * the semifinals and the championship, each once its round's teams are known and its players rated
 * on the rounds before (#2930), which make each league's Clutch Cup; where the dialect names one, a
 * Clutch Card over the whole tournament too, set up once the First Four is decided and settled to
 * the entries its board places first (only the First Four's players are rated then, so its tiers
 * do not follow the seeds). The better seed
 * wins every game (the bracket's first team of a First Four game, whose seeds are level). The
 * vendor then corrects the championship's score, and the root admin re-settles it. See
 * `season.season.ts` for what the suite proves and `README.md` for how a run is built. One row file
 * a league plays it, so each is its own job in the season workflow.
 */
import {
  claimSquaresBox,
  drawSquaresNumbers,
  getContestLeaderboard,
  getEventSchedule,
  getSeasonSlotBracketSeats,
  getSquaresBoard,
  listEventParticipants,
  listCups,
  listEventSquaresGames,
  runContestDraw,
  setSeasonSlotBracketSeats,
  setSeasonSlotPlayInLinks,
  updateIngestionSchedule,
  type SeasonSlotBracketSeatsResponse,
} from '@poolmaster/contract/sdk';
import { automaticResettleDueNow, awaitJobsIdle, must } from './harness';
import { addSyncedSeason, awaitJob, awaitPickRoom, championshipYearOfItsOwn, contestFromSetup, coveredSlots, enter, entrySlotOf, keysLeaning, kickOffNow, openFindings, pickBySeed, pickRoster, SCHEDULE_AHEAD_MS, seasonCast, seasonSlots, settledWinners, syncAndRelease, syncEvents, syncField, syncScores, type CastLeague, type Member, type SeasonSlot, survivorEndedOnFirstSlot } from './journey';
import { SeasonRun } from './run';
import { scoreOfText } from '../support/score-text';
import { runAutoReleaseSweep } from './sweeps';
import { NCAAB_VENDOR, NCAAW_VENDOR, NcaaTournamentWorld, type NcaaGameRow, type NcaaRegion, type NcaaTeam, type NcaaVendorDialect } from './world/ncaa-tournament-world';

/** The regions as the committee names them this Season, in the bracket's order of its seed groups. */
const REGIONS: readonly NcaaRegion[] = [{ id: 1, label: 'East' }, { id: 2, label: 'West' }, { id: 3, label: 'South' }, { id: 4, label: 'Midwest' }];
/** The First Four: the region (by its place in `REGIONS`) and seed of each round-of-64 seat a play-in fills. */
const PLAY_IN_SEATS: ReadonlyArray<readonly [region: number, seed: number]> = [[0, 16], [1, 16], [2, 11], [3, 11]];
/** Every game's score: the better seed's, then the other's. */
const WIN = [75, 60] as const;
/** The championship's score, which the commissioner of North guesses the total of exactly. */
const CHAMPIONSHIP = [72, 61] as const;
/** The championship's corrected score after it is final: the winner stands, the total moves by one. */
const CORRECTED_CHAMPIONSHIP = [73, 61] as const;
/** One tournament league as the row plays it: its vendor, its league and the setups its contests are made from. */
export interface NcaaTournamentDialect {
  /** How its vendor serves it; the vendor's prefix is also the provider league's code. */
  vendor: NcaaVendorDialect;
  /** The sport league's code. */
  league: string;
  setups: { bracket: string; survivor: string; rosters: readonly string[]; draw: string; squares: string };
  /**
   * Its Clutch Cards by the round each covers, each set up in both leagues once its round's teams
   * are decided and its tier set is built from the players' ratings in the rounds before (#2930).
   */
  clutchCards: Partial<Record<SeasonSlot['slotKind'], string>>;
  /**
   * Its Clutch Card over the whole tournament, from the round of 64 on, if the row plays it: set up
   * once the First Four is decided, from a tier set built on the First Four's box scores, which
   * tiers every team's players at once. One league plays it; the other's shape is the same.
   */
  wholeTournamentCard?: string;
}

export const NCAA_MEN: NcaaTournamentDialect = {
  vendor: NCAAB_VENDOR,
  league: 'ncaamb',
  setups: { bracket: 'ncaa-men-bracket-straight-up', survivor: 'ncaa-men-playoff-survivor', rosters: ['ncaa-men-tiered-pick-4', 'ncaa-men-budget-pick-4'], draw: 'ncaa-men-random-draw-straight-up', squares: 'ncaa-men-squares' },
  clutchCards: { SEMIFINAL: 'ncaamb-clutch-card-semifinals', FINAL: 'ncaamb-clutch-card-championship' },
  wholeTournamentCard: 'ncaamb-clutch-card-tournament',
};

export const NCAA_WOMEN: NcaaTournamentDialect = {
  vendor: NCAAW_VENDOR,
  league: 'ncaawb',
  setups: { bracket: 'ncaa-women-bracket-straight-up', survivor: 'ncaa-women-playoff-survivor', rosters: ['ncaa-women-tiered-pick-4', 'ncaa-women-budget-pick-4'], draw: 'ncaa-women-random-draw-straight-up', squares: 'ncaa-women-squares' },
  clutchCards: { SEMIFINAL: 'ncaawb-clutch-card-semifinals', FINAL: 'ncaawb-clutch-card-championship' },
};
/** The slot kinds the tournament plays, in its order: a wave is one kind's games. */
const ROUND_ORDER: readonly SeasonSlot['slotKind'][] = ['PLAY_IN', 'ROUND_OF_64', 'ROUND_OF_32', 'ROUND_OF_16', 'QUARTERFINAL', 'SEMIFINAL', 'FINAL'];
/** The reference Seasons' opening nights: the first-game read dates their calendar weeks from them. */
export const REFERENCE_OPENERS: ReadonlyArray<readonly [number, string]> = [[2025, '2025-11-03T23:00:00Z'], [2026, '2026-11-02T23:00:00Z']];

type Seats = SeasonSlotBracketSeatsResponse['slot'];

/** One game to play: its slot, its winner and loser with their seeds, and the region it is played in. */
interface WaveMatch {
  slotKind: SeasonSlot['slotKind'];
  seasonSlotId: string;
  winner: { team: NcaaTeam; seed: number };
  loser: { team: NcaaTeam; seed: number };
}

/** A round-of-64 game of the committee's bracket: its sides, and the First Four game (by its place in the wave) that fills one of them, -1 for none. */
interface RoundOf64Game {
  region: NcaaRegion;
  home: { team: NcaaTeam | null; seed: number };
  away: { team: NcaaTeam | null; seed: number };
  fedBy: number;
  fedSide: 'home' | 'away';
}

/** One league's contests on the tournament. */
interface LeaguePlay {
  castLeague: CastLeague;
  bracket?: { id: string; name: string };
  decided: Array<{ id: string; name: string }>;
  drawn?: { id: string; name: string };
  squares?: { id: string; name: string };
  /** Its Clutch Cards, each on its round. */
  cards: Array<{ id: string; name: string }>;
  /** The Clutch Card over the whole tournament, when the league offers one. */
  wholeCard?: { id: string; name: string };
  /** Each survivor, with its entries and the slots picked so far. */
  survivors: Array<{ id: string; entries: Map<Member, string>; picked: Set<string> }>;
}

/** Plays the tournament of one league through the API, from its fake vendor's world; answers the run, for the row file to stop. */
export async function playNcaaTournament(dialect: NcaaTournamentDialect, started: (active: SeasonRun) => void): Promise<void> {
  const { setups } = dialect;
  const world = new NcaaTournamentWorld(72, dialect.vendor);
  world.rosterPlayers();
  for (const [season, opener] of REFERENCE_OPENERS) world.regularSeason(season, world.teams[70], world.teams[71], new Date(opener), 70, 60);
  const active = await SeasonRun.start([dialect.vendor.prefix], () => world.routes());
  started(active);
  const year = await championshipYearOfItsOwn(active.admin);
  // A Season's teams are those its games name (#2907): every team plays a regular-season game
  // the day before, each against the next, the last against the first.
  const regularSeasonDay = new Date(Date.now() - 12 * 60 * 60 * 1000);
  for (const [index, team] of world.teams.entries()) {
    if (index % 2 === 0 || index === world.teams.length - 1) world.regularSeason(year, team, world.teams[(index + 1) % world.teams.length], regularSeasonDay, 70, 60);
  }
  // The roster and box score syncs every minute, so a Clutch Card's players and stats are read in time.
  await must(updateIngestionSchedule({ client: active.admin, body: { ROSTER: { intervals: { IN_SEASON: { intervalMinutes: 1 } } }, BOX_SCORES: { enabled: true, intervals: { IN_SEASON: { intervalMinutes: 1 } } } } }), 'Sync rosters and box scores every minute');
  const league = await addSyncedSeason(active, dialect.league, dialect.vendor.prefix, year);
  const roundOf = (slot: SeasonSlot) => league.slots.find((each) => each.key === slot.key)?.place?.place ?? Number.NaN;
  // The first sync maps the league's teams, so the root admin can seat them, and the roster sync
  // reads the players once their teams are mapped.
  const rosterSince = new Date();
  await syncAndRelease(active, league, async () => undefined);
  await awaitJob(active.admin, 'SYNC_LEAGUE_ROSTER', rosterSince);
  await awaitJobsIdle(active.admin, rosterSince);
  const slots = await seasonSlots(active.admin, league);
  // The tournament's slots are those its vendor places by postseason round; the conference
  // tournaments' are placed by date window.
  const tournament = slots.filter((slot) => league.slots.find((each) => each.key === slot.key)?.place?.seasonType === 'POSTSEASON');
  const slotOfKind = (kind: SeasonSlot['slotKind']) => {
    const slot = tournament.find((each) => each.slotKind === kind);
    if (!slot) throw new Error(`The tournament has no ${kind} slot`);
    return slot;
  };
  const regionOf = new Map<number, NcaaRegion>();
  const seedOf = new Map<number, number>();
  const committeeBracket = await seatTheField(active, world, slotOfKind('ROUND_OF_64'), slotOfKind('PLAY_IN'), regionOf, seedOf);
  const firstWave = committeeBracket.firstFour;
  // The better a team's seed, the bigger its players' stat lines, and an earlier region's a little
  // bigger than a later one's of its seed, so the four 1 seeds of the Final Four differ.
  for (const team of world.teams) {
    const seed = seedOf.get(team.id);
    const region = regionOf.get(team.id);
    if (seed !== undefined && region !== undefined) world.strength(team, 2 * (17 - seed) + REGIONS.length - REGIONS.indexOf(region));
  }
  /** The round of 64's games the vendor lists with the First Four, each First Four game's winner filled in once it is final. */
  let roundOf64Games: Array<{ game: NcaaGameRow; drawn: RoundOf64Game }> = [];

  const cast = await seasonCast(active, 'Season Suite Tournament');
  const plays: LeaguePlay[] = cast.map((castLeague) => ({ castLeague, decided: [], cards: [], survivors: [] }));
  let eventId: string | undefined;
  let wave: WaveMatch[] = firstWave;
  let championship: NcaaGameRow | undefined;
  /** When the last wave's scores were read: a Clutch Card's tier set is built after it. */
  let scoredAt = new Date();
  while (wave.length > 0) {
    const kind = wave[0].slotKind;
    const clutchCard = dialect.clutchCards[kind];
    // A Clutch Card on a round picks from a tier set built once the round before has completed, its
    // Games' final box scores are read and its players rated again: until then a card on it cannot
    // open (CONTEST_PICKS_NOT_TIERED). The wave is scheduled once the set is built.
    const wholeCard = kind === 'ROUND_OF_64' ? dialect.wholeTournamentCard : undefined;
    if ((clutchCard !== undefined || wholeCard !== undefined) && eventId !== undefined) await awaitJob(active.admin, 'BUILD_PLAYER_TIER_SETS', scoredAt);
    const tipOff = new Date(Date.now() + SCHEDULE_AHEAD_MS);
    const round = roundOf(slotOfKind(kind));
    // A game the vendor already lists (the round of 64, listed with the First Four) is played as listed.
    const games = wave.map((match) => world.gameBetween(match.winner.team, match.loser.team)
      ?? world.schedule(year, round, kind === 'SEMIFINAL' || kind === 'FINAL' ? null : (regionOf.get(match.winner.team.id) ?? null), { team: match.winner.team, seed: match.winner.seed }, { team: match.loser.team, seed: match.loser.seed }, tipOff));
    if (kind === 'PLAY_IN') {
      // The vendor lists the round of 64 with the First Four, as the committee draws it, each seat a
      // First Four game fills still to be decided: its games date the round, so a bracket can be filled before the First Four.
      const roundOf64 = roundOf(slotOfKind('ROUND_OF_64'));
      roundOf64Games = committeeBracket.roundOf64.map((each) => ({ drawn: each, game: world.schedule(year, roundOf64, each.region, each.home, each.away, new Date(tipOff.getTime() + 60_000)) }));
    }
    await syncEvents(active, league);

    if (eventId === undefined) {
      eventId = (await seasonSlots(active.admin, league)).find((slot) => slot.id === wave[0].seasonSlotId)?.sportEventId ?? undefined;
      if (eventId === undefined) throw new Error(`The tournament has no event; open findings: ${JSON.stringify(await openFindings(active.admin))}; vendor violations: ${JSON.stringify(active.vendor.violations)}; failures: ${JSON.stringify(active.vendor.failures)}; slots: ${JSON.stringify((await seasonSlots(active.admin, league)).map((slot) => [slot.key, slot.startsAt, slot.sportEventId]))}`);
      await syncField(active, eventId);
      const since = new Date();
      await active.whileStopped(runAutoReleaseSweep);
      await awaitJobsIdle(active.admin, since);
      expect(unexpected(await openFindings(active.admin), tournament)).toEqual([]);
      // In each league, a bracket filled before the First Four: the better or the worse seed of
      // every game, a play-in-fed spot picked as its seat; North's commissioner guesses the
      // championship's total exactly, which breaks their tie with the member who picked alike.
      for (const own of plays) {
        const { castLeague } = own;
        const bracket = await contestFromSetup(castLeague.commissioner.client, castLeague.leagueId, league.id, setups.bracket, [eventId], `${castLeague.name} Bracket`);
        const [bracketSlot] = await coveredSlots(castLeague.commissioner.client, bracket.id);
        for (const [member, lean] of castLeague.leans) {
          const guess = member === castLeague.tieBreaker ? CHAMPIONSHIP[0] + CHAMPIONSHIP[1] : undefined;
          expect((await pickBySeed(member, bracket.id, await enter(member, bracket.id), bracketSlot.contestSeasonSlotId, lean, guess)).status).toBe('SUBMITTED');
        }
        own.bracket = bracket;
      }
    } else {
      // The field sync places each new game by the match its two teams hold.
      await syncField(active, eventId);
    }

    for (const own of plays) {
      const { castLeague } = own;
      const commissioner = castLeague.commissioner.client;
      if (kind === 'ROUND_OF_64') {
        // The First Four decided the field: a survivor, the team rosters and a random draw, each
        // set up once the round of 64's teams are all known.
        own.survivors.push(await survivorOf(setups.survivor, castLeague, league.id, eventId, `${castLeague.name} Survivor`));
        for (const templateKey of setups.rosters) {
          const roster = await contestFromSetup(commissioner, castLeague.leagueId, league.id, templateKey, [eventId], `${castLeague.name} ${templateKey}`);
          const entrySlotId = await entrySlotOf(commissioner, roster.id);
          for (const [member, lean] of castLeague.leans) await pickRoster(member, roster.id, await enter(member, roster.id), entrySlotId, lean);
          own.decided.push(roster);
        }
        const drawn = await contestFromSetup(commissioner, castLeague.leagueId, league.id, setups.draw, [eventId], `${castLeague.name} random draw`);
        for (const member of castLeague.members) await enter(member, drawn.id);
        await must(runContestDraw({ client: commissioner, path: { contestId: drawn.id } }), 'Run the draw');
        own.drawn = drawn;
        if (wholeCard !== undefined) {
          // The Clutch Card over the whole tournament, its tiers built from the ratings as of the First
          // Four (only its teams' players have a rating yet), so the row reads who it goes to from its board.
          const card = await contestFromSetup(commissioner, castLeague.leagueId, league.id, wholeCard, [eventId], `${castLeague.name} ${wholeCard}`);
          const entrySlotId = await entrySlotOf(commissioner, card.id);
          for (const [member, lean] of castLeague.leans) {
            const entryId = await enter(member, card.id);
            await awaitPickRoom(member, card.id, entryId);
            await pickRoster(member, card.id, entryId, entrySlotId, lean);
          }
          own.wholeCard = card;
        }
      }
      if (kind === 'ROUND_OF_32') {
        // A survivor set up after the round of 64 has begun, starting at the round of 32: a
        // contest goes by its own first slot, never the event's start.
        own.survivors.push(await survivorOf(setups.survivor, castLeague, league.id, eventId, `${castLeague.name} Survivor from the round of 32`, wave[0].seasonSlotId));
      }
      if (kind === 'FINAL') {
        // Squares on the championship game, once it is scheduled: each member claims a row of ten
        // boxes, then the commissioner draws the digits, which closes claiming.
        const { defaultSportEventRoundMatchGameId: gameId } = await must(listEventSquaresGames({ client: commissioner, path: { eventId } }), 'List the squares games');
        if (gameId === null) throw new Error('The championship offers no squares game');
        const squares = await contestFromSetup(commissioner, castLeague.leagueId, league.id, setups.squares, [eventId], `${castLeague.name} Squares`, { squaresGameId: gameId });
        for (const [row, member] of castLeague.members.entries()) {
          const contestEntryId = await enter(member, squares.id);
          for (let column = 0; column < 10; column += 1) {
            await must(claimSquaresBox({ client: member.client, path: { contestId: squares.id, rowIndex: row, columnIndex: column }, body: { contestEntryId } }), `${member.key} claims a box`);
          }
        }
        expect((await must(drawSquaresNumbers({ client: commissioner, path: { contestId: squares.id } }), 'Draw the squares digits')).digits).not.toBeNull();
        own.squares = squares;
      }
      if (clutchCard !== undefined) {
        // A Clutch Card on the round: a BEST member picks the best-rated players, a WORST member the worst.
        const card = await contestFromSetup(commissioner, castLeague.leagueId, league.id, clutchCard, [eventId], `${castLeague.name} ${clutchCard}`);
        const entrySlotId = await entrySlotOf(commissioner, card.id);
        for (const [member, lean] of castLeague.leans) {
          const entryId = await enter(member, card.id);
          await awaitPickRoom(member, card.id, entryId);
          await pickRoster(member, card.id, entryId, entrySlotId, lean);
        }
        own.cards.push(card);
      }
      for (const survivor of own.survivors) await pickSurvivor(castLeague, survivor, wave[0].seasonSlotId);
    }

    // The vendor brings the wave forward to tip off now.
    await kickOffNow(active, league, [eventId], (to) => world.bringForward(games, to));
    for (const game of games) {
      if (kind === 'FINAL') {
        world.finish(game, ...CHAMPIONSHIP);
        championship = game;
      } else {
        world.finish(game, ...WIN);
      }
    }
    scoredAt = new Date();
    await syncScores(active, [eventId]);
    if (kind === 'PLAY_IN') {
      // Each First Four winner takes its round-of-64 side in the vendor's bracket.
      for (const { game, drawn: fed } of roundOf64Games) {
        if (fed.fedBy >= 0) world.decide(game, fed.fedSide, wave[fed.fedBy].winner.team);
      }
    }
    wave = earliest(await bracketMatches(active, world, eventId, tournament, seedOf));
  }
  if (eventId === undefined || championship === undefined) throw new Error('The tournament was never played');

  expect(active.vendor.unscripted).toEqual([]);
  expect(active.vendor.violations).toEqual([]);
  expect(active.vendor.failures).toEqual([]);
  expect(unexpected(await openFindings(active.admin), tournament)).toEqual([]);

  const check = async () => {
    for (const { castLeague, bracket, decided, drawn, squares, survivors, cards, wholeCard } of plays) {
      if (!bracket || !drawn || !squares) throw new Error(`${castLeague.name} never set every contest up`);
      expect(cards.length).toBe(Object.keys(dialect.clutchCards).length);
      const survivorIds = survivors.map((survivor) => survivor.id);
      // A Clutch Card settles only once its Games' final box scores are read, a minute or two after the last game.
      const winners = await settledWinners(castLeague, year, [bracket.id, ...survivorIds, ...decided.map((contest) => contest.id), ...cards.map((card) => card.id), ...(wholeCard ? [wholeCard.id] : []), drawn.id, squares.id], 300_000);
      if (dialect.wholeTournamentCard !== undefined) {
        // The whole tournament's card settles once its last Game's box score is read: every entry
        // scores, and it goes to the entries its board places first.
        if (!wholeCard) throw new Error(`${castLeague.name} never set the whole tournament's Clutch Card up`);
        const { entries } = await must(getContestLeaderboard({ client: castLeague.commissioner.client, path: { contestId: wholeCard.id } }), `Read ${wholeCard.name}'s board`);
        expect(entries.map((entry) => (scoreOfText(entry.totalText) ?? 0) > 0)).toEqual(castLeague.leans.map(() => true));
        const leaders = entries.filter((entry) => entry.position === 1).map((entry) => castLeague.members.find((member) => member.squadId === entry.squad.id)?.key ?? entry.squad.id);
        expect(winners(wholeCard.id)).toEqual([...new Set(leaders)].sort());
      }
      // The bracket goes to the BEST member alone: North's two BEST members tie on points, and the
      // commissioner's exact guess of the championship's total breaks it.
      expect(winners(bracket.id)).toEqual(castLeague.tieBreaker ? [castLeague.tieBreaker.key] : keysLeaning(castLeague, 'BEST'));
      // Every other contest the results decide goes to every member who picked the better seeds, and
      // each Clutch Card to every member who picked the best-rated players: shared where two did.
      expect([...survivorIds, ...decided.map((contest) => contest.id)].map(winners)).toEqual([...survivorIds, ...decided].map(() => keysLeaning(castLeague, 'BEST')));
      expect(cards.map((card) => [card.name, winners(card.id)])).toEqual(cards.map((card) => [card.name, keysLeaning(castLeague, 'BEST')]));
      // The league's Clutch Cards make its Clutch Cup, the one cup the tournament's league has. It
      // covers every slot of the Season, and this row plays only the tournament, so the cup stands
      // open: it counts both cards, and first place is shared by exactly the BEST members, who won
      // both. The championship's correction leaves its first place as it was.
      const { cups } = await must(listCups({ client: castLeague.commissioner.client, path: { id: castLeague.leagueId }, query: { championshipYear: year } }), `List ${castLeague.name}'s cups`);
      expect(cups.map((cup) => [cup.nameKind, cup.status])).toEqual([['CLUTCH', 'OPEN']]);
      const [clutchCup] = cups;
      expect(clutchCup.contests.map((contest) => contest.id).sort()).toEqual(cards.map((card) => card.id).sort());
      const leaders = clutchCup.standings.filter((row) => row.position === 1).map((row) => castLeague.members.find((member) => member.squadId === row.squadId)?.key ?? row.squadId);
      expect(leaders.sort()).toEqual([...keysLeaning(castLeague, 'BEST')].sort());
      // The random draw deals every team to some entry, so a member holds the champion.
      const dealt = winners(drawn.id) ?? [];
      expect(dealt.length).toBeGreaterThan(0);
      for (const winner of dealt) expect(castLeague.members.map((member) => member.key)).toContain(winner);
      // Squares: the members hold three rows of the grid, so each period and the final are won by the
      // box at their last digits, the member holding it, or nobody when it is unclaimed.
      const board = await must(getSquaresBoard({ client: castLeague.commissioner.client, path: { contestId: squares.id } }), 'Read the squares grid');
      expect(board.contestStatus).toBe('COMPLETED');
      const digits = board.digits;
      if (digits === null) throw new Error('The squares digits were never drawn');
      expect(board.winners.length).toBeGreaterThan(0);
      for (const moment of board.winners) {
        const row = digits.rowDigits.indexOf((moment.rowScore ?? Number.NaN) % 10);
        const column = digits.columnDigits.indexOf((moment.columnScore ?? Number.NaN) % 10);
        expect([row, column].every((index) => index >= 0)).toBe(true);
        expect(moment.contestEntryId).toBe(board.boxes.find((box) => box.rowIndex === row && box.columnIndex === column)?.contestEntryId ?? null);
      }
      for (const winner of winners(squares.id) ?? []) expect(castLeague.members.map((member) => member.key)).toContain(winner);
    }
  };
  await check();

  // The vendor corrects the championship's score after it is final: the winner stands and the
  // total moves by one. Its slot re-settles by itself half an hour later (#3060); the commissioner's
  // guess is still the nearest, so every result stands.
  world.finish(championship, ...CORRECTED_CHAMPIONSHIP);
  // Read before the correction, whose automatic Re-settle job is queued with its finding.
  const since = new Date();
  await syncScores(active, [eventId]);
  const finalSlot = slotOfKind('FINAL');
  // The correction of a settled final is raised for the root admin, about the final's slot.
  expect(unexpected(await openFindings(active.admin), tournament).map((finding) => [finding.kind, finding.slot])).toEqual([['RESULT_CHANGED_AFTER_SETTLEMENT', finalSlot.name]]);
  await automaticResettleDueNow(finalSlot.id);
  await awaitJobsIdle(active.admin, since);
  // The slot's settle job took every contest's results in at the corrected revision, so its close resolved the finding (#4553).
  expect(unexpected(await openFindings(active.admin), tournament)).toEqual([]);
  await check();
}

/** A survivor set up from the event's first covered slot, or from `startingSlotId`, every member entered. */
async function survivorOf(survivorSetup: string, castLeague: CastLeague, sportLeagueId: string, eventId: string, name: string, startingSlotId?: string): Promise<LeaguePlay['survivors'][number]> {
  const survivor = await contestFromSetup(castLeague.commissioner.client, castLeague.leagueId, sportLeagueId, survivorSetup, [eventId], name, { startingSlotId });
  const entries = new Map<Member, string>();
  for (const [member] of castLeague.leans) entries.set(member, await enter(member, survivor.id));
  return { id: survivor.id, entries, picked: new Set() };
}

/** A survivor's picks for a slot it covers, the first time a wave plays it: a member out after the first is refused. */
async function pickSurvivor(castLeague: CastLeague, survivor: LeaguePlay['survivors'][number], seasonSlotId: string): Promise<void> {
  if (survivor.picked.has(seasonSlotId)) return;
  if (survivor.picked.size > 0 && await survivorEndedOnFirstSlot(castLeague, survivor.id)) return;
  const covered = (await coveredSlots(castLeague.commissioner.client, survivor.id)).find((slot) => slot.seasonSlotId === seasonSlotId);
  if (!covered) return;
  const first = survivor.picked.size === 0;
  survivor.picked.add(seasonSlotId);
  for (const [member, lean] of castLeague.leans) {
    const picking = pickBySeed(member, survivor.id, survivor.entries.get(member) ?? '', covered.contestSeasonSlotId, lean);
    // The worse seed loses, so a member picking it goes out in the first slot and picks no later one.
    if (!first && lean === 'WORST') await expect(picking).rejects.toThrow('PREDICTION_ENTRY_ELIMINATED');
    else await picking;
  }
}

/**
 * Seats the field from the committee's bracket: each region named, the round of 64's seats given
 * their teams (seed by seed in each region, but the four seats a First Four game fills), the First
 * Four's two teams of each game seated, and each game's winner linked to its round-of-64 seat.
 * Answers the First Four as the first wave.
 */
async function seatTheField(active: SeasonRun, world: NcaaTournamentWorld, roundOf64: SeasonSlot, playIn: SeasonSlot, regionOf: Map<number, NcaaRegion>, seedOf: Map<number, number>): Promise<{ firstFour: WaveMatch[]; roundOf64: RoundOf64Game[] }> {
  const read = async (slot: SeasonSlot): Promise<Seats> => (await must(getSeasonSlotBracketSeats({ client: active.admin, path: { seasonSlotId: slot.id } }), `Read ${slot.key}'s seats`)).slot;
  const main = await read(roundOf64);
  await must(setSeasonSlotBracketSeats({ client: active.admin, path: { seasonSlotId: roundOf64.id }, body: { seedGroupNames: main.groups.map((group, index) => ({ seedGroupId: group.id, name: REGIONS[index].label })) } }), 'Name the regions');
  const participantOf = (seats: Seats, team: NcaaTeam) => {
    const listed = seats.teams.find((each) => each.name === team.full_name);
    if (!listed) throw new Error(`${team.full_name} is not one of the Season's teams`);
    return listed.participantId;
  };
  const regionIndex = (seat: Seats['seats'][number]) => main.groups.findIndex((group) => group.id === seat.seedGroupId);
  const fedSeats = PLAY_IN_SEATS.map(([region, seed]) => {
    const seat = main.seats.find((each) => regionIndex(each) === region && each.seed === seed);
    if (!seat) throw new Error(`No round-of-64 seat for seed ${String(seed)} in ${REGIONS[region].label}`);
    return seat;
  });
  const teamOf = (region: number, seed: number) => world.teams[region * 16 + seed - 1];
  const seated = main.seats.filter((seat) => !fedSeats.includes(seat));
  for (const seat of main.seats) {
    const team = teamOf(regionIndex(seat), seat.seed ?? 0);
    regionOf.set(team.id, REGIONS[regionIndex(seat)]);
    seedOf.set(team.id, seat.seed ?? 0);
  }
  await must(setSeasonSlotBracketSeats({ client: active.admin, path: { seasonSlotId: roundOf64.id }, body: { seats: seated.map((seat) => ({ seatId: seat.id, participantId: participantOf(main, teamOf(regionIndex(seat), seat.seed ?? 0)) })) } }), 'Seat the round of 64');

  // Each First Four game: the team the seat's seed and region name, against one more team of that seed.
  const firstFour = await read(playIn);
  const games = PLAY_IN_SEATS.map(([region, seed], index) => {
    const extra = world.teams[64 + index];
    regionOf.set(extra.id, REGIONS[region]);
    seedOf.set(extra.id, seed);
    return { matchNumber: index + 1, first: teamOf(region, seed), second: extra, seed, toSeatId: fedSeats[index].id };
  });
  const seatOf = (matchNumber: number, side: number) => firstFour.seats.find((seat) => seat.matchNumber === matchNumber && seat.startingSideNumber === side)?.id ?? '';
  await must(setSeasonSlotBracketSeats({ client: active.admin, path: { seasonSlotId: playIn.id }, body: { seats: games.flatMap((game) => [
    { seatId: seatOf(game.matchNumber, 1), participantId: participantOf(firstFour, game.first) },
    { seatId: seatOf(game.matchNumber, 2), participantId: participantOf(firstFour, game.second) },
  ]) } }), 'Seat the First Four');
  await must(setSeasonSlotPlayInLinks({ client: active.admin, path: { seasonSlotId: playIn.id }, body: { links: games.map((game) => ({ matchNumber: game.matchNumber, outcome: 'WINNER' as const, toSeatId: game.toSeatId, toMatchNumber: null, toSideNumber: null })) } }), 'Link the First Four to its seats');
  // The round of 64 as the committee's bracket draws it: each match's two seats, the better seed
  // at home, a seat a First Four game fills still to be decided.
  const byMatch = new Map<number, Seats['seats']>();
  for (const seat of main.seats) byMatch.set(seat.matchNumber ?? 0, [...(byMatch.get(seat.matchNumber ?? 0) ?? []), seat]);
  const roundOf64Games = [...byMatch.values()].map((pair) => {
    const [home, away] = [...pair].sort((left, right) => (left.seed ?? 0) - (right.seed ?? 0)).map((seat) => {
      const fedBy = fedSeats.indexOf(seat);
      return { side: { team: fedBy >= 0 ? null : teamOf(regionIndex(seat), seat.seed ?? 0), seed: seat.seed ?? 0 }, fedBy };
    });
    return { region: REGIONS[regionIndex(pair[0])], home: home.side, away: away.side, fedBy: home.fedBy >= 0 ? home.fedBy : away.fedBy, fedSide: home.fedBy >= 0 ? 'home' as const : 'away' as const };
  });
  return {
    firstFour: games.map((game) => ({ slotKind: playIn.slotKind, seasonSlotId: playIn.id, winner: { team: game.first, seed: game.seed }, loser: { team: game.second, seed: game.seed } })),
    roundOf64: roundOf64Games,
  };
}

/** A later wave: each match of the event's bracket still to play whose two sides are known and whose game is not yet played. */
async function bracketMatches(active: SeasonRun, world: NcaaTournamentWorld, eventId: string, tournament: readonly SeasonSlot[], seedOf: ReadonlyMap<number, number>): Promise<WaveMatch[]> {
  const { matches } = await must(getEventSchedule({ client: active.admin, path: { eventId } }), 'Read the bracket');
  const { participants } = await must(listEventParticipants({ client: active.admin, path: { eventId } }), 'List the field');
  const entrant = (fieldRowId: string | null) => {
    const row = participants.find((each) => each.id === fieldRowId);
    if (!row) return null;
    const team = world.teamNamed(row.participant.name);
    return { team, seed: seedOf.get(team.id) ?? Number.MAX_SAFE_INTEGER };
  };
  const played = (a: NcaaTeam, b: NcaaTeam) => world.gameBetween(a, b)?.state === 'final';
  return matches.flatMap((match) => {
    const slot = tournament.find((each) => each.id === match.slot.seasonSlotId);
    const [side1, side2] = [1, 2].map((side) => entrant(match.sides.find((each) => each.sideNumber === side)?.sportEventParticipantId ?? null));
    if (!slot || match.isFinal || !side1 || !side2 || played(side1.team, side2.team)) return [];
    const [winner, loser] = side2.seed < side1.seed ? [side2, side1] : [side1, side2];
    return [{ slotKind: slot.slotKind, seasonSlotId: slot.id, winner, loser }];
  });
}

/** The matches of the earliest round among them: one wave. */
function earliest(matches: readonly WaveMatch[]): WaveMatch[] {
  const rank = (match: WaveMatch) => ROUND_ORDER.indexOf(match.slotKind);
  const first = Math.min(...matches.map(rank));
  return matches.filter((match) => rank(match) === first);
}

/**
 * The open findings the row does not expect: the conference tournaments, which this row does not
 * play, wait for their dates and their conferences' teams (a warning about each of their slots);
 * the question whether the Season's schedule is complete, once the tournament is over (#2644);
 * anything else is unexpected.
 */
function unexpected(findings: Awaited<ReturnType<typeof openFindings>>, tournament: readonly SeasonSlot[]) {
  const tournamentSlotIds = new Set(tournament.map((slot) => slot.id));
  return findings.flatMap((finding) => {
    const waiting = (finding.kind === 'SLOT_DATES_NEEDED' || finding.kind === 'CONFERENCE_TEAMS_MISSING') && finding.seasonSlot !== null && !tournamentSlotIds.has(finding.seasonSlot.id);
    // The row plays only the tournament: the Season's other slots never get an event, so once the
    // tournament's slots have finished the root admin is asked whether the Season's schedule is
    // complete (#2644), on the findings check's next run. It is not, and the row leaves it open.
    const scheduleAsked = finding.kind === 'SEASON_SCHEDULE_NOT_COMPLETE';
    return waiting || scheduleAsked ? [] : [{ kind: finding.kind, severity: finding.severity, value: finding.providerValue, names: finding.providerValueName, slot: finding.seasonSlot?.name ?? finding.seasonSlot?.id, event: finding.sportEvent?.id }];
  });
}
