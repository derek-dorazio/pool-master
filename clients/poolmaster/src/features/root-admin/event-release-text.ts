import { assertNever, releaseBlockerWords, ReleaseCheckKey, type Sport } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import type { EventReleaseConsequenceDto, ReleaseCheckDto } from '@/lib/api';

/**
 * The words for a root admin's release of a draft event (#3300, rules/ux-rules.md §12 item 17):
 * what it will do, from the API's answer alone. It counts nothing and adds no clause the answer
 * does not carry.
 */
export function eventReleaseText(consequence: EventReleaseConsequenceDto): string {
  return [
    consequence.slotsToStart === 0
      ? displayString('page.rootAdmin.eventReleaseNoSlots')
      : displayString('page.rootAdmin.eventReleaseSlots', { count: consequence.slotsToStart }),
    ...(consequence.slotsStarted === 0 ? [] : [displayString('page.rootAdmin.eventReleaseSlotsStarted', { count: consequence.slotsStarted })]),
    ...(consequence.locksTiers ? [displayString('page.rootAdmin.eventReleaseLocksTiers')] : []),
    ...(consequence.locksSeeds ? [displayString('page.rootAdmin.eventReleaseLocksSeeds')] : []),
    displayString('page.rootAdmin.eventReleaseBecomes', { status: enumLabel('SportEventStatus', consequence.eventBecomes) }),
    displayString(consequence.undoable ? 'page.rootAdmin.eventReleaseUndoable' : 'page.rootAdmin.eventReleaseFinal'),
  ].join(' ');
}

/** What a ready check says under its name: why it failed (`releaseBlockerWords`), or what it passed on. */
export function releaseCheckText(check: ReleaseCheckDto, sport: Sport): string {
  if (!check.passed) return releaseBlockerWords(check, sport).join(', ');
  switch (check.key) {
    case ReleaseCheckKey.ROUNDS_SCHEDULED:
      return displayString('page.rootAdmin.releaseCheckRounds', { count: check.value });
    case ReleaseCheckKey.FIELD_LOADED:
      return displayString('page.rootAdmin.releaseCheckField', { count: check.value });
    case ReleaseCheckKey.TIERS_ASSIGNED:
      return displayString('page.rootAdmin.releaseCheckTiered');
    case ReleaseCheckKey.TIERS_FILLED:
      return displayString('page.rootAdmin.releaseCheckTiersFilled');
    case ReleaseCheckKey.PRICES_ASSIGNED:
      return displayString('page.rootAdmin.releaseCheckPriced');
    case ReleaseCheckKey.BRACKET_COMPLETE:
      return displayString('page.rootAdmin.releaseCheckBracket');
    case ReleaseCheckKey.SEATS_FILLED:
      return displayString('page.rootAdmin.releaseCheckSeats');
    case ReleaseCheckKey.CONTEST_SETUPS_ON:
      return displayString('page.rootAdmin.releaseCheckTemplates', { count: check.value });
    case ReleaseCheckKey.FORMAT_SCORED:
      return enumLabel('CompetitionFormat', check.value);
    default:
      return assertNever(check);
  }
}
