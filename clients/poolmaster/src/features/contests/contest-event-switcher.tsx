import { eventNameLabel, slotLabel, displayString } from '@poolmaster/contract/display-strings';
import { FormField, formatDateDisplay, Select, useDisplayPreferences } from '@/features/shared/ui';
import type { ContestCoveredSlot, ContestEvent } from './contest-events';

/** What the switcher reads of an event, whichever answer lists it. */
type SwitcherEvent = Pick<ContestEvent, 'name' | 'sportEventId' | 'startDate' | 'weekName'>;

/**
 * Which of a contest's events a page shows (#713): an NFL pick'em has a week per event, and its
 * entry and leaderboard pages show one week at a time. A contest of one event has nothing to
 * switch, so this renders nothing for it.
 */
export function ContestEventSwitcher({
  describe,
  events,
  label = displayString('page.contests.switcherEvent'),
  onChange,
  testId,
  value,
}: {
  /** A short note after an event's name, such as whether this entry submitted it. */
  describe?: (sportEvent: SwitcherEvent) => string | null;
  events: readonly SwitcherEvent[];
  /** What the contest calls its events: a pick'em's are weeks. */
  label?: string;
  onChange: (sportEventId: string) => void;
  testId: string;
  value: string;
}) {
  const displayPreferences = useDisplayPreferences();
  if (events.length < 2) {
    return null;
  }

  return (
    <SwitcherSelect
      label={label}
      onChange={onChange}
      options={events.map((sportEvent) => ({
        value: sportEvent.sportEventId,
        words: [eventNameLabel(sportEvent), formatDateDisplay(sportEvent.startDate, displayPreferences), describe?.(sportEvent) || null],
      }))}
      testId={testId}
      value={value}
    />
  );
}

/**
 * Which week of a contest picked slot by slot a page shows (18.A0): each covered slot an event
 * plays is a week of its own, a ONE_EVENT season's week 5 as much as a weekly league's. Named by
 * the slot's label and its first kickoff (its event's start while none is placed). A contest of
 * one week has nothing to switch, so this renders nothing for it.
 */
export function ContestSlotSwitcher({
  describe,
  eventStartOf,
  label,
  onChange,
  slots,
  testId,
  value,
}: {
  /** A short note after a slot's name, such as whether this entry submitted it. */
  describe?: (slot: ContestCoveredSlot) => string | null;
  /** A slot's event's start, for a slot the sync has not placed yet. */
  eventStartOf: (slot: ContestCoveredSlot) => string | null;
  label: string;
  onChange: (contestSeasonSlotId: string) => void;
  slots: readonly ContestCoveredSlot[];
  testId: string;
  value: string;
}) {
  const displayPreferences = useDisplayPreferences();
  if (slots.length < 2) {
    return null;
  }

  return (
    <SwitcherSelect
      label={label}
      onChange={onChange}
      options={slots.map((slot) => {
        const startsAt = slot.startsAt ?? eventStartOf(slot);
        return {
          value: slot.contestSeasonSlotId,
          words: [slotLabel(slot), startsAt === null ? null : formatDateDisplay(startsAt, displayPreferences), describe?.(slot) ?? null],
        };
      })}
      testId={testId}
      value={value}
    />
  );
}

/** The one select both switchers draw: each choice's words, joined on one line. */
function SwitcherSelect({ label, onChange, options, testId, value }: {
  label: string;
  onChange: (value: string) => void;
  options: readonly { value: string; words: readonly (string | null)[] }[];
  testId: string;
  value: string;
}) {
  return (
    <div className="max-w-md">
      <FormField label={label}>
        <Select data-testid={testId} onChange={(event) => onChange(event.target.value)} value={value}>
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.words.filter((part) => part !== null).join(' · ')}
            </option>
          ))}
        </Select>
      </FormField>
    </div>
  );
}
