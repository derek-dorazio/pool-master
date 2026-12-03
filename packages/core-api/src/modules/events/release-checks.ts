/**
 * The ready checks of a DRAFT event's release (#1823), judged in one place for the manual
 * "Release for contests", the automatic release job and the root admin's event read. Each check
 * says whether it passed and the value it was judged on; a check that does not apply to the
 * event (a bracket for an event not played as matches, tiers and prices for an event no tiered or
 * budget setup covers, provider links for an unsynced event) is left out rather than passed.
 */

import {
  assertNever,
  type CompetitionFormat,
  isWithinAutoReleaseWindow,
  ReleaseCheckHold,
  releaseCheckHoldOf,
  ReleaseCheckKey,
  type ReleaseCheck,
  type SportNoun,
  type WindowedReleaseCheckKey,
} from '@poolmaster/shared/domain';
import { enumLabel, tierLabel } from '@poolmaster/shared/display-strings';

/** What the checks are judged on: the event's admin counts and its release facts. */
export interface ReleaseCheckInputs {
  now: Date;
  /** When the event's next slot starts (`nextSlotToStart`), or null with none ahead. */
  nextSlotStart: Date | null;
  /** The sport league's automatic release window in days, or null with automatic release off. */
  autoReleaseDays: number | null;
  scheduledRoundCount: number;
  participantCount: number;
  untieredParticipantCount: number;
  emptyTierNumbers: readonly number[];
  isPriced: boolean;
  unpricedParticipantCount: number;
  /** What its bracket still lacks; null for an event not played as matches. */
  bracketBlockers: readonly string[] | null;
  contestSetupCount: number;
  /**
   * The active tiered and budget setups that cover one of the event's slots. Only they pick from
   * tiers or under a price cap, so with none (a bowl slate) the tier and price checks are left out.
   */
  rosterSetupCount: number;
  /** Whether one of the event's slots pairs by seed (`pairingNeedsSeeds`). */
  pairsBySeed: boolean;
  /** Active field participants with no seed; read only for an unseated event. */
  unseededParticipantCount: number;
  /** Seats of its Season's bracket that hold no team; null for an event whose slots have no seats. */
  emptySeatCount: number | null;
  /** Its seed groups that take a Season name and have none this Season (10h.2f), by the group's own name. */
  unnamedSeedGroups: readonly string[];
  /** How the feed says the event is decided (#2430), and whether its provider scores that; null when the feed names none. */
  format: { format: CompetitionFormat; scored: boolean } | null;
}

type CheckOf<K extends ReleaseCheck['key']> = Extract<ReleaseCheck, { key: K }>;

/** A check of a key whose hold is fixed: its verdict and value with that hold. */
function check<K extends Exclude<ReleaseCheck['key'], WindowedReleaseCheckKey>>(
  key: K,
  passed: boolean,
  value: CheckOf<K>['value'],
): ReleaseCheck {
  return { key, passed, value, holds: releaseCheckHoldOf(key) } as ReleaseCheck;
}

