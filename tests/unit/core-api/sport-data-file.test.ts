import { SlotKind, Sport } from '@poolmaster/shared/domain';
import { formatLoadReport, LoadAction, LoadMode, LoadSubject } from '../../../packages/core-api/scripts/seed-golf/load-report';
import { isTestSlate, parseSportDataFile, roundKindProblems, SportDataFileError } from '../../../packages/core-api/scripts/seed-golf/sport-data-file';
import { expectDefined } from '../../support/expect-defined';

// A test data file carries its scope in an envelope; the loader refuses a file whose data
// strays outside it, before it reads or writes the site. Every file is test data (#1850).

function golfTestSeed() {
  return {
    schemaVersion: 1,
    scope: { sport: 'GOLF', season: 2027, sportLeagues: ['PGA TOUR'], participantType: 'INDIVIDUAL', scoringFamily: 'STROKE_PLAY', contents: ['SCHEDULE', 'PLAYERS', 'FIELDS', 'RESULTS'] },
    testData: true,
    provenance: { gatheredAt: '2026-10-13', gatheredBy: 'test data', sources: [{ name: 'PGA TOUR schedule', url: 'https://www.pgatour.com/schedule' }] },
    sportLeagues: [{
      name: 'PGA TOUR',
      players: [{ key: 'pga-a', name: 'Golfer A', countryCode: 'US', ranking: 1 }],
      events: [{
        key: 'rsm',
        name: 'The RSM Classic',
        startDate: '2027-11-18',
        endDate: '2027-11-21',
        venue: 'Sea Island',
        location: 'St. Simons Island, GA, US',
        rounds: 4,
        roundsPar: 70,
        field: [{ player: 'pga-a', ranking: 1, oddsToWin: 6.5, rounds: [71, 65, 70, 64] }],
      }],
    }],
  };
}

interface HorseRacingFile {
  testData: boolean;
  scope: { contents: string[] };
  sportLeagues: Array<{
    players: Array<{ key: string; name: string; countryCode: string; ranking: number }>;
    events: Array<{ roundsPar: number | null; startsAt?: string; field: Array<{ player: string; oddsToWin?: number; rounds?: number[]; raceResult?: Record<string, unknown> }> }>;
  }>;
}

function horseRacingFile(): HorseRacingFile {
  const file = {
    schemaVersion: 1,
    scope: { sport: 'HORSE_RACING', season: 2027, sportLeagues: ['US Thoroughbred'], participantType: 'INDIVIDUAL', scoringFamily: 'FINISH_POSITION', contents: ['SCHEDULE', 'PLAYERS', 'FIELDS', 'RESULTS'] },
    testData: true,
    provenance: { gatheredAt: '2026-10-14', gatheredBy: 'test data', sources: [{ name: 'Pegasus World Cup', url: 'https://www.pegasusworldcup.com/' }] },
    sportLeagues: [{
      name: 'US Thoroughbred',
      players: [],
      events: [{
        key: 'pegasus-world-cup',
        name: 'Pegasus World Cup',
        startDate: '2027-01-30',
        endDate: '2027-01-30',
        startsAt: '2027-01-30T17:40:00-05:00',
        venue: 'Gulfstream Park',
        location: 'Hallandale Beach, Florida',
        rounds: 1,
        roundsPar: null,
        field: [],
      }],
    }],
  };
  return file;
}

interface RaceTestSeed {
  testData: boolean;
  scope: { contents: string[] };
  sportLeagues: Array<{
    players: Array<{ key: string; name: string; countryCode: string; ranking: number }>;
    events: Array<{ field: Array<{ player: string; oddsToWin?: number; rounds?: number[]; raceResult?: Record<string, unknown> }> }>;
  }>;
}

/** A played race as a test seed: four runners, two sharing second in a dead heat, one not finishing. */
function raceTestSeed(): RaceTestSeed {
  const file: RaceTestSeed = horseRacingFile();
  const runners = ['a', 'b', 'c', 'd'];
  file.sportLeagues[0].players = runners.map((runner, index) => ({ key: `race-${runner}`, name: `Horse ${runner.toUpperCase()}`, countryCode: 'US', ranking: index + 1 }));
  const places = [2, 1, 2, null];
  file.sportLeagues[0].events[0].field = runners.map((runner, index) => ({
    player: `race-${runner}`,
    oddsToWin: index + 2,
    raceResult: {
      status: places[index] === null ? 'DID_NOT_FINISH' : 'FINISHED',
      finishPosition: places[index],
      startPosition: index + 1,
    },
  }));
  return file;
}

/**
 * The file's problems as a load meets them: the parse's first, then, for a file that parses, those
 * that hang on its rounds' slot kinds, read as `slotKindOf` gives them (none known by default).
 */
function problemsOf(json: unknown, slotKindOf: (sportLeague: string, slotKey: string) => SlotKind | undefined = () => undefined): readonly string[] {
  try {
    return roundKindProblems(parseSportDataFile(json), slotKindOf);
  } catch (error) {
    if (error instanceof SportDataFileError) return error.problems;
    throw error;
  }
}

interface EditableFile {
  scope: { sport: string; season: number; sportLeagues: string[]; contents: string[] };
  testData: boolean;
  sportLeagues: Array<{ events: Array<{ name: string; startDate: string; winner?: string; purse?: number; field: Array<Record<string, unknown>> }> }>;
}

function edited(edit: (file: EditableFile) => void): unknown {
  const file: EditableFile = golfTestSeed();
  edit(file);
  return file;
}

