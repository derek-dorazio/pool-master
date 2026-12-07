import { MatchStatus, SportEventParticipantStatus } from '@poolmaster/shared/domain';
import { boxScoreWrites, type SiteBoxScoreGame, unpickableRosterPlayers } from '../../../packages/core-api/scripts/seed-golf/seed-golf-data';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseSportDataFile, type SportDataEvent, type SportDataRosterPlayer } from '../../../packages/core-api/scripts/seed-golf/sport-data-file';

// A test seed's box scores go in through the test box score route once each Game is decided
// (#2031). The loader checks every line against the site's Games first, so a bad line writes none.

const rosterPlayers: SportDataRosterPlayer[] = [
  { key: 'maye', name: 'Drake Maye', countryCode: 'US', team: 'patriots', feedIds: { BALLDONTLIE: '279866' } },
  { key: 'darnold', name: 'Sam Darnold', countryCode: 'US', team: 'seahawks', feedIds: { BALLDONTLIE: '70' } },
  { key: 'nix', name: 'Bo Nix', countryCode: 'US', team: 'broncos', feedIds: { BALLDONTLIE: '277730' } },
];
const ids = new Map<string, string | null>([
  ['maye', 'p-maye'], ['darnold', 'p-darnold'], ['nix', 'p-nix'],
  ['patriots', 't-patriots'], ['seahawks', 't-seahawks'], ['broncos', 't-broncos'],
]);
const superBowl: SiteBoxScoreGame = { roundNumber: 4, matchNumber: 1, gameNumber: 1, sportEventRoundMatchGameId: 'game-sb', isFinal: true, sideParticipantIds: ['t-seahawks', 't-patriots'] };
const afc: SiteBoxScoreGame = { roundNumber: 3, matchNumber: 1, gameNumber: 1, sportEventRoundMatchGameId: 'game-afc', isFinal: true, sideParticipantIds: ['t-patriots', 't-broncos'] };

const playedMatches = [
  { roundNumber: 3, matchNumber: 1, status: MatchStatus.COMPLETED },
  { roundNumber: 4, matchNumber: 1, status: MatchStatus.COMPLETED },
];

function event(boxScores: SportDataEvent['boxScores']): Pick<SportDataEvent, 'boxScores'> {
  return { boxScores };
}

describe('boxScoreWrites', () => {
  it('writes each decided Game\'s lines with the player, the team and each stat by code, the team from the roster player', () => {
    const plan = boxScoreWrites(event([
      { roundNumber: 4, matchNumber: 1, gameNumber: 1, lines: [{ player: 'maye', stats: { PASSING_YARDS: 295, PASSING_TOUCHDOWNS: 2 } }, { player: 'darnold', stats: { RUSHING_YARDS: -2 } }] },
    ]), rosterPlayers, ids, [afc, superBowl], playedMatches);

    expect(plan).toEqual({
      problems: [],
      writes: [{
        place: { roundNumber: 4, matchNumber: 1, gameNumber: 1 },
        sportEventRoundMatchGameId: 'game-sb',
        body: { lines: [
          { participantId: 'p-maye', teamId: 't-patriots', stats: [{ stat: 'PASSING_YARDS', value: 295 }, { stat: 'PASSING_TOUCHDOWNS', value: 2 }] },
          { participantId: 'p-darnold', teamId: 't-seahawks', stats: [{ stat: 'RUSHING_YARDS', value: -2 }] },
        ] },
      }],
    });
  });

  it('refuses every box score, writing none, when one line\'s team plays neither side of the site\'s Game', () => {
    const plan = boxScoreWrites(event([
      { roundNumber: 3, matchNumber: 1, gameNumber: 1, lines: [{ player: 'nix', stats: { PASSING_YARDS: 180 } }] },
      { roundNumber: 4, matchNumber: 1, gameNumber: 1, lines: [{ player: 'nix', stats: { PASSING_YARDS: 12 } }] },
    ]), rosterPlayers, ids, [afc, superBowl], playedMatches);

    expect(plan).toEqual({ writes: [], problems: ['the box score of round 4 match 1, game 1: nix\'s team broncos plays neither side of the Game'] });
  });

  it('refuses a Game the site does not have and a player with no participant on the site', () => {
    const plan = boxScoreWrites(event([
      { roundNumber: 3, matchNumber: 2, gameNumber: 1, lines: [{ player: 'darnold', stats: { PASSING_YARDS: 300 } }] },
      { roundNumber: 4, matchNumber: 1, gameNumber: 1, lines: [{ player: 'maye', stats: { PASSING_YARDS: 295 } }] },
    ]), rosterPlayers, new Map([...ids, ['maye', null]]), [afc, superBowl], playedMatches);

    expect(plan).toEqual({ writes: [], problems: [
      'the box score of round 3 match 2, game 1: the site has no such Game',
      'the box score of round 4 match 1, game 1: maye or their team has no participant on the site',
    ] });
  });

  it('leaves a Game still undecided for a later run, writing the decided ones', () => {
    const plan = boxScoreWrites(event([
      { roundNumber: 3, matchNumber: 1, gameNumber: 1, lines: [{ player: 'nix', stats: { PASSING_YARDS: 180 } }] },
      { roundNumber: 4, matchNumber: 1, gameNumber: 1, lines: [{ player: 'maye', stats: { PASSING_YARDS: 295 } }] },
    ]), rosterPlayers, ids, [afc, { ...superBowl, isFinal: false, sideParticipantIds: [null, null] }], playedMatches);

    expect(plan.problems).toEqual([]);
    expect(plan.writes.map((write) => write.sportEventRoundMatchGameId)).toEqual(['game-afc']);
  });

  it('leaves the box score of a series Game not yet played for a later run: the site makes a Game once it is played', () => {
    const plan = boxScoreWrites(event([
      { roundNumber: 3, matchNumber: 1, gameNumber: 1, lines: [{ player: 'nix', stats: { PASSING_YARDS: 180 } }] },
      { roundNumber: 3, matchNumber: 1, gameNumber: 2, lines: [{ player: 'nix', stats: { PASSING_YARDS: 210 } }] },
      { roundNumber: 4, matchNumber: 1, gameNumber: 1, lines: [{ player: 'maye', stats: { PASSING_YARDS: 295 } }] },
    ]), rosterPlayers, ids, [afc], [
      { roundNumber: 3, matchNumber: 1, status: MatchStatus.IN_PROGRESS },
      { roundNumber: 4, matchNumber: 1, status: MatchStatus.SCHEDULED },
    ]);

    expect(plan.problems).toEqual([]);
    expect(plan.writes.map((write) => write.sportEventRoundMatchGameId)).toEqual(['game-afc']);
  });

  it('refuses a Game missing from a match the site has already decided', () => {
    const plan = boxScoreWrites(event([
      { roundNumber: 3, matchNumber: 1, gameNumber: 2, lines: [{ player: 'nix', stats: { PASSING_YARDS: 210 } }] },
    ]), rosterPlayers, ids, [afc], playedMatches);

    expect(plan).toEqual({ writes: [], problems: ['the box score of round 3 match 1, game 2: the site has no such Game'] });
  });
});

