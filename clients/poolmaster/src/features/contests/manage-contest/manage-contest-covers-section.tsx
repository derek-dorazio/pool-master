import { displayString, slotLabel } from '@poolmaster/contract/display-strings';
import { DateDisplay, SectionCard, SectionRow, SectionRows } from '@/features/shared/ui';
import type { ContestDetailDto } from '@/lib/api';
import { eventOfSlot } from '../contest-events';

/** Every slot of a contest that covers more than one, in play order. */
export function ManageContestCoversSection({ contest }: { contest: ContestDetailDto }) {
  if (contest.coveredSlots.length < 2) return null;
  return (
    <SectionCard help={displayString('page.contests.manageSetAtCreation')} testId="manage-contest-slot-list" title={displayString('page.contests.manageCoversInOrder')}>
      <SectionRows>
        {contest.coveredSlots.map((slot, index) => {
          const slotEvent = eventOfSlot(contest, slot);
          return (
            <SectionRow
              facts={slotEvent ? <DateDisplay tone="inherit" value={slot.startsAt ?? slotEvent.startDate} /> : undefined}
              key={slot.seasonSlotId}
              name={slotLabel(slot)}
              testId={`manage-contest-slot-${slot.seasonSlotId}`}
              value={index + 1}
            />
          );
        })}
      </SectionRows>
    </SectionCard>
  );
}
