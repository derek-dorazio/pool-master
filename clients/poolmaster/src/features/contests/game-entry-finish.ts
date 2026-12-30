import { formText } from '@/features/shared/ui/form-text';
import { displayString } from '@poolmaster/contract/display-strings';
import { extractErrorMessage } from '@/lib/errors';
import type { GamePicksResponse } from '@/lib/api';
import { parseTiebreakerGuess } from './contest-tiebreaker';
import type { useGamePicks } from './use-game-picks';

/** The card's hint when the server refuses a submit for a reason the page doesn't name, such as its first game having started. */
export function submitClosed(): string {
  return displayString('page.contests.finishSubmitClosed');
}

type FinishSteps = ReturnType<typeof useGamePicks>['finishSteps'];

/**
 * The Name and submit card's one button on a games pick screen, a bracket's or a pick'em week's
 * (#1769): a tiebreaker typed but not yet saved, a changed name, then the submit, in that order.
 * Each step's error shows on the card, so a refusal stops the run without a second message. A
 * pick's own save is not one of the steps: its refusal shows by the games.
 */
export function gameEntryFinish({
  errorMessage,
  gamePicks: { canSubmit, tiebreaker, tiebreakerValue: savedTiebreaker },
  steps: { isPickSaving, name, onSubmitted, submit, tiebreaker: tiebreakerWrite },
  submitFallback,
  submits,
}: {
  /** The page's own wording of a refusal, or null when there is none. */
  errorMessage: (error: Error | null, fallback: string) => string | null;
  /**
   * From the picks read: the server's word that the entry can be submitted now, the contest's
   * tiebreaker (the range a guess takes; null when it has none) and the entry's saved guess.
   */
  gamePicks: Pick<GamePicksResponse, 'canSubmit' | 'tiebreaker' | 'tiebreakerValue'>;
  /** The submit refusal's fallback, which names what is submitted: "this bracket", "this week". */
  submitFallback: string;
  /** The button submits; otherwise it only saves the name and tiebreaker of a submitted entry. */
  submits: boolean;
  /** The name, the tiebreaker's save, the submit and what follows it, from `useGamePicks`. */
  steps: FinishSteps;
}) {
  const tiebreakerDraft = tiebreakerWrite.draft;
  const typedTiebreaker = tiebreakerDraft === null || tiebreaker === null ? null : parseTiebreakerGuess(tiebreakerDraft, tiebreaker);
  const tiebreakerChanged = typedTiebreaker !== null && typedTiebreaker !== savedTiebreaker;
  const finish = async () => {
    tiebreakerWrite.reset();
    submit.reset();
    name.reset();
    // Each step's own error shows on the card, and a refused step ends the run.
    if (tiebreakerChanged && !(await tiebreakerWrite.save(typedTiebreaker))) return;
    if (!(await name.save())) return;
    if (submits && await submit.run()) onSubmitted();
  };
  return {
    /**
     * The server allows the submit: it said so, or the one thing it lacked is the tiebreaker the
     * button saves first. The page's hint names any other reason; the server stays the judge.
     */
    canSubmit: canSubmit || (savedTiebreaker === null && typedTiebreaker !== null),
    finish,
    finishError: errorMessage(submit.error, submitFallback)
      ?? errorMessage(tiebreakerWrite.error, displayString('page.contests.finishTiebreakerFailed'))
      ?? (name.error ? extractErrorMessage(name.error) : null),
    isChanged: name.isChanged || tiebreakerChanged,
    /** A step is running, or a pick is still being saved: the card's button and fields wait for either. */
    isFinishing: isPickSaving || tiebreakerWrite.isPending || name.isPending || submit.isPending,
    tiebreakerInvalid: tiebreakerDraft !== null && formText().parse(tiebreakerDraft) !== '' && typedTiebreaker === null,
    tiebreakerText: tiebreakerDraft ?? (savedTiebreaker === null ? '' : String(savedTiebreaker)),
    typedTiebreaker,
  };
}
