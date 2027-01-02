import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { SeasonSlotStatus } from '@poolmaster/contract';
import type { ConsequenceContestReachDto, SlotStatusMoveConsequenceDto } from '@/lib/api';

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

/** What each move is called: on its line, on its button, and in the question it asks. */
export const SLOT_STATUS_MOVE_WORDS: Record<MoveStatus, MoveWords> = {
  [SeasonSlotStatus.IN_PROGRESS]: {
    name: displayString('page.rootAdmin.slotStartName'),
    open: displayString('page.rootAdmin.slotStartOpen'),
    title: (slot) => displayString('page.rootAdmin.slotStartAsk', { slot }),
    confirm: displayString('page.rootAdmin.slotStartConfirm'),
    dismiss: displayString('page.shared.buttonCancel'),
  },
  [SeasonSlotStatus.COMPLETED]: {
    name: displayString('page.rootAdmin.slotCompleteName'),
    open: displayString('page.rootAdmin.slotCompleteOpen'),
    title: (slot) => displayString('page.rootAdmin.slotCompleteAsk', { slot }),
    confirm: displayString('page.rootAdmin.slotCompleteConfirm'),
    dismiss: displayString('page.shared.buttonCancel'),
  },
  [SeasonSlotStatus.CANCELLED]: {
    name: displayString('page.rootAdmin.slotCancelName'),
    open: displayString('page.rootAdmin.slotCancelOpen'),
    title: (slot) => displayString('page.rootAdmin.slotCancelAsk', { slot }),
    confirm: displayString('page.rootAdmin.slotCancelConfirm'),
    dismiss: displayString('page.rootAdmin.slotCancelDismiss'),
  },
};

/** "9 contests in 6 leagues", as the API counted them. */
function reach({ contests, leagues }: ConsequenceContestReachDto): string {
  return displayString('page.rootAdmin.slotMoveReach', {
    contests: displayString('page.rootAdmin.slotMoveContests', { count: contests }),
    leagues: displayString('page.rootAdmin.slotMoveLeagues', { count: leagues }),
  });
}

type FinishingConsequence = Extract<SlotStatusMoveConsequenceDto, { toStatus: typeof SeasonSlotStatus.COMPLETED | typeof SeasonSlotStatus.CANCELLED }>;

/** The contests a finished slot settles, and those of them that go Final with it. */
function finishSentences(words: { none: string; settles: (reached: string) => string }, { finishes, settles }: FinishingConsequence): string[] {
  if (settles.contests === 0) return [words.none];
  return [
    words.settles(reach(settles)),
    finishes.contests === 0
      ? displayString('page.rootAdmin.slotMoveNoneFinal')
      : displayString('page.rootAdmin.slotMoveFinal', { reach: reach(finishes) }),
  ];
}

function moveSentences(consequence: SlotStatusMoveConsequenceDto): string[] {
  switch (consequence.toStatus) {
    case SeasonSlotStatus.IN_PROGRESS:
      return [
        ...(consequence.startsNow ? [displayString('page.rootAdmin.slotStartNow')] : []),
        consequence.goesLive.contests === 0
          ? displayString('page.rootAdmin.slotStartLiveNone')
          : displayString('page.rootAdmin.slotStartLive', { reach: reach(consequence.goesLive) }),
      ];
    case SeasonSlotStatus.COMPLETED:
      return [
        consequence.resultsFinal
          ? displayString('page.rootAdmin.slotCompleteResultsFinal')
          : displayString('page.rootAdmin.slotCompleteResultsNotFinal', { matches: consequence.matches, open: consequence.matchesNotDecided }),
        ...finishSentences({
          none: displayString('page.rootAdmin.slotCompleteSettlesNone'),
          settles: (reached) => displayString('page.rootAdmin.slotCompleteSettles', { reach: reached }),
        }, consequence),
      ];
    case SeasonSlotStatus.CANCELLED:
      return finishSentences({
        none: displayString('page.rootAdmin.slotCancelSettlesNone'),
        settles: (reached) => displayString('page.rootAdmin.slotCancelSettles', { reach: reached }),
      }, consequence);
  }
}

/** One paragraph saying what the move will do, from the API's answer alone. */
export function slotStatusMoveText(consequence: SlotStatusMoveConsequenceDto): string {
  return [
    ...moveSentences(consequence),
    ...(consequence.eventBecomes === null ? [] : [displayString('page.rootAdmin.slotMoveEventBecomes', { status: enumLabel('SportEventStatus', consequence.eventBecomes) })]),
    displayString(consequence.undoable ? 'page.rootAdmin.slotMoveUndoable' : 'page.rootAdmin.slotMoveNotUndoable'),
  ].join(' ');
}
