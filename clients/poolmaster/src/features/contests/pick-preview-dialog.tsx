import { eventNameLabel, displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { assertNever, ContestEntryMethod, PickEmMode, type PickPreviewRefusal, type Sport, type SportNoun } from '@poolmaster/contract';
import type { ContestScoringDto,
  ContestTiebreakerDto,
  GamePickPreviewRequest,
  GamePickPreviewResponse,
  RosterPickPreviewRequest,
  RosterPickPreviewResponse,
  SportEventDto } from '@/lib/api';
import { useRef, useState } from 'react';
import { useGamePickPreviewQuery, useRosterPickPreviewQuery } from './use-pick-preview-query';
import { Button, HelpTip, InlinePair, Notice, QueryState, ReadOnlyDetailModal, Stack, StatStrip } from '@/features/shared/ui';
import { TiebreakerNumberField } from './tiebreaker-number-field';
import { parseTiebreakerGuess } from './contest-tiebreaker';
import { BracketView, PickEmGames } from './components';
import { getNextIncompleteGroupId, rosterProgressItems } from './contest-entry-helpers';
import type { ContestRulesDraft } from './contest-rules/rules-module';
import type { PickEmWeek } from './pick-em-week';
import { contestParticipantNoun, contestScoreUnit } from './contest-sport';
import {
  nextTrialIds,
  previewRulesFor,
  toPreviewWeek,
  trialAfter,
  type GamePickTrial,
} from './pick-preview';
import { confidenceOptions, teamPick, tiebreakerLabel } from './pick-em-week';
import { RosterContestEntryLineupSection } from './roster-contest-entry-lineup-section';

/** The event a preview draws: its field, tiers, prices and games are the ones members pick from. */
export type PickPreviewEvent = Pick<SportEventDto, 'id' | 'name' | 'weekName' | 'sport'>;

/** The words of the dialog before a preview's first answer: drawing it, or why it could not be drawn. */
const drawingWords = () => ({ error: displayString('page.contests.previewFailed'), loading: displayString('page.contests.previewDrawing') });

/** Whether a pick is ranked as it is chosen, by the pool's mode. */
const RANKS_PICKS: Record<PickEmMode, boolean> = { [PickEmMode.STRAIGHT_UP]: false, [PickEmMode.CONFIDENCE]: true };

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

  const draw = (preview: RosterPickPreviewResponse) => {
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
      <Stack>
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
          // A tap whose own answer fails has no screen to draw, so it reads as the first answer's failure does.
          pickError={null}
          selectionGroups={selectionGroups}
          sport={sport}
          tierPressOf={(participant) => ({ trial: { choose: () => tryPick(participant.sportEventParticipantId), isHeld: previewQuery.isFetching } })}
        />
      </Stack>
    );
  };
  return <QueryState {...drawingWords()} query={previewQuery} size="plain" testId="pick-preview">{draw}</QueryState>;
}

