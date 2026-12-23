import { enumLabel } from '@poolmaster/contract/display-strings';
import { ProviderSyncFindingAction } from '@poolmaster/contract';
import type { ConsequenceContestReachDto, SlotResettleConsequenceDto } from '@/lib/api';
import { plural } from '@/lib/plural';

/**
 * The words for a slot's Re-settle (#3300, rules/ux-rules.md §12 item 17): the API sends what it
 * will do as counts (`previewEventSlotResettle`) and answers the same when it is done
 * (`resettleEventSlot`); this file only words them. It counts nothing and adds no clause the answer
 * does not carry.
 */
export const SLOT_RESETTLE_WORDS = {
  /** The confirm's title. */
  title: 'Re-settle this slot?',
  /** The confirm's action button. */
  confirm: enumLabel('ProviderSyncFindingAction', ProviderSyncFindingAction.RESETTLE),
  /** The confirm's action button while the request runs. */
  pending: 'Re-settling...',
  /** Before the time the slot's waiting Re-settle is due (#3088). */
  queuedAt: 'Re-settle queued at',
  /** The finding's fact naming its slot's waiting Re-settle. */
  queuedFact: 'Re-settle',
  /** Why the confirm cannot be taken: the answer says the slot cannot be re-settled. */
  cannot: 'This slot has nothing to re-settle: it is still in play with nothing settled on it, or every contest on it is in a year its league has closed.',
} as const;

function reach(value: ConsequenceContestReachDto): string {
  return `${plural(value.contests, 'contest')} in ${plural(value.leagues, 'league')}`;
}

/** One paragraph saying what the Re-settle will do, from the API's answer alone. */
export function slotResettleText(consequence: SlotResettleConsequenceDto): string {
  return [
    consequence.resettles.contests === 0
      ? 'Re-settling settles no contest again.'
      : `Re-settling settles ${reach(consequence.resettles)} again from the results stored now: where a result changed, standings, totals and finishes are rewritten and each league's commissioners are told.`,
    ...(consequence.standsYearClosed.contests === 0 ? [] : [`${reach(consequence.standsYearClosed)} stand as they are: their leagues have closed the year.`]),
    consequence.undoable ? 'This can be undone.' : 'This cannot be undone.',
  ].join(' ');
}

/** The toast once the Re-settle is queued, from its answer alone. */
export function slotResettleQueuedText(consequence: SlotResettleConsequenceDto): string {
  return `${SLOT_RESETTLE_WORDS.confirm} queued for ${plural(consequence.resettles.contests, 'contest')}`;
}
