/**
 * The HEAD_TO_HEAD half of the one-time converter (#3290, `to-documents.ts`): a test data file's
 * week slates and brackets as the head-to-head writer's description. The file states a later
 * round's teams through its earlier results (each match's winner and where it moves on to, or, in
 * a round whose winners are placed by seed, the seeds still in), so the converter places them
 * once, here; the committed documents then state every game's teams, as a game feed does. Deleted
 * with the rest of this folder in #3290's deletion PR.
 */
import type { EventSeats, HeadToHeadBoxScoreLine, HeadToHeadEvent, GameStart, HeadToHeadFieldTeam, HeadToHeadGame, HeadToHeadMatch, HeadToHeadRosterPlayer, HeadToHeadTeam } from '@poolmaster/test-data-documents';
import type { SportStat } from '@poolmaster/shared/domain';
import type { SportDataEvent, SportDataLeague, SportDataMatch } from './sport-data-file';

type Side = 1 | 2;
type Sides = Map<string, [string | null, string | null]>;
const matchKey = (roundNumber: number, matchNumber: number) => `${String(roundNumber)}/${String(matchNumber)}`;

/** The league's teams, its roster and the events of the window, as the head-to-head writer takes them. */
export function headToHeadSeasonOf(league: SportDataLeague, inWindow: (day: string) => boolean): {
  teams: HeadToHeadTeam[]; events: HeadToHeadEvent[]; roster: HeadToHeadRosterPlayer[]; boxScores: HeadToHeadBoxScoreLine[];
} {
  const events = league.events.filter((event) => inWindow(event.startDate));
  const roster = (league.rosterPlayers ?? []).map((player) => ({ externalId: player.key, name: player.name, teamExternalId: player.team, positionCode: player.position ?? null }));
  const playerName = new Map(roster.map((player) => [player.externalId, player]));
  return {
    teams: league.players.map((team) => ({ externalId: team.key, name: team.name, nationality: team.countryCode, ...(team.conference !== undefined && { conferenceCode: team.conference }) })),
    events: events.map((event) => eventOf(league, event)),
    roster,
    boxScores: events.flatMap((event) => (event.boxScores ?? []).flatMap((box) => box.lines.map((line) => ({
      gameExternalId: gameId(event, box.roundNumber, box.matchNumber, box.gameNumber),
      playerExternalId: line.player,
      playerName: playerName.get(line.player)?.name ?? null,
      teamExternalId: playerName.get(line.player)?.teamExternalId ?? null,
      stats: Object.entries(line.stats).map(([stat, value]) => ({ stat: stat as SportStat, value })),
    })))),
  };
}

/**
 * The seats of each bracket event of the window (a field with seeds or play-in starts): the
 * file's seeds, seed group names and play-in links, which the sender keys in as a root admin does.
 */
export function headToHeadSeatsOf(league: SportDataLeague, inWindow: (day: string) => boolean): EventSeats[] {
  const conferenceOf = new Map(league.players.map((team) => [team.key, team.conference ?? null]));
  return league.events.filter((event) => inWindow(event.startDate) && event.roundSlotKeys !== undefined).map((event) => ({
    eventExternalId: event.key,
    seats: event.field.map((entry) => ({
      teamExternalId: entry.player,
      seedGroupCode: entry.seedGroup ?? null,
      conferenceCode: conferenceOf.get(entry.player) ?? null,
      seed: seatSeedOf(event, entry),
      playIn: entry.playIn ?? null,
      unseeded: entry.unseeded ?? null,
      groupSetSeat: entry.groupSetSeat ?? null,
    })),
    seedGroupNames: Object.entries(event.seedGroupNames ?? {}).map(([seedGroupCode, name]) => ({ seedGroupCode, name })),
    playInLinks: (event.playInLinks ?? []).map((link) => ({ matchNumber: link.matchNumber, toSeedGroupCode: link.toSeedGroup, toSeed: link.toSeed })),
  }));
}

/**
 * A team's seat seed, only as the file states it: null for a play-in seat or an unseeded place (#3695), or where the file says
 * the seat has no seed line. A seated team the file gives neither is refused, never numbered.
 */
function seatSeedOf(event: SportDataEvent, entry: SportDataEvent['field'][number]): number | null {
  if (entry.playIn !== undefined || entry.unseeded !== undefined) return null;
  if (entry.seed === undefined) throw new Error(`${event.name}: ${entry.player} has a bracket seat and the file gives it neither a seed nor a play-in`);
  return entry.seed;
}

/**
 * The provider's id the documents give a game: made once here and opaque. Nothing ever parses it,
 * here or in the API; a game is found by it whole, as a feed's id is.
 */
function gameId(event: SportDataEvent, roundNumber: number, matchNumber: number, gameNumber: number): string {
  return `${event.key}-r${String(roundNumber)}-m${String(matchNumber)}-g${String(gameNumber)}`;
}