describe('sport data file envelope', () => {
  it('reads a golf test seed and types its sport from the registry', () => {
    const file = parseSportDataFile(golfTestSeed());

    expect(file.scope.sport).toBe(Sport.GOLF);
    expect(file.sportLeagues[0].events[0].field).toEqual([{ player: 'pga-a', ranking: 1, oddsToWin: 6.5, rounds: [71, 65, 70, 64] }]);
  });

  it('refuses a file that is not test data, since real events and fields come from the provider sync (#1850)', () => {
    expect(problemsOf(edited((file) => { file.testData = false; }))).toEqual([expect.stringMatching(/^testData: /)]);
  });

  it('reads a player\'s feed id at each provider, and refuses one feed id on two players of a league (#1850)', () => {
    const feedIds = { BALLDONTLIE: '1001' };
    const withFeedIds = golfTestSeed() as { sportLeagues: Array<{ players: Array<Record<string, unknown>> }> };
    withFeedIds.sportLeagues[0].players[0]['feedIds'] = feedIds;

    expect(parseSportDataFile(withFeedIds).sportLeagues[0].players[0].feedIds).toEqual(feedIds);

    withFeedIds.sportLeagues[0].players.push({ key: 'pga-b', name: 'Golfer B', countryCode: 'US', ranking: 2, feedIds });
    expect(problemsOf(withFeedIds)).toEqual(['PGA TOUR: feed id BALLDONTLIE 1001 is on more than one player.']);
  });

  it('refuses a feed id on an event, which a test event never carries: a real one would let the live-score poll write real results onto it (#1850)', () => {
    const problems = problemsOf(edited((file) => { Object.assign(file.sportLeagues[0].events[0], { feedIds: { BALLDONTLIE: '40' } }); }));

    expect(problems.some((problem) => problem.includes('feedIds'))).toBe(true);
  });

  it('refuses a schema version it does not know rather than misread it', () => {
    expect(problemsOf({ ...golfTestSeed(), schemaVersion: 2 })).toEqual(['schemaVersion is 2; this loader reads version 1.']);
  });

  it('refuses a sport that is not in the sport registry', () => {
    expect(problemsOf(edited((file) => { file.scope.sport = 'CURLING'; }))).toContain('scope.sport CURLING is not a sport in the sport registry.');
  });

  it('reads a horse racing test seed whose race has a post time and no par', () => {
    const file = parseSportDataFile(horseRacingFile());

    expect(file.scope.sport).toBe(Sport.HORSE_RACING);
    expect(file.sportLeagues[0].events[0]).toMatchObject({ name: 'Pegasus World Cup', startsAt: '2027-01-30T17:40:00-05:00', roundsPar: null });
  });

  it('refuses a par on a sport that is not stroke play, and a post time on another day than the start', () => {
    const file = horseRacingFile();
    const race = file.sportLeagues[0].events[0];
    race.roundsPar = 72;
    race.startsAt = '2027-01-31T17:40:00-05:00';

    expect(problemsOf(file)).toEqual([
      'US Thoroughbred, Pegasus World Cup: startsAt 2027-01-31T17:40:00-05:00 is not on its start date 2027-01-30.',
      'US Thoroughbred, Pegasus World Cup: has a par, which only a stroke-play sport has.',
    ]);
  });

  it('reads a race test seed whose runners carry the real finishing order, a dead heat sharing a place', () => {
    const file = parseSportDataFile(raceTestSeed());

    expect(file.sportLeagues[0].events[0].field.map((entry) => entry.raceResult)).toEqual([
      { status: 'FINISHED', finishPosition: 2, startPosition: 1 },
      { status: 'FINISHED', finishPosition: 1, startPosition: 2 },
      { status: 'FINISHED', finishPosition: 2, startPosition: 3 },
      { status: 'DID_NOT_FINISH', finishPosition: null, startPosition: 4 },
    ]);
  });

  it('refuses a race test seed with a runner missing its result, a place on a runner that did not finish, or places that skip', () => {
    const file = raceTestSeed();
    const [first, second, third, fourth] = file.sportLeagues[0].events[0].field;
    delete first.raceResult;
    third.raceResult = { status: 'FINISHED', finishPosition: 4 };
    fourth.raceResult = { status: 'DID_NOT_FINISH', finishPosition: 3 };
    second.rounds = [70];

    expect(problemsOf(file)).toEqual([
      'US Thoroughbred, Pegasus World Cup: race-a needs raceResult in test data.',
      'US Thoroughbred, Pegasus World Cup: race-b carries rounds, which only a golf test seed has.',
      'US Thoroughbred, Pegasus World Cup: race-d has a finishing place only if it finished, and needs one if it did.',
      'US Thoroughbred, Pegasus World Cup: the finishing places do not run 1, 2, 3 ... (a dead heat repeats a place and skips the next).',
    ]);
  });

  it('refuses a race result on a golf test seed', () => {
    const golf = edited((file) => {
      Object.assign(file.sportLeagues[0].events[0].field[0], { raceResult: { status: 'FINISHED', finishPosition: 1 } });
    });

    expect(problemsOf(golf)).toEqual(['PGA TOUR, The RSM Classic: pga-a carries raceResult, which only a race\'s test seed has.']);
  });

  it('refuses a contents value outside the closed list and a key the shape does not have', () => {
    const problems = problemsOf(edited((file) => {
      file.scope.contents = ['SCHEDULE', 'ODDS'];
      file.sportLeagues[0].events[0].purse = 9_000_000;
    }));

    expect(problems.some((problem) => problem.startsWith('scope.contents.1:'))).toBe(true);
    expect(problems.some((problem) => problem.includes('purse'))).toBe(true);
  });

  it('refuses a sport league the scope does not name, and a scope league the file has no data for', () => {
    expect(problemsOf(edited((file) => { file.scope.sportLeagues = ['LPGA Tour']; }))).toEqual([
      'Sport league PGA TOUR is not named in scope.sportLeagues.',
      'scope.sportLeagues names LPGA Tour, which the file has no data for.',
    ]);
  });

  it('refuses an event that starts outside the scope season', () => {
    expect(problemsOf(edited((file) => { file.sportLeagues[0].events[0].startDate = '2026-11-18'; }))).toEqual([
      'PGA TOUR, The RSM Classic: starts 2026-11-18, outside the 2027 season.',
    ]);
  });

  it('refuses a field entry whose player is not in its league players list', () => {
    expect(problemsOf(edited((file) => { file.sportLeagues[0].events[0].field.push({ player: 'pga-zz', oddsToWin: 9, rounds: [70, 70, 70, 70] }); }))).toEqual([
      "PGA TOUR, The RSM Classic: pga-zz is not in PGA TOUR's players.",
    ]);
  });

  it('refuses a field in a file whose contents leave out FIELDS, and FIELDS without PLAYERS', () => {
    expect(problemsOf(edited((file) => { file.scope.contents = ['SCHEDULE', 'PLAYERS', 'RESULTS']; }))).toEqual([
      'testData needs SCHEDULE, PLAYERS, FIELDS, RESULTS (a test seed), or just PLAYERS and FIELDS (a test slate); missing FIELDS.',
      'PGA TOUR, The RSM Classic: has a field, but the scope\'s contents leave out FIELDS.',
    ]);
    expect(problemsOf(edited((file) => { file.scope.contents = ['SCHEDULE', 'FIELDS', 'RESULTS']; }))).toEqual([
      'scope.contents has FIELDS without PLAYERS: a field names its players, so the file carries them.',
      'testData needs SCHEDULE, PLAYERS, FIELDS, RESULTS (a test seed), or just PLAYERS and FIELDS (a test slate); missing PLAYERS.',
    ]);
  });

  it('refuses a test seed without a test seed\'s contents', () => {
    expect(problemsOf(edited((file) => { file.scope.contents = ['SCHEDULE', 'PLAYERS', 'FIELDS']; }))).toEqual([
      'testData needs SCHEDULE, PLAYERS, FIELDS, RESULTS (a test seed), or just PLAYERS and FIELDS (a test slate); missing RESULTS.',
    ]);
  });
});

