import { formText } from '@/features/shared/ui/form-text';
import { displayString } from '@poolmaster/contract/display-strings';
import type { GamePicksResponse } from '@/lib/api';
import { parseTiebreakerGuess } from './contest-tiebreaker';
import type { useGamePicks } from './use-game-picks';

/** The card's hint when the server refuses a submit for a reason the page doesn't name, such as its first game having started. */
export function submitClosed(): string {
  return displayString('page.contests.finishSubmitClosed');
}

/**
 * The Name and submit card's one button on a games pick screen, a bracket's or a pick'em week's
 * (#1769). Its press is one request (#4313): the submit, or on a submitted entry the save, each
 * carrying the name and the tiebreaker that changed, so all of it is saved or none is and one
 * refusal shows. A pick's own refusal shows by the games.
 */
export function gameEntryFinish({
  card,
  errorMessage,
  gamePicks: { canSubmit, tiebreaker, tiebreakerValue: savedTiebreaker },
  name,
  submitFallback,
  submits,
  tiebreakerDraft,
}: Pick<ReturnType<typeof useGamePicks>, 'card' | 'name'> & {
  /** The page's own wording of a refusal, or null when there is none. */
  errorMessage: (error: Error | null, fallback: string) => string | null;
  /**
   * From the picks read: the server's word that the picks are complete and can be submitted now,
   * the contest's tiebreaker (the range a guess takes; null when it has none) and the entry's
   * saved guess.
   */
  gamePicks: Pick<GamePicksResponse, 'canSubmit' | 'tiebreaker' | 'tiebreakerValue'>;
  /** The submit refusal's fallback, which names what is submitted: "this bracket", "this week". */
  submitFallback: string;
  /** The button submits; otherwise it only saves the name and tiebreaker of a submitted entry. */
  submits: boolean;
  /** The tiebreaker being typed; null until the member types, and once its field no longer shows, so a guess typed before is not sent after. */
  tiebreakerDraft: string | null;
}) {
  const typedTiebreaker = tiebreakerDraft === null || tiebreaker === null ? null : parseTiebreakerGuess(tiebreakerDraft, tiebreaker);
  const tiebreakerChanged = typedTiebreaker !== null && typedTiebreaker !== savedTiebreaker;
  const changed = {
    ...(name.isChanged && { entryName: name.typed }),
    ...(tiebreakerChanged && { tiebreakerValue: typedTiebreaker }),
  };
  return {
    /** The server allows the submit, and the tiebreaker the contest asks for is saved or typed, to go with it. */
    canSubmit: canSubmit && (tiebreaker === null || (typedTiebreaker ?? savedTiebreaker) !== null),
    cardError: errorMessage(card.submitError, submitFallback) ?? errorMessage(card.saveError, displayString('page.contests.rosterSaveFailed')),
    isChanged: name.isChanged || tiebreakerChanged,
    press: () => void (submits ? card.submit(changed) : card.save(changed)),
    tiebreakerInvalid: tiebreakerDraft !== null && formText().parse(tiebreakerDraft) !== '' && typedTiebreaker === null,
    tiebreakerText: tiebreakerDraft ?? (savedTiebreaker === null ? '' : String(savedTiebreaker)),
    typedTiebreaker,
  };
}
