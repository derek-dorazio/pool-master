import { sportPlay } from '../../support/sport-play';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { adminSlotStatusMoves, playsKnockoutRounds, ParticipantType, ScoringFamily, SeasonSlotStatus, SlotKind, Sport } from '@poolmaster/shared/domain';
import {
  dueResultMatches,
  golferRoundScore,
  seedDateOffsetDays,
  shiftedEventDates,
  shiftedMatchTimes,
  fileEventOnSite,
  testEventTransitions,
  reusableTestSlot,
  testSlotsToSet,
  testSeedEventNameOf,
} from '../../../packages/core-api/scripts/seed-golf/seed-golf-data';
import { parseSportDataFile, roundKindProblems, SportDataContent, TEST_SEED_CONTENTS, type SportDataEvent, type SportDataFile } from '../../../packages/core-api/scripts/seed-golf/sport-data-file';
import { expectDefined } from '../../support/expect-defined';
import { homeAwayFileMatch } from '../../support/match-requests';

function seedWithStarts(...startDates: string[]): Pick<SportDataFile, 'sportLeagues'> {
  return {
    sportLeagues: [{
      name: 'Tour',
      players: [],
      events: startDates.map((startDate, index) => ({
        key: `e${index}`,
        name: `Event ${index}`,
        startDate,
        endDate: startDate,
        venue: null,
        location: null,
        rounds: 4,
        roundsPar: 72,
        field: [],
      })),
    }],
  };
}

describe('golf seed dates', () => {
  it('moves the season forward by whole weeks so its first event starts at least a week after the run', () => {
    // 2026-01-15 is a Thursday; a run on 2026-10-08 needs 280 days to clear 2026-10-15.
    const offset = seedDateOffsetDays(seedWithStarts('2026-03-05', '2026-01-15'), new Date('2026-10-08T19:00:00Z'));

    expect(offset % 7).toBe(0);
    expect(offset).toBe(280);
    expect(shiftedEventDates({ startDate: '2026-01-15', endDate: '2026-01-18' }, offset)).toEqual({
      startDate: '2026-10-22T12:00:00.000Z',
      endDate: '2026-10-26T12:00:00.000Z',
    });
  });

  it('leaves the dates alone when the season is already more than a week away', () => {
    expect(seedDateOffsetDays(seedWithStarts('2026-01-15'), new Date('2025-12-01T00:00:00Z'))).toBe(0);
  });
});

describe('event dates for the API', () => {
  it('starts an event at noon UTC on its start date and ends it at noon UTC the day after its end date when no start time is given', () => {
    expect(shiftedEventDates({ startDate: '2027-11-18', endDate: '2027-11-21' }, 0)).toEqual({
      startDate: '2027-11-18T12:00:00.000Z',
      endDate: '2027-11-22T12:00:00.000Z',
    });
  });

  it('does not end a final round played into a US evening before it finishes (PGA Championship in Frisco ends near 00:00 UTC)', () => {
    const lastPuttInFrisco = Date.parse('2027-05-23T19:00:00-05:00');
    const lastPuttAtPebbleBeach = Date.parse('2027-06-20T18:30:00-07:00');

    expect(Date.parse(shiftedEventDates({ startDate: '2027-05-20', endDate: '2027-05-23' }, 0).endDate)).toBeGreaterThan(lastPuttInFrisco);
    expect(Date.parse(shiftedEventDates({ startDate: '2027-06-17', endDate: '2027-06-20' }, 0).endDate)).toBeGreaterThan(lastPuttAtPebbleBeach);
  });

  it('starts a race at its post time, and ends a one-day race at noon UTC the next day, after an evening post time', () => {
    expect(shiftedEventDates({ startDate: '2027-01-30', endDate: '2027-01-30', startsAt: '2027-01-30T17:40:00-05:00' }, 0)).toEqual({
      startDate: '2027-01-30T22:40:00.000Z',
      endDate: '2027-01-31T12:00:00.000Z',
    });
    expect(shiftedEventDates({ startDate: '2027-05-01', endDate: '2027-05-01', startsAt: '2027-05-01T19:30:00-04:00' }, 0)).toEqual({
      startDate: '2027-05-01T23:30:00.000Z',
      endDate: '2027-05-02T12:00:00.000Z',
    });
  });
});

describe('golf seed round scores', () => {
  const golfer = { player: 'p', ranking: 1, oddsToWin: 5, rounds: [70, 75] };

  it('stores a finished round as FINISHED, eighteen holes, to par against the event par', () => {
    expect(golferRoundScore(golfer, 1, 72)).toEqual({ strokes: 70, scoreToPar: -2, thru: 18, status: 'FINISHED' });
  });

  it('marks the last round of a golfer who missed the cut FINISHED with the cut beside it, and stores nothing after it', () => {
    const cut = { ...golfer, finish: 'MC' as const };

    expect(golferRoundScore(cut, 2, 72)).toEqual({ strokes: 75, scoreToPar: 3, thru: 18, status: 'FINISHED', missedCut: true });
    expect(golferRoundScore(cut, 3, 72)).toBeNull();
  });

  it('stores a withdrawal as a DID_NOT_FINISH round through the holes played, to par for those holes', () => {
    const withdrawn = { ...golfer, rounds: [70, 40], finish: 'WD' as const, withdrawnThru: 9 };

    expect(golferRoundScore(withdrawn, 2, 72)).toEqual({ strokes: 40, scoreToPar: 4, thru: 9, status: 'DID_NOT_FINISH' });
  });
});

describe('golf-2026.json', () => {
  const seed = parseSportDataFile(
    JSON.parse(readFileSync(join(__dirname, '../../../packages/core-api/scripts/seed-golf/golf-2026.json'), 'utf8')) as unknown,
  );

  it('is a 2026 golf test seed whose envelope names both tours and a test seed\'s contents', () => {
    expect(seed.scope).toEqual({ sport: Sport.GOLF, season: 2026, sportLeagues: ['PGA TOUR', 'LPGA Tour'], ...sportPlay(Sport.GOLF), contents: [...TEST_SEED_CONTENTS] });
    expect(seed.testData).toBe(true);
  });

  it('holds every 2026 PGA TOUR and LPGA Tour event, each field drawn from its own tour', () => {
    expect(seed.sportLeagues.map((tour) => [tour.name, tour.events.length])).toEqual([['PGA TOUR', 45], ['LPGA Tour', 31]]);
    for (const tour of seed.sportLeagues) {
      const keys = new Set(tour.players.map((player) => player.key));
      for (const event of tour.events) {
        expect(event.field.length).toBeGreaterThan(60);
        expect(event.field.every((golfer) => keys.has(golfer.player))).toBe(true);
        expect(new Set(event.field.map((golfer) => golfer.player)).size).toBe(event.field.length);
      }
    }
  });

  it('gives each event one outright winner and a full set of rounds to everyone who finished', () => {
    for (const event of seed.sportLeagues.flatMap((tour) => tour.events)) {
      const finishers = event.field.filter((golfer) => !golfer.finish);
      expect(finishers.every((golfer) => golfer.rounds?.length === event.rounds)).toBe(true);
      const totals = finishers.map((golfer) => (golfer.rounds ?? []).reduce((sum, strokes) => sum + strokes, 0)).sort((a, b) => a - b);
      if (event.winner === 'public') expect(totals[0]).toBeLessThan(totals[1]);
    }
  });
});

const SEED_DIR = join(__dirname, '../../../packages/core-api/scripts/seed-golf');

function readDataFile(name: string) {
  return parseSportDataFile(JSON.parse(readFileSync(join(SEED_DIR, name), 'utf8')) as unknown);
}

/**
 * The slot kinds the files' group matchdays have in the reference data: the World Cups' WEEK_1 to
 * WEEK_3 definitions are WEEK slots, which play no knockout round. Every other key reads as a
 * knockout round, which is what each of them is.
 */
const GROUP_MATCHDAY_KINDS: Readonly<Partial<Record<string, Readonly<Partial<Record<string, SlotKind>>>>>> = Object.fromEntries(
  ['FIFA World Cup', 'FIFA Women\'s World Cup'].map((league) => [league, { WEEK_1: SlotKind.WEEK, WEEK_2: SlotKind.WEEK, WEEK_3: SlotKind.WEEK }]),
);
const referenceSlotKind = (sportLeague: string, slotKey: string): SlotKind | undefined => GROUP_MATCHDAY_KINDS[sportLeague]?.[slotKey];

describe('every test data file', () => {
  const testFiles = readdirSync(SEED_DIR).filter((name) => name.endsWith('-test.json'));

  it.each(testFiles)('%s has a bracket the endpoint takes and no level game outside a week or group matchday, read with its rounds\' slot kinds', (name) => {
    expect(roundKindProblems(readDataFile(name), referenceSlotKind)).toEqual([]);
  });

  it.each(testFiles)('%s numbers each round\'s matches 1, 2, 3… in its own run, and names each next match by round and number', (name) => {
    for (const league of readDataFile(name).sportLeagues) {
      for (const event of league.events) {
        const matches = (event.matches ?? []).map(homeAwayFileMatch);
        for (const roundNumber of new Set(matches.map((match) => match.roundNumber))) {
          const numbers = matches.filter((match) => match.roundNumber === roundNumber).map((match) => match.matchNumber).sort((left, right) => left - right);
          expect(numbers).toEqual(numbers.map((_, index) => index + 1));
        }
        for (const { advancesTo } of matches) {
          if (advancesTo === null) continue;
          expect(matches.some((next) => next.roundNumber === advancesTo.roundNumber && next.matchNumber === advancesTo.matchNumber)).toBe(true);
        }
      }
    }
  });
});

function eventRows(file: SportDataFile, league = 0) {
  return file.sportLeagues[league].events.map((event) => [event.name, event.startDate, event.endDate, event.rounds, event.roundsPar]);
}

