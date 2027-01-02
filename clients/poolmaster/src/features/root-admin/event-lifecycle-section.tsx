import { displayString } from '@poolmaster/contract/display-strings';
import { actionOf, refusalOf, SectionCard, SectionRow, SectionRows } from '@/features/shared/ui';
import { updateEventMutation, type SportEventDto } from '@/lib/api';
import { apiWrite } from '@/lib/api-writes';
import { eventWriteKeys } from './use-sport-event';

const setLifecycleWrite = apiWrite(updateEventMutation, {
  invalidates: (_answer, { path }) => eventWriteKeys(path.eventId),
  refused: { fallback: displayString('page.rootAdmin.eventLifecycleNotSaved') },
  log: { feature: 'root-admin-event-settings', action: 'event.autoLifecycle.set' },
});

/** Whether the event follows its slots, what that means as it stands, and the one button that turns it over. */
export function EventLifecycleSection({ event }: { event: SportEventDto }) {
  const isOn = event.autoLifecycleEnabled;
  return (
    <SectionCard testId="root-admin-event-lifecycle" title={displayString('page.rootAdmin.eventLifecycle')}>
      <SectionRows>
        <SectionRow
          aside={actionOf.runs({
            label: displayString(isOn ? 'page.rootAdmin.eventLifecycleTurnOff' : 'page.rootAdmin.eventLifecycleTurnOn'),
            action: { write: setLifecycleWrite, request: { path: { eventId: event.id }, body: { autoLifecycleEnabled: !isOn } } },
            refusal: refusalOf('EventChangeRefusal', event.changeRefusal),
            testId: 'root-admin-event-lifecycle-toggle',
          })}
          facts={displayString(isOn ? 'page.rootAdmin.eventLifecycleOnMeans' : 'page.rootAdmin.eventLifecycleOffMeans')}
          layout="action"
          name={displayString(isOn ? 'page.rootAdmin.eventLifecycleOn' : 'page.rootAdmin.eventLifecycleOff')}
          testId="root-admin-event-lifecycle-row"
        />
      </SectionRows>
    </SectionCard>
  );
}
