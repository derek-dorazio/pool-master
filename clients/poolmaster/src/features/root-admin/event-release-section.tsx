import { ReleaseCheckHold } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { actionOf, SectionCard, SectionRow, SectionRows, SectionStack, StatusBadge } from '@/features/shared/ui';
import {
  getEventOptions,
  listContestEventsQueryKey,
  releaseEventMutation,
  type GetEventResponse,
  type ReleaseCheckDto,
  type SportEventDto,
  type SportEventOverviewDto,
} from '@/lib/api';
import { readsOf } from '@/lib/api-reads';
import { apiWrite, askedConsequence } from '@/lib/api-writes';
import { eventReleaseText, releaseCheckText } from './event-release-text';
import { leagueEventOverviewReads } from './use-sport-league-page';
import { eventWriteKeys } from './use-sport-event';

const releaseWrite = apiWrite(releaseEventMutation, {
  invalidates: (_answer, { path }) => [
    ...eventWriteKeys(path.eventId),
    ...leagueEventOverviewReads(),
    // A released event can now take contests: every league's Create contest list.
    readsOf(listContestEventsQueryKey),
  ],
  asks: {
    title: () => displayString('page.rootAdmin.eventReleaseAsk'),
    // The event is read again each time the question opens, and says what its release will do (#3300).
    consequence: askedConsequence({
      read: ({ path }: { path: { eventId: string } }) => ({
        ...getEventOptions({ path }),
        select: ({ event }: GetEventResponse) => event.releaseConsequence,
      }),
      words: (consequence) => (consequence === null
        ? { lead: displayString('page.rootAdmin.eventReleaseGone'), notOffered: displayString('page.rootAdmin.eventReleaseGoneNext') }
        : { lead: eventReleaseText(consequence) }),
    }),
    confirmLabel: displayString('page.rootAdmin.eventReleaseConfirm'),
    cancelLabel: displayString('page.rootAdmin.eventReleaseKeep'),
  },
  refused: { fallback: displayString('page.rootAdmin.eventReleaseNotSaved') },
  log: { feature: 'root-admin-event-settings', action: 'event.release' },
});

/**
 * How a draft event is released: on its own or by hand, when it is tried and what the last try
 * found, then every ready check the API judged, each with why it failed or what it passed on, and
 * the releases it does not hold. Release now is there only while the API offers the release.
 */
export function EventReleaseSection({ checks, event, overview }: { checks: readonly ReleaseCheckDto[]; event: SportEventDto; overview: SportEventOverviewDto }) {
  const lastTry = event.lastAutoReleaseCheck;
  return (
    <SectionCard
      help={displayString('page.rootAdmin.eventReleaseHelp')}
      testId="root-admin-event-release-section"
      title={displayString('page.rootAdmin.eventRelease')}
      trailing={event.releaseConsequence === null ? [] : [actionOf.runs({
        label: displayString('page.rootAdmin.eventReleaseNow'),
        action: { write: releaseWrite, request: { path: { eventId: event.id } } },
        testId: 'root-admin-event-release-now',
      })]}
    >
      <SectionStack>
        <SectionRows>
          <SectionRow
            layout="setting"
            name={displayString('page.rootAdmin.eventReleaseMode')}
            testId="root-admin-event-release-mode"
            value={{ kind: 'text', text: enumLabel('SportEventReleaseMode', overview.releaseMode) }}
          />
          {overview.releaseAt === null ? null : (
            <SectionRow
              layout="setting"
              name={displayString('page.rootAdmin.eventReleaseTries')}
              testId="root-admin-event-release-tries"
              value={{ kind: 'labelledDate', label: displayString('page.rootAdmin.eventReleaseHourlyFrom'), value: overview.releaseAt }}
            />
          )}
          <SectionRow
            layout="setting"
            name={displayString('page.rootAdmin.eventReleaseLastTry')}
            testId="root-admin-event-release-last-try"
            {...(lastTry === null
              ? { valueNone: displayString('page.rootAdmin.eventReleaseNeverTried') }
              : { value: { kind: 'labelledDate' as const, label: enumLabel('AutoReleaseCheckOutcome', lastTry.outcome), value: lastTry.checkedAt } })}
          />
        </SectionRows>
        <SectionRows>
          {checks.map((check) => (
            <SectionRow
              aside={(
                <StatusBadge tone={check.passed ? 'success' : 'danger'}>
                  {displayString(check.passed ? 'page.rootAdmin.releaseCheckPassed' : 'page.rootAdmin.releaseCheckFailed')}
                </StatusBadge>
              )}
              facts={releaseCheckText(check, event.sport)}
              key={check.key}
              name={enumLabel('ReleaseCheckKey', check.key)}
              note={HOLD_NOTES[check.holds]}
              testId={`root-admin-event-release-check-${check.key}`}
            />
          ))}
        </SectionRows>
      </SectionStack>
    </SectionCard>
  );
}

/** What a check's row notes of the releases it holds: nothing for one that holds them all, the usual case. */
const HOLD_NOTES: Record<ReleaseCheckHold, string | undefined> = {
  [ReleaseCheckHold.EVERY_RELEASE]: undefined,
  [ReleaseCheckHold.AUTOMATIC_RELEASE]: enumLabel('ReleaseCheckHold', ReleaseCheckHold.AUTOMATIC_RELEASE),
  [ReleaseCheckHold.NOTHING]: enumLabel('ReleaseCheckHold', ReleaseCheckHold.NOTHING),
};
