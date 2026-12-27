/**
 * Knockout brackets as `SportEventRoundMatch` rows, for the bracket-pool tests (#721).
 *
 * Field row ids name the team so a test reads as a bracket: `T1`..`T8` are seeds 1 to 8, and in
 * the NFL-shaped playoff `AFC-1` is the AFC's 1 seed. Match ids are `m<matchNumber>`.
 *
 * Scaffolding only: no assertions and no test-specific results here.
 */
import {
  MatchStatus,
  SlotKind,
  type SportEventRoundMatchResults,
  type SportEventRoundSlot,
} from '@poolmaster/shared/domain';
import { bracketRoundSlots, reseedingBracketRoundSlots, roundSlot, withSlotTiebreakers } from './round-slots';
import { homeAwayOf, legacyMatch, MatchSide, sideNumberOfMatchSide, withHomeAway } from './match-sides';

const T0 = new Date('2027-01-01T00:00:00.000Z');

export interface BracketMatchSpec {
  matchNumber: number;
  round: number;
  home: string | null;
  away: string | null;
  region?: string | null;
  advancesTo?: { matchNumber: number; side: MatchSide };
  /** Where the game's loser goes: a semifinal's, to a side of the third-place game. */
  loserAdvancesTo?: { matchNumber: number; side: MatchSide };
}

/**
 * The bracket's games, each round in a slot of its own (#2006): the last round in the FINAL slot,
 * the one before in the SEMIFINAL, unless `slotOf` names a round's slot.
 */
export function bracketMatches(sportEventId: string, specs: readonly BracketMatchSpec[], slotOf?: (roundNumber: number) => SportEventRoundSlot): SportEventRoundMatchResults[] {
  const rounds = Math.max(0, ...specs.map((spec) => spec.round));
  const slots = bracketRoundSlots(rounds);
  return withSlotTiebreakers(specs.map((spec) => legacyMatch({
    id: `m${spec.matchNumber}`,
    sportEventId,
    roundNumber: spec.round,
    slot: slotOf?.(spec.round) ?? slots[spec.round - 1],
    matchNumber: spec.matchNumber,
    homeSportEventParticipantId: spec.home,
    awaySportEventParticipantId: spec.away,
    advancesToMatchId: spec.advancesTo ? `m${spec.advancesTo.matchNumber}` : null,
    advancesToSide: spec.advancesTo?.side ?? null,
    loserAdvancesToMatchId: spec.loserAdvancesTo ? `m${spec.loserAdvancesTo.matchNumber}` : null,
    loserAdvancesToSideNumber: spec.loserAdvancesTo ? sideNumberOfMatchSide(spec.loserAdvancesTo.side) : null,
    seedGroupId: spec.region ?? null,
    seedGroupCode: spec.region ?? null,
    seedGroupName: spec.region ?? null,
    createdAt: T0,
    updatedAt: T0,
  })));
}

const { HOME, AWAY } = MatchSide;

/**
 * A knockout with a third-place game, as a soccer tournament plays it: quarterfinals 1 to 4,
 * semifinals 5 and 6, whose losers meet in game 7 (the third-place game) and whose winners meet in
 * the final, game 8. `quarterfinals` false leaves them out: four teams seated in the semifinals.
 */