describe('american-football-2026-nfl-playoffs-test.json', () => {
  const file = readDataFile('american-football-2026-nfl-playoffs-test.json');
  const [nfl] = file.sportLeagues;
  const [playoffs] = nfl.events;
  const matches = (playoffs.matches ?? []).map(homeAwayFileMatch);

  it('is a test seed of one NFL playoffs bracket that reseeds, with fourteen teams seeded 1 to 7 in each conference', () => {
    expect(file.scope).toEqual({
      sport: Sport.FOOTBALL,
      season: 2026,
      sportLeagues: ['NFL'],
      ...sportPlay(Sport.FOOTBALL),
      contents: [SportDataContent.SCHEDULE, SportDataContent.PLAYERS, SportDataContent.FIELDS, SportDataContent.BRACKET, SportDataContent.RESULTS, SportDataContent.BOX_SCORES],
    });
    // Each round is played in its own postseason slot, all of which reseed (#2006).
    expect(playoffs.roundSlotKeys).toEqual(['ROUND_OF_16', 'QUARTERFINAL', 'SEMIFINAL', 'FINAL']);
    expect([playoffs.rounds, playoffs.startDate, playoffs.endDate]).toEqual([4, '2026-01-10', '2026-02-08']);
    expect(playoffs.field.map((entry) => entry.seed)).toEqual([1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7]);
  });

  it('names each roster player\'s position and the test data provider league, so a site with no roster sync rosters the players its box scores name', () => {
    expect(nfl.testDataRoster).toEqual({ providerLeagueCode: 'nfl', quietAfterMinutes: 90, typicalGameMinutes: 210, statCorrectionHours: 48 });
    const positions = new Set((nfl.rosterPlayers ?? []).map((player) => player.position));
    // Two offensive tackles caught passes in the Wild Card and Divisional games (#3721).
    expect([...positions].sort((left, right) => (left ?? '').localeCompare(right ?? ''))).toEqual(['FB', 'OT', 'QB', 'RB', 'TE', 'WR']);
    expect((nfl.rosterPlayers ?? []).find((player) => player.name === 'Drake Maye')?.position).toBe('QB');
  });

  it('plays the 2025 season as it went: six Wild Card games, the 1 seeds on a bye, and the Seahawks beating the Patriots 29-13', () => {
    expect(matches.map((match) => match.roundNumber)).toEqual([1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 4]);
    // The Divisional and conference rounds are both placed by the reseed, so the games before them link nowhere.
    expect(matches.filter((match) => match.roundNumber <= 2).every((match) => match.advancesTo === null)).toBe(true);
    // Each round numbers its games from 1 (#2161): the Super Bowl is round 4's match 1.
    expect(matches.map((match) => match.matchNumber)).toEqual([1, 2, 3, 4, 5, 6, 1, 2, 3, 4, 1, 2, 1]);
    expect(matches.filter((match) => match.roundNumber === 3).map((match) => [match.home, match.away, match.advancesTo])).toEqual([
      [null, null, { roundNumber: 4, matchNumber: 1, side: 'HOME' }], [null, null, { roundNumber: 4, matchNumber: 1, side: 'AWAY' }],
    ]);
    expect(matches.filter((match) => match.roundNumber === 2).map((match) => [match.home, match.away])).toEqual([
      ['nfl-denver-broncos', null], [null, null], ['nfl-seattle-seahawks', null], [null, null],
    ]);
    expect(matches.every((match) => match.result !== undefined)).toBe(true);
    expect(matches[12]).toMatchObject({ isNeutralSite: true, result: { winner: 'AWAY', homeScore: 13, awayScore: 29 } });
  });

  it('carries every game\'s score at the end of each period before its last, the Super Bowl\'s Seahawks ahead 3-0, 9-0 and 12-0, and an overtime game\'s four quarters', () => {
    expect(matches[12].periodScores).toEqual([
      { periodNumber: 1, homeScore: 0, awayScore: 3 },
      { periodNumber: 2, homeScore: 0, awayScore: 9 },
      { periodNumber: 3, homeScore: 0, awayScore: 12 },
    ]);
    expect(matches.map((match) => match.periodScores?.length)).toEqual([3, 3, 3, 3, 3, 3, 4, 3, 3, 4, 3, 3, 3]);
    // Denver beat Buffalo 33-30 in overtime, level at 30 after four quarters (#3721).
    expect(matches[6].periodScores?.at(-1)).toEqual({ periodNumber: 4, homeScore: 30, awayScore: 30 });
  });
  it('carries a box score for every game, each line on the team its player played for there', () => {
    const boxScores = playoffs.boxScores ?? [];
    expect(boxScores.map((box) => [box.roundNumber, box.matchNumber, box.gameNumber, box.lines.length])).toEqual([
      [1, 1, 1, 19], [1, 2, 1, 18], [1, 3, 1, 19], [1, 4, 1, 21], [1, 5, 1, 16], [1, 6, 1, 16],
      [2, 1, 1, 21], [2, 2, 1, 17], [2, 3, 1, 19], [2, 4, 1, 20],
      [3, 1, 1, 18], [3, 2, 1, 15], [4, 1, 1, 17],
    ]);
    const teamOf = new Map((nfl.rosterPlayers ?? []).map((player) => [player.key, player.team]));
    const teamsIn = (box: (typeof boxScores)[number]) => [...new Set(box.lines.map((line) => teamOf.get(line.player)))].sort((left, right) => String(left).localeCompare(String(right)));
    expect(boxScores.slice(-3).map(teamsIn)).toEqual([
      ['nfl-denver-broncos', 'nfl-new-england-patriots'],
      ['nfl-los-angeles-rams', 'nfl-seattle-seahawks'],
      ['nfl-new-england-patriots', 'nfl-seattle-seahawks'],
    ]);
    expect(boxScores[12].lines.find((line) => line.player === 'nfl-drake-maye')?.stats).toEqual({ PASSING_TOUCHDOWNS: 2, PASSING_YARDS: 295, RUSHING_YARDS: 37 });
  });

  it('names every team and every box score player by their BALLDONTLIE id, so they load as the participants the feed syncs', () => {
    expect(nfl.players.every((player) => player.feedIds?.BALLDONTLIE !== undefined)).toBe(true);
    expect(nfl.players.find((player) => player.key === 'nfl-new-england-patriots')?.feedIds).toEqual({ BALLDONTLIE: '1' });
    expect((nfl.rosterPlayers ?? []).length).toBe(145);
    expect((nfl.rosterPlayers ?? []).every((player) => player.feedIds?.BALLDONTLIE !== undefined)).toBe(true);
    expect(nfl.rosterPlayers?.find((player) => player.key === 'nfl-drake-maye')?.feedIds).toEqual({ BALLDONTLIE: '279866' });
  });

  it('states every box score player\'s birth country as ESPN records it, so a player loads with the nationality the site shows', () => {
    expect((nfl.rosterPlayers ?? []).filter((player) => player.countryCode === undefined).map((player) => player.key)).toEqual([]);
    expect(nfl.rosterPlayers?.find((player) => player.name === 'Chuba Hubbard')?.countryCode).toBe('CA');
  });
});

type DataLeague = ReturnType<typeof readDataFile>['sportLeagues'][number];
type DataEvent = DataLeague['events'][number];
type DataBoxScore = NonNullable<DataEvent['boxScores']>[number];

/** A box score's points, summed by each line's team. */
function pointsByTeam(league: DataLeague, box: DataBoxScore): Record<string, number> {
  const teamOf = new Map((league.rosterPlayers ?? []).map((player) => [player.key, player.team]));
  return box.lines.reduce<Record<string, number>>((totals, line) => {
    const team = expectDefined(teamOf.get(line.player));
    return { ...totals, [team]: (totals[team] ?? 0) + (line.stats.POINTS ?? 0) };
  }, {});
}

/** The score of a box score's Game, by team: the series' first-round teams carried along its bracket. */
function scoreByTeam(event: DataEvent, box: DataBoxScore): Record<string, number> {
  const matches = event.matches ?? [];
  const teamsOf = new Map<string, Map<number, string>>();
  const place = (round: number, match: number) => `${String(round)} ${String(match)}`;
  for (const match of [...matches].sort((left, right) => left.roundNumber - right.roundNumber)) {
    const seated = teamsOf.get(place(match.roundNumber, match.matchNumber)) ?? new Map<number, string>();
    for (const side of match.sides) if (side.player !== null) seated.set(side.sideNumber, side.player);
    teamsOf.set(place(match.roundNumber, match.matchNumber), seated);
    const winner = match.result?.winnerSideNumber;
    if (match.advancesTo && winner !== null && winner !== undefined) {
      const next = teamsOf.get(place(match.advancesTo.roundNumber, match.advancesTo.matchNumber)) ?? new Map<number, string>();
      next.set(match.advancesTo.sideNumber, expectDefined(seated.get(winner)));
      teamsOf.set(place(match.advancesTo.roundNumber, match.advancesTo.matchNumber), next);
    }
  }
  const match = expectDefined(matches.find((each) => each.roundNumber === box.roundNumber && each.matchNumber === box.matchNumber));
  const game = expectDefined(match.games?.find((each) => each.gameNumber === box.gameNumber));
  const seated = expectDefined(teamsOf.get(place(box.roundNumber, box.matchNumber)));
  return Object.fromEntries(game.sides.map((side) => [expectDefined(seated.get(side.sideNumber)), side.score]));
}

describe('basketball-2026-nba-playoffs-test.json', () => {
  const file = readDataFile('basketball-2026-nba-playoffs-test.json');
  const [nba] = file.sportLeagues;
  const [playoffs] = nba.events;
  const matches = (playoffs.matches ?? []).map(homeAwayFileMatch);

  it('is a test seed of one fixed four-round NBA playoffs bracket of 16 places, seeded 1 to 8 in each conference, with box scores', () => {
    expect(file.scope).toEqual({
      sport: Sport.BASKETBALL,
      season: 2026,
      sportLeagues: ['NBA'],
      ...sportPlay(Sport.BASKETBALL),
      contents: [SportDataContent.SCHEDULE, SportDataContent.PLAYERS, SportDataContent.FIELDS, SportDataContent.BRACKET, SportDataContent.RESULTS, SportDataContent.BOX_SCORES],
    });
    expect(playoffs.roundSlotKeys).toEqual(['ROUND_OF_16', 'QUARTERFINAL', 'SEMIFINAL', 'FINAL']);
    expect([playoffs.rounds, playoffs.startDate, playoffs.endDate]).toEqual([4, '2026-04-18', '2026-06-13']);
    expect(playoffs.field.map((entry) => entry.seed)).toEqual([1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8]);
  });

  it('seeds the play-in tournament\'s winners 7 and 8 straight into the field, each once', () => {
    expect(playoffs.field.filter((entry) => entry.seed === 7 || entry.seed === 8).map((entry) => [entry.player, entry.seed])).toEqual([
      ['nba-philadelphia-76ers', 7],
      ['nba-portland-trail-blazers', 7],
      ['nba-orlando-magic', 8],
      ['nba-phoenix-suns', 8],
    ]);
    expect(new Set(playoffs.field.map((entry) => entry.player)).size).toBe(playoffs.field.length);
  });

  it('scores each series in games won from its Games, numbered from 1, New York beating San Antonio 4-1 in the Finals', () => {
    expect(matches.map((match) => match.roundNumber)).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 4]);
    expect(matches.every((match) => match.result !== undefined && Math.max(expectDefined(match.result.homeScore), expectDefined(match.result.awayScore)) === 4)).toBe(true);
    expect(matches.filter((match) => match.roundNumber < 4).every((match) => match.seedGroup === 'EAST' || match.seedGroup === 'WEST')).toBe(true);
    for (const match of playoffs.matches ?? []) {
      const games = match.games ?? [];
      expect(games.map((game) => game.gameNumber)).toEqual(games.map((_, index) => index + 1));
      const won = (sideNumber: number) => games.filter((game) => {
        const [mine, theirs] = [game.sides.find((side) => side.sideNumber === sideNumber), game.sides.find((side) => side.sideNumber !== sideNumber)];
        return (mine?.score ?? 0) > (theirs?.score ?? 0);
      }).length;
      expect(match.result?.sides.map((side) => side.score)).toEqual(match.result?.sides.map((side) => won(side.sideNumber)));
    }
    expect(matches[14]).toMatchObject({ advancesTo: null, isNeutralSite: false, result: { winner: 'AWAY', homeScore: 1, awayScore: 4 } });
  });

  it('gives a box score for every Game of the conference finals and the Finals, each line a roster player with a counted stat', () => {
    const boxScores = playoffs.boxScores ?? [];
    expect(boxScores.map((box) => [box.roundNumber, box.matchNumber, box.gameNumber])).toEqual([
      ...[1, 2, 3, 4, 5, 6, 7].map((game) => [3, 1, game]), ...[1, 2, 3, 4].map((game) => [3, 2, game]), ...[1, 2, 3, 4, 5].map((game) => [4, 1, game]),
    ]);
    const rostered = new Set((nba.rosterPlayers ?? []).map((player) => player.key));
    expect(boxScores.every((box) => box.lines.every((line) => rostered.has(line.player) && Object.keys(line.stats).length > 0))).toBe(true);
    expect(boxScores[15].lines.find((line) => line.player === 'nba-jalen-brunson')?.stats).toEqual({ POINTS: 45, REBOUNDS: 3, ASSISTS: 3 });
    expect(boxScores.map((box) => pointsByTeam(nba, box))).toEqual(boxScores.map((box) => scoreByTeam(playoffs, box)));
  });
});

