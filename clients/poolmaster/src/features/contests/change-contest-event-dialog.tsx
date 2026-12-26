import { eventNameLabel, displayString } from '@poolmaster/contract/display-strings';
import { ContestOpening } from '@poolmaster/contract';
import { useEffect, useMemo, useState } from 'react';
import { setContestCoverage, type ContestOfferingDto, type SportEventDto } from '@/lib/api';
import { ApiError, extractErrorMessage } from '@/lib/errors';
import { getLogger } from '@/lib/logger';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { ConfirmDialog, FormField, QueryState, Select, formatDateDisplay, showToast, useDisplayPreferences } from '@/features/shared/ui';
import { useContestOfferingsQuery } from './use-contest-offerings-query';
import { leagueContestReads } from './use-league-contests-query';
import { contestReads } from './use-contest-query';
import { managedContestReads } from './use-managed-contest-query';

/**
 * "Change event": moves a contest still in Set up to another start of its contest type in its
 * Season (#2014, #2634), for a commissioner who built it on the wrong event or the wrong week of
 * one. It offers what Create contest offers for the contest's template: the league's open
 * offerings, each an event and the slot it starts at, so a season played as one event can move to
 * another of its weeks. The server resolves what the contest covers again from its template, as at
 * create; once the contest opens, what it covers is fixed.
 */
export function ChangeContestEventDialog({
  contestId,
  currentEvent,
  leagueCode,
  currentStartingSlotId,
  leagueId,
  onOpenChange,
  open,
  templateId,
}: {
  contestId: string;
  /** The event the contest covers now; the starts offered are of its Season. */
  currentEvent: SportEventDto;
  /** The Season slot the contest starts at now (its first covered slot): the one start not offered. */
  currentStartingSlotId: string | null;
  leagueCode: string;
  leagueId: string;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  /** The contest's template: only its offerings are starts the contest can move to. */
  templateId: string;
}) {
  const logger = useMemo(() => getLogger().child({ feature: 'change-contest-event-dialog' }), []);
  const displayPreferences = useDisplayPreferences();
  const [chosenId, setChosenId] = useState('');
  // Read once the dialog opens: the league's offerings in the contest's sport, shared with Create contest.
  const offeringsQuery = useContestOfferingsQuery(open ? leagueId : undefined, currentEvent.sport);
  useEffect(() => {
    if (offeringsQuery.isError) {
      logger.warn({ action: 'contest.event.change.offerings.load.failed', data: { leagueCode, contestId }, err: offeringsQuery.error }, 'Change event dialog failed to load the league\'s offerings');
    }
  }, [contestId, offeringsQuery.error, offeringsQuery.isError, leagueCode, logger]);

  const changeMutation = useInvalidatingMutation({
    mutationFn: async (offering: ContestOfferingDto) => {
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
        const chosen = offeringsQuery.data?.offerings.find((offering) => offering.startingSlotId === chosenId);
        if (chosen !== undefined) void changeMutation.mutateAsync(chosen).catch(() => undefined);
      }}
      // Opened from outside the dialog, so the one change it reports is a close (Escape).
      onOpenChange={closeDialog}
      open={open}
      pendingLabel={displayString('page.contests.changeEventChanging')}
      testId="contest-change-event-dialog"
      title={displayString('page.contests.changeEvent')}
    >
      <QueryState loading={displayString('page.contests.changeEventLoading')} query={offeringsQuery} testId="contest-change-event-events">
        {({ offerings }) => (
          <FormField help={displayString('page.contests.changeEventHelp')} label={displayString('page.contests.changeEventLabel')}>
            <Select
              data-testid="contest-change-event-select"
              onChange={(event) => setChosenId(event.target.value)}
              value={chosenId}
            >
              <option value="">{displayString('page.contests.changeEventChoose')}</option>
              {/* The contest type's starts in the contest's Season that can open now, in the API's order. */}
              {offerings
                .filter((offering) => offering.templateId === templateId
                  && offering.sportLeagueSeasonId === currentEvent.sportLeagueSeasonId
                  && offering.opening === ContestOpening.OPEN)
                .map((offering) => (
                  <option
                    disabled={offering.startingSlotId === currentStartingSlotId}
                    key={offering.startingSlotId}
                    value={offering.startingSlotId}
                  >
                    {offering.startsAt === null ? offering.label : `${offering.label} · ${formatDateDisplay(offering.startsAt, displayPreferences)}`}
                  </option>
                ))}
            </Select>
          </FormField>
        )}
      </QueryState>
    </ConfirmDialog>
  );
}