/**
 * A pick'em, bracket or survivor setup's pick screen: the entry pages' games or bracket board,
 * with the commissioner's trial picks on it. Each tap asks the server again, so a bracket's later
 * games follow its earlier picks and a confidence value swaps as an entry's does. Which of them it
 * is, and whether the games take one pick among them all, the preview's answer says.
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

  const draw = (preview: GamePickPreviewResponse) => {
    const week = toPreviewWeek(preview, tiebreakerValue, setupTiebreaker);
    const isBusy = previewQuery.isFetching;
    switch (preview.entryMethod) {
      case ContestEntryMethod.BRACKET:
        return (
          <BracketView
            champion={preview.bracket?.champion ?? null}
            currentRoundNumber={preview.bracket?.currentRoundNumber ?? null}
            games={week.games}
            isOwnEntry
            mode={{ kind: 'pick', pressOf: (game, line) => ({ trial: { choose: () => setTrial(trialAfter(week, { sportEventRoundMatchId: game.sportEventRoundMatchId, ...line.write })), isHeld: isBusy } }) }}
          />
        );
      case ContestEntryMethod.GAME_PICKS:
      case ContestEntryMethod.LINEUP:
      case ContestEntryMethod.BOXES:
        return games(preview, week, isBusy);
      default:
        return assertNever(preview.entryMethod);
    }
  };

  const games = (preview: GamePickPreviewResponse, week: PickEmWeek, isBusy: boolean) => {
    const tiebreaker = tiebreakerLabel(week, contestScoreUnit(event.sport));
    return (
      <Stack>
        <PickEmGames
          gamePicks={week}
          isOneSet={preview.onePickPerRound}
          pressOf={(game, team) => ({
            trial: { choose: () => setTrial(trialAfter(week, teamPick(game, team))), isHeld: isBusy },
            number: week.mode !== null && RANKS_PICKS[week.mode] ? {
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
      </Stack>
    );
  };
  return <QueryState {...drawingWords()} query={previewQuery} size="plain" testId="pick-preview">{draw}</QueryState>;
}

/** What a preview draws: the rules as they stand, and the event they are picked from. */
export type PickPreviewSetup = {
  /** The rules, unsaved from a form or the contest's own. */
  configuration: ContestRulesDraft;
  contestName: string;
  event: PickPreviewEvent;
  leagueId: string;
  /** The setup's scoring, from its template or its contest: whether its picks count against the spread. */
  scoring: ContestScoringDto;
  /** The setup's tiebreaker, from its template or its contest: the range a trial guess takes; null when it has none. */
  tiebreaker: ContestTiebreakerDto | null;
};

/**
 * "Preview contest entry" (#1612): the page members pick from, drawn from the event's real field
 * and the rules as they stand, in a large dialog (the whole screen on a phone). The commissioner
 * can tap picks to try it; nothing is saved. Draws nothing for a format with no pick screen,
 * which the API's `previewRefusal` keeps from being opened.
 */
export function PickPreviewDialog({ configuration, contestName, event, leagueId, onClose, open, scoring, tiebreaker }: PickPreviewSetup & { onClose: () => void; open: boolean }) {
  const previewRules = previewRulesFor(configuration, scoring);
  if (previewRules === null) return null;
  const shownName = contestName.trim() || displayString('page.contests.previewUntitled');
  const title = shownName.toLowerCase().includes(eventNameLabel(event).trim().toLowerCase()) ? shownName : `${shownName} · ${eventNameLabel(event)}`;
  return (
    <ReadOnlyDetailModal
      detailContent={(
        <Stack>
          <Notice data-testid="pick-preview-ribbon">{displayString('page.contests.previewRibbon')}</Notice>
          {previewRules.kind === 'roster' ? (
            <RosterPickPreview leagueId={leagueId} noun={contestParticipantNoun(event.sport)} rules={previewRules.rules} sport={event.sport} sportEventId={event.id} />
          ) : (
            <GamePickPreview event={event} leagueId={leagueId} pickBasis={previewRules.pickBasis} rules={previewRules.rules} tiebreaker={tiebreaker} />
          )}
        </Stack>
      )}
      isFullScreenOnPhone
      onCancel={onClose}
      onOpenChange={onClose}
      open={open}
      size="xl"
      testId="pick-preview-dialog"
      title={title}
    />
  );
}

/**
 * The button that opens the preview on a set-up contest's status panel, whose navy it is drawn
 * for. An event with nothing to pick from yet, or a format with no pick screen, leaves it off,
 * with the API's reason behind a (?) beside it. A form opens the dialog from its own check button.
 */
export function PickPreviewAction({ previewRefusal, ...setup }: PickPreviewSetup & {
  /** Why the API says the picks cannot be previewed now; null when they can. */
  previewRefusal: PickPreviewRefusal | null;
}) {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <InlinePair>
      <Button data-testid="pick-preview-open" disabled={previewRefusal !== null} onClick={() => setIsOpen(true)} type="button" variant="inverse">
        {displayString('page.contests.previewOpen')}
      </Button>
      {previewRefusal === null
        ? <PickPreviewDialog {...setup} onClose={() => setIsOpen(false)} open={isOpen} />
        : <HelpTip label={displayString('page.contests.previewWhyOff')} surface="inverse" testId="pick-preview-unavailable">{enumLabel('PickPreviewRefusal', previewRefusal)}</HelpTip>}
    </InlinePair>
  );
}
