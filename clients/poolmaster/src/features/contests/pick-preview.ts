import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import type { PickPreviewRefusal } from '@poolmaster/contract';
import type { ContestScoringDto,
  ContestTiebreakerDto,
  GamePickPreviewRequest,
  GamePickPreviewResponse,
  RosterPickPreviewResponse } from '@/lib/api';
import type { ContestRulesDraft, PreviewRules } from './contest-rules/rules-module';
import { contestRulesOf } from './contest-type-table';
import { isPickEmScoring } from './contest-scoring-settings';
import type { SelectionGroup } from './contest-entry-selection';
import { getNextBudgetSelectedParticipantIds, getNextSelectedParticipantIds } from './contest-entry-lineup';
import type { PickEmGame, PickEmWeek } from './pick-em-week';

/**
 * "Preview picks page" (#1612): the member pick screen for a setup that is not saved yet, from the
 * form's rules and the picks the commissioner taps to try it. The server builds each screen with
 * the same rules an entry meets; these only shape the form's rules into its request, keep the
 * trial picks between taps, and hand its answer to the pick screens. Nothing is saved.
 */

type GamePickWrite = GamePickPreviewRequest['picks'][number];

/**
 * The formats with a pick screen to preview: tiered and budget lineups, and game picks, each as
 * its rules module shapes it. A game setup's picks count against the spread or not by its
 * scoring's pick basis (#2018), the API's, from its template or its contest; none is sent for a
 * setup with no pick'em settings.
 */
export function previewRulesFor(configuration: ContestRulesDraft, scoring: ContestScoringDto | null): PreviewRules | null {
  // The pick basis the API stored on a pick'em's settings; none for any other scoring, which the
  // server previews straight up.
  const pickBasis = scoring !== null && isPickEmScoring(scoring) ? scoring.settings.pickBasis : undefined;
  return contestRulesOf(configuration.contestType).preview(configuration, pickBasis);
}

/**
 * Why the preview is off, in the words beside its button, or null when it can open: the API's own
 * reason (`previewRefusal`, of the offering or the contest in Set up), no event chosen, or rules the
 * form cannot read yet.
 */
export function pickPreviewUnavailableReason({ hasEvent, previewRefusal, rulesError }: {
  hasEvent: boolean;
  previewRefusal: PickPreviewRefusal | null;
  rulesError: string | null;
}): string | null {
  if (!hasEvent) return displayString('page.contests.previewChooseEvent');
  if (previewRefusal !== null) return enumLabel('PickPreviewRefusal', previewRefusal);
  return rulesError === null ? null : displayString('page.contests.previewFinishRules');
}

/**
 * A setup's week as the pick screen draws it: the commissioner's own trial, with no pick time,
 * result or earlier weeks, and the tiebreaker as typed in the preview, under the setup's
 * tiebreaker (its template's or its contest's, from the API).
 */
export function toPreviewWeek(preview: GamePickPreviewResponse, tiebreakerValue: number | null, tiebreaker: ContestTiebreakerDto | null): PickEmWeek {
  return {
    againstTheSpread: preview.againstTheSpread,
    gameCount: preview.gameCount,
    confidenceCount: preview.confidenceCount,
    confidenceValues: preview.confidenceValues,
    mode: preview.mode,
    ownEntry: true,
    slate: preview.slate,
    tiebreakerMatchId: preview.tiebreakerMatchId,
    tiebreakerSeriesFormat: preview.tiebreakerSeriesFormat,
    tiebreaker,
    tiebreakerValue,
    games: preview.games.map((game): PickEmGame => ({
      ...game,
      revealed: false,
      pick: game.pick && { ...game.pick, outcome: null, points: null, survivorOutcome: null },
    })),
  };
}

/** The trial as its next read asks for it: the picks that stand, and the one just tapped, which the server takes on them as a save would. */
export type GamePickTrial = Pick<GamePickPreviewRequest, 'picks' | 'change'>;

/** The trial after a tap: the picks the screen shows stand, so one the server dropped stays dropped. */
export function trialAfter(week: Pick<PickEmWeek, 'games'>, change: GamePickWrite): GamePickTrial {
  return {
    picks: week.games.flatMap((game) => (game.pick ? [{
      sportEventRoundMatchId: game.sportEventRoundMatchId,
      sportEventParticipantId: game.pick.sportEventParticipantId,
      // A bracket line a play-in feeds holds its seat (10h.2f.2).
      fedSeasonSeatId: game.pick.fedSeasonSeatId,
      confidence: game.pick.confidence,
    }] : [])),
    change,
  };
}

/**
 * When each trial pick was made, by field row: its place in tap order, so a full tier's swap
 * drops the newest as an entry's does.
 */
function trialPickedAtById(trialIds: readonly string[]): Map<string, string> {
  return new Map(trialIds.map((participantId, index) => [participantId, String(index).padStart(4, '0')]));
}

/**
 * The trial lineup after a tap on a field row, in tap order: a held row is dropped; where the API sends
 * a budget with the lineup a full roster takes no one new, and elsewhere a full tier swaps its newest pick.
 */
export function nextTrialIds(
  preview: Pick<RosterPickPreviewResponse, 'lineupSummary'>,
  group: SelectionGroup,
  participantId: string,
  trialIds: readonly string[],
): string[] {
  const groupIds = new Set(group.participants.map((participant) => participant.sportEventParticipantId));
  const nextGroupIds = preview.lineupSummary !== null
    ? getNextBudgetSelectedParticipantIds(group, participantId)
    : getNextSelectedParticipantIds(group, participantId, trialPickedAtById(trialIds));
  const kept = trialIds.filter((id) => !groupIds.has(id) || nextGroupIds.includes(id));
  return [...kept, ...nextGroupIds.filter((id) => !kept.includes(id))];
}