describe('basketball-2026-wnba-playoffs-test.json', () => {
  const file = readDataFile('basketball-2026-wnba-playoffs-test.json');
  const [wnba] = file.sportLeagues;
  const [playoffs] = wnba.events;
  const matches = (playoffs.matches ?? []).map(homeAwayFileMatch);

  it('is a test seed of one fixed three-round WNBA bracket of eight teams seeded 1 to 8, Golden State beating Atlanta 4-3 in the Finals', () => {
    expect([file.scope.sport, file.scope.season, file.scope.sportLeagues, file.scope.contents.at(-1)]).toEqual([Sport.BASKETBALL, 2026, ['WNBA'], SportDataContent.BOX_SCORES]);
    expect([playoffs.rounds, playoffs.startDate, playoffs.endDate]).toEqual([3, '2026-09-27', '2026-10-31']);
    expect(playoffs.field.map((entry) => entry.seed)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    // Best of three, then best of five, then best of seven, each series carrying every Game played.
    expect(matches.map((match) => [match.roundNumber, Math.max(match.result?.homeScore ?? 0, match.result?.awayScore ?? 0)])).toEqual([
      [1, 2], [1, 2], [1, 2], [1, 2], [2, 3], [2, 3], [3, 4],
    ]);
    expect((playoffs.matches ?? []).map((match) => match.games?.length)).toEqual([2, 2, 3, 3, 3, 3, 7]);
    expect(matches[6]).toMatchObject({ home: null, away: null, result: { winner: 'HOME', homeScore: 4, awayScore: 3 } });
  });

  it('gives a box score for every Game of the semifinals and the Finals, each line a roster player with a counted stat', () => {
    const boxScores = playoffs.boxScores ?? [];
    expect(boxScores.map((box) => [box.roundNumber, box.matchNumber, box.gameNumber])).toEqual([
      [2, 1, 1], [2, 1, 2], [2, 1, 3], [2, 2, 1], [2, 2, 2], [2, 2, 3], ...[1, 2, 3, 4, 5, 6, 7].map((game) => [3, 1, game]),
    ]);
    const rostered = new Set((wnba.rosterPlayers ?? []).map((player) => player.key));
    expect(boxScores.every((box) => box.lines.every((line) => rostered.has(line.player) && Object.keys(line.stats).length > 0))).toBe(true);
    expect(boxScores.map((box) => pointsByTeam(wnba, box))).toEqual(boxScores.map((box) => scoreByTeam(playoffs, box)));
  });
});

describe('american-football-2025-cfp-test.json', () => {
  const file = readDataFile('american-football-2025-cfp-test.json');
  const [playoff] = file.sportLeagues[0].events;
  const matches = (playoff.matches ?? []).map(homeAwayFileMatch);

  it('is a test seed of one fixed four-round College Football Playoff of 12 teams seeded 1 to 12, Indiana beating Miami 27-21 in the National Championship', () => {
    expect([file.scope.sport, file.scope.season, file.scope.sportLeagues]).toEqual([Sport.FOOTBALL, 2025, ['NCAA Men\'s Football']]);
    expect([playoff.rounds, playoff.startDate, playoff.endDate]).toEqual([4, '2025-12-19', '2026-01-19']);
    expect(playoff.field.map((entry) => entry.seed)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(playoff.roundSlotKeys).toEqual(['ROUND_OF_16', 'QUARTERFINAL', 'SEMIFINAL', 'FINAL']);
    expect(matches[10]).toMatchObject({ roundNumber: 4, home: null, away: null, advancesTo: null, result: { winner: 'HOME', homeScore: 27, awayScore: 21 } });
  });

  it('plays the first round at the higher seed\'s campus and every later game at a neutral site, with the top four seeds placed straight into the quarterfinals', () => {
    expect(matches.map((match) => [match.roundNumber, match.isNeutralSite])).toEqual([
      [1, false], [1, false], [1, false], [1, false], [2, true], [2, true], [2, true], [2, true], [3, true], [3, true], [4, true],
    ]);
    const seedOf = new Map(playoff.field.map((entry) => [entry.player, entry.seed]));
    expect(matches.filter((match) => match.roundNumber === 2).map((match) => [seedOf.get(match.home ?? ''), match.away])).toEqual([[1, null], [4, null], [3, null], [2, null]]);
  });
});

describe('basketball-2026-ncaa-tournaments-test.json', () => {
  const file = readDataFile('basketball-2026-ncaa-tournaments-test.json');
  const [men, women] = file.sportLeagues.map((league) => league.events[0]);

  it('is a test seed of the 2026 men\'s and women\'s tournaments, each a First Four round then a six-round bracket of 64 places seeded 1 to 16 in four regions', () => {
    expect([file.scope.sport, file.scope.season, file.scope.sportLeagues]).toEqual([Sport.BASKETBALL, 2026, ['NCAA Men\'s Basketball', 'NCAA Women\'s Basketball']]);
    for (const tournament of [men, women]) {
      const matches = (tournament.matches ?? []).map(homeAwayFileMatch);
      expect(tournament.rounds).toBe(7);
      expect(tournament.roundSlotKeys?.[0]).toBe('PLAY_IN');
      expect(tournament.field).toHaveLength(68);
      // Four seed lines of each region lose their team to the First Four, so 60 field entries hold a seed line.
      expect(tournament.field.filter((entry) => entry.seed !== undefined)).toHaveLength(60);
      expect(tournament.playInLinks).toHaveLength(4);
      expect(matches.map((match) => match.roundNumber)).toEqual([1, 1, 1, 1, ...[2, 3, 4, 5, 6, 7].flatMap((round) => Array<number>(2 ** (7 - round)).fill(round))]);
      expect(matches.every((match) => match.result !== undefined)).toBe(true);
      expect(matches.filter((match) => match.roundNumber >= 6).every((match) => match.seedGroup === undefined)).toBe(true);
    }
    expect(new Set(men.matches?.filter((match) => match.roundNumber > 1).map((match) => match.seedGroup))).toEqual(new Set(['REGION_1', 'REGION_2', 'REGION_3', 'REGION_4', undefined]));
    expect(men.seedGroupNames).toEqual({ REGION_1: 'South', REGION_2: 'East', REGION_3: 'Midwest', REGION_4: 'West' });
  });

  it('lays the round of 64 out as the bracket seats are: region n plays games 8n-7 to 8n, paired 1 v 16, 8 v 9, 5 v 12, 4 v 13, 6 v 11, 3 v 14, 7 v 10, 2 v 15 with the better seed on side 1', () => {
    const pairs = [[1, 16], [8, 9], [5, 12], [4, 13], [6, 11], [3, 14], [7, 10], [2, 15]];
    for (const tournament of [men, women]) {
      const seedOf = new Map(tournament.field.map((entry) => [entry.player, entry.seed]));
      // A side a First Four game feeds holds the seed of the seat its winner is linked to.
      const fedSeed = new Map((tournament.matches ?? []).filter((match) => match.roundNumber === 1).map((match) => [
        `${String(match.advancesTo?.matchNumber)} ${String(match.advancesTo?.sideNumber)}`,
        tournament.playInLinks?.find((link) => link.matchNumber === match.matchNumber)?.toSeed,
      ]));
      const roundOf64 = (tournament.matches ?? []).filter((match) => match.roundNumber === 2);
      expect(roundOf64.map((match) => [match.matchNumber, match.seedGroup, match.sides.map((side) => (side.player === null ? fedSeed.get(`${String(match.matchNumber)} ${String(side.sideNumber)}`) : seedOf.get(side.player)))]))
        .toEqual([1, 2, 3, 4].flatMap((region) => pairs.map((pair, index) => [(region - 1) * 8 + index + 1, `REGION_${String(region)}`, pair])));
    }
  });

  it('starts each First Four team on its play-in game and side, and links each game\'s winner to the round-of-64 seat it won, which no field entry holds', () => {
    const startOf = (tournament: typeof men, player: string) => tournament.field.find((entry) => entry.player === player)?.playIn;
    expect(['ncaam-howard-bison', 'ncaam-umbc-retrievers', 'ncaam-texas-longhorns', 'ncaam-miami-oh-redhawks'].map((player) => startOf(men, player)))
      .toEqual([{ matchNumber: 1, sideNumber: 1 }, { matchNumber: 1, sideNumber: 2 }, { matchNumber: 2, sideNumber: 2 }, { matchNumber: 4, sideNumber: 2 }]);
    expect(men.playInLinks).toEqual([
      { matchNumber: 1, toSeedGroup: 'REGION_3', toSeed: 16 },
      { matchNumber: 2, toSeedGroup: 'REGION_4', toSeed: 11 },
      { matchNumber: 3, toSeedGroup: 'REGION_1', toSeed: 16 },
      { matchNumber: 4, toSeedGroup: 'REGION_3', toSeed: 11 },
    ]);
    expect(women.playInLinks?.map((link) => [link.toSeedGroup, link.toSeed])).toEqual([['REGION_3', 11], ['REGION_4', 16], ['REGION_2', 16], ['REGION_2', 10]]);
    for (const tournament of [men, women]) {
      expect(new Set(tournament.field.map((entry) => entry.player)).size).toBe(tournament.field.length);
      for (const link of tournament.playInLinks ?? []) {
        expect(tournament.field.some((entry) => entry.seedGroup === link.toSeedGroup && entry.seed === link.toSeed)).toBe(false);
      }
    }
  });

  it('ends with Michigan beating UConn 69-63 for the men\'s title and UCLA beating South Carolina 79-51 for the women\'s', () => {
    expect(homeAwayFileMatch(expectDefined(men.matches?.[66]))).toMatchObject({ roundNumber: 7, advancesTo: null, result: { winner: 'HOME', homeScore: 69, awayScore: 63 } });
    expect(homeAwayFileMatch(expectDefined(women.matches?.[66]))).toMatchObject({ roundNumber: 7, advancesTo: null, result: { winner: 'HOME', homeScore: 79, awayScore: 51 } });
  });
});

describe('hockey-2026-nhl-playoffs-test.json', () => {
  const file = readDataFile('hockey-2026-nhl-playoffs-test.json');
  const [playoffs] = file.sportLeagues[0].events;
  const matches = (playoffs.matches ?? []).map(homeAwayFileMatch);

  it('is a test seed of one fixed four-round Stanley Cup playoffs of 16 teams, seeded 1 to 8 in each conference as its bracket seats are, each team in its conference', () => {
    expect([file.scope.sport, file.scope.season, file.scope.sportLeagues]).toEqual([Sport.HOCKEY, 2026, ['NHL']]);
    expect([playoffs.rounds, playoffs.startDate, playoffs.endDate]).toEqual([4, '2026-04-18', '2026-06-14']);
    const conferenceOf = new Map(file.sportLeagues[0].players.map((player) => [player.key, player.conference]));
    for (const conference of ['EAST', 'WEST']) {
      const seeds = playoffs.field.filter((entry) => conferenceOf.get(entry.player) === conference).map((entry) => entry.seed);
      expect([...seeds].sort((left, right) => (left ?? 0) - (right ?? 0))).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    }
    expect(matches.filter((match) => match.roundNumber < 4).every((match) => match.seedGroup === 'EAST' || match.seedGroup === 'WEST')).toBe(true);
  });

  it('plays each best-of-seven series as one game scored in games won, Carolina beating Vegas 4-2 in the Stanley Cup Final', () => {
    expect(matches.map((match) => match.roundNumber)).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 4]);
    expect(matches.every((match) => match.result !== undefined && Math.max(expectDefined(match.result.homeScore), expectDefined(match.result.awayScore)) === 4)).toBe(true);
    expect(matches.every((match) => !match.isNeutralSite)).toBe(true);
    expect(matches[14]).toMatchObject({ home: null, away: null, advancesTo: null, result: { winner: 'HOME', homeScore: 4, awayScore: 2 } });
  });
});

