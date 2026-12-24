import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { headToHeadSeasonOf, headToHeadSeatsOf } from '../../../packages/core-api/scripts/seed-golf/to-documents-head-to-head';
import { parseSportDataFile, type SportDataFile } from '../../../packages/core-api/scripts/seed-golf/sport-data-file';
import { expectDefined } from '../../support/expect-defined';

// The converter turns a head-to-head test data file into the writer's description and the set's
// seats (#3290). A seed is stated once, by the seats, and only as the file gives it.

const SEED_GOLF = join(__dirname, '../../../packages/core-api/scripts/seed-golf');
const fileOf = (name: string): SportDataFile => parseSportDataFile(JSON.parse(readFileSync(join(SEED_GOLF, name), 'utf8')));
const always = () => true;

describe('the head-to-head converter', () => {
  it('gives each seat the seed the file states and leaves every seed out of the field, which a game feed never states', () => {
    const nba = expectDefined(fileOf('basketball-2026-nba-playoffs-test.json').sportLeagues.at(0), 'the NBA');
    const event = expectDefined(nba.events.at(0), 'the NBA playoffs');
    const seats = expectDefined(headToHeadSeatsOf(nba, always).at(0), 'the playoffs\' seats');
    expect(seats.seats.map((seat) => [seat.teamExternalId, seat.seed])).toEqual(event.field.map((entry) => [entry.player, entry.playIn === undefined ? entry.seed : null]));
    const { events } = headToHeadSeasonOf(nba, always);
    expect(events.flatMap((each) => each.field).filter((team) => 'seed' in team)).toEqual([]);
  });

  it('refuses a seated team the file gives neither a seed nor a play-in, naming the event and team, rather than numbering it by its place in the list', () => {
    const nba = expectDefined(fileOf('basketball-2026-nba-playoffs-test.json').sportLeagues.at(0), 'the NBA');
    const event = expectDefined(nba.events.at(0), 'the NBA playoffs');
    const entry = expectDefined(event.field.find((each) => each.playIn === undefined), 'a seeded NBA team');
    const unseeded = { ...nba, events: [{ ...event, field: event.field.map((each) => (each === entry ? { ...each, seed: undefined } : each)) }] };
    expect(() => headToHeadSeatsOf(unseeded, always)).toThrow(`${event.name}: ${entry.player} has a bracket seat and the file gives it neither a seed nor a play-in`);
  });

  it('states every regular period of a game with period scores, the last being the result less the file\'s last period end, so the periods sum to the final as the game score writer requires', () => {
    const nfl = expectDefined(fileOf('american-football-2026-nfl-playoffs-test.json').sportLeagues.at(0), 'the NFL');
    const match = expectDefined(nfl.events.flatMap((event) => event.matches ?? []).find((each) => each.roundNumber === 4), 'the Super Bowl');
    const games = headToHeadSeasonOf(nfl, always).events.flatMap((event) => event.matches).flatMap((each) => each.games);
    const scored = games.filter((game) => game.final?.periods !== undefined);
    expect(scored).toHaveLength(13);
    const final = expectDefined(scored.find((game) => game.externalId.endsWith('-r4-m1-g1'))?.final, 'the Super Bowl\'s final');
    const periods = expectDefined(final.periods, 'its periods');
    expect(periods).toHaveLength((match.periodScores?.length ?? 0) + 1);
    expect([periods.reduce((sum, period) => sum + period.home, 0), periods.reduce((sum, period) => sum + period.away, 0)]).toEqual([final.homeScore, final.awayScore]);
  });

  it('writes a one-game final beside two-legged rounds as its one game, with its shoot-out, since a round, not the event, plays series or single games', () => {
    const ucl = expectDefined(fileOf('soccer-2026-uefa-champions-league-test.json').sportLeagues.at(0), 'the Champions League');
    const { events } = headToHeadSeasonOf(ucl, always);
    const rounds = expectDefined(events.at(0), 'the knockout phase').matches;
    const final = expectDefined(rounds.at(-1), 'the final');
    expect(rounds.slice(0, -1).every((match) => match.games.length === 2)).toBe(true);
    expect(final.games).toHaveLength(1);
    expect(final.games.at(0)?.final?.shootout).toBeDefined();
  });

  it('refuses a round in which some matches give their games and another gives only a result, naming the match', () => {
    const nhl = expectDefined(fileOf('hockey-2026-nhl-playoffs-test.json').sportLeagues.at(0), 'the NHL');
    const event = expectDefined(nhl.events.at(0), 'the Stanley Cup Playoffs');
    const matches = event.matches ?? [];
    const gameless = matches.map((match, index) => (index === 0 ? { ...match, games: [] } : match));
    expect(() => headToHeadSeasonOf({ ...nhl, events: [{ ...event, matches: gameless }] }, always)).toThrow(`${event.name}: 1 series give a result and no games (1/1)`);
  });

  it('states each match\'s round within its slot only where the slot plays several of the event\'s rounds: a draw played in one place, never a bracket with a slot per round (#3653)', () => {
    const atp = expectDefined(fileOf('tennis-2026-us-open-test.json').sportLeagues.at(0), 'the ATP');
    const draw = expectDefined(headToHeadSeasonOf(atp, always).events.at(0), 'the US Open');
    const rounds = [...new Set(draw.matches.map((match) => match.roundInPlace))].sort((a, b) => (a ?? 0) - (b ?? 0));
    expect(rounds).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(new Set(draw.slotKeys).size).toBe(1);

    const ncaa = expectDefined(fileOf('basketball-2026-ncaa-tournaments-test.json').sportLeagues.at(0), 'an NCAA tournament league');
    const bracket = headToHeadSeasonOf(ncaa, always).events.flatMap((event) => event.matches);
    expect(bracket.filter((match) => match.roundInPlace !== undefined)).toEqual([]);
  });
});