describe('sport data bracket', () => {
  // A four-team basketball bracket: two semifinals whose winners meet in the final.
  interface BracketMatch {
    sides: Array<{ sideNumber: number; player: string | null; homeAway: string }>;
    advancesTo: { roundNumber: number; matchNumber: number; sideNumber: number } | null;
    seedGroup?: string;
    result?: { winnerSideNumber: number | null; sides: Array<{ sideNumber: number; score: number | null; shootoutScore?: number }>; ending?: string };
    periodScores?: Array<{ periodNumber: number; sides: Array<{ sideNumber: number; score: number }> }>;
    scheduledAt?: string;
    games?: Array<{ gameNumber: number; scheduledAt: string; sides: Array<{ sideNumber: number; score: number; homeAway: string }> }>;
  }
  /** A neutral-site match's two sides, side 1 then side 2. */
  const neutral = (one: string | null, two: string | null) => [
    { sideNumber: 1, player: one, homeAway: 'NONE' },
    { sideNumber: 2, player: two, homeAway: 'NONE' },
  ];
  /** A result on sides: the winning side (or null) and side 1's then side 2's score. */
  const result = (winnerSideNumber: number | null, one: number | null, two: number | null, extra: { ending?: string; shootout?: [number, number] } = {}) => ({
    winnerSideNumber,
    sides: [
      { sideNumber: 1, score: one, ...(extra.shootout ? { shootoutScore: extra.shootout[0] } : {}) },
      { sideNumber: 2, score: two, ...(extra.shootout ? { shootoutScore: extra.shootout[1] } : {}) },
    ],
    ...(extra.ending ? { ending: extra.ending } : {}),
  });
  /** A period's running scores, side 1's then side 2's. */
  const period = (periodNumber: number, one: number, two: number) => ({ periodNumber, sides: [{ sideNumber: 1, score: one }, { sideNumber: 2, score: two }] });
  const player = (match: BracketMatch | undefined, sideNumber: number) => match?.sides.find((side) => side.sideNumber === sideNumber)?.player;
  interface BracketFile {
    testData: boolean;
    scope: { contents: string[] };
    sportLeagues: Array<{ events: Array<{ rounds?: number; field: Array<{ player: string; seed?: number; seedGroup?: string; playIn?: { matchNumber: number; sideNumber: number }; unseeded?: { slotKey: string; matchNumber: number; sideNumber: number }; oddsToWin?: number; rounds?: number[] }>; matches: BracketMatch[] }> }>;
  }

  function bracketFile(): BracketFile {
    const team = (key: string, name: string) => ({ key, name, countryCode: 'US', ranking: 1 });
    const file = {
      schemaVersion: 1,
      scope: { sport: 'BASKETBALL', season: 2027, sportLeagues: ['NCAA Men'], participantType: 'TEAM', scoringFamily: 'HEAD_TO_HEAD', contents: ['SCHEDULE', 'PLAYERS', 'FIELDS', 'BRACKET', 'RESULTS'] },
      testData: true,
      provenance: { gatheredAt: '2027-03-14', gatheredBy: 'test data', sources: [{ name: 'NCAA bracket', url: 'https://www.ncaa.com/brackets' }] },
      sportLeagues: [{
        name: 'NCAA Men',
        players: [team('ncaa-duke', 'Duke'), team('ncaa-vermont', 'Vermont'), team('ncaa-houston', 'Houston'), team('ncaa-texas-xavier', 'Texas / Xavier')],
        events: [{
          key: 'final-four',
          name: 'Tournament',
          startDate: '2027-03-18',
          endDate: '2027-04-05',
          venue: null,
          location: null,
          rounds: 2,
          roundsPar: null,
          field: [
            { player: 'ncaa-duke', seed: 1, oddsToWin: 3 },
            { player: 'ncaa-vermont', seed: 16, oddsToWin: 4 },
            { player: 'ncaa-houston', seed: 1, oddsToWin: 5 },
            { player: 'ncaa-texas-xavier', seed: 16, oddsToWin: 6 },
          ],
          matches: [
            { matchNumber: 1, roundNumber: 1, sides: neutral('ncaa-vermont', 'ncaa-duke'), isNeutralSite: true, scheduledAt: '2027-03-20T12:15:00-04:00', advancesTo: { roundNumber: 2, matchNumber: 1, sideNumber: 2 } },
            { matchNumber: 2, roundNumber: 1, sides: neutral('ncaa-texas-xavier', 'ncaa-houston'), isNeutralSite: true, advancesTo: { roundNumber: 2, matchNumber: 1, sideNumber: 1 } },
            { matchNumber: 1, roundNumber: 2, sides: neutral(null, null), isNeutralSite: true, advancesTo: null },
          ],
        }],
      }],
    };
    return file;
  }

  it('reads a basketball file whose events carry a bracket and region seeds', () => {
    const file = parseSportDataFile(bracketFile());
    const event = file.sportLeagues[0].events[0];

    expect(event.matches?.map((match) => [match.matchNumber, player(match, 1), player(match, 2), match.advancesTo ?? null])).toEqual([
      [1, 'ncaa-vermont', 'ncaa-duke', { roundNumber: 2, matchNumber: 1, sideNumber: 2 }],
      [2, 'ncaa-texas-xavier', 'ncaa-houston', { roundNumber: 2, matchNumber: 1, sideNumber: 1 }],
      [1, null, null, null],
    ]);
    expect(event.field.map((entry) => entry.seed)).toEqual([1, 16, 1, 16]);
  });

  it('refuses a bracket whose shape the bracket endpoint would refuse, naming each problem with the event', () => {
    const file = bracketFile();
    const event = file.sportLeagues[0].events[0];
    const { matches } = event;
    matches[1].sides[0].player = 'ncaa-duke';
    matches[2].advancesTo = { roundNumber: 1, matchNumber: 1, sideNumber: 2 };

    expect(problemsOf(file)).toEqual([
      'NCAA Men, Tournament: ncaa-texas-xavier is in the field but in no match, and the release refuses a field member left out of the games.',
    ]);
    event.field = event.field.slice(0, 3);
    expect(problemsOf(file)).toEqual([
      'NCAA Men, Tournament: bracket: round 1 match 2 side 1 names the same field row as round 1 match 1 side 2.',
      'NCAA Men, Tournament: bracket: round 2 match 1 advances to round 1 match 1, which is in an earlier round.',
      'NCAA Men, Tournament: bracket: round 1 match 1 side 2 names a team, but round 2 match 1\'s winner fills it.',
    ]);
  });

  it('refuses a side naming a team that is not in the event\'s field', () => {
    const file = bracketFile();
    const event = file.sportLeagues[0].events[0];
    event.matches[0].sides[0].player = 'ncaa-gonzaga';
    event.field = event.field.filter((_, index) => index !== 1);

    expect(problemsOf(file)).toEqual([
      'NCAA Men, Tournament: bracket: round 1 match 1 side 1 names ncaa-gonzaga, which is not on the event\'s field.',
    ]);
  });

  /** The bracket with a play-in game in front: Texas and Xavier play for the 16 seat Houston meets. */
  function playInFile(): BracketFile & { sportLeagues: Array<{ players: unknown[]; events: Array<{ playInLinks?: unknown[] }> }> } {
    const file = bracketFile() as ReturnType<typeof playInFile>;
    const team = (key: string, name: string) => ({ key, name, countryCode: 'US', ranking: 1 });
    file.sportLeagues[0].players = [team('ncaa-duke', 'Duke'), team('ncaa-vermont', 'Vermont'), team('ncaa-houston', 'Houston'), team('ncaa-texas', 'Texas'), team('ncaa-xavier', 'Xavier')];
    const [event] = file.sportLeagues[0].events;
    event.rounds = 3;
    event.field = [
      { player: 'ncaa-duke', seed: 1, seedGroup: 'REGION_1', oddsToWin: 3 },
      { player: 'ncaa-vermont', seed: 16, seedGroup: 'REGION_1', oddsToWin: 4 },
      { player: 'ncaa-houston', seed: 1, seedGroup: 'REGION_2', oddsToWin: 5 },
      { player: 'ncaa-texas', playIn: { matchNumber: 1, sideNumber: 1 }, oddsToWin: 6 },
      { player: 'ncaa-xavier', playIn: { matchNumber: 1, sideNumber: 2 }, oddsToWin: 7 },
    ];
    event.playInLinks = [{ matchNumber: 1, toSeedGroup: 'REGION_2', toSeed: 16 }];
    // The play-in game, then the two games it and the seeds feed, then the final.
    Object.assign(event, { matches: [
      { matchNumber: 1, roundNumber: 1, sides: neutral('ncaa-texas', 'ncaa-xavier'), isNeutralSite: true, advancesTo: { roundNumber: 2, matchNumber: 2, sideNumber: 1 } },
      { matchNumber: 1, roundNumber: 2, sides: neutral('ncaa-vermont', 'ncaa-duke'), isNeutralSite: true, advancesTo: { roundNumber: 3, matchNumber: 1, sideNumber: 2 } },
      { matchNumber: 2, roundNumber: 2, sides: neutral(null, 'ncaa-houston'), isNeutralSite: true, advancesTo: { roundNumber: 3, matchNumber: 1, sideNumber: 1 } },
      { matchNumber: 1, roundNumber: 3, sides: neutral(null, null), isNeutralSite: true, advancesTo: null },
    ] });
    return file;
  }

  it('reads a play-in game\'s two teams by game and side, with no seed line, and the seat its winner is linked to', () => {
    const [event] = parseSportDataFile(playInFile()).sportLeagues[0].events;

    expect(event.field.filter((entry) => entry.playIn !== undefined).map((entry) => [entry.player, entry.playIn, entry.seed])).toEqual([
      ['ncaa-texas', { matchNumber: 1, sideNumber: 1 }, undefined],
      ['ncaa-xavier', { matchNumber: 1, sideNumber: 2 }, undefined],
    ]);
    expect(event.playInLinks).toEqual([{ matchNumber: 1, toSeedGroup: 'REGION_2', toSeed: 16 }]);
  });

  it('refuses a play-in team with a seed line, a play-in game with one team or no winner link, and a winner linked to a seat a team holds or from a game no team starts in', () => {
    const file = playInFile();
    const [event] = file.sportLeagues[0].events;
    Object.assign(expectDefined(event.field[4]), { playIn: { matchNumber: 1, sideNumber: 1 }, seed: 16 });
    event.playInLinks = [{ matchNumber: 2, toSeedGroup: 'REGION_1', toSeed: 16 }];

    expect(problemsOf(file)).toEqual([
      'NCAA Men, Tournament: ncaa-xavier starts in play-in match 1, so it has no seed or seedGroup of its own.',
      'NCAA Men, Tournament: play-in match 1 seats 2 teams on sides 1, 1, not one on each of sides 1 and 2.',
      'NCAA Men, Tournament: play-in match 1 has 0 winner links, not one.',
      'NCAA Men, Tournament: a play-in link is for match 2, which no field entry starts in.',
      'NCAA Men, Tournament: play-in match 2\'s winner goes to the seat of REGION_1 16, which ncaa-vermont holds.',
    ]);
  });

  it('reads a play-in game whose event states no winner links at all, leaving them to the league\'s definition, which the loader then checks (#3695)', () => {
    const file = playInFile();
    const [event] = file.sportLeagues[0].events;
    delete event.playInLinks;

    const [read] = parseSportDataFile(file).sportLeagues[0].events;
    expect([read.playInLinks, read.field.filter((entry) => entry.playIn !== undefined).map((entry) => entry.player)]).toEqual([undefined, ['ncaa-texas', 'ncaa-xavier']]);
  });

  it('reads an unseeded place by slot, match and side with no seed line, and refuses one that also carries a seed, a seed group or a play-in game (#3695)', () => {
    const file = bracketFile();
    const [event] = file.sportLeagues[0].events;
    const unseeded = { slotKey: 'ROUND_OF_64', matchNumber: 1, sideNumber: 2 };
    Object.assign(expectDefined(event.field[1]), { seed: undefined, unseeded });
    expect(parseSportDataFile(file).sportLeagues[0].events[0].field.filter((entry) => entry.unseeded !== undefined).map((entry) => [entry.player, entry.unseeded, entry.seed])).toEqual([
      [expectDefined(event.field[1]).player, unseeded, undefined],
    ]);

    Object.assign(expectDefined(event.field[1]), { seed: 16 });
    expect(problemsOf(file)).toContain(`NCAA Men, Tournament: ${expectDefined(event.field[1]).player} holds an unseeded place, so it has no seed, seedGroup or playIn of its own.`);
  });

  it('reads a seat whose group the Season sets by slot, match and side with its seed and group, and refuses one that states no group or also starts a play-in game (#3693)', () => {
    const file = bracketFile();
    const [event] = file.sportLeagues[0].events;
    const groupSetSeat = { slotKey: 'ROUND_OF_64', matchNumber: 1, sideNumber: 2 };
    Object.assign(expectDefined(event.field[1]), { seed: 3, seedGroup: 'REGION_2', groupSetSeat });
    expect(parseSportDataFile(file).sportLeagues[0].events[0].field.filter((entry) => entry.groupSetSeat !== undefined).map((entry) => [entry.player, entry.groupSetSeat, entry.seed, entry.seedGroup])).toEqual([
      [expectDefined(event.field[1]).player, groupSetSeat, 3, 'REGION_2'],
    ]);

    const refusal = `NCAA Men, Tournament: ${expectDefined(event.field[1]).player} holds a seat whose group the Season sets, so it states its seed and seedGroup, and no playIn or unseeded place.`;
    Object.assign(expectDefined(event.field[1]), { seedGroup: undefined });
    expect(problemsOf(file)).toContain(refusal);
    Object.assign(expectDefined(event.field[1]), { seedGroup: 'REGION_2', playIn: { matchNumber: 1, sideNumber: 1 } });
    expect(problemsOf(file)).toContain(refusal);
  });

  it('refuses a bracket the scope\'s contents leave out, and BRACKET without FIELDS', () => {
    const withoutBracket = bracketFile();
    withoutBracket.scope.contents = ['SCHEDULE', 'PLAYERS', 'FIELDS', 'RESULTS'];
    expect(problemsOf(withoutBracket)).toContain('NCAA Men, Tournament: has a bracket, but the scope\'s contents leave out BRACKET.');

    const withoutField = bracketFile();
    withoutField.scope.contents = ['SCHEDULE', 'BRACKET', 'RESULTS'];
    withoutField.sportLeagues[0].events[0].field = [];
    withoutField.sportLeagues[0].events[0].matches = [];
    expect(problemsOf(withoutField)).toContain('scope.contents has BRACKET without FIELDS: a bracket names field places, so the file carries the field.');
  });

  /** The bracket test seed with a result on every match. */
  function bracketTestSeed(): BracketFile {
    const file = bracketFile();
    for (const match of file.sportLeagues[0].events[0].matches) match.result = result(2, 61, 70);
    return file;
  }

  it('reads a bracket test seed: made-up odds on the field and a result on each match', () => {
    const event = parseSportDataFile(bracketTestSeed()).sportLeagues[0].events[0];

    expect(event.field.map((entry) => entry.oddsToWin)).toEqual([3, 4, 5, 6]);
    expect(event.matches?.map((match) => match.result?.winnerSideNumber)).toEqual([2, 2, 2]);
  });

  it('reads a test seed\'s retirement and walkover with no score, and a result with no ending as played (#704)', () => {
    const file = bracketTestSeed();
    const [first, second] = file.sportLeagues[0].events[0].matches;
    first.result = result(1, 0, 1, { ending: 'RETIREMENT' });
    second.result = result(2, null, null, { ending: 'WALKOVER' });

    const matches = parseSportDataFile(file).sportLeagues[0].events[0].matches;

    expect(matches?.map((match) => match.result?.ending)).toEqual(['RETIREMENT', 'WALKOVER', undefined]);
  });

  /** The test seed's event as a week: one round of two games that link nowhere. */
  function weekTestSeed(): BracketFile {
    const file = bracketTestSeed();
    const event = file.sportLeagues[0].events[0];
    event.rounds = 1;
    event.matches = event.matches.slice(0, 2).map((match) => ({ ...match, advancesTo: null }));
    return file;
  }

  /**
   * The test seed as a tournament (#2562): a group matchday in front of the semifinals, in which
   * every team plays once and Duke and Houston draw, all four going on to the knockout as seeded.
   */
  function groupStageTestSeed(): BracketFile & { sportLeagues: Array<{ events: Array<{ roundSlotKeys?: string[] }> }> } {
    const file = bracketTestSeed() as ReturnType<typeof groupStageTestSeed>;
    const event = file.sportLeagues[0].events[0];
    event.rounds = 3;
    event.roundSlotKeys = ['GROUP_DAY', 'SEMIS', 'TITLE'];
    const knockout = (event.matches as Array<BracketMatch & { roundNumber: number }>).map((match) => ({ ...match, roundNumber: match.roundNumber + 1, advancesTo: match.advancesTo && { ...match.advancesTo, roundNumber: match.advancesTo.roundNumber + 1 } }));
    event.matches = [
      { matchNumber: 1, roundNumber: 1, sides: neutral('ncaa-duke', 'ncaa-houston'), isNeutralSite: true, advancesTo: null, result: result(null, 70, 70) },
      { matchNumber: 2, roundNumber: 1, sides: neutral('ncaa-vermont', 'ncaa-texas-xavier'), isNeutralSite: true, advancesTo: null, result: result(1, 70, 61) },
      ...knockout,
    ] as BracketMatch[];
    return file;
  }
  const groupStageKinds = (_sportLeague: string, slotKey: string) => ({ GROUP_DAY: SlotKind.WEEK, SEMIS: SlotKind.SEMIFINAL, TITLE: SlotKind.FINAL } as Partial<Record<string, SlotKind>>)[slotKey];

  it('reads a tournament whose group matchday names each team the knockout names too and ends a game level, when its slot plays no knockout round', () => {
    expect(problemsOf(groupStageTestSeed(), groupStageKinds)).toEqual([]);
  });

  it('refuses the same group matchday when its slot\'s kind is not known, as a knockout round: each team named twice and a level game', () => {
    expect(problemsOf(groupStageTestSeed())).toEqual([
      'NCAA Men, Tournament: bracket: round 2 match 1 side 1 names the same field row as round 1 match 2 side 1.',
      'NCAA Men, Tournament: bracket: round 2 match 1 side 2 names the same field row as round 1 match 1 side 1.',
      'NCAA Men, Tournament: bracket: round 2 match 2 side 1 names the same field row as round 1 match 2 side 2.',
      'NCAA Men, Tournament: bracket: round 2 match 2 side 2 names the same field row as round 1 match 1 side 2.',
      'NCAA Men, Tournament: round 1 match 1 has no winner, but a bracket match always has one.',
    ]);
  });

  it('lets a team play two games of one group matchday, a round of games, raising nothing about it (#3265)', () => {
    const file = groupStageTestSeed();
    file.sportLeagues[0].events[0].matches[1].sides[0].player = 'ncaa-duke';

    expect(problemsOf(file, groupStageKinds).filter((problem) => problem.includes('same field row'))).toEqual([]);
  });

  it('refuses a team on both sides of one game of a group matchday (#3265)', () => {
    const file = groupStageTestSeed();
    const [game] = file.sportLeagues[0].events[0].matches;
    game.sides[1].player = game.sides[0].player;

    expect(problemsOf(file, groupStageKinds)).toContain('NCAA Men, Tournament: bracket: round 1 match 1 side 2 names the same field row as round 1 match 1 side 1.');
  });

  it('reads a week\'s game left level with no winner (#787)', () => {
    const file = weekTestSeed();
    file.sportLeagues[0].events[0].matches[0].result = result(null, 1, 1);

    const matches = parseSportDataFile(file).sportLeagues[0].events[0].matches;

    expect(matches?.map((match) => match.result?.winnerSideNumber)).toEqual([null, 2]);
  });

  it('refuses no winner on a bracket match, on unequal scores, with a shoot-out or with an ending', () => {
    const bracket = bracketTestSeed();
    bracket.sportLeagues[0].events[0].matches[0].result = result(null, 1, 1);
    expect(problemsOf(bracket)).toContain('NCAA Men, Tournament: round 1 match 1 has no winner, but a bracket match always has one.');

    const week = weekTestSeed();
    const [first, second] = week.sportLeagues[0].events[0].matches;
    first.result = result(null, 1, 2);
    second.result = result(null, 1, 1, { shootout: [3, 4] });
    expect(problemsOf(week)).toEqual([
      'NCAA Men, Tournament: round 1 match 1 has no winner, so it needs level scores, played to its end with no shoot-out.',
      'NCAA Men, Tournament: round 1 match 2 has no winner, so it needs level scores, played to its end with no shoot-out.',
    ]);
  });

  it('refuses a week whose field has a team in none of its games, which the release would refuse', () => {
    const week = weekTestSeed();
    week.sportLeagues[0].events[0].matches = week.sportLeagues[0].events[0].matches.slice(0, 1);

    expect(problemsOf(week)).toEqual([
      'NCAA Men, Tournament: ncaa-houston is in the field but in no match, and the release refuses a field member left out of the games.',
      'NCAA Men, Tournament: ncaa-texas-xavier is in the field but in no match, and the release refuses a field member left out of the games.',
    ]);
  });

  it('reads a week\'s postponed game as cancelled, with no result, so every team of the week stays in a game', () => {
    const week = weekTestSeed();
    const second = week.sportLeagues[0].events[0].matches[1] as BracketMatch & { cancelled?: boolean };
    delete second.result;
    second.cancelled = true;

    const matches = parseSportDataFile(week).sportLeagues[0].events[0].matches;

    expect(matches?.map((match) => [match.matchNumber, match.cancelled, match.result?.winnerSideNumber])).toEqual([[1, undefined, 2], [2, true, undefined]]);
  });

  it('refuses a cancelled game with a result or period scores, and in a bracket, which cannot lose a game', () => {
    const played = weekTestSeed();
    Object.assign(played.sportLeagues[0].events[0].matches[1], { cancelled: true });
    expect(problemsOf(played)).toEqual(['NCAA Men, Tournament: round 1 match 2 is cancelled, so it has no result and no period scores.']);

    const scored = weekTestSeed();
    const scoredGame = scored.sportLeagues[0].events[0].matches[1];
    delete scoredGame.result;
    Object.assign(scoredGame, { cancelled: true, periodScores: [period(1, 0, 0)] });
    expect(problemsOf(scored)).toContain('NCAA Men, Tournament: round 1 match 2 is cancelled, so it has no result and no period scores.');

    const bracket = bracketTestSeed();
    delete bracket.sportLeagues[0].events[0].matches[1].result;
    Object.assign(bracket.sportLeagues[0].events[0].matches[1], { cancelled: true });
    expect(problemsOf(bracket)).toEqual(['NCAA Men, Tournament: round 1 match 2 is cancelled, but only a week\'s game can be: a bracket cannot lose a game.']);
  });

  it('refuses a result with an ending that is not one', () => {
    const file = bracketTestSeed();
    file.sportLeagues[0].events[0].matches[0].result = result(2, 0, 1, { ending: 'ABANDONED' });

    expect(problemsOf(file).join(' ')).toMatch(/ending/);
  });

  it('refuses a bracket test seed with odds on only part of its field, with golf\'s stroke rounds, or without its bracket', () => {
    const file = bracketTestSeed();
    const field = file.sportLeagues[0].events[0].field;
    delete field[0].oddsToWin;
    field[1].rounds = [70];
    file.scope.contents = ['SCHEDULE', 'PLAYERS', 'FIELDS', 'RESULTS'];

    expect(problemsOf(file)).toEqual([
      'A bracket sport\'s test seed needs BRACKET: its results are the bracket\'s match results.',
      'NCAA Men, Tournament: has a bracket, but the scope\'s contents leave out BRACKET.',
      'NCAA Men, Tournament: ncaa-duke needs oddsToWin in test data, as the rest of its field has them.',
      'NCAA Men, Tournament: ncaa-vermont carries rounds, which only a golf test seed has.',
    ]);
  });

  it('takes a bracket test seed whose field states no odds at all, as a set gathered from a feed that sends none', () => {
    const file = bracketTestSeed();
    for (const entry of file.sportLeagues[0].events[0].field) delete entry.oddsToWin;

    expect(problemsOf(file)).toEqual([]);
  });

  it('refuses a test seed\'s period scores out of order or on a match with no result, leaving the period count to the game\'s slot on the server', () => {
    const file = bracketTestSeed();
    (file.scope as { sport?: string }).sport = 'FOOTBALL';
    const matches = file.sportLeagues[0].events[0].matches;
    matches[0].periodScores = [period(1, 0, 7), period(3, 7, 14)];
    expect(problemsOf(file)).toEqual([]);

    matches[0].periodScores = [period(4, 7, 21)];
    matches[1].periodScores = [period(2, 0, 7), period(1, 0, 0)];
    delete matches[2].result;
    matches[2].periodScores = [period(1, 0, 0)];
    expect(problemsOf(file)).toEqual([
      'NCAA Men, Tournament: round 1 match 2\'s period scores are not in period order, once each.',
      'NCAA Men, Tournament: round 2 match 1 carries period scores but no result, and they are entered with its result.',
    ]);
  });

  it('reads a test seed\'s series Games, and refuses them out of order, apart from the match\'s start, one after another out of time, or with no result to go in with', () => {
    const file = bracketTestSeed();
    const matches = file.sportLeagues[0].events[0].matches;
    const game = (gameNumber: number, scheduledAt: string, one: number, two: number) => ({
      gameNumber, scheduledAt, sides: [{ sideNumber: 1, score: one, homeAway: 'HOME' }, { sideNumber: 2, score: two, homeAway: 'AWAY' }],
    });
    const start = expectDefined(matches[0].scheduledAt);
    matches[0].games = [game(1, start, 61, 70), game(2, '2027-03-22T19:00:00-04:00', 55, 64)];
    expect(problemsOf(file)).toEqual([]);
    expect(parseSportDataFile(file).sportLeagues[0].events[0].matches?.[0].games?.map((each) => each.gameNumber)).toEqual([1, 2]);

    matches[0].games = [game(1, '2027-03-19T19:00:00-04:00', 61, 70), game(3, '2027-03-18T19:00:00-04:00', 55, 64)];
    delete matches[1].result;
    matches[1].scheduledAt = '2027-03-20T15:00:00-04:00';
    matches[1].games = [game(1, matches[1].scheduledAt, 1, 0)];
    expect(problemsOf(file)).toEqual([
      'NCAA Men, Tournament: round 1 match 1\'s Games are not numbered 1, 2, 3 in order.',
      'NCAA Men, Tournament: round 1 match 1\'s Game 1 does not start at the match\'s scheduledAt.',
      'NCAA Men, Tournament: round 1 match 1\'s Games do not start one after another.',
      'NCAA Men, Tournament: round 1 match 2 carries its Games but no result, and they are entered with its result.',
    ]);
  });

  it('reads first-round games that link nowhere, each match in its seed group by code, leaving where the final is to the bracket\'s load (#2006)', () => {
    const file = bracketFile();
    for (const match of file.sportLeagues[0].events[0].matches) match.seedGroup = 'REGION_2';
    file.sportLeagues[0].events[0].matches[0].advancesTo = null;
    file.sportLeagues[0].events[0].matches[1].advancesTo = null;

    const league = parseSportDataFile(file).sportLeagues[0];

    expect(league.events[0].matches?.map((match) => [match.matchNumber, match.seedGroup, match.advancesTo])).toEqual([[1, 'REGION_2', null], [2, 'REGION_2', null], [1, 'REGION_2', null]]);
  });

  it('refuses a bracket or a seed for a sport not played as a bracket', () => {
    const golf = edited((file) => {
      file.scope.contents.push('BRACKET');
      file.sportLeagues[0].events[0].field[0] = { player: 'pga-a', seed: 1, oddsToWin: 6.5, rounds: [71, 65, 70, 64] };
      (file.sportLeagues[0].events[0] as { matches?: unknown[] }).matches = [
        { matchNumber: 1, roundNumber: 1, sides: [{ sideNumber: 1, player: null, homeAway: 'NONE' }, { sideNumber: 2, player: 'pga-a', homeAway: 'NONE' }], isNeutralSite: true, advancesTo: null },
      ];
    });

    expect(problemsOf(golf)).toEqual([
      'scope.contents has BRACKET, but a golf event is not played as a bracket.',
      'PGA TOUR, The RSM Classic: has a bracket, which only a sport played as a bracket has.',
      'PGA TOUR, The RSM Classic: marks a seed, which only a sport played as a bracket has.',
    ]);
  });

  /** The bracket test seed with box scores: two players of each first-round match, one on each side. */
  function boxScoreTestSeed(): BracketFile & { sportLeagues: Array<{ players?: Array<Record<string, unknown>>; rosterPlayers?: unknown[]; testDataRoster?: unknown; events: Array<{ boxScores?: Array<{ roundNumber: number; matchNumber: number; gameNumber: number; lines: Array<{ player: string; stats: Record<string, number> }> }> }> }> } {
    const file = bracketTestSeed() as ReturnType<typeof boxScoreTestSeed>;
    file.scope.contents = [...file.scope.contents, 'BOX_SCORES'];
    const rosterPlayer = (key: string, team: string) => ({ key, feedIds: { BALLDONTLIE: key.length.toString() + key.charCodeAt(5).toString() }, name: key, countryCode: 'US', team });
    file.sportLeagues[0].rosterPlayers = [
      rosterPlayer('p-duke-1', 'ncaa-duke'), rosterPlayer('p-vermont-1', 'ncaa-vermont'), rosterPlayer('p-houston-1', 'ncaa-houston'),
    ];
    file.sportLeagues[0].events[0].boxScores = [
      { roundNumber: 1, matchNumber: 1, gameNumber: 1, lines: [{ player: 'p-duke-1', stats: { POINTS: 21, REBOUNDS: 7 } }, { player: 'p-vermont-1', stats: { POINTS: 9 } }] },
    ];
    return file;
  }

  it('reads a test seed\'s box scores: each Game\'s lines by roster player, with stats by SportStat code', () => {
    const file = boxScoreTestSeed();
    const league = parseSportDataFile(file).sportLeagues[0];

    expect(league.rosterPlayers?.map((player) => [player.key, player.team])).toEqual([['p-duke-1', 'ncaa-duke'], ['p-vermont-1', 'ncaa-vermont'], ['p-houston-1', 'ncaa-houston']]);
    expect(league.events[0].boxScores?.[0].lines).toEqual([{ player: 'p-duke-1', stats: { POINTS: 21, REBOUNDS: 7 } }, { player: 'p-vermont-1', stats: { POINTS: 9 } }]);
  });

  it('reads a team and a roster player carrying the same feed id, since the provider numbers teams and players apart, and refuses it on two roster players', () => {
    const shared = boxScoreTestSeed();
    const [duke, vermont] = shared.sportLeagues[0].rosterPlayers as Array<{ feedIds: Record<string, string> }>;
    Object.assign(expectDefined(shared.sportLeagues[0].players?.[0]), { feedIds: duke.feedIds });
    expect(problemsOf(shared)).toEqual([]);

    vermont.feedIds = duke.feedIds;
    expect(problemsOf(shared)).toEqual([`NCAA Men: feed id BALLDONTLIE ${expectDefined(duke.feedIds['BALLDONTLIE'])} is on more than one player.`]);
  });

  it('refuses a box score line naming an unknown player key or an unknown stat code, before the site is read', () => {
    const file = boxScoreTestSeed();
    const [box] = file.sportLeagues[0].events[0].boxScores ?? [];
    box.lines.push({ player: 'p-nobody', stats: { POINTS: 2 } });
    expect(problemsOf(file)).toEqual(['NCAA Men, Tournament: the box score of round 1 match 1, game 1 names p-nobody, who is not one of the league\'s roster players.']);

    const unknownStat = boxScoreTestSeed();
    (unknownStat.sportLeagues[0].events[0].boxScores ?? [])[0].lines[0].stats = { DUNKS: 3 };
    expect(problemsOf(unknownStat).join(' ')).toContain('sportLeagues.0.events.0.boxScores.0.lines.0.stats');
  });

  it('refuses a box score line whose player\'s team plays neither side of a match whose sides the file names', () => {
    const file = boxScoreTestSeed();
    (file.sportLeagues[0].events[0].boxScores ?? [])[0].lines.push({ player: 'p-houston-1', stats: { POINTS: 4 } });

    expect(problemsOf(file)).toEqual(['NCAA Men, Tournament: the box score of round 1 match 1, game 1 names p-houston-1, whose team ncaa-houston plays neither side of the match.']);
  });

  it('reads a test data roster, the provider league a site with no roster sync takes the roster players through, once every roster player has a position', () => {
    const file = boxScoreTestSeed();
    for (const player of file.sportLeagues[0].rosterPlayers as Array<Record<string, unknown>>) player['position'] = 'G';
    file.sportLeagues[0].testDataRoster = { providerLeagueCode: 'ncaab', quietAfterMinutes: 90, typicalGameMinutes: 150, statCorrectionHours: 48 };

    const league = parseSportDataFile(file).sportLeagues[0];

    expect(league.testDataRoster).toEqual({ providerLeagueCode: 'ncaab', quietAfterMinutes: 90, typicalGameMinutes: 150, statCorrectionHours: 48 });
    expect(league.rosterPlayers?.map((player) => player.position)).toEqual(['G', 'G', 'G']);
  });

  it('refuses a test data roster with a roster player of no position, whom the roster would leave off, or with no roster players at all', () => {
    const unplaced = boxScoreTestSeed();
    unplaced.sportLeagues[0].testDataRoster = { providerLeagueCode: 'ncaab', quietAfterMinutes: 90, typicalGameMinutes: 150, statCorrectionHours: 48 };
    (unplaced.sportLeagues[0].rosterPlayers as Array<Record<string, unknown>>)[0]['position'] = 'G';
    expect(problemsOf(unplaced)).toEqual(['NCAA Men: has a test data roster, but roster players p-vermont-1, p-houston-1 have no position.']);

    unplaced.sportLeagues[0].rosterPlayers = [];
    unplaced.sportLeagues[0].events[0].boxScores = [];
    expect(problemsOf(unplaced)).toEqual(['NCAA Men: has a test data roster, but no roster players.']);
  });

  it('refuses box scores the scope leaves out, BOX_SCORES without RESULTS, a match the event lacks, and one with no result', () => {
    const leftOut = boxScoreTestSeed();
    leftOut.scope.contents = leftOut.scope.contents.filter((content) => content !== 'BOX_SCORES');
    expect(problemsOf(leftOut)).toEqual([
      'NCAA Men: has roster players, but the scope\'s contents leave out BOX_SCORES.',
      'NCAA Men, Tournament: has box scores, but the scope\'s contents leave out BOX_SCORES.',
    ]);

    const noResults = boxScoreTestSeed();
    noResults.scope.contents = noResults.scope.contents.filter((content) => content !== 'RESULTS');
    expect(problemsOf(noResults)).toContain('scope.contents has BOX_SCORES without RESULTS: box scores are test data, and a Game takes its box score after its result.');

    const elsewhere = boxScoreTestSeed();
    const event = elsewhere.sportLeagues[0].events[0];
    (event.boxScores ?? [])[0].matchNumber = 7;
    delete event.matches[2].result;
    event.boxScores?.push({ roundNumber: 2, matchNumber: 1, gameNumber: 1, lines: [{ player: 'p-duke-1', stats: { POINTS: 2 } }] });
    expect(problemsOf(elsewhere)).toEqual([
      'NCAA Men, Tournament: the box score of round 1 match 7, game 1 is for a match the event does not have.',
      'NCAA Men, Tournament: the box score of round 2 match 1, game 1 is for a match with no result, and a Game takes its box score after its result.',
    ]);
  });
});

