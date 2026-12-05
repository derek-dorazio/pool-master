import { eventNameLabel, displayString } from '@poolmaster/shared/display-strings';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ContestType, type ContestScoring, type Sport, type SportNoun } from '@poolmaster/shared/domain';
import type { ContestConfigurationRequest } from '@poolmaster/shared/dto';
import { useRef, useState } from 'react';
import {
  previewGamePicks,
  previewRosterPicks,
  type ContestTiebreakerDto,
  type GamePickPreviewRequest,
  type RosterPickPreviewRequest,
  type SportEventDto,
} from '@/lib/api';
import { extractErrorMessage, throwApiError } from '@/lib/errors';
import { QueryKeys } from '@/lib/query-keys';
import { Button, ErrorState, HelpTip, LoadingState, Notice, ReadOnlyDetailModal, StatStrip } from '@/features/shared/ui';
import { TiebreakerNumberField } from './tiebreaker-number-field';
import { parseTiebreakerGuess } from './contest-tiebreaker';
import { BracketView } from './bracket-view';
import { drawBracket } from './bracket-view-model';
import { getNextIncompleteGroupId, rosterProgressItems } from './contest-entry-helpers';
import { contestScoreUnit } from './contest-sport';
import { PickEmGames } from './pick-em-games';
import {
  nextTrialIds,
  pickPreviewUnavailableReason,
  previewConfidence,
  previewRulesFor,
  previewBracketPick,
  previewTeamPick,
  toPreviewWeek,
  trialPickedAtById,
} from './pick-preview';
import { tiebreakerLabel } from './pick-em-week';
import { RosterContestEntryLineupSection } from './roster-contest-entry-lineup-section';

/** The event a preview draws: its field, tiers, prices and games are the ones members pick from. */
export type PickPreviewEvent = Pick<SportEventDto, 'id' | 'participantCount' | 'name' | 'weekName' | 'pricing' | 'sport' | 'sportLeagueId'>;

const previewError = () => displayString('page.contests.previewFailed');

/** A trial tap's answer replaces the screen without a loading flash: the last screen stays until it lands. */
const previewQueryDefaults = { placeholderData: keepPreviousData, retry: false, staleTime: Infinity } as const;

/** A preview's answer, or the refusal it met. */
async function previewData<T>(call: Promise<{ data?: T; error?: unknown }>): Promise<T> {
  const response = await call;
  if (!response.data) {
    throwApiError(response.error, 'Pick preview response is missing data.');
  }
  return response.data;
}

/** The dialog before a preview's first answer: drawing it, or why it could not be drawn. */
function PreviewPending({ query }: { query: { error: Error | null; isError: boolean; refetch: () => Promise<unknown> } }) {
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
  const previewQuery = useQuery({
    ...previewQueryDefaults,
    queryKey: QueryKeys.pickPreviews.roster(leagueId, request),
    queryFn: () => previewData(previewRosterPicks({ path: { id: leagueId }, body: request })),
  });
  const preview = previewQuery.data;
  if (!preview) {
    return <PreviewPending query={previewQuery} />;
  }
  const { selectionGroups } = preview;
  const isBudget = preview.contestType === ContestType.BUDGET_PICK;
  const expandedGroupId = chosenGroupId !== undefined ? chosenGroupId : getNextIncompleteGroupId(selectionGroups);
  return (
    <div className="space-y-4">
    <StatStrip items={rosterProgressItems({ isBudget, isEditable: true, lineupSummary: preview.lineupSummary, selectionGroups })} testId="pick-preview-progress" />
    <RosterContestEntryLineupSection
      drawState={null}
      expandedGroupId={expandedGroupId}
      groupToggleRefs={groupToggleRefs}
      isBudget={isBudget}
      isBusy={previewQuery.isFetching}
      isEditable
      isMyEntry
      isPreview
      lineupSummary={preview.lineupSummary}
      noun={noun}
      onExpandGroup={setChosenGroupId}
      onPick={({ participantId }) => {
        const group = selectionGroups.find((candidate) => candidate.participants
          .some((participant) => participant.sportEventParticipantId === participantId));
        if (group) {
          // The picks the screen shows, in tap order: the server keeps only rows in the field.
          const standing = new Set(selectionGroups.flatMap((candidate) => candidate.selectedParticipantIds));
          setTrialIds(nextTrialIds(preview, group, participantId, trialIds.filter((id) => standing.has(id))));
        }
        return Promise.resolve();
      }}
      pickError={previewQuery.isError ? extractErrorMessage(previewQuery.error, { fallback: previewError() }) : null}
      pickedAtById={trialPickedAtById(trialIds)}
      picksHidden={false}
      selectionGroups={selectionGroups}
      sport={sport}
    />
    </div>
  );
}

/**
 * A pick'em, bracket or survivor setup's pick screen: the entry pages' games or bracket board,
 * with the commissioner's trial picks on it. Each tap asks the server again, so a bracket's later
 * games follow its earlier picks and a confidence value swaps as an entry's does.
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
  const [picks, setPicks] = useState<GamePickPreviewRequest['picks']>([]);
  const [tiebreakerText, setTiebreakerText] = useState('');
  const [tiebreakerValue, setTiebreakerValue] = useState<number | null>(null);
  const request: GamePickPreviewRequest = { sportEventId: event.id, rules, picks, ...(pickBasis === undefined ? {} : { pickBasis }) };
  const previewQuery = useQuery({
    ...previewQueryDefaults,
    queryKey: QueryKeys.pickPreviews.games(leagueId, request),
    queryFn: () => previewData(previewGamePicks({ path: { id: leagueId }, body: request })),
  });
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
  if (preview.contestType === ContestType.BRACKET) {
    return (
      <div className="space-y-4">
        {error}
        <BracketView
          drawing={drawBracket(week.games)}
          isOwnEntry
          picking={{ isBusy, onPick: (game, line) => setPicks(previewBracketPick(week, game, line)) }}
        />
      </div>
    );
  }
  return (
    <div className="space-y-4">
      {error}
      <PickEmGames
        canChange
        gamePicks={week}
        isBusy={isBusy}
        onConfidence={(game, value) => setPicks(previewConfidence(week, game, value))}
        onPick={(game, team) => setPicks(previewTeamPick(week, game, team))}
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
  rulesError,
  contestType,
  scoring,
  surface = 'default',
  tierCount,
  tiebreaker,
}: {
  /** The rules as they stand, or null while they don't read. */
  configuration: ContestConfigurationRequest | null;
  contestName: string;
  event: PickPreviewEvent | null;
  leagueId: string;
  participant: SportNoun;
  rulesError: string | null;
  contestType: ContestType;
  /** The setup's scoring, from its template or its contest: whether its picks count against the spread; null before a template is chosen. */
  scoring: ContestScoring | null;
  /** `inverse` on a navy panel, such as a set-up contest's status panel. */
  surface?: 'default' | 'inverse';
  tierCount: number;
  /** The setup's tiebreaker, from its template or its contest: the range a trial guess takes; null when it has none. */
  tiebreaker: ContestTiebreakerDto | null;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const previewRules = configuration ? previewRulesFor(configuration, scoring) : null;
  const reason = pickPreviewUnavailableReason({ event, participant, rulesError, contestType, tierCount })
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
