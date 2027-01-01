import { useQueryClient } from '@tanstack/react-query';
import { roomPick, selectionStateAsked, selectionStateQueryOptions, selectRoomPickWrite, useSelectionStateQuery } from './use-selection-state';
import { useIsWaitedOn } from '@/lib/api-writes';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { getSelectionStateQueryKey, selectContestPick, submitContestEntry, unselectContestPick, updateContestEntry, type ContestDetailDto, type ContestEntryDetailDto, type SelectionStateResponse } from '@/lib/api';
import { buildLeagueContestPath } from '@/features/leagues/league-routing';
import { ContestEntryStatus, ContestType } from '@poolmaster/contract';
import { enumLabel, displayString } from '@poolmaster/contract/display-strings';
import { getLogger } from '@/lib/logger';
import { formatDateTimeDisplay, PicksSavedLine, StatStrip, Text, useDisplayPreferences, formText } from '@/features/shared/ui';
import { buildHowToPlayFormatPath } from '@/features/event-pages/event-page-paths';
import {
  lineupRulesFor,
  mergePickChange,
} from './contest-entry-lineup';
import {
  getCompletionStats,
  drawProgressItems,
  getContestPhaseLabel,
  getNextIncompleteGroupId,
  rosterProgressItems,
} from './contest-entry-helpers';
import { TiebreakerField } from './contest-entry-selection';
import { ContestEntryFrame } from './contest-header';
import { useContestLeagueCode } from './use-contest-league';
import { contestRosterParticipantNoun, selectionParticipantLabel } from './contest-sport';
import { entryTiebreakerUi } from './contest-tiebreaker';
import { entryWriteReads } from './use-contest-entries';
import { ContestEventSwitcher } from './contest-event-switcher';
import { entryEventStatus, entrySlotIdOfEvent } from './contest-events';
import { RosterContestEntryLineupSection, type PickChange } from './roster-contest-entry-lineup-section';
import { EntryFinishCard } from './entry-finish-card';
import { entryFinishStatus, entryStatusLine } from './entry-status-line';
import { ApiError, extractErrorMessage } from '@/lib/errors';
import { refreshAfterWrite, useInvalidatingMutation } from '@/lib/mutation-hooks';

type SelectionState = SelectionStateResponse;

/**
 * A roster contest's entry: its lineup, picked in the selection room for each of its events. The
 * name and tiebreaker being typed are the entry's, not one event's, so the page holds them over a
 * change of event; the room itself starts afresh on each.
 */
export function RosterContestEntryPage({ contest, entry }: { contest: ContestDetailDto; entry: ContestEntryDetailDto }) {
  const displayPreferences = useDisplayPreferences();
  // Null opens the room on the contest's current event; the server says which one that is.
  const [requestedEventId, setRequestedEventId] = useState<string | null>(null);
  // Null until the viewer types: the fields show the entry's saved name and tiebreaker until then.
  const [name, setName] = useState<string | null>(null);
  const [tiebreaker, setTiebreaker] = useState<string | null>(null);
  const asked = [contest.id, entry.id, requestedEventId ?? undefined] as const;
  useRoomLoadFailureLog(...asked);
  // When picks close: the contest's lock, as the API gives it (#3079), in the words the status line and the card use.
  const closes = contest.locksAt ? formatDateTimeDisplay(contest.locksAt, displayPreferences) : displayString('word.opensOnceGameTimeSet');

  return (
    <ContestEntryFrame
      contest={contest}
      entry={entry}
      failed={displayString('page.contests.rosterLoadFailed')}
      header={(room) => {
        // The shown event's picks are its own (#713): open while the API's selection state says they are (#2633).
        const isEditable = room.acceptsPicks;
        const status = roomEntryStatus(contest, entry, room);
        return {
          phaseLabel: getContestPhaseLabel(contest, isEditable),
          status,
          statusFacts: [{ id: 'entries-close', label: displayString('page.contests.rosterEntries'), value: isEditable ? (contest.locksAt ? displayString('page.contests.rosterCloseAt', { when: closes }) : closes) : displayString('page.contests.rosterClosed') }],
          // A draw entry is on this page only until the draw: once dealt, its page is its result.
          statusLine: contest.contestType === ContestType.RANDOM_DRAW ? displayString('page.contests.rosterWaitingForDraw') : entryStatusLine({ closes, isOpen: isEditable, status }),
          title: roomEntry(entry, room)?.name ?? entry.name,
        };
      }}
      loading={displayString('page.contests.rosterLoading')}
      reads={selectionStateQueryOptions(...asked)}
      testId="roster-entry-page"
    >
      {(room) => (
        <SelectionRoom
          closes={closes}
          contest={contest}
          entry={entry}
          key={room.sportEventId}
          onChangeEvent={setRequestedEventId}
          roomKey={getSelectionStateQueryKey(selectionStateAsked(...asked))}
          selectionState={room}
          typed={{ name, setName, setTiebreaker, tiebreaker }}
        />
      )}
    </ContestEntryFrame>
  );
}

