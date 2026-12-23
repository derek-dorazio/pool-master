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

  it('states only the periods the file ends, leaving out the last, whose points the file leaves to the result and may hold overtime', () => {
    const nfl = expectDefined(fileOf('american-football-2026-nfl-playoffs-test.json').sportLeagues.at(0), 'the NFL');
    const match = expectDefined(nfl.events.flatMap((event) => event.matches ?? []).find((each) => (each.periodScores ?? []).length > 0), 'an NFL match with period scores');
    const games = headToHeadSeasonOf(nfl, always).events.flatMap((event) => event.matches).flatMap((each) => each.games);
    const periods = games.map((game) => game.final?.periods).filter((each) => each !== undefined);
    expect(periods).toHaveLength(1);
    expect(periods[0]).toHaveLength(match.periodScores?.length ?? 0);
  });
});
