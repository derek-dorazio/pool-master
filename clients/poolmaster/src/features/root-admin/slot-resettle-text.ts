import { displayString } from '@poolmaster/contract/display-strings';
import type { SlotResettleConsequenceDto } from '@/lib/api';

/**
 * The words for a slot's Re-settle (#3300, rules/ux-rules.md §12 item 17): the API sends what it
 * will do as counts (`previewEventSlotResettle`) and answers the same when it is done
 * (`resettleEventSlot`); this file only words them. It counts nothing and adds no clause the answer
 * does not carry.
 */
function contestsOf({ resettles }: SlotResettleConsequenceDto): string {
  return displayString('page.rootAdmin.resettleContests', { count: resettles.contests });
}

/** One paragraph saying what the Re-settle will do, from the API's answer alone. */
export function slotResettleText(consequence: SlotResettleConsequenceDto): string {
  return [
    consequence.resettles.contests === 0
      ? displayString('page.rootAdmin.resettleSettlesNone')
      : displayString('page.rootAdmin.resettleSettles', {
        contests: contestsOf(consequence),
        leagues: displayString('page.rootAdmin.resettleLeagues', { count: consequence.resettles.leagues }),
      }),
    displayString(consequence.undoable ? 'page.rootAdmin.resettleCanBeUndone' : 'page.rootAdmin.resettleCannotBeUndone'),
  ].join(' ');
}

/** The message once the Re-settle is queued, from its answer alone. */
export function slotResettleQueuedText(consequence: SlotResettleConsequenceDto): string {
  return displayString('page.rootAdmin.resettleQueued', { contests: contestsOf(consequence) });
}
