/**
 * The shape checks of a bracket being loaded (#2161, #2184, #2241): pure rules over the matches a
 * load names and the event's rounds, field and reseeding, which `SportEventBracketService` asks
 * before it writes a load or adds rounds, and which answer every problem found.
 */
import { describeMatchPlace, HomeAway, type MatchPlace, MatchPlaceMap } from '@poolmaster/shared/domain';
import type { BracketMatchInput } from './sport-event-bracket-service';

/** The side numbers every match has. */
const SIDE_NUMBERS = [1, 2] as const;

/** A match being loaded's team on a side, or null. */
function inputSideOf(match: Pick<BracketMatchInput, 'sides'>, sideNumber: number): string | null {
  return match.sides.find((side) => side.sideNumber === sideNumber)?.sportEventParticipantId ?? null;
}

/** "round 2 match 1 side 2": a side of a match, as the problems name it. */
export function describeSide(place: MatchPlace, sideNumber: number): string {
  return `${describeMatchPlace(place)} side ${String(sideNumber)}`;
}

/** Whether a match's sides say where each plays Game 1 as its site does: both NONE at a neutral site, else one HOME and one AWAY. */
function homeAwayFitsSite(match: Pick<BracketMatchInput, 'sides' | 'isNeutralSite'>): boolean {
  const homeAways = match.sides.map((side) => side.homeAway).sort();
  return match.isNeutralSite
    ? homeAways.every((homeAway) => homeAway === HomeAway.NONE)
    : homeAways.join() === [HomeAway.AWAY, HomeAway.HOME].join();
}

/**
 * Whether the games are a set of games rather than a bracket (an NFL regular-season week, #715):
 * one round, none linking anywhere. Unlinked games over several rounds are still a (reseeded)
 * bracket. `links` says whether a game sends its winner on, for a loaded match or one being loaded.
 */
export function formsNoBracket<M extends { roundNumber: number }>(matches: readonly M[], links: (match: M) => boolean): boolean {
  return matches.every((match) => !links(match)) && new Set(matches.map((match) => match.roundNumber)).size <= 1;
}

/**
 * Everything wrong with a bracket's shape, in words an admin can act on; empty when it can be
 * loaded. A side may be empty here (its team is not known yet), but never both named and filled
 * by an earlier match's winner. A bracket that `reseeds` may leave a match before its last round
 * without a link: its winner is placed when the next round is reseeded. Games of one round none of
 * which link anywhere are a set of games rather than a bracket (a week of NFL games), and have no
 * final.
 */
