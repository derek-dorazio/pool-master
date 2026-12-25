import { SportEventParticipantStatus } from '@poolmaster/contract';
import type { FieldRowStatusConsequenceDto } from '@/lib/api';
import { plural } from '@/lib/plural';

/**
 * The words for setting a field row's status by hand (#3300, rules/ux-rules.md §12 item 17): the
 * API sends each status the row may move to and what the move will do as counts
 * (`listEventParticipantAdminActions`); this file only words them. It counts nothing and adds no
 * clause the answer does not carry.
 */

type MoveStatus = FieldRowStatusConsequenceDto['toStatus'];

type MoveWords = {
  /** The button that opens the confirm. */
  open: string;
  /** The confirm's title, for a participant's name. */
  title: (participant: string) => string;
  /** What the move does to the row, the confirm's first sentence. */
  does: string;
  /** The confirm's action button. */
  confirm: string;
};

export const FIELD_ROW_STATUS_WORDS: Record<MoveStatus, MoveWords> = {
  [SportEventParticipantStatus.ACTIVE]: { open: 'Return to field…', title: (name) => `Return ${name} to the field?`, does: 'It rejoins the field.', confirm: 'Return to field' },
  [SportEventParticipantStatus.WITHDRAWN]: { open: 'Withdraw…', title: (name) => `Withdraw ${name}?`, does: 'It is marked withdrawn and leaves the field.', confirm: 'Withdraw' },
  [SportEventParticipantStatus.ELIMINATED]: { open: 'Eliminate…', title: (name) => `Eliminate ${name}?`, does: 'It is marked eliminated and leaves the field.', confirm: 'Eliminate' },
  [SportEventParticipantStatus.DISQUALIFIED]: { open: 'Disqualify…', title: (name) => `Disqualify ${name}?`, does: 'It is marked disqualified and leaves the field.', confirm: 'Disqualify' },
};

/** One paragraph saying what the move will do, from the API's answer alone. */
export function fieldRowStatusText(consequence: FieldRowStatusConsequenceDto): string {
  const boards = consequence.boardsShowingIt;
  return [
    FIELD_ROW_STATUS_WORDS[consequence.toStatus].does,
    boards.contests === 0
      ? 'No contest has a leaderboard that shows it.'
      : `The leaderboards of ${plural(boards.contests, 'contest')} in ${plural(boards.leagues, 'league')} show the new status.`,
    consequence.undoable ? 'This can be undone.' : 'This cannot be undone.',
  ].join(' ');
}