describe('hockey-2026-pwhl-playoffs-test.json', () => {
  const file = readDataFile('hockey-2026-pwhl-playoffs-test.json');
  const [playoffs] = file.sportLeagues[0].events;
  const matches = (playoffs.matches ?? []).map(homeAwayFileMatch);

  it('is a test seed of a two-round Walter Cup bracket of four teams, 1 against 3 as Montreal chose, Montreal beating Ottawa 3-1 in the final', () => {
    expect([file.scope.sport, file.scope.season, file.scope.sportLeagues]).toEqual([Sport.HOCKEY, 2026, ['PWHL']]);
    expect(playoffs.field.map((entry) => entry.seed)).toEqual([1, 2, 3, 4]);
    const seedOf = new Map(playoffs.field.map((entry) => [entry.player, entry.seed]));
    expect(matches.filter((match) => match.roundNumber === 1).map((match) => [seedOf.get(match.home ?? ''), seedOf.get(match.away ?? '')])).toEqual([[1, 3], [2, 4]]);
    expect(matches[2]).toMatchObject({ roundNumber: 2, advancesTo: null, result: { winner: 'HOME', homeScore: 3, awayScore: 1 } });
  });
});

describe('hockey-2026-ncaa-tournaments-test.json', () => {
  const file = readDataFile('hockey-2026-ncaa-tournaments-test.json');
  const [men, women] = file.sportLeagues.map((league) => league.events[0]);

  it('is a test seed of the men\'s 16-team tournament in four regions seeded 1 to 4, every game at a neutral site, each first-round game on its seats: 1 v 4, then 2 v 3 (#3693)', () => {
    expect([file.scope.sport, file.scope.season, file.scope.sportLeagues]).toEqual([Sport.HOCKEY, 2026, ['NCAA Men\'s Hockey', 'NCAA Women\'s Hockey']]);
    const matches = (men.matches ?? []).map(homeAwayFileMatch);
    expect(men.rounds).toBe(4);
    for (let seed = 1; seed <= 4; seed += 1) expect(men.field.filter((entry) => entry.seed === seed)).toHaveLength(4);
    expect(matches.map((match) => match.roundNumber)).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 4]);
    expect(matches.every((match) => match.isNeutralSite && match.result !== undefined)).toBe(true);
    expect(new Set(matches.map((match) => match.seedGroup))).toEqual(new Set(['REGION_1', 'REGION_2', 'REGION_3', 'REGION_4', undefined]));
    const seatOf = new Map(men.field.map((entry) => [entry.player, [entry.seedGroup, entry.seed]]));
    const firstRound = (men.matches ?? []).filter((match) => match.roundNumber === 1);
    expect(firstRound.map((match) => match.sides.map((side) => seatOf.get(side.player ?? '')))).toEqual([1, 2, 3, 4].flatMap((region) => [
      [[`REGION_${String(region)}`, 1], [`REGION_${String(region)}`, 4]], [[`REGION_${String(region)}`, 2], [`REGION_${String(region)}`, 3]],
    ]));
    expect(Object.keys(men.seedGroupNames ?? {})).toEqual(['REGION_1', 'REGION_2', 'REGION_3', 'REGION_4']);
  });

  it('seeds the women\'s five byes 1 to 5 in one national group and starts the six unseeded teams in three first-round play-in games, each team in the field once (#3695)', () => {
    expect(women.rounds).toBe(4);
    expect(women.roundSlotKeys).toEqual(['PLAY_IN', 'QUARTERFINAL', 'SEMIFINAL', 'FINAL']);
    expect(women.field.slice(0, 5).map((entry) => [entry.seed, entry.seedGroup, entry.playIn])).toEqual([1, 2, 3, 4, 5].map((seed) => [seed, 'NATIONAL', undefined]));
    expect(women.field.slice(5).map((entry) => [entry.player, entry.seed, entry.playIn])).toEqual([
      ['ncaawh-minnesota-duluth-bulldogs', undefined, { matchNumber: 1, sideNumber: 1 }], ['ncaawh-yale-bulldogs', undefined, { matchNumber: 1, sideNumber: 2 }],
      ['ncaawh-princeton-tigers', undefined, { matchNumber: 2, sideNumber: 1 }], ['ncaawh-uconn-huskies', undefined, { matchNumber: 2, sideNumber: 2 }],
      ['ncaawh-franklin-pierce-ravens', undefined, { matchNumber: 3, sideNumber: 1 }], ['ncaawh-quinnipiac-bobcats', undefined, { matchNumber: 3, sideNumber: 2 }],
    ]);
    expect(women.playInLinks).toBeUndefined();
    expect(new Set(women.field.map((entry) => entry.player)).size).toBe(women.field.length);
  });

  it('sends the women\'s first-round winners to the quarterfinals against seeds 1, 3 and 2, and plays seed 4 against seed 5', () => {
    const matches = women.matches ?? [];
    expect(matches.filter((match) => match.roundNumber === 1).map((match) => [match.result?.winnerSideNumber, match.advancesTo])).toEqual([
      [2, { roundNumber: 2, matchNumber: 1, sideNumber: 2 }], [2, { roundNumber: 2, matchNumber: 3, sideNumber: 2 }], [2, { roundNumber: 2, matchNumber: 4, sideNumber: 2 }],
    ]);
    expect(matches.filter((match) => match.roundNumber === 2).map((match) => match.sides.map((side) => side.player))).toEqual([
      ['ncaawh-ohio-state-buckeyes', null], ['ncaawh-minnesota-golden-gophers', 'ncaawh-northeastern-huskies'],
      ['ncaawh-penn-state-nittany-lions', null], ['ncaawh-wisconsin-badgers', null],
    ]);
  });

  it('ends with Denver beating Wisconsin 2-1 for the men\'s title and Wisconsin beating Ohio State 3-2 for the women\'s, each with its first two periods\' scores', () => {
    // Denver comes from the first semifinal, so it is on side 1, which the file reads as away.
    expect(homeAwayFileMatch(expectDefined(men.matches?.[14]))).toMatchObject({
      roundNumber: 4, advancesTo: null, result: { winner: 'AWAY', homeScore: 1, awayScore: 2 },
      periodScores: [{ periodNumber: 1, homeScore: 1, awayScore: 0 }, { periodNumber: 2, homeScore: 1, awayScore: 0 }],
    });
    expect(homeAwayFileMatch(expectDefined(women.matches?.[9]))).toMatchObject({
      roundNumber: 4, advancesTo: null, result: { winner: 'HOME', homeScore: 3, awayScore: 2 },
      periodScores: [{ periodNumber: 1, homeScore: 2, awayScore: 0 }, { periodNumber: 2, homeScore: 2, awayScore: 0 }],
    });
  });
});

describe('baseball-2026-mlb-postseason-test.json', () => {
  const file = readDataFile('baseball-2026-mlb-postseason-test.json');
  const [mlb] = file.sportLeagues;
  const [postseason] = mlb.events;
  const matches = (postseason.matches ?? []).map(homeAwayFileMatch);

  it('is a test seed of the 2026 MLB postseason, 12 teams seeded 1 to 6 in each league, the top two seeds waiting in the Division Series', () => {
    expect([file.scope.sport, file.scope.season, file.scope.sportLeagues, file.scope.contents.at(-1)]).toEqual([Sport.BASEBALL, 2026, ['MLB'], SportDataContent.BOX_SCORES]);
    expect([postseason.rounds, postseason.startDate, postseason.endDate]).toEqual([4, '2026-09-29', '2026-10-28']);
    for (let seed = 1; seed <= 6; seed += 1) expect(postseason.field.filter((entry) => entry.seed === seed)).toHaveLength(2);
    expect(matches.map((match) => match.roundNumber)).toEqual([1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 4]);
    const seedOf = new Map(postseason.field.map((entry) => [entry.player, entry.seed]));
    expect(matches.filter((match) => match.roundNumber === 2).map((match) => [seedOf.get(match.home ?? ''), match.away])).toEqual([[2, null], [1, null], [1, null], [2, null]]);
    expect(matches.filter((match) => match.roundNumber < 4).every((match) => match.seedGroup === 'AL' || match.seedGroup === 'NL')).toBe(true);
  });

  it('scores each series in games won from its Games, Milwaukee beating Tampa Bay 4-1 in the World Series', () => {
    const toWin = { 1: 2, 2: 3, 3: 4, 4: 4 } as Record<number, number>;
    expect(matches.every((match) => match.result !== undefined && Math.max(expectDefined(match.result.homeScore), expectDefined(match.result.awayScore)) === toWin[match.roundNumber])).toBe(true);
    expect((postseason.matches ?? []).map((match) => match.games?.length)).toEqual([2, 2, 3, 2, 5, 3, 4, 4, 6, 4, 5]);
    // Side 1 is the National League's champion, Milwaukee, at home in Game 1.
    expect(postseason.matches?.[10]).toMatchObject({
      advancesTo: null,
      sides: [{ sideNumber: 1, player: null, homeAway: 'HOME' }, { sideNumber: 2, player: null, homeAway: 'AWAY' }],
      result: { winnerSideNumber: 1, sides: [{ sideNumber: 1, score: 4 }, { sideNumber: 2, score: 1 }] },
    });
  });

  it('gives a box score for every Game of the League Championship Series and the World Series, each line a roster player with a counted stat, its runs adding up to the score', () => {
    const boxScores = postseason.boxScores ?? [];
    expect(boxScores.map((box) => [box.roundNumber, box.matchNumber, box.gameNumber])).toEqual([
      ...[1, 2, 3, 4, 5, 6].map((game) => [3, 1, game]), ...[1, 2, 3, 4].map((game) => [3, 2, game]), ...[1, 2, 3, 4, 5].map((game) => [4, 1, game]),
    ]);
    const teamOf = new Map((mlb.rosterPlayers ?? []).map((player) => [player.key, player.team]));
    expect(boxScores.every((box) => box.lines.every((line) => teamOf.has(line.player) && Object.keys(line.stats).length > 0))).toBe(true);
    const [worldSeries] = (postseason.matches ?? []).filter((match) => match.roundNumber === 4);
    const runsBy = (box: (typeof boxScores)[number]) => box.lines.reduce<Record<string, number>>((totals, line) => {
      const team = expectDefined(teamOf.get(line.player));
      return { ...totals, [team]: (totals[team] ?? 0) + (line.stats.RUNS ?? 0) };
    }, {});
    expect(boxScores.filter((box) => box.roundNumber === 4).map(runsBy)).toEqual((worldSeries.games ?? []).map((game) => ({
      'mlb-milwaukee-brewers': game.sides.find((side) => side.sideNumber === 1)?.score,
      'mlb-tampa-bay-rays': game.sides.find((side) => side.sideNumber === 2)?.score,
    })));
  });
});