export function thirdPlaceBracket(quarterfinals = true, sportEventId = 'event-third-place'): SportEventRoundMatchResults[] {
  const first = quarterfinals ? 1 : 0;
  const slotOf = (round: number) => roundSlot(round === first ? SlotKind.QUARTERFINAL : round === first + 1 ? SlotKind.SEMIFINAL : round === first + 2 ? SlotKind.THIRD_PLACE : SlotKind.FINAL);
  return bracketMatches(sportEventId, [
    ...(quarterfinals ? [
      { matchNumber: 1, round: 1, home: 'T1', away: 'T8', advancesTo: { matchNumber: 5, side: HOME } },
      { matchNumber: 2, round: 1, home: 'T4', away: 'T5', advancesTo: { matchNumber: 5, side: AWAY } },
      { matchNumber: 3, round: 1, home: 'T2', away: 'T7', advancesTo: { matchNumber: 6, side: HOME } },
      { matchNumber: 4, round: 1, home: 'T3', away: 'T6', advancesTo: { matchNumber: 6, side: AWAY } },
    ] : []),
    { matchNumber: 5, round: first + 1, home: quarterfinals ? null : 'T1', away: quarterfinals ? null : 'T4', advancesTo: { matchNumber: 8, side: HOME }, loserAdvancesTo: { matchNumber: 7, side: HOME } },
    { matchNumber: 6, round: first + 1, home: quarterfinals ? null : 'T2', away: quarterfinals ? null : 'T3', advancesTo: { matchNumber: 8, side: AWAY }, loserAdvancesTo: { matchNumber: 7, side: AWAY } },
    { matchNumber: 7, round: first + 2, home: null, away: null },
    { matchNumber: 8, round: first + 3, home: null, away: null },
  ], slotOf);
}

/**
 * Eight seeded teams over three rounds, every game linked to the next: 1v8 and 4v5 feed game 5,
 * 2v7 and 3v6 feed game 6, and games 5 and 6 feed the final, game 7.
 */
export function eightTeamBracket(sportEventId = 'event-bracket'): SportEventRoundMatchResults[] {
  return bracketMatches(sportEventId, [
    { matchNumber: 1, round: 1, home: 'T1', away: 'T8', advancesTo: { matchNumber: 5, side: HOME } },
    { matchNumber: 2, round: 1, home: 'T4', away: 'T5', advancesTo: { matchNumber: 5, side: AWAY } },
    { matchNumber: 3, round: 1, home: 'T2', away: 'T7', advancesTo: { matchNumber: 6, side: HOME } },
    { matchNumber: 4, round: 1, home: 'T3', away: 'T6', advancesTo: { matchNumber: 6, side: AWAY } },
    { matchNumber: 5, round: 2, home: null, away: null, advancesTo: { matchNumber: 7, side: HOME } },
    { matchNumber: 6, round: 2, home: null, away: null, advancesTo: { matchNumber: 7, side: AWAY } },
    { matchNumber: 7, round: 3, home: null, away: null },
  ]);
}

/**
 * Six teams over three rounds, the top two seeds on a bye: 4v5 and 3v6 play first, and their
 * winners visit T1 (game 3) and T2 (game 4), who are placed straight into round 2.
 */
export function sixTeamByeBracket(sportEventId = 'event-bye'): SportEventRoundMatchResults[] {
  return bracketMatches(sportEventId, [
    { matchNumber: 1, round: 1, home: 'T4', away: 'T5', advancesTo: { matchNumber: 3, side: AWAY } },
    { matchNumber: 2, round: 1, home: 'T3', away: 'T6', advancesTo: { matchNumber: 4, side: AWAY } },
    { matchNumber: 3, round: 2, home: 'T1', away: null, advancesTo: { matchNumber: 5, side: HOME } },
    { matchNumber: 4, round: 2, home: 'T2', away: null, advancesTo: { matchNumber: 5, side: AWAY } },
    { matchNumber: 5, round: 3, home: null, away: null },
  ]);
}

/** Seeds 1 to 8 for `T1`..`T8`. */
export const EIGHT_SEEDS: ReadonlyMap<string, number | null> = new Map(
  [1, 2, 3, 4, 5, 6, 7, 8].map((seed) => [`T${seed}`, seed] as const),
);

/** A field with nobody withdrawn after the draw (#704). */
export const NONE_WITHDRAWN: ReadonlySet<string> = new Set();

/** Seeds 1 to 7 in each conference, for the NFL-shaped playoff. */
export const NFL_SEEDS: ReadonlyMap<string, number | null> = new Map(
  ['AFC', 'NFC'].flatMap((conference) => [1, 2, 3, 4, 5, 6, 7].map((seed) => [`${conference}-${seed}`, seed] as const)),
);

