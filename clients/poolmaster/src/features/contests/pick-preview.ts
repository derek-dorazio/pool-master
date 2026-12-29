import { displayString } from '@poolmaster/contract/display-strings';
import { PickEmMode, ContestType, type SportNoun } from '@poolmaster/contract';
import type { ContestScoringDto,
  ContestTiebreakerDto,
  GamePickPreviewRequest,
  GamePickPreviewResponse,
  RosterPickPreviewRequest,
  RosterPickPreviewResponse,
  SportEventDto } from '@/lib/api';
import type { ContestRulesDraft } from './contest-rules-form';
import { isPickEmScoring } from './contest-scoring-settings';
import type { SelectionGroup } from './contest-entry-selection';
import { getNextBudgetSelectedParticipantIds, getNextSelectedParticipantIds } from './contest-entry-lineup';
import { confidencePicks, teamPick, type PickEmGame, type PickEmTeam, type PickEmWeek } from './pick-em-week';
import type { BracketTeam } from './bracket-layout';

/**
 * "Preview picks page" (#1612): the member pick screen for a setup that is not saved yet, from the
 * form's rules and the picks the commissioner taps to try it. The server builds each screen with
 * the same rules an entry meets; these only shape the form's rules into its request, keep the
 * trial picks between taps, and hand its answer to the pick screens. Nothing is saved.
 */

type GamePickWrite = GamePickPreviewRequest['picks'][number];

/** The setup's rules as a preview reads them: a roster setup's, or a game setup's. */
export type PreviewRules =
  | { kind: 'roster'; rules: RosterPickPreviewRequest['rules'] }
  | { kind: 'games'; rules: GamePickPreviewRequest['rules']; pickBasis: GamePickPreviewRequest['pickBasis'] };

/**
 * The formats with a pick screen to preview: tiered and budget lineups, and game picks. A game
 * setup's picks count against the spread or not by its scoring's pick basis (#2018), the API's,
 * from its template or its contest; none is sent for a setup with no pick'em settings.
 */
export function previewRulesFor(configuration: ContestRulesDraft, scoring: ContestScoringDto | null): PreviewRules | null {
  // The pick basis the API stored on a pick'em's settings; none for any other scoring, which the
  // server previews straight up.
  const pickBasis = scoring !== null && isPickEmScoring(scoring) ? scoring.settings.pickBasis : undefined;
  switch (configuration.contestType) {
    case ContestType.TIERED:
      return {
        kind: 'roster',
        rules: {
          contestType: ContestType.TIERED,
          picksPerTier: configuration.picksPerTier,
          countedScores: configuration.countedScores,
        },
      };
    // A Clutch Card's pick screen is #2054's: there is no preview of it yet.
    case ContestType.CLUTCH_CARD:
      return null;
    case ContestType.BUDGET_PICK:
      return {
        kind: 'roster',
        rules: { contestType: ContestType.BUDGET_PICK, rosterSize: configuration.rosterSize, countedScores: configuration.countedScores },
      };
    case ContestType.PICK_EM:
      return {
        kind: 'games',
        rules: { contestType: ContestType.PICK_EM, mode: configuration.mode, rankedTopN: configuration.rankedTopN },
        pickBasis,
      };
    case ContestType.BRACKET:
      return { kind: 'games', rules: { contestType: ContestType.BRACKET }, pickBasis };
    case ContestType.SURVIVOR:
      return {
        kind: 'games',
        rules: { contestType: ContestType.SURVIVOR, lives: configuration.lives, reuseTeamsOnceAllUsed: configuration.reuseTeamsOnceAllUsed },
        pickBasis,
      };
    case ContestType.RANDOM_DRAW:
    case ContestType.SQUARES:
      return null;
  }
}

/** The event facts that decide whether its pick screen can be shown yet. */
export type PreviewEvent = Pick<SportEventDto, 'participantCount' | 'pricing'>;

/**
 * Why the preview is off, in the words beside its button, or null when it can open: a format with
 * no pick screen, rules the form cannot read yet, or an event whose field, tiers or prices are not
 * there to pick from.
 */