// #787: soccer's fixed-bracket knockouts. A level score after extra time is settled by a
// shoot-out, kept apart from the score.
describe('soccer international knockout test seeds', () => {
  it.each([
    // Each final's winner comes from the first semifinal, on side 1, which the file reads as away.
    ['soccer-2024-uefa-euro-test.json', 2024, 'UEFA European Championship', 16, { winner: 'AWAY', homeScore: 1, awayScore: 2 }],
    ['soccer-2024-copa-america-test.json', 2024, 'Copa América', 8, { winner: 'AWAY', homeScore: 0, awayScore: 1 }],
  ] as const)('%s is a test seed of a fixed bracket of neutral-site matches seated by each team\'s group and place, ending with its real final (#3693)', (fileName, season, league, teams, final) => {
    const file = readDataFile(fileName);
    const [tournament] = file.sportLeagues[0].events;
    const matches = (tournament.matches ?? []).map(homeAwayFileMatch);

    expect([file.scope.sport, file.scope.season, file.scope.sportLeagues, file.scope.contents]).toEqual([Sport.SOCCER, season, [league], [SportDataContent.SCHEDULE, SportDataContent.PLAYERS, SportDataContent.FIELDS, SportDataContent.BRACKET, SportDataContent.RESULTS]]);
    expect(tournament.field.every((entry) => /^GROUP_[A-F]$/.test(entry.seedGroup ?? '') && [1, 2, 3].includes(entry.seed ?? 0))).toBe(true);
    // Only a third-placed team's seat takes its group each Season, so only it names its seat.
    expect(tournament.field.every((entry) => (entry.seed === 3) === (entry.groupSetSeat !== undefined))).toBe(true);
    expect(new Set(tournament.field.map((entry) => `${entry.seedGroup ?? ''} ${String(entry.seed)}`)).size).toBe(teams);
    expect(matches).toHaveLength(teams - 1);
    expect(matches.every((match) => match.isNeutralSite && match.result !== undefined && match.periodScores?.length === 1)).toBe(true);
    expect(matches.filter((match) => match.roundNumber > 1).every((match) => match.home === null && match.away === null)).toBe(true);
    expect(matches.at(-1)).toMatchObject({ advancesTo: null, result: final });
  });

  it('settles every level knockout match on its shoot-out, and gives a match with a winner none', () => {
    const files = ['soccer-2022-fifa-world-cup-test.json', 'soccer-2023-fifa-womens-world-cup-test.json', 'soccer-2024-uefa-euro-test.json', 'soccer-2024-copa-america-test.json'];
    // A group matchday's game may end level (its slot plays no knockout round); only the knockout's are settled.
    const knockoutMatches = (name: string) => {
      const file = readDataFile(name);
      const [league] = file.sportLeagues;
      const [event] = league.events;
      const groupRounds = (event.roundSlotKeys ?? []).flatMap((key, index) => {
        const kind = referenceSlotKind(league.name, key);
        return kind !== undefined && !playsKnockoutRounds(kind) ? [index + 1] : [];
      });
      return (event.matches ?? []).filter((match) => !groupRounds.includes(match.roundNumber));
    };
    const results = files.flatMap((name) => knockoutMatches(name).map(homeAwayFileMatch).map((match) => expectDefined(match.result)));

    for (const result of results) {
      const level = result.homeScore === result.awayScore;
      expect(result.homeShootoutScore !== undefined && result.awayShootoutScore !== undefined).toBe(level);
      const [home, away] = level ? [result.homeShootoutScore ?? 0, result.awayShootoutScore ?? 0] : [expectDefined(result.homeScore), expectDefined(result.awayScore)];
      expect(result.winner).toBe(home > away ? 'HOME' : 'AWAY');
    }
    expect(results.filter((result) => result.homeScore === result.awayScore)).toHaveLength(14);
  });
});

describe('soccer-2026-uefa-champions-league-test.json', () => {
  const file = readDataFile('soccer-2026-uefa-champions-league-test.json');
  const [knockouts] = file.sportLeagues[0].events;
  const matches = (knockouts.matches ?? []).map(homeAwayFileMatch);

  it('is a test seed of the 2025-26 knockout phase, the league phase\'s top eight waiting in the Round of 16 on the away side', () => {
    expect([file.scope.sport, file.scope.season, file.scope.sportLeagues]).toEqual([Sport.SOCCER, 2026, ['UEFA Champions League']]);
    expect(knockouts.rounds).toBe(5);
    expect(knockouts.field.map((entry) => entry.seed)).toEqual(Array.from({ length: 24 }, (_, index) => index + 1));
    expect(matches.map((match) => match.roundNumber)).toEqual([1, 2, 3, 4, 5].flatMap((round) => Array<number>(round === 1 ? 8 : 2 ** (5 - round)).fill(round)));
    const seedOf = new Map(knockouts.field.map((entry) => [entry.player, entry.seed]));
    const roundOf16 = matches.filter((match) => match.roundNumber === 2);
    expect(roundOf16.every((match) => match.home === null && (seedOf.get(match.away ?? '') ?? 99) <= 8)).toBe(true);
    expect(matches.filter((match) => match.roundNumber === 1).every((match) => match.advancesTo?.side === 'HOME')).toBe(true);
  });

  it('plays each two-legged tie as one match scored on aggregate at the first leg\'s home ground, and the final at a neutral site, PSG beating Arsenal 4-3 on penalties', () => {
    expect(matches.slice(0, -1).every((match) => !match.isNeutralSite && match.result !== undefined && match.result.homeScore !== match.result.awayScore)).toBe(true);
    expect(matches[1]).toMatchObject({ home: 'ucl-galatasaray', away: 'ucl-juventus', scheduledAt: '2026-02-17T17:45:00Z', result: { winner: 'HOME', homeScore: 7, awayScore: 5 } });
    expect(matches[22]).toMatchObject({
      isNeutralSite: true, advancesTo: null,
      result: { winner: 'HOME', homeScore: 1, awayScore: 1, homeShootoutScore: 4, awayShootoutScore: 3 },
      periodScores: [{ periodNumber: 1, homeScore: 0, awayScore: 1 }],
    });
  });
});

// #787: the US and college leagues. MLS's round one is a best-of-three series, scored in games won.
describe('soccer-2025-mls-cup-playoffs-test.json', () => {
  const file = readDataFile('soccer-2025-mls-cup-playoffs-test.json');
  const [playoffs] = file.sportLeagues[0].events;
  const matches = (playoffs.matches ?? []).map(homeAwayFileMatch);

  it('is a test seed of the 2025 MLS Cup playoffs, nine seeds a conference, the 8 and 9 seeds meeting in the wild card round for the 1 seed\'s place', () => {
    expect([file.scope.sport, file.scope.season, file.scope.sportLeagues]).toEqual([Sport.SOCCER, 2025, ['MLS']]);
    expect(playoffs.rounds).toBe(5);
    for (let seed = 1; seed <= 9; seed += 1) expect(playoffs.field.filter((entry) => entry.seed === seed)).toHaveLength(2);
    expect(matches.map((match) => match.roundNumber)).toEqual([1, 1, 2, 2, 2, 2, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 5]);
    // Each Wild Card's winner takes Round One's seat for the 8 place, side 2 of its conference's
    // first match, the away side to the 1 seed (#3693): the file numbers matches and sides as the seats do.
    const rawMatches = playoffs.matches ?? [];
    expect(rawMatches.filter((match) => match.roundNumber === 1).map((match) => match.advancesTo)).toEqual([
      { roundNumber: 2, matchNumber: 1, sideNumber: 2 },
      { roundNumber: 2, matchNumber: 5, sideNumber: 2 },
    ]);
    expect(rawMatches.filter((match) => match.roundNumber === 2 && [1, 5].includes(match.matchNumber)).map((match) => match.sides.map((side) => [side.sideNumber, side.homeAway])))
      .toEqual([[[1, 'HOME'], [2, 'AWAY']], [[1, 'HOME'], [2, 'AWAY']]]);
    expect(matches.filter((match) => match.roundNumber < 5).every((match) => match.seedGroup === 'EAST' || match.seedGroup === 'WEST')).toBe(true);
  });

  it('scores each round one series in games won with no half-time score, and every single game with one, Inter Miami beating Vancouver 3-1 in MLS Cup', () => {
    const series = matches.filter((match) => match.roundNumber === 2);
    expect(series.every((match) => match.result !== undefined && Math.max(expectDefined(match.result.homeScore), expectDefined(match.result.awayScore)) === 2 && match.periodScores === undefined)).toBe(true);
    expect(matches.filter((match) => match.roundNumber !== 2).every((match) => match.periodScores?.length === 1)).toBe(true);
    // MLS Cup: the East's champion on side 1, at home.
    const cup = expectDefined((playoffs.matches ?? []).at(-1));
    expect(cup).toMatchObject({ isNeutralSite: false, advancesTo: null, scheduledAt: '2025-12-06T19:30:00Z' });
    expect(cup.sides.map((side) => [side.sideNumber, side.player, side.homeAway])).toEqual([[1, null, 'HOME'], [2, null, 'AWAY']]);
    expect(cup.result).toMatchObject({ winnerSideNumber: 1, sides: [{ sideNumber: 1, score: 3 }, { sideNumber: 2, score: 1 }] });
  });
});

