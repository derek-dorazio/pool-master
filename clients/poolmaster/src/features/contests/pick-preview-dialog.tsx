import { eventNameLabel, displayString } from '@poolmaster/contract/display-strings';
import { ContestEntryMethod, PickEmMode, type PickPreviewRefusal, type Sport, type SportNoun } from '@poolmaster/contract';
import type { ContestScoringDto,
  ContestTiebreakerDto,
  GamePickPreviewRequest,
  RosterPickPreviewRequest,
  SportEventDto } from '@/lib/api';
import { useRef, useState } from 'react';
import { extractErrorMessage } from '@/lib/errors';
import { useContestTypeDefinitionQuery } from './use-contest-type-definition-query';
import { useGamePickPreviewQuery, useRosterPickPreviewQuery } from './use-pick-preview-query';
import { Button, ErrorState, HelpTip, LoadingState, Notice, ReadOnlyDetailModal, StatStrip } from '@/features/shared/ui';
import { TiebreakerNumberField } from './tiebreaker-number-field';
import { parseTiebreakerGuess } from './contest-tiebreaker';
import { BracketView } from './bracket-view';
import { drawBracket } from './bracket-view-model';
import { getNextIncompleteGroupId, rosterProgressItems } from './contest-entry-helpers';
import type { ContestRulesDraft } from './contest-rules/rules-module';
import { contestScoreUnit } from './contest-sport';
import { PickEmGames } from './pick-em-games';
import {
  nextTrialIds,
  pickPreviewUnavailableReason,
  previewRulesFor,
  toPreviewWeek,
  trialAfter,
  type GamePickTrial,
} from './pick-preview';
import { confidenceOptions, teamPick, tiebreakerLabel } from './pick-em-week';
import { RosterContestEntryLineupSection } from './roster-contest-entry-lineup-section';

/** The event a preview draws: its field, tiers, prices and games are the ones members pick from. */
export type PickPreviewEvent = Pick<SportEventDto, 'id' | 'name' | 'weekName' | 'sport'>;

const previewError = () => displayString('page.contests.previewFailed');

/** The dialog before a preview's first answer: drawing it, or why it could not be drawn. */
function PreviewPending({ query }: { query: { error: unknown; isError: boolean; refetch: () => Promise<unknown> } }) {
  return query.isError
    ? <ErrorState body={extractErrorMessage(query.error, { fallback: previewError() })} onRetry={() => void query.refetch()} testId="pick-preview-error" />
    : <LoadingState body={displayString('page.contests.previewDrawing')} testId="pick-preview-loading" />;
}

/**
 * A tiered or budget setup's pick screen: the entry page's lineup, with the commissioner's trial
 * picks on it. Each tap asks the server for the screen again, so tier swaps, the budget and
 * withdrawn golfers read exactly as an entry's do.
 */
function RosterPickPreview({
  leagueId,
  noun,
  rules,
  sport,
  sportEventId,
}: {
  leagueId: string;
  noun: SportNoun;
  rules: RosterPickPreviewRequest['rules'];
  sport: Sport | null;
  sportEventId: string;
}) {
  const [trialIds, setTrialIds] = useState<string[]>([]);
  const [chosenGroupId, setChosenGroupId] = useState<string | null | undefined>(undefined);
  const groupToggleRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const request: RosterPickPreviewRequest = { sportEventId, rules, sportEventParticipantIds: trialIds };
  const previewQuery = useRosterPickPreviewQuery(leagueId, request);
  const preview = previewQuery.data;
  if (!preview) {
    return <PreviewPending query={previewQuery} />;
  }
  const { selectionGroups } = preview;
  const isBudget = preview.lineupSummary !== null;
  const expandedGroupId = chosenGroupId !== undefined ? chosenGroupId : getNextIncompleteGroupId(selectionGroups);
  const tryPick = (participantId: string) => {
    const group = selectionGroups.find((candidate) => candidate.participants
      .some((participant) => participant.sportEventParticipantId === participantId));
    if (group) {
      // The picks the screen shows, in tap order: the server keeps only rows in the field.
      const standing = new Set(selectionGroups.flatMap((candidate) => candidate.selectedParticipantIds));
      setTrialIds(nextTrialIds(preview, group, participantId, trialIds.filter((id) => standing.has(id))));
    }
  };
  return (
    <div className="space-y-4">
    <StatStrip items={rosterProgressItems({ isEditable: true, lineupSummary: preview.lineupSummary, selectionGroups })} testId="pick-preview-progress" />
    <RosterContestEntryLineupSection
      drawRosterSize={null}
      expandedGroupId={expandedGroupId}
      groupToggleRefs={groupToggleRefs}
      isBudget={isBudget}
      isBusy={previewQuery.isFetching}
      isEditable
      isPreview
      lineupSummary={preview.lineupSummary}
      noun={noun}
      onExpandGroup={setChosenGroupId}
      // A preview's budget rows and tier rows both try a pick the same way; nothing is saved.
      onPick={({ participantId }) => { tryPick(participantId); return Promise.resolve(); }}
      pickError={previewQuery.isError ? extractErrorMessage(previewQuery.error, { fallback: previewError() }) : null}
      selectionGroups={selectionGroups}
      sport={sport}
      tierPressOf={(participant) => ({ trial: { choose: () => tryPick(participant.sportEventParticipantId), isHeld: previewQuery.isFetching } })}
    />
    </div>
  );
}