describe('sport data test slate', () => {
  function slate(): Record<string, unknown> {
    return {
      schemaVersion: 1,
      scope: { sport: 'AUTO_RACING', season: 2025, sportLeagues: ['Formula 1'], participantType: 'INDIVIDUAL', scoringFamily: 'FINISH_POSITION', contents: ['PLAYERS', 'FIELDS'] },
      testData: true,
      provenance: { gatheredAt: '2026-10-14', gatheredBy: 'test', sources: [{ name: 'F1 2025', url: 'https://example.com/f1' }] },
      sportLeagues: [{ name: 'Formula 1', players: [{ key: 'f1-a', name: 'Driver A', countryCode: 'GB', ranking: 1 }], events: [] }],
    };
  }

  it('reads a test slate of any registry sport, with players and no events, as a slate', () => {
    const file = parseSportDataFile(slate());

    expect(file.scope.sport).toBe(Sport.AUTO_RACING);
    expect(isTestSlate(file)).toBe(true);
  });

  it('does not treat a test seed, which carries a schedule, as a slate', () => {
    expect(isTestSlate({ scope: { contents: ['SCHEDULE', 'PLAYERS', 'FIELDS', 'RESULTS'] } })).toBe(false);
  });

  it('refuses a slate with events, with no players, or or with more than one sport league', () => {
    const withEvents = slate() as { sportLeagues: Array<{ name: string; players: unknown[]; events: unknown[] }>; scope: { season: number; sportLeagues: string[] } };
    withEvents.sportLeagues[0].events.push({
      key: 'bahrain', name: 'Bahrain Grand Prix', startDate: '2025-04-11', endDate: '2025-04-13', venue: null, location: null, rounds: 1, roundsPar: null, field: [],
    });
    expect(problemsOf(withEvents)).toContain('Formula 1: a test slate has no events; the run names the event it fills.');

    const empty = slate() as { sportLeagues: Array<{ players: unknown[] }> };
    empty.sportLeagues[0].players = [];
    expect(problemsOf(empty)).toEqual(['Formula 1: a test slate needs players.']);

    const two = slate() as { scope: { sportLeagues: string[] }; sportLeagues: Array<Record<string, unknown>> };
    two.scope.sportLeagues.push('IndyCar');
    two.sportLeagues.push({ name: 'IndyCar', players: [{ key: 'indy-a', name: 'Driver B', countryCode: 'US', ranking: 1 }], events: [] });
    expect(problemsOf(two)).toEqual(['A test slate holds one sport league; this one has 2.']);
  });
});