describe('soccer-2025-nwsl-playoffs-test.json', () => {
  it('is a test seed of the 2025 NWSL playoffs, eight seeds on a fixed bracket, Gotham beating Washington 1-0 in the championship at a neutral site', () => {
    const file = readDataFile('soccer-2025-nwsl-playoffs-test.json');
    const [playoffs] = file.sportLeagues[0].events;
    const matches = (playoffs.matches ?? []).map(homeAwayFileMatch);

    expect([file.scope.sport, file.scope.season, file.scope.sportLeagues]).toEqual([Sport.SOCCER, 2025, ['NWSL']]);
    expect(playoffs.field.map((entry) => entry.seed)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(matches.map((match) => [match.roundNumber, match.isNeutralSite])).toEqual([[1, false], [1, false], [1, false], [1, false], [2, false], [2, false], [3, true]]);
    expect(matches.every((match) => match.periodScores?.length === 1)).toBe(true);
    expect(matches.filter((match) => match.result?.homeShootoutScore !== undefined)).toHaveLength(1);
    expect(matches.at(-1)).toMatchObject({ advancesTo: null, result: { winner: 'AWAY', homeScore: 0, awayScore: 1 } });
  });
});

describe('soccer-2025-ncaa-tournaments-test.json', () => {
  const file = readDataFile('soccer-2025-ncaa-tournaments-test.json');
  const [men, women] = file.sportLeagues.map((league) => league.events[0]);

  it('is a test seed of both 2025 NCAA tournaments, six rounds each, the College Cup at a neutral site', () => {
    expect([file.scope.sport, file.scope.season, file.scope.sportLeagues]).toEqual([Sport.SOCCER, 2025, ['NCAA Men\'s Soccer', 'NCAA Women\'s Soccer']]);
    for (const tournament of [men, women]) {
      const matches = (tournament.matches ?? []).map(homeAwayFileMatch);
      expect(tournament.rounds).toBe(6);
      expect(matches).toHaveLength(tournament.field.length - 1);
      expect(matches.every((match) => match.isNeutralSite === match.roundNumber >= 5)).toBe(true);
    }
  });

  it('starts the men\'s 16 national seeds in the second round on the home side, the 32 unseeded teams each on an unseeded first-round place with no seed (#3695), Washington winning the final', () => {
    const seedOf = new Map(men.field.map((entry) => [entry.player, entry.seed]));
    const secondRound = (men.matches ?? []).map(homeAwayFileMatch).filter((match) => match.roundNumber === 2);
    expect(men.field).toHaveLength(48);
    expect(secondRound.map((match) => seedOf.get(match.home ?? '')).sort((left, right) => (left ?? 0) - (right ?? 0))).toEqual(Array.from({ length: 16 }, (_, index) => index + 1));
    expect(secondRound.every((match) => match.away === null)).toBe(true);
    const unseeded = men.field.filter((entry) => entry.unseeded !== undefined);
    expect(unseeded).toHaveLength(32);
    expect(unseeded.every((entry) => entry.seed === undefined && entry.unseeded?.slotKey === 'ROUND_OF_64')).toBe(true);
    expect(new Set(unseeded.map((entry) => `${String(entry.unseeded?.matchNumber)}:${String(entry.unseeded?.sideNumber)}`)).size).toBe(32);
    expect(homeAwayFileMatch(expectDefined(men.matches?.at(-1)))).toMatchObject({ home: null, away: null, result: { winner: 'AWAY', homeScore: 2, awayScore: 3 } });
  });

  it('splits the women\'s 64 into four seed groups of eight seeds, each named this Season for its 1 seed, Florida State winning the final', () => {
    const matches = (women.matches ?? []).map(homeAwayFileMatch);
    expect(women.field).toHaveLength(64);
    for (let seed = 1; seed <= 8; seed += 1) expect(women.field.filter((entry) => entry.seed === seed)).toHaveLength(4);
    expect(new Set(matches.filter((match) => match.roundNumber <= 4).map((match) => match.seedGroup)))
      .toEqual(new Set(['REGION_1', 'REGION_2', 'REGION_3', 'REGION_4']));
    expect(new Set(Object.values(women.seedGroupNames ?? {}))).toEqual(new Set(['Notre Dame bracket', 'Vanderbilt bracket', 'Stanford bracket', 'Virginia bracket']));
    expect(matches.at(-1)).toMatchObject({ result: { winner: 'AWAY', homeScore: 0, awayScore: 1 } });
  });

  it('settles every level game on its shoot-out, and gives a game with a winner none', () => {
    const results = [men, women].flatMap((tournament) => (tournament.matches ?? []).map(homeAwayFileMatch).map((match) => expectDefined(match.result)));
    for (const result of results) {
      const level = result.homeScore === result.awayScore;
      expect(result.homeShootoutScore !== undefined && result.awayShootoutScore !== undefined).toBe(level);
      const [home, away] = level
        ? [result.homeShootoutScore ?? 0, result.awayShootoutScore ?? 0]
        : [expectDefined(result.homeScore), expectDefined(result.awayScore)];
      expect(result.winner).toBe(home > away ? 'HOME' : 'AWAY');
    }
  });
});

describe('2026 racing test seeds', () => {
  it.each([
    ['auto-racing-2026-test.json', Sport.AUTO_RACING, [['Formula 1', 17, 'Max Verstappen'], ['NASCAR Cup Series', 32, 'Chase Briscoe'], ['IndyCar', 18, 'Scott McLaughlin']]],
    ['horse-racing-2026-test.json', Sport.HORSE_RACING, [['US Thoroughbred', 3, 'Golden Tempo']]],
    ['cycling-2026-test.json', Sport.CYCLING, [['UCI WorldTour', 3, 'Tadej Pogačar'], ["UCI Women's WorldTour", 1, 'Demi Vollering']]],
    ['running-2026-test.json', Sport.RUNNING, [['World Marathon Majors (men)', 6, 'Amos Kipruto'], ['World Marathon Majors (women)', 6, 'Hawi Feysa']]],
  ] as const)('%s holds each sport league\'s 2026 races as run, every runner with a result and the last race won by its real winner', (fileName, sport, leagues) => {
    const file = readDataFile(fileName);

    expect([file.scope.sport, file.scope.season, file.scope.contents]).toEqual([sport, 2026, TEST_SEED_CONTENTS]);
    expect(file.sportLeagues.map((league) => league.name)).toEqual(leagues.map(([name]) => name));
    file.sportLeagues.forEach((league, index) => {
      const [, races, lastWinner] = leagues[index];
      const nameOf = new Map(league.players.map((player) => [player.key, player.name]));
      expect(league.events).toHaveLength(races);
      expect(league.events.every((event) => event.rounds === 1 && event.field.every((entry) => entry.raceResult !== undefined && entry.oddsToWin !== undefined))).toBe(true);
      const winner = expectDefined(league.events[races - 1].field.find((entry) => entry.raceResult?.finishPosition === 1));
      expect(nameOf.get(winner.player)).toBe(lastWinner);
    });
  });
});

// #715: each NFL regular-season week is its own event, its games forming no bracket.
describe('american-football-2025-nfl-weeks-test.json', () => {
  const file = readDataFile('american-football-2025-nfl-weeks-test.json');
  const [nfl] = file.sportLeagues;

  it('is a test seed of the 2025 NFL season\'s first three weeks, each one round of sixteen played games that link nowhere', () => {
    expect(file.scope).toEqual({ sport: Sport.FOOTBALL, season: 2025, sportLeagues: ['NFL'], ...sportPlay(Sport.FOOTBALL), contents: [SportDataContent.SCHEDULE, SportDataContent.PLAYERS, SportDataContent.FIELDS, SportDataContent.BRACKET, SportDataContent.RESULTS] });
    expect(eventRows(file)).toEqual([
      ['NFL Week 1', '2025-09-04', '2025-09-08', 1, null],
      ['NFL Week 2', '2025-09-11', '2025-09-15', 1, null],
      ['NFL Week 3', '2025-09-18', '2025-09-22', 1, null],
    ]);
    for (const week of nfl.events) {
      const games = (week.matches ?? []).map(homeAwayFileMatch);
      expect(games).toHaveLength(16);
      expect(games.every((game) => game.roundNumber === 1 && game.advancesTo === null && game.result !== undefined)).toBe(true);
      // Every team plays once a week, and the field is the teams playing.
      const sides = games.flatMap((game) => [game.home, game.away]);
      expect(new Set(sides).size).toBe(32);
      expect(new Set(week.field.map((entry) => entry.player))).toEqual(new Set(sides));
    }
  });

  it('opens the season with the Eagles\' 24-20 win over the Cowboys, and plays the Chiefs and Chargers in Brazil', () => {
    const [opener, brazil] = (nfl.events[0].matches ?? []).map(homeAwayFileMatch);
    expect(opener).toMatchObject({ home: 'nfl-philadelphia-eagles', away: 'nfl-dallas-cowboys', isNeutralSite: false, scheduledAt: '2025-09-05T00:20:00Z', result: { winner: 'HOME', homeScore: 24, awayScore: 20 } });
    expect(brazil).toMatchObject({ home: 'nfl-los-angeles-chargers', away: 'nfl-kansas-city-chiefs', isNeutralSite: true, result: { winner: 'HOME', homeScore: 27, awayScore: 21 } });
  });

  it('ranks its 32 teams 1 to 32, the playoff teams as the playoffs test seed does, so loading either keeps the other\'s rankings', () => {
    const playoffs = readDataFile('american-football-2026-nfl-playoffs-test.json').sportLeagues[0].players;
    expect(nfl.players.map((player) => player.ranking).sort((left, right) => left - right)).toEqual(Array.from({ length: 32 }, (_, index) => index + 1));
    const rankingOf = new Map(nfl.players.map((player) => [player.key, player.ranking]));
    expect(playoffs.map((player) => [player.key, rankingOf.get(player.key)])).toEqual(playoffs.map((player) => [player.key, player.ranking]));
  });
});

describe('soccer-2025 and soccer-2026-premier-league-weeks-test.json', () => {
  const autumn = readDataFile('soccer-2025-premier-league-weeks-test.json');
  const spring = readDataFile('soccer-2026-premier-league-weeks-test.json');
  const weeks = [...autumn.sportLeagues[0].events, ...spring.sportLeagues[0].events];

  it('is a test seed of the 2025-26 Premier League\'s 38 matchweeks, split by the year each starts in, each one round of games that link nowhere, its field all 20 clubs', () => {
    expect([autumn.scope.sport, autumn.scope.season, autumn.scope.sportLeagues]).toEqual([Sport.SOCCER, 2025, ['Premier League']]);
    expect([spring.scope.sport, spring.scope.season, spring.scope.sportLeagues]).toEqual([Sport.SOCCER, 2026, ['Premier League']]);
    expect(weeks.map((week) => week.name)).toEqual(Array.from({ length: 38 }, (_, index) => `Premier League Matchweek ${index + 1}`));
    expect(autumn.sportLeagues[0].events).toHaveLength(19);
    for (const week of weeks) {
      expect(week.rounds).toBe(1);
      expect(week.field).toHaveLength(20);
      expect((week.matches ?? []).map(homeAwayFileMatch).every((game) => game.roundNumber === 1 && game.advancesTo === null && !game.isNeutralSite)).toBe(true);
      expect((week.matches ?? []).map(homeAwayFileMatch).filter((game) => game.cancelled !== true).every((game) => game.periodScores?.length === 1)).toBe(true);
    }
  });

  it('ranks its 20 clubs 1 to 20 by the final table, the same in both files', () => {
    expect(autumn.sportLeagues[0].players.map((player) => player.ranking)).toEqual(Array.from({ length: 20 }, (_, index) => index + 1));
    expect(spring.sportLeagues[0].players).toEqual(autumn.sportLeagues[0].players);
  });

  it('names every club of every matchweek\'s field in one of its games, so each week can be released', () => {
    for (const week of weeks) {
      const named = new Set((week.matches ?? []).map(homeAwayFileMatch).flatMap((game) => [game.home, game.away]));
      expect([week.name, week.field.filter((entry) => !named.has(entry.player)).map((entry) => entry.player)]).toEqual([week.name, []]);
    }
  });

  it('keeps matchweek 31\'s two rescheduled matches, Wolves v Arsenal and Manchester City v Crystal Palace, in their week cancelled with no result, and plays the other eight', () => {
    expect(weeks.map((week) => week.matches?.length)).toEqual(Array.from({ length: 38 }, () => 10));
    const week31 = (weeks[30].matches ?? []).map(homeAwayFileMatch);
    expect(week31.filter((game) => game.cancelled === true).map((game) => [game.home, game.away, game.result])).toEqual([
      ['pl-wolverhampton-wanderers', 'pl-arsenal', undefined],
      ['pl-manchester-city', 'pl-crystal-palace', undefined],
    ]);
    expect(week31.filter((game) => game.cancelled !== true).every((game) => game.result !== undefined)).toBe(true);
    expect(weeks.flatMap((week) => (week.matches ?? []).map(homeAwayFileMatch)).filter((game) => game.cancelled === true)).toHaveLength(2);
  });

  it('enters a level match with no winner, opens with Liverpool\'s 4-2 win over Bournemouth and ends with Arsenal\'s 2-1 win at Crystal Palace', () => {
    const games = weeks.flatMap((week) => (week.matches ?? []).map(homeAwayFileMatch));
    const draws = games.filter((game) => game.result?.winner === null);
    expect(draws.length).toBeGreaterThan(0);
    expect(draws.every((game) => game.result?.homeScore === game.result?.awayScore)).toBe(true);
    expect(homeAwayFileMatch(expectDefined(weeks[0].matches?.[0]))).toMatchObject({
      home: 'pl-liverpool', away: 'pl-bournemouth', scheduledAt: '2025-08-15T19:00:00Z',
      result: { winner: 'HOME', homeScore: 4, awayScore: 2 }, periodScores: [{ periodNumber: 1, homeScore: 1, awayScore: 0 }],
    });
    expect((weeks[37].matches ?? []).map(homeAwayFileMatch)).toContainEqual(expect.objectContaining({
      home: 'pl-crystal-palace', away: 'pl-arsenal', scheduledAt: '2026-05-24T15:00:00Z', result: { winner: 'AWAY', homeScore: 1, awayScore: 2 },
    }));
  });
});

describe('World Cup test seeds: the group matchdays, then the knockout, as one event', () => {
  it.each([
    ['soccer-2022-fifa-world-cup-test.json', 2022, 'FIFA World Cup', '2022-11-20', { winner: 'HOME', homeScore: 3, awayScore: 3, homeShootoutScore: 4, awayShootoutScore: 2 }],
    ['soccer-2023-fifa-womens-world-cup-test.json', 2023, "FIFA Women's World Cup", '2023-07-20', { winner: 'HOME', homeScore: 1, awayScore: 0 }],
  ] as const)('%s plays three group matchdays of 16 games, each team once a matchday, then a 16-team knockout in rounds 4 to 7 ending with its real final', (fileName, season, league, startDate, final) => {
    const file = readDataFile(fileName);
    const [tournament] = file.sportLeagues[0].events;
    const matches = (tournament.matches ?? []).map(homeAwayFileMatch);
    const teams = tournament.field.map((entry) => entry.player);

    expect([file.scope.season, file.scope.sportLeagues, tournament.startDate, tournament.rounds]).toEqual([season, [league], startDate, 7]);
    expect(tournament.roundSlotKeys).toEqual(['WEEK_1', 'WEEK_2', 'WEEK_3', 'ROUND_OF_16', 'QUARTERFINAL', 'SEMIFINAL', 'FINAL']);
    expect(new Set(teams).size).toBe(32);
    // The knockout's 16 teams keep their seeds in field order; the group-stage exits are unseeded.
    expect(tournament.field.map((entry) => entry.seed)).toEqual([...Array.from({ length: 16 }, (_, index) => index + 1), ...Array.from({ length: 16 }, () => null)]);
    for (const roundNumber of [1, 2, 3]) {
      const games = matches.filter((match) => match.roundNumber === roundNumber);
      expect(games).toHaveLength(16);
      expect(games.every((game) => game.isNeutralSite && game.advancesTo === null && game.result !== undefined && game.periodScores?.length === 1)).toBe(true);
      expect(new Set(games.flatMap((game) => [game.home, game.away]))).toEqual(new Set(teams));
    }
    const knockout = matches.filter((match) => match.roundNumber > 3);
    expect(knockout.map((match) => match.roundNumber)).toEqual([4, 4, 4, 4, 4, 4, 4, 4, 5, 5, 5, 5, 6, 6, 7]);
    expect(knockout.every((match) => match.advancesTo === null || (match.advancesTo.roundNumber > match.roundNumber && match.advancesTo.roundNumber <= 7))).toBe(true);
    expect(new Set(knockout.filter((match) => match.roundNumber === 4).flatMap((match) => [match.home, match.away]))).toEqual(new Set(tournament.field.filter((entry) => entry.seed !== null).map((entry) => entry.player)));
    expect(knockout.filter((match) => match.roundNumber > 4).every((match) => match.home === null && match.away === null)).toBe(true);
    expect(knockout.at(-1)).toMatchObject({ roundNumber: 7, advancesTo: null, result: final });
    expect(roundKindProblems(file, referenceSlotKind)).toEqual([]);
  });

  it('holds the 2022 group stage as played: Saudi Arabia beat Argentina 2-1 on matchday 1, and 10 of the 48 group games were drawn', () => {
    const [tournament] = readDataFile('soccer-2022-fifa-world-cup-test.json').sportLeagues[0].events;
    const groupGames = (tournament.matches ?? []).filter((match) => match.roundNumber <= 3).map(homeAwayFileMatch);

    expect(groupGames.find((game) => game.home === 'wc-argentina' && game.away === 'wc-saudi-arabia')).toMatchObject({
      roundNumber: 1, scheduledAt: '2022-11-22T10:00:00Z', result: { winner: 'AWAY', homeScore: 1, awayScore: 2 },
    });
    expect(groupGames.filter((game) => game.result?.winner === null)).toHaveLength(10);
  });

  it('keeps the 2023 Women\'s World Cup group stage it moved in: New Zealand beat Norway 1-0 in the opener, and 10 of the 48 group games were drawn', () => {
    const [tournament] = readDataFile('soccer-2023-fifa-womens-world-cup-test.json').sportLeagues[0].events;
    const groupGames = (tournament.matches ?? []).filter((match) => match.roundNumber <= 3).map(homeAwayFileMatch);

    expect(groupGames[0]).toMatchObject({ roundNumber: 1, home: 'wwc-new-zealand', away: 'wwc-norway', scheduledAt: '2023-07-20T07:00:00Z', result: { winner: 'HOME', homeScore: 1, awayScore: 0 } });
    expect(groupGames.filter((game) => game.result?.winner === null)).toHaveLength(10);
  });
});

describe('test seed match times', () => {
  it('move by the same whole days as the event dates, and stay put when the offset is zero', () => {
    const file = readDataFile('american-football-2026-nfl-playoffs-test.json');
    const shifted = shiftedMatchTimes(file, 280);

    expect(shifted.sportLeagues[0].events[0].matches?.[0].scheduledAt).toBe('2026-10-19T01:15:00.000Z');
    expect(file.sportLeagues[0].events[0].matches?.[0].scheduledAt).toBe('2026-01-12T01:15:00Z');
    expect(shiftedMatchTimes(file, 0)).toBe(file);
  });

  it('moves a series\' Games by the same whole days as its match', () => {
    const file = readDataFile('american-football-2026-nfl-playoffs-test.json');
    const [match] = expectDefined(file.sportLeagues[0].events[0].matches);
    match.games = [
      { gameNumber: 1, scheduledAt: expectDefined(match.scheduledAt), sides: [{ sideNumber: 1, score: 1, homeAway: 'AWAY' }, { sideNumber: 2, score: 2, homeAway: 'HOME' }] },
      { gameNumber: 2, scheduledAt: '2026-01-14T01:00:00Z', sides: [{ sideNumber: 1, score: 3, homeAway: 'HOME' }, { sideNumber: 2, score: 0, homeAway: 'AWAY' }] },
    ];

    const [shifted] = expectDefined(shiftedMatchTimes(file, 280).sportLeagues[0].events[0].matches);

    expect(shifted.games?.map((game) => game.scheduledAt)).toEqual(['2026-10-19T01:15:00.000Z', '2026-10-21T01:00:00.000Z']);
  });
});

describe('test slates', () => {
  it.each([
    ['us-thoroughbred.json', Sport.HORSE_RACING, 'US Thoroughbred'],
    ['formula-1.json', Sport.AUTO_RACING, 'Formula 1'],
    ['nascar-cup-series.json', Sport.AUTO_RACING, 'NASCAR Cup Series'],
    ['indycar.json', Sport.AUTO_RACING, 'IndyCar'],
    ['uci-worldtour.json', Sport.CYCLING, 'UCI WorldTour'],
    ['uci-womens-worldtour.json', Sport.CYCLING, "UCI Women's WorldTour"],
    ['world-marathon-majors-men.json', Sport.RUNNING, 'World Marathon Majors (men)'],
    ['world-marathon-majors-women.json', Sport.RUNNING, 'World Marathon Majors (women)'],
  ])('%s is test data for %s %s: players ranked 1 to n in order, no events, so it only fills a field already on the site', (name, sport, league) => {
    const file = readDataFile(`test-slates/${name}`);

    expect(file.testData).toBe(true);
    expect(file.scope.sport).toBe(sport);
    expect(file.scope.sportLeagues).toEqual([league]);
    expect(file.scope.contents).toEqual([SportDataContent.PLAYERS, SportDataContent.FIELDS]);
    expect(file.sportLeagues[0].events).toEqual([]);
    expect(file.sportLeagues[0].players.map((player) => player.ranking)).toEqual(file.sportLeagues[0].players.map((_, index) => index + 1));
  });
});

describe('test seed results as games are played', () => {
  const THROUGH = new Date('2026-11-20T12:00:00Z');
  const at = (roundNumber: number, matchNumber: number) => ({ roundNumber, matchNumber });
  const stored = (roundNumber: number, matchNumber: number, scheduledDate: string | null, status: 'SCHEDULED' | 'COMPLETED' | 'CANCELLED' = 'SCHEDULED') => ({ roundNumber, matchNumber, scheduledDate, status });
  const withResult = (roundNumber: number, matchNumber: number) => ({ roundNumber, matchNumber, result: {} });

  it('enters a result only for a game that kicked off by then and is still to be decided on the site, each found by its round and number, in round order', () => {
    const due = dueResultMatches(
      [withResult(2, 1), withResult(1, 1), withResult(1, 2), withResult(1, 3), withResult(1, 4), at(1, 5)],
      [
        stored(2, 1, '2026-11-20T09:00:00Z'),
        stored(1, 1, '2026-11-19T18:00:00Z'),
        stored(1, 2, '2026-11-21T18:00:00Z'),
        stored(1, 3, '2026-11-19T18:00:00Z', 'COMPLETED'),
        stored(1, 4, '2026-11-20T12:00:00Z'),
        stored(1, 5, '2026-11-19T18:00:00Z'),
      ],
      THROUGH,
      new Date('2026-11-25T00:00:00Z'),
    );

    // Round 1's game 2 is still to come, its game 3 already has its result, its game 5 carries none in the file.
    expect(due).toEqual([at(1, 1), at(1, 4), at(2, 1)]);
  });

  it('takes the event\'s start for a game with no kickoff', () => {
    expect(dueResultMatches([withResult(1, 1)], [stored(1, 1, null)], THROUGH, new Date('2026-11-19T00:00:00Z'))).toEqual([at(1, 1)]);
    expect(dueResultMatches([withResult(1, 1)], [stored(1, 1, null)], THROUGH, new Date('2026-11-21T00:00:00Z'))).toEqual([]);
  });

  it('enters a series result once its last Game has started on the site, not at Game 1, however far the site moved the event', () => {
    // The file's series ran 2025-06-05 to 2025-06-22 (Games 1 and 7, 17 days apart); the site has its Game 1 on 2026-11-10.
    const series = { ...withResult(1, 1), games: [{ scheduledAt: '2025-06-05T00:30:00Z' }, { scheduledAt: '2025-06-08T00:00:00Z' }, { scheduledAt: '2025-06-22T00:00:00Z' }] };
    const onSite = [stored(1, 1, '2026-11-10T00:30:00Z')];

    expect(dueResultMatches([series], onSite, new Date('2026-11-26T12:00:00Z'), THROUGH)).toEqual([]);
    expect(dueResultMatches([series], onSite, new Date('2026-11-27T00:00:00Z'), THROUGH)).toEqual([at(1, 1)]);
  });

  it('dates a catch-up\'s series Games by the site\'s start of the event, as the first run shifted them, not at the file\'s dates', () => {
    // The file's event starts 2025-06-04 (noon), Game 1 the next night; the site rolled it to start 2026-11-09.
    const event: SportDataEvent = {
      key: 'finals', name: 'Finals', startDate: '2025-06-04', endDate: '2025-06-22', venue: null, location: null, rounds: 1, roundsPar: null, field: [],
      matches: [{
        roundNumber: 1, matchNumber: 1, sides: [], isNeutralSite: false, advancesTo: null, scheduledAt: '2025-06-05T00:30:00Z',
        games: [{ gameNumber: 1, scheduledAt: '2025-06-05T00:30:00Z', sides: [] }, { gameNumber: 2, scheduledAt: '2025-06-22T00:00:00Z', sides: [] }],
      }],
    };
    const offsetDays = 523;

    const onSite = fileEventOnSite(event, new Date(shiftedEventDates(event, offsetDays).startDate));

    const file: SportDataFile = {
      schemaVersion: 1,
      scope: { sport: Sport.BASKETBALL, season: 2025, sportLeagues: ['NBA'], participantType: ParticipantType.TEAM, scoringFamily: ScoringFamily.HEAD_TO_HEAD, contents: [SportDataContent.SCHEDULE] },
      testData: true,
      provenance: { gatheredAt: '2026-11-10', gatheredBy: 'unit test', sources: [{ name: 'Source', url: 'https://example.com' }] },
      sportLeagues: [{ name: 'NBA', players: [], events: [event] }],
    };
    const firstRun = shiftedMatchTimes(file, offsetDays).sportLeagues[0].events[0];
    expect(onSite.matches).toEqual(firstRun.matches);
    expect(onSite.matches?.[0].games?.map((game) => game.scheduledAt)).toEqual(['2026-11-10T00:30:00.000Z', '2026-11-27T00:00:00.000Z']);
  });

  it('names the file event a stored test event came from, a numbered copy too', () => {
    expect(testSeedEventNameOf('Test- NFL Playoffs')).toBe('NFL Playoffs');
    expect(testSeedEventNameOf('Test- Super Bowl LX (2)')).toBe('Super Bowl LX');
    expect(testSeedEventNameOf('NFL Playoffs')).toBeNull();
  });

  describe('the lifecycle a run brings a released test event up to', () => {
    const event = { status: 'SCHEDULED' as const, startDate: '2026-11-15T12:00:00Z', endDate: '2026-11-30T12:00:00Z' };

    it('leaves one yet to start as it is', () => {
      expect(testEventTransitions({ ...event, startDate: '2026-11-21T12:00:00Z' }, { now: THROUGH, playsMatches: true, everyResultIn: false })).toEqual([]);
    });

    it('moves one under way to In Progress while a game is still to be decided', () => {
      expect(testEventTransitions(event, { now: THROUGH, playsMatches: true, everyResultIn: false })).toEqual(['IN_PROGRESS']);
      expect(testEventTransitions({ ...event, status: 'IN_PROGRESS' }, { now: THROUGH, playsMatches: true, everyResultIn: false })).toEqual([]);
    });

    it('completes a bracket or week once every result is in, through In Progress', () => {
      expect(testEventTransitions(event, { now: THROUGH, playsMatches: true, everyResultIn: true })).toEqual(['IN_PROGRESS', 'COMPLETED']);
      expect(testEventTransitions({ ...event, status: 'IN_PROGRESS' }, { now: THROUGH, playsMatches: true, everyResultIn: true })).toEqual(['COMPLETED']);
    });

    it('completes a tournament or race, whose results went in at load, once its end has passed', () => {
      expect(testEventTransitions(event, { now: THROUGH, playsMatches: false, everyResultIn: true })).toEqual(['IN_PROGRESS']);
      expect(testEventTransitions(event, { now: new Date('2026-12-01T00:00:00Z'), playsMatches: false, everyResultIn: true })).toEqual(['IN_PROGRESS', 'COMPLETED']);
    });
  });

  describe('the slots a run sets by hand to take a test event a step', () => {
    const slot = (id: string, status: SeasonSlotStatus) => ({ id, status, allowedStatusMoves: adminSlotStatusMoves(status, { playedByEvent: true }) });

    it('starts only the first slot of an event none of whose slots has started, and none once its results started one', () => {
      expect(testSlotsToSet([slot('r1', SeasonSlotStatus.SCHEDULED), slot('r2', SeasonSlotStatus.SCHEDULED)], 'IN_PROGRESS').map((each) => each.id)).toEqual(['r1']);
      expect(testSlotsToSet([slot('r1', SeasonSlotStatus.IN_PROGRESS), slot('r2', SeasonSlotStatus.SCHEDULED)], 'IN_PROGRESS')).toEqual([]);
    });

    it('completes every slot not yet complete or cancelled, leaving those its results finished', () => {
      expect(testSlotsToSet([slot('r1', SeasonSlotStatus.COMPLETED), slot('r2', SeasonSlotStatus.IN_PROGRESS), slot('r3', SeasonSlotStatus.SCHEDULED), slot('r4', SeasonSlotStatus.CANCELLED)], 'COMPLETED').map((each) => each.id)).toEqual(['r2', 'r3']);
    });

    it('makes a file event again only on a test slot that takes one and is not yet started, never on one an earlier event completed or cancelled, one held or one whose lock passed', () => {
      const free = (id: string, status: SeasonSlotStatus, takesTestEvent = true) => ({ id, status, takesTestEvent });
      expect(reusableTestSlot([free('done', SeasonSlotStatus.COMPLETED), free('gone', SeasonSlotStatus.CANCELLED), free('held or locked', SeasonSlotStatus.SCHEDULED, false), free('open', SeasonSlotStatus.SCHEDULED)])?.id).toBe('open');
      expect(reusableTestSlot([free('done', SeasonSlotStatus.COMPLETED)])).toBeUndefined();
    });
  });
});

describe('BALLDONTLIE feed ids in the test data files', () => {
  const synced: Array<[file: string, league: string, spotChecks: Record<string, string>]> = [
    ['american-football-2025-nfl-weeks-test.json', 'NFL', { 'nfl-new-england-patriots': '1', 'nfl-denver-broncos': '15' }],
    ['soccer-2025-premier-league-weeks-test.json', 'Premier League', { 'pl-arsenal': '2', 'pl-bournemouth': '1' }],
    ['soccer-2026-premier-league-weeks-test.json', 'Premier League', { 'pl-arsenal': '2', 'pl-bournemouth': '1' }],
    ['auto-racing-2026-test.json', 'Formula 1', { 'formula-1-max-verstappen': '21956', 'formula-1-lewis-hamilton': '21962' }],
    ['basketball-2026-ncaa-tournaments-test.json', 'NCAA Women\'s Basketball', { 'ncaaw-uconn-huskies': '91', 'ncaaw-missouri-state-lady-bears': '162' }],
    ['golf-2026.json', 'PGA TOUR', { 'pga-tour-scottie-scheffler': '185', 'pga-tour-cameron-davis': '35', 'pga-tour-nicolai-hojgaard': '84', 'pga-tour-rasmus-hojgaard': '83' }],
  ];

  it.each(synced)('%s names every %s player by a BALLDONTLIE id of its own, so the Load run binds the participants the feed syncs', (file, leagueName, spotChecks) => {
    const league = expectDefined(readDataFile(file).sportLeagues.find((each) => each.name === leagueName));
    const ids = league.players.map((player) => player.feedIds?.BALLDONTLIE);

    expect(ids.every((id) => id !== undefined && /^\d+$/.test(id))).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
    for (const [key, id] of Object.entries(spotChecks)) {
      expect([key, league.players.find((player) => player.key === key)?.feedIds]).toEqual([key, { BALLDONTLIE: id }]);
    }
  });

  it('leaves the leagues no feed serves without feed ids, so they keep matching by key or name', () => {
    const unsynced = (file: string, leagueName: string) => expectDefined(readDataFile(file).sportLeagues.find((each) => each.name === leagueName)).players;

    expect([...unsynced('auto-racing-2026-test.json', 'NASCAR Cup Series'), ...unsynced('auto-racing-2026-test.json', 'IndyCar'), ...unsynced('golf-2026.json', 'LPGA Tour')]
      .filter((player) => player.feedIds !== undefined)).toEqual([]);
  });
});