export function evaluateReleaseChecks(inputs: ReleaseCheckInputs): ReleaseCheck[] {
  const checks: ReleaseCheck[] = [
    check(ReleaseCheckKey.ROUNDS_SCHEDULED, inputs.scheduledRoundCount > 0, inputs.scheduledRoundCount),
    check(ReleaseCheckKey.FIELD_LOADED, inputs.participantCount > 0, inputs.participantCount),
  ];
  if (inputs.rosterSetupCount > 0) checks.push(
    check(ReleaseCheckKey.TIERS_ASSIGNED, inputs.untieredParticipantCount === 0, inputs.untieredParticipantCount),
    check(ReleaseCheckKey.TIERS_FILLED, inputs.emptyTierNumbers.length === 0, [...inputs.emptyTierNumbers]),
    inputs.isPriced
      ? check(ReleaseCheckKey.PRICES_ASSIGNED, inputs.unpricedParticipantCount === 0, inputs.unpricedParticipantCount)
      : check(ReleaseCheckKey.PRICES_ASSIGNED, false, null),
  );
  if (inputs.bracketBlockers !== null) {
    checks.push(check(ReleaseCheckKey.BRACKET_COMPLETE, inputs.bracketBlockers.length === 0, [...inputs.bracketBlockers]));
  }
  // Seeds are judged once the field is known; an empty field is FIELD_LOADED's to report. A seated
  // event's seeds are its seats' (#2182, 10h.2c.5), so SEATS_FILLED is its one seed check.
  if (inputs.pairsBySeed && inputs.emptySeatCount === null && inputs.participantCount > 0) {
    checks.push({
      key: ReleaseCheckKey.SEEDS_PRESENT,
      passed: inputs.unseededParticipantCount === 0,
      value: inputs.unseededParticipantCount,
      holds: windowedHold(inputs),
    });
  }
  // Seats are judged once the field is known, as seeds are, and with them the Season's names of
  // the groups that take one (10h.2f): a bracket is not ready while a region is unnamed.
  if (inputs.emptySeatCount !== null && inputs.participantCount > 0) {
    checks.push({
      key: ReleaseCheckKey.SEATS_FILLED,
      passed: inputs.emptySeatCount === 0 && inputs.unnamedSeedGroups.length === 0,
      value: { emptySeats: inputs.emptySeatCount, unnamedSeedGroups: [...inputs.unnamedSeedGroups] },
      holds: windowedHold(inputs),
    });
  }
  checks.push(check(ReleaseCheckKey.CONTEST_SETUPS_ON, inputs.contestSetupCount > 0, inputs.contestSetupCount));
  if (inputs.format !== null) checks.push(check(ReleaseCheckKey.FORMAT_SCORED, inputs.format.scored, inputs.format.format));
  return checks;
}

/**
 * What missing seeds or empty seats hold (#2049, #2182): every release once the event is inside
 * its league's automatic release window; before then only a warning. A league with automatic
 * release off has no window, so it is warned only.
 */
function windowedHold({ nextSlotStart, autoReleaseDays, now }: ReleaseCheckInputs): ReleaseCheckHold {
  return autoReleaseDays !== null && isWithinAutoReleaseWindow(nextSlotStart, autoReleaseDays, now)
    ? ReleaseCheckHold.EVERY_RELEASE
    : ReleaseCheckHold.NOTHING;
}

/** The failed checks that hold a release of either kind; a warning holds nothing and is left out. */
export function failedReleaseChecks(checks: readonly ReleaseCheck[]): ReleaseCheck[] {
  return checks.filter((each) => !each.passed && each.holds !== ReleaseCheckHold.NOTHING);
}

/** The failed checks that refuse a root admin's release: those that hold every release. */
export function manualReleaseBlockers(checks: readonly ReleaseCheck[]): ReleaseCheck[] {
  return failedReleaseChecks(checks).filter((each) => each.holds === ReleaseCheckHold.EVERY_RELEASE);
}

/**
 * A failed check in the words a release refusal and the "event still in draft" email use ("its
 * field is not loaded"); a bracket check gives one phrase per thing it lacks.
 */
export function describeFailedReleaseCheck(check: ReleaseCheck, participant: SportNoun): string[] {
  switch (check.key) {
    case ReleaseCheckKey.ROUNDS_SCHEDULED:
      return ['its rounds are not scheduled'];
    case ReleaseCheckKey.FIELD_LOADED:
      return ['its field is not loaded'];
    case ReleaseCheckKey.TIERS_ASSIGNED:
      return [`${check.value} active participant(s) have no tier`];
    case ReleaseCheckKey.TIERS_FILLED:
      return check.value.map((tierNumber) => `${tierLabel(tierNumber)} has no ${participant.many}`);
    case ReleaseCheckKey.PRICES_ASSIGNED:
      return check.value === null ? ['its prices have not been assigned'] : [`${check.value} active participant(s) have no price`];
    case ReleaseCheckKey.BRACKET_COMPLETE:
      return check.value;
    case ReleaseCheckKey.SEEDS_PRESENT:
      return [`${check.value} active participant(s) have no seed`];
    case ReleaseCheckKey.SEATS_FILLED:
      return [
        ...(check.value.emptySeats > 0 ? [`${check.value.emptySeats} bracket seat(s) have no team`] : []),
        ...check.value.unnamedSeedGroups.map((group) => `${group} has no name this season`),
      ];
    case ReleaseCheckKey.CONTEST_SETUPS_ON:
      return ['its sport league has no active contest setup'];
    case ReleaseCheckKey.FORMAT_SCORED:
      return [`its provider does not score ${enumLabel('CompetitionFormat', check.value).toLowerCase()}`];
    default:
      return assertNever(check);
  }
}
