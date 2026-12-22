/**
 * One event from a sport's last-season test seed (`packages/core-api/scripts/seed-golf/*-test.json`),
 * for the SDK functional suites that run a contest on a real played event: tagged so each run
 * loads its own copy, moved into a season of its own, and optionally without its results, so a
 * suite can pick before each round and then enter that round's real results itself
 * (`placeSeedRound`, `enterSeedRound`), as the loader does.
 *
 * Scaffolding only: no assertions and no test-specific data here.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  getEventBracket,
  proposeEventRoundMatchups,
  saveGameSideLine,
  recordEventMatchResult,
  setEventRoundMatchups,
  writeTestSeriesGame,
} from '@poolmaster/contract/sdk';
import { describeMatchPlace, isAtPlace, MatchStatus, type MatchPlace, matchPlaceOf } from '@poolmaster/shared/domain';
import {
  parseSportDataFile,
  sidePeriodLines,
  SportDataContent,
  type SportDataEvent,
  type SportDataFile,
  type SportDataLeague,
  type SportDataMatch,
} from '../../packages/core-api/scripts/seed-golf/sport-data-file';
import { expectDefined } from './expect-defined';

type Client = Parameters<typeof recordEventMatchResult>[0]['client'];

const SEED_DIR = join(__dirname, '../../packages/core-api/scripts/seed-golf');

/**
 * A load's `resultsThrough` for a suite that runs on a played event: every game's kickoff is before
 * it, so the loader enters every result the file has (#1720), as on a re-run after the event.
 */
export const EVERY_GAME_PLAYED = new Date('2100-01-01T00:00:00Z');

/**
 * Tags a league's box score players and their lines (#2031) with `tagged`, as a suite tags its
 * teams' keys, so each roster player still names its team.
 */
export function tagBoxScores(league: SportDataLeague, tagged: (key: string) => string): void {
  for (const player of league.rosterPlayers ?? []) Object.assign(player, { key: tagged(player.key), team: tagged(player.team) });
  for (const event of league.events) for (const box of event.boxScores ?? []) for (const line of box.lines) line.player = tagged(line.player);
}

/**
 * The league without its test data roster (#3225): the loader would turn on the shared league's
 * syncs from the test data provider for the rest of the run, and serve its Clutch Card to every
 * other suite. A suite loading a seed file into a league other suites read drops it.
 */
export function withoutTestDataRoster(league: SportDataLeague): void {
  delete league.testDataRoster;
}

/** The file without its box scores (#2031): for a suite whose games have no results, which box scores need. */
export function withoutBoxScores(file: SportDataFile): void {
  file.scope.contents = file.scope.contents.filter((content) => content !== SportDataContent.BOX_SCORES);
  for (const league of file.sportLeagues) {
    delete league.rosterPlayers;
    withoutTestDataRoster(league);
    for (const event of league.events) delete event.boxScores;
  }
}

/** A seed file's one event, as `oneEventOf` loads it. */
export type OneEventSeed = (tag: string, season: number) => SportDataFile;

/**
 * One sport league's one event from a test seed file, with only that event's players, every key
 * and the event's name tagged with `tag`, moved whole years into `season`. `withoutResults` drops
 * every match's result, period scores and series Games (which go in with the result), so the
 * event loads released and unplayed.
 */
export function oneEventOf(fileName: string, leagueName: string, eventName: string, options: { withoutResults?: boolean } = {}): OneEventSeed {
  return (tag, season) => {
    const file = parseSportDataFile(JSON.parse(readFileSync(join(SEED_DIR, fileName), 'utf8')) as unknown);
    const league = expectDefined(file.sportLeagues.find((row) => row.name === leagueName), leagueName);
    const event = expectDefined(league.events.find((row) => row.name === eventName), eventName);
    const tagged = (key: string) => `${tag}-${key}`;
    const inField = new Set(event.field.map((entry) => entry.player));
    league.players = league.players.filter((player) => inField.has(player.key)).map((player) => ({ ...player, key: tagged(player.key) }));
    event.name = `${event.name} ${tag}`;
    for (const entry of event.field) entry.player = tagged(entry.player);
    for (const match of event.matches ?? []) {
      match.sides = match.sides.map((side) => ({ ...side, player: side.player === null ? null : tagged(side.player) }));
      if (options.withoutResults === true) {
        delete match.result;
        delete match.periodScores;
        delete match.games;
      }
    }
    league.events = [event];
    tagBoxScores(league, tagged);
    withoutTestDataRoster(league);
    file.sportLeagues = [league];
    file.scope.sportLeagues = [league.name];
    if (options.withoutResults === true) withoutBoxScores(file);
    return inSeason(file, season);
  };
}

/**
 * The file moved whole years into `season`: every date and time of its events shifted by the same
 * number of years, so each event keeps its own calendar, and parsed again so the loader's checks
 * still hold.
 */