/** Says in the log that the room did not load, which the frame shows. A sibling of the frame's read, so nothing is read twice. */
function useRoomLoadFailureLog(contestId: string, entryId: string, sportEventId?: string) {
  const { error, isError } = useSelectionStateQuery(contestId, entryId, sportEventId);
  useEffect(() => {
    if (!isError) return;
    getLogger().child({ feature: 'contest-entry-page' }).warn(
      { action: 'contestEntry.load.failed', data: { contestId, entryId }, err: error },
      'Contest entry page failed to load required data',
    );
  }, [contestId, entryId, error, isError]);
}

/** The entry as the room holds it, which is the fresher copy: a pick change answers with it. */
function roomEntry(entry: ContestEntryDetailDto, room: SelectionState) {
  return room.entries.find((held) => held.id === entry.id) ?? null;
}

/** The entry's status on the shown event: a change that leaves a submitted lineup short sends it back to DRAFT in the room first. */
function roomEntryStatus(contest: ContestDetailDto, entry: ContestEntryDetailDto, room: SelectionState) {
  return roomEntry(entry, room)?.status ?? entryEventStatus(entry, contest, room.sportEventId);
}

/** One event's selection room: the event turned to, how far the lineup is, its picks, and the Name and submit card. */
function SelectionRoom({ closes, contest, entry: savedEntry, onChangeEvent, roomKey: selectionStateQueryKey, selectionState, typed }: {
  /** When picks close, as the page words it. */
  closes: string;
  contest: ContestDetailDto;
  entry: ContestEntryDetailDto;
  onChangeEvent: (sportEventId: string) => void;
  /** The key the room was read under, which a pick writes its answer to. */
  roomKey: ReturnType<typeof getSelectionStateQueryKey>;
  selectionState: SelectionState;
  /** The name and tiebreaker being typed; null while the saved ones stand. */
  typed: {
    name: string | null;
    setName: (name: string | null) => void;
    setTiebreaker: (tiebreaker: string | null) => void;
    tiebreaker: string | null;
  };
}) {
  const logger = getLogger().child({
    feature: 'contest-entry-page',
  });
  const contestId = contest.id;
  const entryId = savedEntry.id;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const groupToggleRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const { name: editedEntryName, setName: setEntryNameDraft, setTiebreaker: setTiebreakerDraft, tiebreaker: editedTiebreaker } = typed;
  // Undefined until the viewer opens or closes a group, and again once a filled group hands on:
  // the next group still short of picks opens then. Null keeps every group closed.
  const [chosenGroupId, setExpandedGroupId] = useState<string | null | undefined>(undefined);

  const entryReads = entryWriteReads(contest);

  // The Submit never passes a tier pick still being saved or waiting its turn.
  const isRoomPickOnItsWay = useIsWaitedOn(selectRoomPickWrite);
  // The league is the URL's: every contest page lives under its league (#1393).
  const leagueCode = useContestLeagueCode();
  const selectionGroups = selectionState.selectionGroups ?? [];

  const entryNameDraft = editedEntryName ?? selectionState.selectedEntryName ?? '';
  const tiebreakerDraft = editedTiebreaker ?? selectionState.tiebreakerValue?.toString() ?? '';
  // A group the viewer chose stays open while it is on the page; otherwise the next short one is.
  const expandedGroupId = chosenGroupId !== undefined
    && (chosenGroupId === null || selectionGroups.some((group) => group.groupId === chosenGroupId))
    ? chosenGroupId
    : getNextIncompleteGroupId(selectionGroups);

  useEffect(() => {
    if (!expandedGroupId) {
      return;
    }

    const groupToggle = groupToggleRefs.current[expandedGroupId];
    if (!groupToggle) {
      return;
    }

    const focusGroup = () => {
      groupToggle.scrollIntoView({ behavior: 'smooth', block: 'start' });
      groupToggle.focus();
    };

    if (typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(focusGroup);
      return;
    }

    focusGroup();
  }, [expandedGroupId]);

  const groupCount = selectionGroups.length;
  useEffect(() => {
    logger.info(
      {
        action: 'contestEntry.page.loaded',
        data: { contestId, entryId, status: contest.status, selectionGroupCount: groupCount },
      },
      'Contest entry page loaded',
    );
  }, [contest.status, contestId, entryId, groupCount, logger]);

  /** The name and tiebreaker typed that differ from the saved ones: what Submit takes with it and Save saves. None once the contest's entries close: their fields are gone, and the API takes neither. */
  const changedDetails = () => {
    if (!contest.entriesOpen) return {};
    const name = formText().parse(entryNameDraft);
    const typedTiebreaker = Number.parseInt(formText().parse(tiebreakerDraft), 10);
    return {
      ...(name !== '' && name !== (selectionState.selectedEntryName ?? '') && { name }),
      ...(Number.isFinite(typedTiebreaker) && typedTiebreaker !== (selectionState.tiebreakerValue ?? null) && { tiebreakerValue: typedTiebreaker }),
    };
  };

  const saveEntryDetailsMutation = useInvalidatingMutation({
    mutationFn: async () => {
      const body = changedDetails();

      if (!Object.keys(body).length) {
        return null;
      }

      const response = await updateContestEntry({
        path: { contestId, entryId },
        body,
      });

      return response.data.entry;
    },
    onMutate: () => {
      logger.debug(
        {
          action: 'contestEntry.saveDetails.started',
          data: {
            contestId,
            entryId,
          },
        },
        'Starting contest entry detail save',
      );
    },
    onSuccess: () => {
      logger.info(
        {
          action: 'contestEntry.saveDetails.succeeded',
          data: {
            contestId,
            entryId,
          },
        },
        'Saved contest entry details',
      );
    },
    invalidates: [
      ...entryReads,
      selectionStateQueryKey,
    ],
    onError: (error) => {
      const payload = {
        action: 'contestEntry.saveDetails.failed',
        data: {
          contestId,
          entryId,
        },
        err: error,
      };

      if (error instanceof ApiError) {
        logger.warn(payload, 'Contest entry detail save was rejected');
      } else {
        logger.error(payload, 'Contest entry detail save failed unexpectedly');
      }
    },
  });

  // One pick at a time, by the field row's id (#1259): a held golfer is unselected, anyone else
  // selected. The page shows the change at once, takes the server's answer about that one entry
  // into what it shows, and reads nothing again; a refusal puts the page back as it was.
  const pickChangeMutation = useInvalidatingMutation({
    mutationFn: async ({ participantId, isSelected }: PickChange) => {
      const path = { contestId, entryId, sportEventParticipantId: participantId };
      const response = isSelected
        ? await unselectContestPick({ path })
        : await selectContestPick({ path });

      return response.data;
    },
    onMutate: async ({ participantId, isSelected }) => {
      logger.debug(
        {
          action: 'contestEntry.pickChange.started',
          data: {
            contestId,
            entryId,
            participantId,
            isSelected,
          },
        },
        'Starting contest pick change',
      );
      await queryClient.cancelQueries({ queryKey: selectionStateQueryKey });
      const previousSelectionState = queryClient.getQueryData<SelectionState>(selectionStateQueryKey);

      if (previousSelectionState) {
        const lineupRules = lineupRulesFor(previousSelectionState.contestType);
        queryClient.setQueryData<SelectionState>(
          selectionStateQueryKey,
          lineupRules.applySelection(previousSelectionState, participantId, entryId),
        );
      }

      return { previousSelectionState };
    },
    onSuccess: (change) => {
      logger.info(
        {
          action: 'contestEntry.pickChange.succeeded',
          data: {
            contestId,
            entryId,
            entryStatus: change.entryStatus,
          },
        },
        'Changed contest pick',
      );
      queryClient.setQueryData<SelectionState>(
        selectionStateQueryKey,
        (current) => (current ? mergePickChange(current, change) : current),
      );
      // A pick can send a submitted entry back to draft, which the contest's entry lists and
      // counts show. Those reads are marked stale for the next page that shows them, and none is
      // read again here: this page already shows what changed.
      void refreshAfterWrite(
        queryClient,
        entryReads,
        { refetchType: 'none' },
      );
    },
    invalidates: [],
    onError: (error, { participantId }, context) => {
      if (context?.previousSelectionState) {
        queryClient.setQueryData<SelectionState>(selectionStateQueryKey, context.previousSelectionState);
      }
      const payload = {
        action: 'contestEntry.pickChange.failed',
        data: {
          contestId,
          entryId,
          participantId,
        },
        err: error,
      };

      if (error instanceof ApiError) {
        logger.warn(payload, 'Contest pick change was rejected');
      } else {
        logger.error(payload, 'Contest pick change failed unexpectedly');
      }
    },
  });

  // Submitting is what makes the entry count (#481), one event's picks at a time (#713); the
  // server refuses an incomplete lineup. The name and tiebreaker that changed go with it: all of it is saved, or none (#4313).
  const submitEntryMutation = useInvalidatingMutation({
    mutationFn: async (sportEventId: string) => {
      // Submitted on the event's entry slot (#2016).
      const contestSeasonSlotId = entrySlotIdOfEvent(contest, sportEventId) ?? '';
      const { name: entryName, ...changed } = changedDetails();
      const response = await submitContestEntry({ path: { contestId, entryId, contestSeasonSlotId }, body: { ...changed, ...(entryName !== undefined && { entryName }) } });
      return response.data;
    },
    onSuccess: (selectionState) => {
      logger.info(
        {
          action: 'contestEntry.submit.succeeded',
          data: { contestId, entryId },
        },
        'Submitted contest entry',
      );
      queryClient.setQueryData<SelectionState>(selectionStateQueryKey, selectionState);
    },
    invalidates: [
      ...entryReads,
    ],
    onError: (error) => {
      const payload = {
        action: 'contestEntry.submit.failed',
        data: { contestId, entryId },
        err: error,
      };

      if (error instanceof ApiError) {
        logger.warn(payload, 'Contest entry submit was rejected');
      } else {
        logger.error(payload, 'Contest entry submit failed unexpectedly');
      }
    },
  });

  const participantNoun = contestRosterParticipantNoun(contest);
  // The contest's tiebreaker, the API's (#2018): a golf entry's winning score, none for a race,
  // whose entries submit without one.
  const tiebreaker = entryTiebreakerUi(selectionState.tiebreaker);
  const isRandomDraw = contest.contestType === ContestType.RANDOM_DRAW;
  const shownEventId = selectionState.sportEventId;
  // The entry's name and tiebreaker are the contest's: they lock when its first event starts. A
  // random draw closes entries when it deals, even though the contest stays open until tee-off.
  // Whether the entry's name and tiebreaker can still change is the API's answer (#2881).
  const detailsEditable = contest.entriesOpen;
  // The shown event's picks are its own (#713): open while the API's selection state says they
  // are (#2633: `acceptsPicks`, the rule the pick writes check, which a dealt draw closes). The API
  // locks at the contest's covered slot, not the event's first (#3129), so the room trusts it alone.
  const isEditable = selectionState.acceptsPicks;
  const entryStatus = roomEntryStatus(contest, savedEntry, selectionState);
  const isSubmitted = entryStatus === ContestEntryStatus.SUBMITTED;
  const completionStats = getCompletionStats(selectionGroups);
  const lineupComplete =
    completionStats.requiredSelections > 0
    && completionStats.totalSelections >= completionStats.requiredSelections;
  const selectedTiebreakerValue =
    formText().parse(tiebreakerDraft).length > 0
      ? Number.parseInt(formText().parse(tiebreakerDraft), 10)
      : null;
  const hasSelectedTiebreaker =
    tiebreaker !== null
    && selectedTiebreakerValue !== null
    && Number.isFinite(selectedTiebreakerValue)
    && tiebreaker.options.includes(selectedTiebreakerValue);
  const isBudget = contest.contestType === ContestType.BUDGET_PICK;
  const lineupSummary = selectionState.lineupSummary ?? null;
  const submitBlockedReason = lineupRulesFor(selectionState.contestType).submitBlockedReason(selectionState);
  const finalSubmitDisabled =
    !isEditable
    || !lineupComplete
    || submitBlockedReason !== null
    || (tiebreaker !== null && detailsEditable && !hasSelectedTiebreaker)
    || saveEntryDetailsMutation.isPending
    || submitEntryMutation.isPending
    || pickChangeMutation.isPending
    || isRoomPickOnItsWay;

  // A refusal stays on the page: the mutation's own error state shows the reason.
  async function submitEntry() {
    saveEntryDetailsMutation.reset();
    try {
      await submitEntryMutation.mutateAsync(shownEventId);
    } catch {
      return;
    }
    void navigate(buildLeagueContestPath(leagueCode, contestId));
  }

  const isDraftChanged = editedEntryName !== null || editedTiebreaker !== null;
  // Saves the name and tiebreaker alone, once the entry is submitted and they change.
  async function saveEntryDetails() {
    submitEntryMutation.reset();
    try {
      await saveEntryDetailsMutation.mutateAsync();
    } catch {
      // The mutation's own error shows on the card.
    }
  }

  // What still blocks Submit, in the order the entry would fix it.
  const submitHint = !lineupComplete
    ? displayString('page.contests.rosterPickFullLineup')
    : submitBlockedReason ?? (tiebreaker !== null && detailsEditable && !hasSelectedTiebreaker ? displayString('page.contests.rosterChooseTiebreaker') : null);
  // Picks come first, then the entry's name, its tiebreaker and the one Submit for all of it.
  const showFinish = isRandomDraw ? detailsEditable : detailsEditable || isEditable || tiebreaker !== null;

  const errorText = (error: Error | null, fallback: string) => (error
    ? extractErrorMessage(error, { fallback })
    : null);
  const finishError = (submitEntryMutation.isError ? errorText(submitEntryMutation.error, displayString('page.contests.rosterSubmitFailed')) : null)
    ?? (saveEntryDetailsMutation.isError ? errorText(saveEntryDetailsMutation.error, displayString('page.contests.rosterSaveFailed')) : null);
  const isFinishing = saveEntryDetailsMutation.isPending || submitEntryMutation.isPending;
  const finishAction = isRandomDraw
    ? editedEntryName !== null && formText().parse(entryNameDraft) !== (selectionState.selectedEntryName ?? '') ? {
      disabled: !formText().parse(entryNameDraft) || isFinishing,
      isBusy: isFinishing,
      label: displayString('page.contests.entrySave'),
      onClick: () => void saveEntryDetails(),
      testId: 'contest-entry-save',
    } : null
    : isEditable && !isSubmitted ? {
      disabled: finalSubmitDisabled,
      isBusy: isFinishing,
      label: displayString('page.contests.rosterSubmit'),
      onClick: () => void submitEntry(),
      testId: 'contest-entry-submit',
    } : detailsEditable && isDraftChanged ? {
      disabled: !formText().parse(entryNameDraft) || isFinishing,
      isBusy: isFinishing,
      label: displayString('page.contests.entrySave'),
      onClick: () => void saveEntryDetails(),
      testId: 'contest-entry-save',
    } : null;

  return (
    <>
      <ContestEventSwitcher
        describe={(sportEvent) => enumLabel(
          'ContestEntryStatus',
          sportEvent.sportEventId === shownEventId ? entryStatus : entryEventStatus(savedEntry, contest, sportEvent.sportEventId),
        )}
        events={contest.sportEvents}
        onChange={onChangeEvent}
        testId="contest-entry-event-switcher"
        value={shownEventId}
      />

      <StatStrip
        items={isRandomDraw
          ? drawProgressItems({ noun: participantNoun, rosterSize: selectionState.rosterSize })
          : rosterProgressItems({ isBudget, isEditable, lineupSummary, selectionGroups })}
        testId="contest-entry-progress"
      />

      <RosterContestEntryLineupSection
        drawRosterSize={isRandomDraw ? selectionState.rosterSize : null}
        expandedGroupId={expandedGroupId}
        groupToggleRefs={groupToggleRefs}
        howToPlay={isEditable && !isRandomDraw ? {
          help: isBudget
            ? displayString('page.contests.rosterBudgetHelp', { participants: participantNoun.many })
            : displayString('page.contests.rosterTieredHelp', { participants: participantNoun.many }),
          link: { label: displayString('page.contests.entryHowToPlay'), to: buildHowToPlayFormatPath(contest.sportUrlSegment, contest.contestType) },
        } : null}
        isBudget={isBudget}
        isBusy={pickChangeMutation.isPending}
        isEditable={isEditable}
        lineupSummary={lineupSummary}
        noun={participantNoun}
        onExpandGroup={setExpandedGroupId}
        onPick={(change) => pickChangeMutation.mutateAsync(change)}
        picksSaved={isEditable && !isBudget && !isRandomDraw ? <PicksSavedLine testId="contest-entry-picks-saved" write={selectRoomPickWrite} /> : undefined}
        pickError={pickChangeMutation.isError ? errorText(pickChangeMutation.error, displayString('page.contests.rosterSaveFailed')) : null}
        selectionGroups={selectionGroups}
        sport={contest.sport}
        tierPressOf={(participant, isSelected) => ({
          pick: roomPick({ contestId, entryId }, { sportEventParticipantId: participant.sportEventParticipantId, isSelected }, selectionParticipantLabel(participant)),
        })}
      />

      {showFinish ? (
        <EntryFinishCard
          action={finishAction}
          error={finishError}
          errorTestId="contest-entry-submit-error"
          name={detailsEditable ? { disabled: isFinishing, onChange: setEntryNameDraft, testId: 'contest-entry-name-input', value: entryNameDraft } : null}
          status={isRandomDraw
            ? displayString('page.contests.rosterDrawPicksForYou')
            : isEditable ? entryFinishStatus({ closes, hint: submitHint, isSubmitted }) : enumLabel('ContestEntryStatus', entryStatus)}
          statusTestId="contest-entry-finish-status"
          testId="contest-entry-finish"
          nameOnly={isRandomDraw}
        >
          {tiebreaker && !isRandomDraw && detailsEditable ? (
            <TiebreakerField
              disabled={isFinishing}
              onChange={setTiebreakerDraft}
              tiebreaker={tiebreaker}
              value={hasSelectedTiebreaker ? String(selectedTiebreakerValue) : ''}
            />
          ) : null}
          {tiebreaker && !isRandomDraw && !detailsEditable ? (
            <Text as="p" data-testid="contest-entry-readonly-tiebreaker" variant="meta">
              {selectionState.tiebreakerValue === null || selectionState.tiebreakerValue === undefined
                ? displayString('page.contests.entryNoTiebreaker')
                : displayString('page.contests.rosterTiebreaker', { value: tiebreaker.describe(selectionState.tiebreakerValue) })}
            </Text>
          ) : null}
        </EntryFinishCard>
      ) : null}
    </>
  );
}