function eventOf(league: SportDataLeague, event: SportDataEvent): HeadToHeadEvent {
  // A slot that plays several rounds (a tennis draw's) is named once for each of them.
  const { slotKey: eventSlotKey } = event;
  const slotKeys = event.roundSlotKeys ?? (eventSlotKey === undefined ? [] : Array.from({ length: event.rounds }, () => eventSlotKey));
  if (slotKeys.length === 0) throw new Error(`${event.name} names no slot`);
  // A seated event's seeds are its seats' (`headToHeadSeatsOf`); one with no seats states the file's seeds on its field (#3722).
  const seated = event.roundSlotKeys !== undefined;
  const field: HeadToHeadFieldTeam[] = event.field.map((entry) => ({
    externalId: entry.player,
    ...(entry.ranking !== undefined && { ranking: entry.ranking }),
    ...(!seated && entry.seed !== undefined && entry.seed !== null && { seed: entry.seed }),
  }));
  // A round, not the event, plays series or single games: a one-game final follows two-legged ties.
  const seriesRounds = new Set((event.matches ?? []).filter((match) => (match.games ?? []).length > 0).map((match) => match.roundNumber));
  const withoutGames = (event.matches ?? []).filter((match) => seriesRounds.has(match.roundNumber) && (match.games ?? []).length === 0 && match.result !== undefined);
  if (withoutGames.length > 0) {
    // A series' result is the count of its games' winners: a game feed states every game, so a series the file gives only a result for cannot be written.
    throw new Error(`${event.name}: ${String(withoutGames.length)} series give a result and no games (${withoutGames.map((match) => matchKey(match.roundNumber, match.matchNumber)).join(', ')}): add their games to the file first`);
  }
  const sides = placedSides(league, event);
  const matches = (event.matches ?? []).map((match): HeadToHeadMatch => {
    const slotKey = slotKeys.at(match.roundNumber - 1);
    if (slotKey === undefined) throw new Error(`${event.name}: round ${String(match.roundNumber)} has no slot key`);
    const [one, two] = sides.get(matchKey(match.roundNumber, match.matchNumber)) ?? [null, null];
    // Where the slot plays several of the event's rounds, the match states which of them it is in (#3653).
    const roundsOfSlot = slotKeys.filter((key) => key === slotKey).length;
    const roundInPlace = slotKeys.slice(0, match.roundNumber).filter((key) => key === slotKey).length;
    return { slotKey, ...(roundsOfSlot > 1 && { roundInPlace }), games: gamesOf(event, match, one, two) };
  });
  return {
    externalId: event.key,
    name: event.name,
    slotKeys,
    startDay: event.startDate,
    endDay: event.endDate,
    ...(event.venue !== null && { venue: event.venue }),
    ...(event.location !== null && { location: event.location }),
    field,
    matches,
  };
}

/** Each game of the match with its teams: home is the side the file puts at home, side 2 at a neutral site. */
function gamesOf(event: SportDataEvent, match: SportDataMatch, one: string | null, two: string | null): HeadToHeadGame[] {
  const teamOn = (side: number) => (side === 1 ? one : two);
  const homeSideOf = (sides: readonly { sideNumber: number; homeAway: string }[]) => sides.find((side) => side.homeAway === 'HOME')?.sideNumber ?? 2;
  if (match.games !== undefined && match.games.length > 0) {
    return match.games.map((game) => {
      const home = homeSideOf(game.sides);
      const sideOf = (side: number) => game.sides.find((each) => each.sideNumber === side);
      const score = (side: number) => sideOf(side)?.score ?? 0;
      const [homeShootout, awayShootout] = [sideOf(home)?.shootoutScore, sideOf(3 - home)?.shootoutScore];
      return {
        externalId: gameId(event, match.roundNumber, match.matchNumber, game.gameNumber),
        gameNumber: game.gameNumber,
        start: { at: new Date(game.scheduledAt).toISOString() },
        homeTeam: teamOn(home),
        awayTeam: teamOn(3 - home),
        final: {
          homeScore: score(home),
          awayScore: score(3 - home),
          ...(homeShootout !== undefined && awayShootout !== undefined && { shootout: { home: homeShootout, away: awayShootout } }),
        },
      };
    });
  }
  const start: GameStart | undefined = match.scheduledAt !== undefined ? { at: new Date(match.scheduledAt).toISOString() } : match.scheduledOn !== undefined ? { day: match.scheduledOn } : undefined;
  if (start === undefined) throw new Error(`${event.name}: match ${matchKey(match.roundNumber, match.matchNumber)} has no start`);
  const home = homeSideOf(match.sides);
  const result = match.result;
  const score = (side: number) => result?.sides.find((each) => each.sideNumber === side)?.score ?? null;
  const homeScore = score(home);
  const awayScore = score(3 - home);
  return [{
    externalId: gameId(event, match.roundNumber, match.matchNumber, 1),
    gameNumber: 1,
    start,
    homeTeam: teamOn(home),
    awayTeam: teamOn(3 - home),
    ...(match.cancelled === true && { cancelled: true as const }),
    ...(match.cancelled !== true && homeScore !== null && awayScore !== null && { final: { homeScore, awayScore, ...periodsOf(match, home, homeScore, awayScore), ...shootoutOf(match, home) } }),
  }];
}