/**
 * An NFL-shaped playoff: seven seeds in each conference, the 1 seed on a bye, Wild Card games that
 * link nowhere, and conference championships and a Super Bowl fed by links. Every slot pairs its
 * winners by reseeding, as the NFL's reference data marks them, so rounds 2 to 4 are reseeded (#1926).
 */
export function nflPlayoff(sportEventId = 'event-nfl'): SportEventRoundMatchResults[] {
  const slots = reseedingBracketRoundSlots(4, [1, 2, 3, 4]);
  return bracketMatches(sportEventId, [
    { matchNumber: 1, round: 1, home: 'AFC-2', away: 'AFC-7', region: 'AFC' },
    { matchNumber: 2, round: 1, home: 'AFC-3', away: 'AFC-6', region: 'AFC' },
    { matchNumber: 3, round: 1, home: 'AFC-4', away: 'AFC-5', region: 'AFC' },
    { matchNumber: 4, round: 1, home: 'NFC-2', away: 'NFC-7', region: 'NFC' },
    { matchNumber: 5, round: 1, home: 'NFC-3', away: 'NFC-6', region: 'NFC' },
    { matchNumber: 6, round: 1, home: 'NFC-4', away: 'NFC-5', region: 'NFC' },
    { matchNumber: 7, round: 2, home: 'AFC-1', away: null, region: 'AFC', advancesTo: { matchNumber: 11, side: HOME } },
    { matchNumber: 8, round: 2, home: null, away: null, region: 'AFC', advancesTo: { matchNumber: 11, side: AWAY } },
    { matchNumber: 9, round: 2, home: 'NFC-1', away: null, region: 'NFC', advancesTo: { matchNumber: 12, side: HOME } },
    { matchNumber: 10, round: 2, home: null, away: null, region: 'NFC', advancesTo: { matchNumber: 12, side: AWAY } },
    { matchNumber: 11, round: 3, home: null, away: null, region: 'AFC', advancesTo: { matchNumber: 13, side: HOME } },
    { matchNumber: 12, round: 3, home: null, away: null, region: 'NFC', advancesTo: { matchNumber: 13, side: AWAY } },
    { matchNumber: 13, round: 4, home: null, away: null },
  ], (roundNumber) => slots[roundNumber - 1]);
}

/** A game's result as an admin enters it. */
export interface GameResult {
  /** The sides, when the admin places them with the result (a later round's game). */
  home?: string;
  away?: string;
  winner: MatchSide;
  homeScore?: number;
  awayScore?: number;
}

/** The bracket with these games played, by match number; the others are left as they are. */
export function withResults(bracket: readonly SportEventRoundMatchResults[], results: ReadonlyMap<number, GameResult>): SportEventRoundMatchResults[] {
  return bracket.map((match) => {
    const result = results.get(match.matchNumber);
    if (result === undefined) return match;
    return withHomeAway(match, {
      homeSportEventParticipantId: result.home ?? homeAwayOf(match).homeSportEventParticipantId,
      awaySportEventParticipantId: result.away ?? homeAwayOf(match).awaySportEventParticipantId,
      status: MatchStatus.COMPLETED,
      winnerSide: result.winner,
      homeScore: result.homeScore ?? null,
      awayScore: result.awayScore ?? null,
    });
  });
}

/** One bracket pick: the team (field row id) an entry says wins game `m<matchNumber>`. */
export function bracketPick(matchNumber: number, team: string): { sportEventRoundMatchId: string; sportEventParticipantId: string; fedSeasonSeatId: null } {
  return { sportEventRoundMatchId: `m${matchNumber}`, sportEventParticipantId: team, fedSeasonSeatId: null };
}

/** A bracket pick of a play-in-fed seat (10h.2f.2): the seat, never the team that comes through it. */
export function bracketSeatPick(matchNumber: number, seasonSeatId: string): { sportEventRoundMatchId: string; sportEventParticipantId: null; fedSeasonSeatId: string } {
  return { sportEventRoundMatchId: `m${matchNumber}`, sportEventParticipantId: null, fedSeasonSeatId: seasonSeatId };
}

