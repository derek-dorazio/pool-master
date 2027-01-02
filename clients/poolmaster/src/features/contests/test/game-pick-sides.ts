import type { GamePicksResponse } from '@/lib/api';

/**
 * A pick screen game's sides (#2016) in the generated contract's shape: each side by its number,
 * where it plays, its real team and the team the entry's picks put there.
 */

type Game = GamePicksResponse['games'][number];
type Side = Game['sides'][number];
type Team = NonNullable<Side['team']>;
type Holder = NonNullable<Side['pickHolder']>;

/** A team as the holder a pick of it names. */
export function teamHolder(team: Pick<Team, 'sportEventParticipantId'>): Holder {
  return { kind: 'TEAM', sportEventParticipantId: team.sportEventParticipantId };
}

/** A play-in-fed seat as the holder a pick of it names. */
export function seatHolder(seasonSeatId: string): Holder {
  return { kind: 'FED_SEAT', seasonSeatId };
}

function sameHolder(left: Holder | null, right: Holder | null): boolean {
  return left !== null && right !== null && JSON.stringify(left) === JSON.stringify(right);
}

/**
 * Fixture games with the two facts the API works out from an entry's picks, so a fixture states
 * only who is picked: each pick's `sideNumber` (the side holding what it names, where the fixture
 * gave none) and each side's `reachedByPickOutcome` (how the pick of its holder in the round
 * before stands).
 */
export function withPickFacts<G extends { roundNumber: number; sides: Array<Pick<Side, 'sideNumber' | 'pickHolder' | 'reachedByPickOutcome'>>; pick: Pick<NonNullable<Game['pick']>, 'holder' | 'sideNumber' | 'outcome'> | null }>(games: readonly G[]): G[] {
  return games.map((game) => ({
    ...game,
    sides: game.sides.map((side) => ({
      ...side,
      reachedByPickOutcome: games.find((earlier) => earlier.roundNumber === game.roundNumber - 1 && earlier.pick !== null && sameHolder(earlier.pick.holder, side.pickHolder))?.pick?.outcome ?? null,
    })),
    pick: game.pick && { ...game.pick, sideNumber: game.pick.sideNumber ?? game.sides.find((side) => sameHolder(side.pickHolder, game.pick?.holder ?? null))?.sideNumber ?? null },
  }));
}

interface SideTeams {
  /** The team the entry's own picks put on the side: the real team unless told otherwise. */
  predicted?: Team | null;
  /** The side's own spread, as the API sends each side its own. */
  spread?: number | null;
}

function side(sideNumber: 1 | 2, homeAway: Side['homeAway'], team: Team | null, { predicted = team, spread = null }: SideTeams = {}): Side {
  return { sideNumber, homeAway, team, outcome: 'PENDING', predictedTeam: predicted, predictedFedSeat: null, pickHolder: predicted && teamHolder(predicted), reachedByPickOutcome: null, spread, pollRank: null, pickRefusal: null, usedInSlot: null };
}

/**
 * A game as a synced schedule has it: the away team on side 1 and the home team on side 2.
 * `spread` is side 1's, the away team's: +3.5 has the home team favoured by 3.5.
 */
export function awayAtHomeSides(
  away: Team | null,
  home: Team | null,
  { predictedAway = away, predictedHome = home, spread = null }: { predictedAway?: Team | null; predictedHome?: Team | null; spread?: number | null } = {},
): Side[] {
  return [side(1, 'AWAY', away, { predicted: predictedAway, spread }), side(2, 'HOME', home, { predicted: predictedHome })];
}

/** A game at a neutral site, as a bracket's are: neither side home or away. */
export function neutralSides(
  sideOne: Team | null,
  sideTwo: Team | null,
  { predictedOne = sideOne, predictedTwo = sideTwo }: { predictedOne?: Team | null; predictedTwo?: Team | null } = {},
): Side[] {
  return [side(1, 'NONE', sideOne, { predicted: predictedOne }), side(2, 'NONE', sideTwo, { predicted: predictedTwo })];
}
