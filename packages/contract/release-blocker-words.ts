import { BracketBlockerKind, ReleaseCheckKey, type Sport } from './enums';
import { assertNever } from './assert-never';
import type { BracketBlocker, ReleaseCheckFacts } from './release-check-facts';
import { displayString, enumLabel, sportWord } from './display-strings/display-strings';
import { roundSourceLabel } from './display-strings/slot-label';
import { tierLabel } from './display-strings/tier-label';

/** How many of the sport's participants, as its audience calls them ("golfers"). */
function participants(sport: Sport, count: number, locale: string | undefined): string {
  return sportWord(sport, 'participant', { count, locale });
}

function bracketBlockerWords(blocker: BracketBlocker, sport: Sport, locale: string | undefined): string {
  switch (blocker.kind) {
    case BracketBlockerKind.NOT_LOADED:
      return displayString('word.releaseBracketNotLoaded', undefined, locale);
    case BracketBlockerKind.EMPTY_PLACES:
      return displayString('word.releaseEmptyPlaces', { count: blocker.count, participant: participants(sport, 1, locale) }, locale);
    case BracketBlockerKind.RESEED_OPEN_PLACES: {
      const round = roundSourceLabel(blocker.round);
      const where = blocker.seedGroupName === null ? round : displayString('word.releaseRoundInGroup', { round, group: blocker.seedGroupName }, locale);
      return displayString('word.releaseOpenPlaces', { where, openPlaces: blocker.openPlaces, winners: blocker.winnersToCome, previousRound: roundSourceLabel(blocker.previousRound) }, locale);
    }
    case BracketBlockerKind.RESEED_UNEVEN_GROUP:
      return displayString('word.releaseUnevenGroup', { round: roundSourceLabel(blocker.round), teams: blocker.teamsToCome, group: blocker.seedGroupName ?? displayString('word.releaseUnnamedGroup', undefined, locale) }, locale);
    case BracketBlockerKind.TEAMS_NOT_PLACED:
      return displayString('word.releaseTeamsNotPlaced', { count: blocker.count, participants: participants(sport, 2, locale) }, locale);
    case BracketBlockerKind.WITHDRAWN_TEAMS_PLACED:
      return displayString('word.releaseWithdrawnPlaced', { count: blocker.count, participants: participants(sport, 2, locale) }, locale);
    default:
      return assertNever(blocker);
  }
}

/**
 * Why a release check failed, in words ("its field is not loaded"): one phrase for each thing the
 * event lacks on its account. The one wording of a failed check, read by the "event still in draft"
 * email and the root admin's event page (#4630).
 */
export function releaseBlockerWords(check: ReleaseCheckFacts, sport: Sport, locale?: string): string[] {
  switch (check.key) {
    case ReleaseCheckKey.ROUNDS_SCHEDULED:
      return [displayString('word.releaseRoundsNotScheduled', undefined, locale)];
    case ReleaseCheckKey.FIELD_LOADED:
      return [displayString('word.releaseFieldNotLoaded', undefined, locale)];
    case ReleaseCheckKey.TIERS_ASSIGNED:
      return [displayString('word.releaseUntiered', { count: check.value }, locale)];
    case ReleaseCheckKey.TIERS_FILLED:
      return check.value.map((tierNumber) => displayString('word.releaseTierEmpty', { tier: tierLabel(tierNumber), participants: participants(sport, 2, locale) }, locale));
    case ReleaseCheckKey.PRICES_ASSIGNED:
      return [check.value === null
        ? displayString('word.releaseNotPriced', undefined, locale)
        : displayString('word.releaseUnpriced', { count: check.value }, locale)];
    case ReleaseCheckKey.BRACKET_COMPLETE:
      return check.value.map((blocker) => bracketBlockerWords(blocker, sport, locale));
    case ReleaseCheckKey.SEATS_FILLED:
      return [
        ...(check.value.emptySeats > 0 ? [displayString('word.releaseSeatsEmpty', { count: check.value.emptySeats }, locale)] : []),
        ...check.value.unnamedSeedGroups.map((group) => displayString('word.releaseSeedGroupUnnamed', { group }, locale)),
      ];
    case ReleaseCheckKey.CONTEST_SETUPS_ON:
      return [displayString('word.releaseNoContestSetup', undefined, locale)];
    case ReleaseCheckKey.FORMAT_SCORED:
      return [displayString('word.releaseFormatNotScored', { format: enumLabel('CompetitionFormat', check.value, { locale }).toLowerCase() }, locale)];
    default:
      return assertNever(check);
  }
}
