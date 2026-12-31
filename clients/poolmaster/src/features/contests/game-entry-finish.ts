import { formText } from '@/features/shared/ui/form-text';
import type { PicksSubmitRefusal } from '@poolmaster/contract';
import { displayString } from '@poolmaster/contract/display-strings';
import type { GamePicksResponse } from '@/lib/api';
import { parseTiebreakerGuess } from './contest-tiebreaker';
import type { useGamePicks } from './use-game-picks';

/**
 * The Name and submit card's one button on a games pick screen, a bracket's or a pick'em week's
 * (#1769). Its press is one request (#4313): the submit, or on a submitted entry the save, each
 * carrying the name and the tiebreaker that changed, so all of it is saved or none is and one
 * refusal shows. A pick's own refusal shows by the games.
 */
export function gameEntryFinish({
  card,
  errorMessage,
  gamePicks: { submitRefusal, tiebreaker, tiebreakerValue: savedTiebreaker },
  name,
  refusalHint,
  submitFallback,
  submits,
  tiebreakerDraft,
  tiebreakerOpen,
}: Pick<ReturnType<typeof useGamePicks>, 'card' | 'name'> & {
  /** The page's own wording of a refusal, or null when there is none. */
  errorMessage: (error: Error | null, fallback: string) => string | null;
  /**
   * From the picks read: the server's reason the picks cannot be submitted now (null when they can),
   * the contest's tiebreaker (the range a guess takes; null when it has none) and the entry's
   * saved guess.
   */
  gamePicks: Pick<GamePicksResponse, 'submitRefusal' | 'tiebreaker' | 'tiebreakerValue'>;
  /** The page's own words for the server's reason. */
  refusalHint: (refusal: PicksSubmitRefusal) => string;
  /** The submit refusal's fallback, which names what is submitted: "this bracket", "this week". */
  submitFallback: string;
  /** The button submits; otherwise it only saves the name and tiebreaker of a submitted entry. */
  submits: boolean;
  /** The tiebreaker being typed; null until the member types, and once its field no longer shows, so a guess typed before is not sent after. */
  tiebreakerDraft: string | null;
  /** The tiebreaker's field shows; once its game has started there is none left to give it in. */
  tiebreakerOpen: boolean;
}) {
  const typedTiebreaker = tiebreakerDraft === null || tiebreaker === null ? null : parseTiebreakerGuess(tiebreakerDraft, tiebreaker);
  const tiebreakerChanged = typedTiebreaker !== null && typedTiebreaker !== savedTiebreaker;
  const changed = {
    ...(name.isChanged && { entryName: name.typed }),
    ...(tiebreakerChanged && { tiebreakerValue: typedTiebreaker }),
  };
  const tiebreakerMissing = tiebreaker !== null && (typedTiebreaker ?? savedTiebreaker) === null;
  const tiebreakerHint = tiebreakerOpen ? displayString('page.contests.finishEnterTiebreaker') : displayString('page.contests.finishSubmitClosed');
  return {
    cardError: errorMessage(card.submitError, submitFallback) ?? errorMessage(card.saveError, displayString('page.contests.rosterSaveFailed')),
    /** Why Submit is off, or null: the server's reason, else a tiebreaker neither saved nor typed, which the submit must carry. */
    hint: submitRefusal !== null ? refusalHint(submitRefusal) : tiebreakerMissing ? tiebreakerHint : null,
    isChanged: name.isChanged || tiebreakerChanged,
    press: () => void (submits ? card.submit(changed) : card.save(changed)),
    tiebreakerInvalid: tiebreakerDraft !== null && formText().parse(tiebreakerDraft) !== '' && typedTiebreaker === null,
    tiebreakerText: tiebreakerDraft ?? (savedTiebreaker === null ? '' : String(savedTiebreaker)),
  };
}