export function findBracketProblems(
  matches: readonly BracketMatchInput[],
  context: {
    roundNumbers: ReadonlySet<number>;
    /**
     * The rounds played in the event's FINAL slot: the final's round. Null where the caller does
     * not know the event's slots (a test data file before it loads): the final and the unplaced
     * winners are then left to the check made when the bracket is loaded.
     */
    finalRoundNumbers: ReadonlySet<number> | null;
    fieldIds: ReadonlySet<string>;
    reseeds?: boolean;
    /**
     * The rounds of games: those played in a slot that plays no knockout round
     * (`SlotKindDefinition.playsKnockoutRounds`, #2241), a calendar week or a tournament's group matchday. Their
     * winners advance nowhere, since a team plays on after a loss, and a team may play any number
     * of their games and meet another more than once (#3265); only one team on both sides of one
     * game is refused. Empty unless given.
     */
    nonKnockoutRounds?: ReadonlySet<number>;
  },
): string[] {
  const problems: string[] = [];
  const byPlace = new MatchPlaceMap<BracketMatchInput>();
  for (const match of matches) {
    if (byPlace.has(match)) {
      problems.push(`${describeMatchPlace(match)} is used more than once`);
    }
    byPlace.set(match, match);
  }

  // A team is named once across the knockout's rounds. A round of games limits nothing about how
  // often a team plays (#3265): there a team is refused only on both sides of one game.
  const knockoutSideOwners = new Map<string, string>();
  const fedSides = new Set<string>();
  for (const match of matches) {
    if (!context.roundNumbers.has(match.roundNumber)) {
      problems.push(`${describeMatchPlace(match)} is in a round the event does not have`);
    }
    if (!homeAwayFitsSite(match)) {
      problems.push(`${describeMatchPlace(match)} ${match.isNeutralSite ? 'is at a neutral site, so neither side is home or away' : 'needs one home side and one away side'}`);
    }
    const sideOwners = context.nonKnockoutRounds?.has(match.roundNumber) === true ? new Map<string, string>() : knockoutSideOwners;
    for (const sideNumber of SIDE_NUMBERS) {
      const sportEventParticipantId = inputSideOf(match, sideNumber);
      if (sportEventParticipantId === null) continue;
      if (!context.fieldIds.has(sportEventParticipantId)) {
        problems.push(`${describeSide(match, sideNumber)} names ${sportEventParticipantId}, which is not on the event's field`);
        continue;
      }
      const owner = sideOwners.get(sportEventParticipantId);
      if (owner !== undefined) {
        problems.push(`${describeSide(match, sideNumber)} names the same field row as ${owner}`);
      } else {
        sideOwners.set(sportEventParticipantId, describeSide(match, sideNumber));
      }
    }

    for (const [link, who] of [[match.advancesTo, 'winner'], [match.loserAdvancesTo ?? null, 'loser']] as const) {
      if (link === null) continue;
      const verb = who === 'winner' ? 'advances' : 'sends its loser';
      const next = byPlace.get(link);
      if (!next) {
        problems.push(`${describeMatchPlace(match)} ${verb} to ${describeMatchPlace(link)}, which the bracket does not have`);
        continue;
      }
      // A play-in round's game may feed a side of another game of its own round (#2369: the NBA's
      // seventh-place loser plays the nine-ten winner); the cycle check below keeps that a bracket.
      if (next.roundNumber < match.roundNumber) {
        problems.push(`${describeMatchPlace(match)} ${verb} to ${describeMatchPlace(link)}, which is in an earlier round`);
      }
      const fed = describeSide(link, link.sideNumber);
      if (fedSides.has(fed)) {
        problems.push(`two matches advance to ${fed}`);
      }
      fedSides.add(fed);
      if (inputSideOf(next, link.sideNumber) !== null) {
        problems.push(`${fed} names a team, but ${describeMatchPlace(match)}'s ${who} fills it`);
      }
    }
  }

  problems.push(...sameRoundCycles(matches, byPlace));

  // A set of games has no final to find.
  const { finalRoundNumbers } = context;
  if (finalRoundNumbers === null || formsNoBracket(matches, (match) => match.advancesTo !== null)) {
    return problems;
  }
  // The final is the match of the FINAL slot's round (#2006), never the last round's. A match the
  // semifinals' losers play (#2353) sends its winner nowhere either, and is no final.
  const losersPlay = new MatchPlaceMap(matches.flatMap((match) => (match.loserAdvancesTo ? [[match.loserAdvancesTo, true] as const] : [])));
  const unlinked = matches.filter((match) => match.advancesTo === null && !losersPlay.has(match));
  const finals = unlinked.filter((match) => finalRoundNumbers.has(match.roundNumber));
  if (finals.length !== 1) {
    problems.push(`a bracket has one final, the one match of its FINAL slot's round, but this one has ${finals.length}`);
  }
  // Outside the final's round, only a reseeded bracket leaves a winner unplaced: the next round's reseed places it.
  if (context.reseeds !== true) {
    for (const match of unlinked.filter((each) => !finalRoundNumbers.has(each.roundNumber) && context.nonKnockoutRounds?.has(each.roundNumber) !== true)) {
      problems.push(`${describeMatchPlace(match)}'s winner advances nowhere, but it is not the final`);
    }
  }
  return problems;
}

/**
 * The matches a winner or loser link leads back to (#2369). Links go only to the same or a later
 * round, so a cycle stays within one round: each match whose links, followed through its own
 * round, come back to it is named once.
 */
function sameRoundCycles(matches: readonly BracketMatchInput[], byPlace: MatchPlaceMap<BracketMatchInput>): string[] {
  const sameRoundNext = (match: BracketMatchInput): BracketMatchInput[] => [match.advancesTo, match.loserAdvancesTo ?? null]
    .flatMap((link) => (link === null ? [] : [byPlace.get(link)]))
    .filter((next): next is BracketMatchInput => next !== undefined && next.roundNumber === match.roundNumber);
  return matches.flatMap((start) => {
    const seen = new MatchPlaceMap<true>();
    const queue = sameRoundNext(start);
    for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
      if (next === start) return [`${describeMatchPlace(start)} is fed, through its own round, by its own result`];
      if (seen.has(next)) continue;
      seen.set(next, true);
      queue.push(...sameRoundNext(next));
    }
    return [];
  });
}