/**
 * A pick'em, bracket or survivor setup's pick screen: the entry pages' games or bracket board,
 * with the commissioner's trial picks on it. Each tap asks the server again, so a bracket's later
 * games follow its earlier picks and a confidence value swaps as an entry's does. Which of them it
 * is, and whether the games take one pick among them all, its contest type's definition says.
 */
function GamePickPreview({
  event,
  leagueId,
  pickBasis,
  rules,
  tiebreaker: setupTiebreaker,
}: {
  event: PickPreviewEvent;
  leagueId: string;
  pickBasis: GamePickPreviewRequest['pickBasis'];
  rules: GamePickPreviewRequest['rules'];
  tiebreaker: ContestTiebreakerDto | null;
}) {
  const [trial, setTrial] = useState<GamePickTrial>({ picks: [] });
  const [tiebreakerText, setTiebreakerText] = useState('');
  const [tiebreakerValue, setTiebreakerValue] = useState<number | null>(null);
  const request: GamePickPreviewRequest = { sportEventId: event.id, rules, ...trial, ...(pickBasis === undefined ? {} : { pickBasis }) };
  const previewQuery = useGamePickPreviewQuery(leagueId, request);
  const typeDefinitionQuery = useContestTypeDefinitionQuery(rules.contestType);
  const typeDefinition = typeDefinitionQuery.data;
  if (!typeDefinition) {
    return <PreviewPending query={typeDefinitionQuery} />;
  }
  const preview = previewQuery.data;
  if (!preview) {
    return <PreviewPending query={previewQuery} />;
  }
  const week = toPreviewWeek(preview, tiebreakerValue, setupTiebreaker);
  const isBusy = previewQuery.isFetching;
  const tiebreaker = tiebreakerLabel(week, contestScoreUnit(event.sport));
  const error = previewQuery.isError
    ? <Notice tone="danger">{extractErrorMessage(previewQuery.error, { fallback: previewError() })}</Notice>
    : null;
  if (typeDefinition.entryMethod === ContestEntryMethod.BRACKET) {
    return (
      <div className="space-y-4">
        {error}
        <BracketView
          drawing={drawBracket(week.games)}
          isOwnEntry
          mode={{ kind: 'pick', pressOf: (game, line) => ({ trial: { choose: () => setTrial(trialAfter(week, { sportEventRoundMatchId: game.sportEventRoundMatchId, ...line.write })), isHeld: isBusy } }) }}
        />
      </div>
    );
  }
  return (
    <div className="space-y-4">
      {error}
      <PickEmGames
        gamePicks={week}
        isOneSet={typeDefinition.onePickPerRound}
        pressOf={(game, team) => ({
          trial: { choose: () => setTrial(trialAfter(week, teamPick(game, team))), isHeld: isBusy },
          number: week.mode === PickEmMode.CONFIDENCE ? {
            label: displayString('page.contests.gamesConfidence', { team: team.name }),
            value: game.pick?.confidence ?? null,
            options: confidenceOptions(week, game),
            choose: (confidence) => setTrial(trialAfter(week, { ...teamPick(game, team), confidence })),
          } : undefined,
        })}
      />
      {tiebreaker && week.tiebreaker ? (
        <TiebreakerNumberField
          label={tiebreaker}
          onChange={(text) => {
            setTiebreakerText(text);
            setTiebreakerValue(week.tiebreaker ? parseTiebreakerGuess(text, week.tiebreaker) : null);
          }}
          range={week.tiebreaker}
          testId="pick-em-tiebreaker-input"
          text={tiebreakerText}
        />
      ) : null}
    </div>
  );
}

