import { eventNameLabel, displayString } from '@poolmaster/contract/display-strings';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { listContestStartsOptions, setContestCoverage, type ContestStartDto, type SportEventDto } from '@/lib/api';
import { readWhenKnown } from '@/lib/api-reads';
import { ApiError, extractErrorMessage } from '@/lib/errors';
import { getLogger } from '@/lib/logger';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { ConfirmDialog, FormField, QueryState, Select, formatDateDisplay, showToast, useDisplayPreferences } from '@/features/shared/ui';
import { leagueContestReads } from './use-league-contests-query';
import { contestReads } from './use-contest-query';
import { managedContestReads } from './use-managed-contest-query';
import { contestStartReads } from './use-contest-offerings-query';

/**
 * "Change event": moves a contest still in Set up to another start of its contest type in its
 * Season (#2014, #2634), for a commissioner who built it on the wrong event or the wrong week of
 * one. It offers the API's starts for the contest (#3960), each an event and the slot it starts at,
 * so a season played as one event can move to another of its weeks, in the order given and none
 * filtered here. The server resolves what the contest covers again from its template, as at create;
 * once the contest opens, what it covers is fixed.
 */
export function ChangeContestEventDialog({
  contestId,
  currentEvent,
  leagueCode,
  leagueId,
  onOpenChange,
  open,
}: {
  contestId: string;
  /** The event the contest covers now, which the dialog names. */
  currentEvent: SportEventDto;
  leagueCode: string;
  leagueId: string;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  const logger = useMemo(() => getLogger().child({ feature: 'change-contest-event-dialog' }), []);
  const displayPreferences = useDisplayPreferences();
  const [chosenId, setChosenId] = useState('');
  // Read once the dialog opens: the starts the API says this contest can move to (#3960).
  const startsQuery = useQuery({
    ...readWhenKnown(listContestStartsOptions, open ? { path: { id: leagueId, contestId } } : null),
    retry: false,
  });
  // The starts on screen by the slot each starts at, which the select's value names.
  const startsBySlot = useMemo(() => new Map((startsQuery.data?.starts ?? []).map((start) => [start.startingSlotId, start])), [startsQuery.data]);
  useEffect(() => {
    if (startsQuery.isError) {
      logger.warn({ action: 'contest.event.change.starts.load.failed', data: { leagueCode, contestId }, err: startsQuery.error }, 'Change event dialog failed to load the contest\'s starts');
    }
  }, [contestId, startsQuery.error, startsQuery.isError, leagueCode, logger]);

  const changeMutation = useInvalidatingMutation({
    mutationFn: async (offering: ContestStartDto) => {
      await setContestCoverage({
        path: { id: leagueId, contestId },
        body: { sportEventIds: [offering.sportEventId], startingSlotId: offering.startingSlotId },
      });
    },
    onSuccess: (_data, offering) => {
      logger.info({ action: 'contest.event.change.succeeded', data: { leagueCode, contestId, sportEventId: offering.sportEventId, startingSlotId: offering.startingSlotId } }, 'Changed contest event');
      setChosenId('');
      onOpenChange(false);
      showToast({ title: displayString('page.contests.changeEventDone'), tone: 'success' });
    },
    invalidates: [
      ...contestStartReads(leagueId),
      ...leagueContestReads(leagueId),
      ...contestReads(contestId),
      ...managedContestReads(contestId),
    ],
    onError: (error) => {
      const payload = { action: 'contest.event.change.failed', data: { leagueCode, contestId }, err: error };
      if (error instanceof ApiError) {
        logger.warn(payload, 'Contest event change was rejected');
      } else {
        logger.error(payload, 'Contest event change failed unexpectedly');
      }
    },
  });

  function closeDialog() {
    if (!changeMutation.isPending) {
      changeMutation.reset();
      setChosenId('');
      onOpenChange(false);
    }
  }

  return (
    <ConfirmDialog
      confirmLabel={displayString('page.contests.changeEvent')}
      description={displayString('page.contests.changeEventDescription', { event: eventNameLabel(currentEvent) })}
      error={changeMutation.isError
        ? extractErrorMessage(changeMutation.error, {
          context: ['contestEvents', 'contestSetup'],
          fallback: displayString('page.contests.changeEventFailed'),
        })
        : null}
      isConfirmDisabled={chosenId === ''}
      isPending={changeMutation.isPending}
      onCancel={closeDialog}
      onConfirm={() => {
        const chosen = startsBySlot.get(chosenId);
        if (chosen !== undefined) void changeMutation.mutateAsync(chosen).catch(() => undefined);
      }}
      // Opened from outside the dialog, so the one change it reports is a close (Escape).
      onOpenChange={closeDialog}
      open={open}
      pendingLabel={displayString('page.contests.changeEventChanging')}
      testId="contest-change-event-dialog"
      title={displayString('page.contests.changeEvent')}
    >
      <QueryState loading={displayString('page.contests.changeEventLoading')} query={startsQuery} testId="contest-change-event-events">
        {({ starts }) => (
          <FormField help={displayString('page.contests.changeEventHelp')} label={displayString('page.contests.changeEventLabel')}>
            <Select
              data-testid="contest-change-event-select"
              onChange={(event) => setChosenId(event.target.value)}
              value={chosenId}
            >
              <option value="">{displayString('page.contests.changeEventChoose')}</option>
              {/* The API's starts for the contest, in its order; the current one is shown, not offered. */}
              {starts.map((start) => (
                <option
                  disabled={start.isCurrent}
                  key={start.startingSlotId}
                  value={start.startingSlotId}
                >
                  {start.startsAt === null ? start.label : `${start.label} · ${formatDateDisplay(start.startsAt, displayPreferences)}`}
                </option>
              ))}
            </Select>
          </FormField>
        )}
      </QueryState>
    </ConfirmDialog>
  );
}