describe('sport data load report', () => {
  it('counts every row and lists only the changes, with the file scope and where the data came from', () => {
    const file = parseSportDataFile(golfTestSeed());
    const report = formatLoadReport(file, LoadMode.DRY_RUN, [
      { sportLeague: 'PGA TOUR', subject: LoadSubject.PLAYER, action: LoadAction.SKIP, name: 'Golfer A', detail: null },
      { sportLeague: 'PGA TOUR', subject: LoadSubject.EVENT, action: LoadAction.UPDATE, name: 'The RSM Classic', detail: 'venue A → B' },
    ]);

    expect(report).toContain('dry run, nothing written');
    expect(report).toContain('GOLF 2027: PGA TOUR. Contents: SCHEDULE, PLAYERS, FIELDS, RESULTS.');
    expect(report).toContain('[PGA TOUR schedule](https://www.pgatour.com/schedule)');
    expect(report).toContain('| Player | 0 | 0 | 1 | 0 |');
    expect(report).toContain('| PGA TOUR | Event | UPDATE | The RSM Classic | venue A → B |');
    expect(report).not.toContain('| Player | SKIP |');
  });

  it('says the site already matches when a run has nothing but skips', () => {
    const file = parseSportDataFile(golfTestSeed());

    expect(formatLoadReport(file, LoadMode.APPLY, [])).toContain('Nothing to change: the site already matches the file.');
  });
});