export function inSeason(file: SportDataFile, season: number): SportDataFile {
  const years = season - file.scope.season;
  const sportLeagues = JSON.stringify(file.sportLeagues)
    .replace(/"(\d{4})-(\d{2}-\d{2})/g, (_match, year: string, rest: string) => `"${Number(year) + years}-${rest}`);
  return parseSportDataFile({ ...file, scope: { ...file.scope, season }, sportLeagues: JSON.parse(sportLeagues) as unknown });
}

/** The seed file's event as it was played, results included: what `placeSeedRound` and `enterSeedRound` read. */
export function playedSeedEvent(fileName: string, leagueName: string, eventName: string): SportDataEvent {
  const file = parseSportDataFile(JSON.parse(readFileSync(join(SEED_DIR, fileName), 'utf8')) as unknown);
  const league = expectDefined(file.sportLeagues.find((row) => row.name === leagueName), leagueName);
  return expectDefined(league.events.find((row) => row.name === eventName), eventName);
}

/**
 * Places one round's teams where the results do not: a round whose sides wait on no link (a
 * reseeded round) takes the server's proposed pairing, the rule a real reseed follows. Call it
 * once the round before is played, before the round is picked.
 */
export async function placeSeedRound(client: Client, eventId: string, played: SportDataEvent, roundNumber: number): Promise<void> {
  const matches = played.matches ?? [];
  const linked = matches.flatMap((match) => (match.advancesTo ? [match.advancesTo] : []));
  if (!matches.some((match) => match.roundNumber === roundNumber && waitsOnReseed(match, linked))) return;
  const proposal = expectDefined((await proposeEventRoundMatchups({ client, path: { eventId, roundNumber } })).data, `round ${roundNumber}'s proposal`);
  await setEventRoundMatchups({ client, path: { eventId, roundNumber }, body: { matches: proposal.matches } });
}

/**
 * Enters one round's real results on the loaded event, as the loader does, once the round is
 * placed (`placeSeedRound`): each match takes its period scores and its result, the winner named
 * as the side the match stands on.
 */
export async function enterSeedRound(client: Client, eventId: string, played: SportDataEvent, roundNumber: number): Promise<void> {
  const round = (played.matches ?? []).filter((candidate) => candidate.roundNumber === roundNumber);
  const stored = round.some((match) => (match.games ?? []).length > 0 || (match.periodScores ?? []).length > 0) ? expectDefined((await getEventBracket({ client, path: { eventId } })).data, 'the bracket').matches : [];
  for (const match of round) {
    const result = expectDefined(match.result, `${describeMatchPlace(match)}'s result`);
    // A series' Games go in before its result, as the loader enters them, each moved as far as the
    // copy's match was moved from the file's, so Game 1 keeps the time it was loaded with.
    const games = match.games ?? [];
    if (games.length > 0) {
      const storedAt = expectDefined(expectDefined(stored.find((each) => isAtPlace(match, each)), describeMatchPlace(match)).scheduledDate, `${describeMatchPlace(match)}'s time`);
      const shift = Date.parse(storedAt) - Date.parse(expectDefined(match.scheduledAt, `${describeMatchPlace(match)}'s file time`));
      for (const { gameNumber, scheduledAt, sides } of games) {
        const body = { scheduledAt: new Date(Date.parse(scheduledAt) + shift).toISOString(), status: MatchStatus.COMPLETED, completedAt: new Date().toISOString(), sides };
        const written = await writeTestSeriesGame({ throwOnError: false, client, path: { eventId, ...matchPlaceOf(match), gameNumber }, body });
        if (written.error !== undefined) throw new Error(`Game ${String(gameNumber)} of ${describeMatchPlace(match)}: ${JSON.stringify(written.error)}`);
      }
    }
    // Each side's periods go in as its line of Game 1, as a root admin enters them (#3284).
    for (const { sideNumber, periodScores } of sidePeriodLines(match)) {
      const gameOne = expectDefined(stored.find((each) => isAtPlace(match, each))?.games.find((game) => game.gameNumber === 1), `${describeMatchPlace(match)}'s Game 1`);
      await saveGameSideLine({ client, path: { eventId, gameId: gameOne.id, sideNumber }, body: { periodScores, note: null } });
    }
    await recordEventMatchResult({
      client,
      path: { eventId, ...matchPlaceOf(match) },
      body: { winnerSideNumber: result.winnerSideNumber, sides: result.sides.map((side) => ({ ...side, shootoutScore: side.shootoutScore ?? null })) },
    });
  }
}

function waitsOnReseed(match: SportDataMatch, linked: ReadonlyArray<MatchPlace & { sideNumber: number }>): boolean {
  return match.sides.some((side) => side.player === null && !linked.some((link) => link.sideNumber === side.sideNumber && isAtPlace(link, match)));
}