export function pickPreviewUnavailableReason({
  event,
  participant,
  rulesError,
  contestType,
  tierCount,
}: {
  event: PreviewEvent | null;
  participant: SportNoun;
  rulesError: string | null;
  contestType: ContestType;
  tierCount: number;
}): string | null {
  if (contestType === ContestType.RANDOM_DRAW) {
    return displayString('page.contests.previewSweepstake', { participants: participant.many });
  }
  if (contestType === ContestType.SQUARES) {
    return displayString('page.contests.previewSquares');
  }
  if (event === null) {
    return displayString('page.contests.previewChooseEvent');
  }
  if (rulesError !== null) {
    return displayString('page.contests.previewFinishRules');
  }
  if (event.participantCount === 0) {
    return displayString('page.contests.previewFieldNotLoaded', { participants: participant.many });
  }
  if (contestType === ContestType.TIERED && tierCount === 0) {
    return displayString('page.contests.previewTiersNotSet', { participants: participant.many });
  }
  if (contestType === ContestType.BUDGET_PICK && event.pricing === null) {
    return displayString('page.contests.previewNotPriced', { participants: participant.many });
  }
  return null;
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
    contestType: preview.contestType,
    slate: preview.slate,
    survivor: null,
    tiebreakerMatchId: preview.tiebreakerMatchId,
    tiebreaker,
    tiebreakerValue,
    games: preview.games.map((game): PickEmGame => ({
      ...game,
      revealed: false,
      pick: game.pick && { ...game.pick, outcome: null, points: null, survivorOutcome: null },
    })),
  };
}

/** The trial picks that still stand on the screen: what the next tap builds on. */
function standingPicks(week: PickEmWeek): GamePickWrite[] {
  return week.games.flatMap((game) => (game.pick ? [{
    sportEventRoundMatchId: game.sportEventRoundMatchId,
    sportEventParticipantId: game.pick.sportEventParticipantId,
    // A bracket line a play-in feeds holds its seat (10h.2f.2).
    ...(game.pick.fedSeasonSeatId === null ? {} : { fedSeasonSeatId: game.pick.fedSeasonSeatId }),
    ...(week.mode === PickEmMode.CONFIDENCE ? { confidence: game.pick.confidence } : {}),
  }] : []));
}

/**
 * The trial picks after a tap, as an entry's save would leave them: the tapped games' picks
 * replace theirs, and a survivor week keeps only its one pick.
 */
function withWrites(week: PickEmWeek, writes: GamePickWrite[]): GamePickWrite[] {
  if (week.contestType === ContestType.SURVIVOR) {
    return writes;
  }
  const written = new Set(writes.map((write) => write.sportEventRoundMatchId));
  return [...standingPicks(week).filter((pick) => !written.has(pick.sportEventRoundMatchId)), ...writes];
}

/** The trial picks after a tap on a team. */
export function previewTeamPick(week: PickEmWeek, game: PickEmGame, team: PickEmTeam): GamePickWrite[] {
  return withWrites(week, [teamPick(game, team, week.mode)]);
}

/** The trial picks after a tap on a bracket line: its team, or the play-in-fed seat it holds (10h.2f.2). */
export function previewBracketPick(week: PickEmWeek, game: Pick<PickEmGame, 'sportEventRoundMatchId'>, line: BracketTeam): GamePickWrite[] {
  return withWrites(week, [{ sportEventRoundMatchId: game.sportEventRoundMatchId, ...line.write }]);
}

/** The trial picks after a confidence value is given, swapped with the game holding it. */
export function previewConfidence(week: PickEmWeek, game: PickEmGame, value: number | null): GamePickWrite[] {
  return withWrites(week, confidencePicks(week.games, game, value));
}

/**
 * When each trial pick was made, by field row: its place in tap order, so a full tier's swap
 * drops the newest as an entry's does.
 */
export function trialPickedAtById(trialIds: readonly string[]): Map<string, string> {
  return new Map(trialIds.map((participantId, index) => [participantId, String(index).padStart(4, '0')]));
}

/**
 * The trial lineup after a tap on a field row, in tap order: a held row is dropped; a tiered setup
 * swaps a full tier's newest pick, and a full budget roster takes no one new.
 */
export function nextTrialIds(
  preview: Pick<RosterPickPreviewResponse, 'contestType'>,
  group: SelectionGroup,
  participantId: string,
  trialIds: readonly string[],
): string[] {
  const groupIds = new Set(group.participants.map((participant) => participant.sportEventParticipantId));
  const nextGroupIds = preview.contestType === ContestType.BUDGET_PICK
    ? getNextBudgetSelectedParticipantIds(group, participantId)
    : getNextSelectedParticipantIds(group, participantId, trialPickedAtById(trialIds));
  const kept = trialIds.filter((id) => !groupIds.has(id) || nextGroupIds.includes(id));
  return [...kept, ...nextGroupIds.filter((id) => !kept.includes(id))];
}