/**
 * "Preview contest entry" (#1612), beside a setup form's buttons and on a set-up contest's status
 * panel: the page members pick from, drawn from the event's real field and the rules as they
 * stand (the form's, unsaved, or the contest's saved ones), in a large dialog
 * (the whole screen on a phone). The commissioner can tap picks to try it; nothing is saved. A
 * format with no pick screen, or an event with nothing to pick from yet, leaves the button off,
 * with why behind a (?) beside it.
 */
export function PickPreviewAction({
  configuration,
  contestName,
  event,
  leagueId,
  participant,
  previewRefusal,
  rulesError,
  scoring,
  surface = 'default',
  tiebreaker,
}: {
  /** The rules as they stand, or null while they don't read. */
  configuration: ContestRulesDraft | null;
  contestName: string;
  event: PickPreviewEvent | null;
  leagueId: string;
  participant: SportNoun;
  /** Why the API says the picks cannot be previewed now; null when they can. */
  previewRefusal: PickPreviewRefusal | null;
  rulesError: string | null;
  /** The setup's scoring, from its template or its contest: whether its picks count against the spread; null before a template is chosen. */
  scoring: ContestScoringDto | null;
  /** `inverse` on a navy panel, such as a set-up contest's status panel. */
  surface?: 'default' | 'inverse';
  /** The setup's tiebreaker, from its template or its contest: the range a trial guess takes; null when it has none. */
  tiebreaker: ContestTiebreakerDto | null;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const previewRules = configuration ? previewRulesFor(configuration, scoring) : null;
  const reason = pickPreviewUnavailableReason({ hasEvent: event !== null, previewRefusal, rulesError })
    ?? (previewRules === null ? displayString('page.contests.previewFinishRules') : null);
  const shownName = contestName.trim() || displayString('page.contests.previewUntitled');
  const title = event === null || shownName.toLowerCase().includes(eventNameLabel(event).trim().toLowerCase())
    ? shownName
    : `${shownName} · ${eventNameLabel(event)}`;
  return (
    <span className="inline-flex items-center gap-1.5">
      <Button
        data-testid="pick-preview-open"
        disabled={reason !== null}
        onClick={() => setIsOpen(true)}
        type="button"
        variant={surface === 'inverse' ? 'inverse' : 'secondary'}
      >
        {displayString('page.contests.previewOpen')}
      </Button>
      {reason === null ? null : (
        <HelpTip label={displayString('page.contests.previewWhyOff')} surface={surface} testId="pick-preview-unavailable">{reason}</HelpTip>
      )}
      {event !== null && previewRules !== null ? (
        <ReadOnlyDetailModal
          detailContent={(
            <div className="space-y-4">
              <Notice data-testid="pick-preview-ribbon">{displayString('page.contests.previewRibbon')}</Notice>
              {previewRules.kind === 'roster' ? (
                <RosterPickPreview
                  leagueId={leagueId}
                  noun={participant}
                  rules={previewRules.rules}
                  sport={event.sport}
                  sportEventId={event.id}
                />
              ) : (
                <GamePickPreview event={event} leagueId={leagueId} pickBasis={previewRules.pickBasis} rules={previewRules.rules} tiebreaker={tiebreaker} />
              )}
            </div>
          )}
          isFullScreenOnPhone
          onCancel={() => setIsOpen(false)}
          onOpenChange={setIsOpen}
          open={isOpen && reason === null}
          size="xl"
          testId="pick-preview-dialog"
          title={title}
        />
      ) : null}
    </span>
  );
}
