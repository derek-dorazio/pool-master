import { enumLabel } from '@poolmaster/shared/display-strings';
import { SeasonSlotStatus } from '@poolmaster/shared/domain';
import type { ConsequenceContestReachDto, SlotStatusMoveConsequenceDto } from '@/lib/api';
import { plural } from '@/lib/plural';

/**
 * The words for a slot's status moves by hand (#3300, rules/ux-rules.md §12 item 17): the API
 * sends each move's code and what it will do as counts and codes (`listEventSlotStatusMoves`);
 * this file only words them. It counts nothing and adds no clause the answer does not carry.
 */

type MoveStatus = SlotStatusMoveConsequenceDto['toStatus'];

type MoveWords = {
  /** The move on the slot's line. Never a bare "Cancel", which every dialog's own dismiss button says. */
  name: string;
  /** The button that opens the confirm. */
  open: string;
  /** The confirm's title, for a slot's name. */
  title: (slotName: string) => string;
  /** The confirm's action button. */
  confirm: string;
  /** The confirm's dismiss button. */
  dismiss: string;
};

export const SLOT_STATUS_MOVE_WORDS: Record<MoveStatus, MoveWords> = {
  [SeasonSlotStatus.IN_PROGRESS]: { name: 'Start', open: 'Start…', title: (slot) => `Start ${slot}?`, confirm: 'Start', dismiss: 'Cancel' },
  [SeasonSlotStatus.COMPLETED]: { name: 'Complete', open: 'Complete…', title: (slot) => `Complete ${slot}?`, confirm: 'Complete and settle', dismiss: 'Cancel' },
  [SeasonSlotStatus.CANCELLED]: { name: 'Cancel slot', open: 'Cancel slot…', title: (slot) => `Cancel ${slot}?`, confirm: 'Cancel slot and settle', dismiss: 'Keep the slot' },
};

function reach(value: ConsequenceContestReachDto): string {
  return `${plural(value.contests, 'contest')} in ${plural(value.leagues, 'league')}`;
}

/** The contests a finished slot settles, and those of them that go Final with it. */
function finishSentences(verb: string, consequence: Extract<SlotStatusMoveConsequenceDto, { toStatus: typeof SeasonSlotStatus.COMPLETED | typeof SeasonSlotStatus.CANCELLED }>): string[] {
  if (consequence.settles.contests === 0) return [`${verb} settles no contest.`];
  return [
    `${verb} settles ${reach(consequence.settles)}.`,
    consequence.finishes.contests === 0
      ? 'None of them goes Final yet, so no results emails go out.'
      : `${reach(consequence.finishes)} go Final with it, and their leagues are emailed the results.`,
  ];
}

function moveSentences(consequence: SlotStatusMoveConsequenceDto): string[] {
  switch (consequence.toStatus) {
    case SeasonSlotStatus.IN_PROGRESS:
      return [
        ...(consequence.startsNow ? ['The test slot\'s start and locks move to now.'] : []),
        consequence.goesLive.contests === 0
          ? 'Starting takes no contest live.'
          : `Starting locks ${reach(consequence.goesLive)} and takes them live, and their leagues are emailed.`,
      ];
    case SeasonSlotStatus.COMPLETED:
      return [
        consequence.resultsFinal
          ? 'The slot\'s results are final.'
          : `The slot's results are not final: ${String(consequence.matchesNotDecided)} of ${String(consequence.matches)} not decided. Contests are scored on the results as they stand.`,
        ...finishSentences('Completing', consequence),
      ];
    case SeasonSlotStatus.CANCELLED:
      return finishSentences('Cancelling', consequence);
  }
}

/** One paragraph saying what the move will do, from the API's answer alone. */
export function slotStatusMoveText(consequence: SlotStatusMoveConsequenceDto): string {
  return [
    ...moveSentences(consequence),
    ...(consequence.eventBecomes === null ? [] : [`The event becomes ${enumLabel('SportEventStatus', consequence.eventBecomes)}.`]),
    consequence.undoable ? 'This can be undone.' : 'This cannot be undone.',
  ].join(' ');
}