describe('unpickableRosterPlayers', () => {
  const fieldRows = new Map([['t-patriots', 'row-patriots'], ['t-seahawks', 'row-seahawks'], ['t-broncos', 'row-broncos']]);
  const playerRow = (participantId: string, teamRow: string, status: SportEventParticipantStatus = SportEventParticipantStatus.ACTIVE) => ({ participantId, status, teamSportEventParticipantId: teamRow, teamName: teamRow.replace('row-', '') });

  it('names each roster player with no active row on their file team, and why: no roster row, or a roster row on another team', () => {
    const unpickable = unpickableRosterPlayers(rosterPlayers, ids, fieldRows, [
      playerRow('p-maye', 'row-patriots'),
      playerRow('p-darnold', 'row-broncos'),
      playerRow('p-nix', 'row-broncos', SportEventParticipantStatus.WITHDRAWN),
    ]);

    expect(unpickable).toEqual([
      { key: 'darnold', name: 'Sam Darnold', reason: 'the roster has them on broncos' },
      { key: 'nix', name: 'Bo Nix', reason: 'no roster row in the event\'s Season' },
    ]);
  });

  it('reports the College Football Playoff file\'s five transferred players as not pickable when the current roster has them on teams outside the field, and no one else', () => {
    const file = parseSportDataFile(JSON.parse(readFileSync(join(__dirname, '../../../packages/core-api/scripts/seed-golf/american-football-2025-cfp-test.json'), 'utf8')) as unknown);
    const roster = file.sportLeagues[0].rosterPlayers ?? [];
    const moved = new Set(['cfb-cayden-lee', 'cfb-jay-harris', 'cfb-joshisa-trader', 'cfb-roger-saleapaga-ii', 'cfb-winston-watkins-jr']);
    const participantIds = new Map<string, string | null>([
      ...roster.map((player) => [player.key, `p-${player.key}`] as const),
      ...file.sportLeagues[0].players.map((team) => [team.key, `t-${team.key}`] as const),
    ]);
    const field = new Map(file.sportLeagues[0].players.map((team) => [`t-${team.key}`, `row-${team.key}`]));
    // The roster sync puts a moved player on his new team, which is in no playoff field, so he has no row.
    const rows = roster.filter((player) => !moved.has(player.key)).map((player) => playerRow(`p-${player.key}`, `row-${player.team}`));

    expect(roster.filter((player) => moved.has(player.key))).toHaveLength(moved.size);
    expect(unpickableRosterPlayers(roster, participantIds, field, rows).map((player) => [player.key, player.reason]))
      .toEqual(roster.filter((player) => moved.has(player.key)).map((player) => [player.key, 'no roster row in the event\'s Season']));
  });
});
