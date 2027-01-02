import { enumLabel } from '@poolmaster/contract/display-strings';
import { AutoReleaseCheckOutcome, ReleaseCheckHold } from '@poolmaster/contract';
import { Check, X } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { listContestEventsQueryKey, releaseEvent, type SportEventDto, type SportEventOverviewDto } from '@/lib/api';
import {
  ConfirmDialog,
  formatDateTimeDisplay,
  LoadingState,
  ReadOnlyDetailModal,
  SectionRow,
  SectionRows,
  useDisplayPreferences,
} from '@/features/shared/ui';
import { extractErrorMessage } from '@/lib/errors';
import { getLogger } from '@/lib/logger';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { readsOf } from '@/lib/api-reads';
import { sportEventQueryOptions } from '@/features/contests/use-contest-schedule';
import { eventWriteKeys } from './use-sport-event';
import { releaseCheckValueText, releaseTriesText } from './event-release-checks-text';
import { EVENT_RELEASE_WORDS, eventReleaseText } from './event-release-text';
import { leagueEventOverviewReads } from './use-sport-league-page';

const logger = getLogger().child({ feature: 'root-admin-event-release' });

/**
 * The header's Release chip opens this (#1890): how the draft event is released, when automatic
 * release tries and what its last try found, then each ready check with ✓ or ✗ and its value.
 * Each check says which releases it holds (#2049): a check that holds only the automatic release,
 * or a warning that holds none, is noted. Release now asks first, and is off while a check that
 * holds every release still fails. Its confirm reads the event again when it opens and says what
 * the release will do in the API's own words (#3300), and cannot be confirmed until that read is
 * in or when it no longer offers the release.
 */
export function EventReleaseChecksDialog({
  event,
  onClose,
  overview,
}: {
  event: SportEventDto;
  onClose: () => void;
  overview: SportEventOverviewDto | undefined;
}) {
  const preferences = useDisplayPreferences();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const queryClient = useQueryClient();
  const eventKey = sportEventQueryOptions(event.id).queryKey;
  // The event read carries the release's consequence: it is read again each time the confirm opens.
  // This observer only watches that read (it never fetches), so a failed re-read disables the
  // confirm rather than leaving the last answer's consequence to enable it.
  const eventRead = useQuery({ ...sportEventQueryOptions(event.id), enabled: false });
  const isReading = eventRead.isFetching;
  const readFailed = eventRead.isError;
  const consequence = event.releaseConsequence;
  const checks = event.releaseChecks ?? [];
  const lastTry = event.lastAutoReleaseCheck;

  const releaseMutation = useInvalidatingMutation({
    mutationFn: async () => {
      const response = await releaseEvent({ path: { eventId: event.id } });
      return response.data;
    },
    invalidates: [
      ...eventWriteKeys(event.id),
      ...leagueEventOverviewReads(),
      // A released event can now take contests: every office league's Create contest list.
      readsOf(listContestEventsQueryKey),
    ],
    onSuccess: () => {
      logger.info({ action: 'event.release.succeeded', data: { eventId: event.id } }, 'Released event for contests');
      setConfirmOpen(false);
      onClose();
    },
    onError: (error) => {
      logger.warn({ action: 'event.release.failed', data: { eventId: event.id }, err: error }, 'Event release was rejected');
    },
  });

  const openConfirm = () => {
    releaseMutation.reset();
    setConfirmOpen(true);
    void queryClient.invalidateQueries({ queryKey: eventKey });
  };

  return (
    <>
      <ReadOnlyDetailModal
        action={{
          // The API offers the release only while it is allowed: its consequence is null otherwise.
          isDisabled: consequence === null,
          label: EVENT_RELEASE_WORDS.open,
          onClick: openConfirm,
          testId: 'root-admin-sport-event-release',
        }}
        detailContent={(
          <SectionRows>
            {checks.map((check) => (
              <SectionRow
                aside={check.passed
                  ? <Check aria-label="Passed" size={16} />
                  : <X aria-label="Failed" size={16} />}
                facts={releaseCheckValueText(check, event.sport)}
                key={check.key}
                name={enumLabel('ReleaseCheckKey', check.key)}
                note={check.holds === ReleaseCheckHold.EVERY_RELEASE ? undefined : enumLabel('ReleaseCheckHold', check.holds)}
                testId={`root-admin-event-release-check-${check.key}`}
              />
            ))}
          </SectionRows>
        )}
        details={[
          { id: 'mode', label: 'Release mode', value: overview === undefined ? '…' : enumLabel('SportEventReleaseMode', overview.releaseMode) },
          { id: 'tries', label: 'Tries', value: releaseTriesText(overview, preferences) },
          {
            id: 'lastTry',
            label: 'Last try',
            value: lastTry === null ? 'Never' : `${formatDateTimeDisplay(lastTry.checkedAt, preferences)} · ${lastTry.outcome === AutoReleaseCheckOutcome.HELD ? 'held' : 'released'}`,
          },
        ]}
        onCancel={onClose}
        onOpenChange={(open) => (open ? undefined : onClose())}
        open={!confirmOpen}
        testId="root-admin-event-release-checks"
        title="Release checks"
      />
      <ConfirmDialog
        cancelLabel={EVENT_RELEASE_WORDS.dismiss}
        confirmLabel={EVENT_RELEASE_WORDS.confirm}
        confirmTestId="root-admin-sport-event-release-confirm"
        description={(
          <span data-testid="root-admin-sport-event-release-consequence">
            {isReading
              ? <LoadingState size="plain" />
              : readFailed
                ? extractErrorMessage(eventRead.error, { fallback: EVENT_RELEASE_WORDS.readFailed })
                : consequence === null ? EVENT_RELEASE_WORDS.cannot : eventReleaseText(consequence)}
          </span>
        )}
        error={releaseMutation.isError
          ? extractErrorMessage(releaseMutation.error, { fallback: 'The release was rejected.' })
          : undefined}
        isConfirmDisabled={isReading || readFailed || consequence === null}
        isPending={releaseMutation.isPending}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={() => releaseMutation.mutate()}
        onOpenChange={(open) => !open && setConfirmOpen(false)}
        open={confirmOpen}
        pendingLabel={EVENT_RELEASE_WORDS.pending}
        testId="root-admin-sport-event-release-modal"
        title={EVENT_RELEASE_WORDS.title}
      />
    </>
  );
}