/** A level match's shoot-out, where the file gives one: each side's shoot-out score, home first. */
function shootoutOf(match: SportDataMatch, home: number) {
  const shootout = (side: number) => match.result?.sides.find((each) => each.sideNumber === side)?.shootoutScore;
  const [homeShootout, awayShootout] = [shootout(home), shootout(3 - home)];
  return homeShootout === undefined || awayShootout === undefined ? {} : { shootout: { home: homeShootout, away: awayShootout } };
}

/**
 * Each period's own points. The file gives each side's score at the end of each period but the
 * last, and the last period's score is the result's (the file's own reading), so the periods sum
 * to the final and number the slot's regular periods, as a feed's do and as the game score writer
 * requires. A file that went to overtime folds it into the last period, as the old loader does.
 */
function periodsOf(match: SportDataMatch, home: number, homeScore: number, awayScore: number) {
  const ends = match.periodScores ?? [];
  if (ends.length === 0) return {};
  const at = (index: number, side: number) => ends.at(index)?.sides.find((each) => each.sideNumber === side)?.score ?? 0;
  const totals = [...ends.map((_end, index) => ({ home: at(index, home), away: at(index, 3 - home) })), { home: homeScore, away: awayScore }];
  return { periods: totals.map((total, index) => ({ home: total.home - (totals[index - 1]?.home ?? 0), away: total.away - (totals[index - 1]?.away ?? 0) })) };
}

/**
 * Every match's two teams by side. A first-round side is the file's; a later one is the winner the
 * file moves on to it, or, in a round whose winners are placed by seed (no match of it says where
 * its winner goes), the seeds still in of the match's seed group, best against worst.
 */
function placedSides(league: SportDataLeague, event: SportDataEvent): Sides {
  const matches = [...(event.matches ?? [])].sort((a, b) => a.roundNumber - b.roundNumber || a.matchNumber - b.matchNumber);
  const sides: Sides = new Map(matches.map((match) => [matchKey(match.roundNumber, match.matchNumber), [match.sides[0].player, match.sides[1].player]]));
  // A reseeded round reads the seeds the file states, the ones the seats carry.
  const seedOf = new Map(event.field.map((entry) => [entry.player, entry.seed ?? Number.MAX_SAFE_INTEGER]));
  const conferenceOf = new Map(league.players.map((team) => [team.key, team.conference]));
  const lastRound = Math.max(0, ...matches.map((match) => match.roundNumber));
  const winnerOf = (match: SportDataMatch) => {
    const side = match.result?.winnerSideNumber;
    if (side === null || side === undefined) return null;
    return sides.get(matchKey(match.roundNumber, match.matchNumber))?.[side - 1] ?? null;
  };
  for (let round = 1; round < lastRound; round += 1) {
    const ofRound = matches.filter((match) => match.roundNumber === round);
    const reseeded = ofRound.every((match) => match.advancesTo === null);
    for (const match of ofRound) {
      if (match.advancesTo === null) continue;
      const winner = winnerOf(match);
      const next = sides.get(matchKey(match.advancesTo.roundNumber, match.advancesTo.matchNumber));
      if (winner !== null && next !== undefined) next[(match.advancesTo.sideNumber as Side) - 1] = winner;
    }
    if (!reseeded) continue;
    const winners = ofRound.map(winnerOf).filter((team): team is string => team !== null);
    for (const group of new Set(matches.filter((match) => match.roundNumber === round + 1).map((match) => match.seedGroup))) {
      const nextMatches = matches.filter((match) => match.roundNumber === round + 1 && match.seedGroup === group);
      const placed = new Set(nextMatches.flatMap((match) => sides.get(matchKey(match.roundNumber, match.matchNumber)) ?? []).filter((team) => team !== null));
      const left = winners.filter((team) => (group === undefined || conferenceOf.get(team) === group) && !placed.has(team))
        .sort((a, b) => (seedOf.get(a) ?? 0) - (seedOf.get(b) ?? 0));
      for (const match of nextMatches) {
        const pair = sides.get(matchKey(match.roundNumber, match.matchNumber));
        if (pair === undefined) continue;
        const homeIndex = match.sides.findIndex((side) => side.homeAway === 'HOME');
        const better = homeIndex === -1 ? 1 : homeIndex;
        if (pair[better] === null) pair[better] = left.shift() ?? null;
        if (pair[1 - better] === null) pair[1 - better] = left.pop() ?? null;
      }
    }
  }
  return sides;
}
