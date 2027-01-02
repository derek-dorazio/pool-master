import { displayString } from '@poolmaster/contract/display-strings';
import { DateDisplay, FactValue, SectionRow, type StatusFact } from '@/features/shared/ui';

/**
 * One contest in a list (#1279), drawn the same way on the contests page, a cup, a championship
 * year and league home: its name, then its date (when it starts, or when it finished once it
 * has), what kind of contest it is and a note, with its status badge on the right and any figure
 * the list adds (entries, cup weight, a squad's place) beside it. The whole row opens `to`, or
 * nothing when the contest it names no longer exists (a crowned cup keeps its own record). It is
 * a `SectionRow`, so it sits in a section card's `SectionRows` and looks like every other row.
 * `isHighlighted` marks the contest the viewer came from: it is tinted and scrolled into view.
 */
export function ContestRow({
  completedAt = null,
  details,
  isHighlighted = false,
  name,
  note,
  startsAt,
  status,
  testId,
  to,
  trailing,
}: {
  /** When the contest finished; shown in place of its start once set. */
  completedAt?: string | null;
  /** What kind of contest it is, such as its format or sports league, after the date. */
  details?: string | null;
  /** The contest the viewer came from, tinted and scrolled into view. */
  isHighlighted?: boolean;
  name: string;
  /** A line about the contest for this list: who won it, why it doesn't count, the viewer's entry. */
  note?: string;
  /** When it starts, or null when it has no event yet. */
  startsAt: string | null;
  /** The status the API sent for this list, drawn as its badge. */
  status?: StatusFact | null;
  testId: string;
  /** Where the row goes; null for a contest that no longer exists. */
  to: string | null;
  /** The list's own figure, shown beside the status badge. */
  trailing?: string | null;
}) {
  const date = completedAt ? (
    <span data-testid={`${testId}-date`}>
      {displayString('page.contests.rowFinished')} <DateDisplay tone="inherit" timeStyle={null} value={completedAt} />
    </span>
  ) : startsAt ? (
    <span data-testid={`${testId}-date`}>
      {displayString('page.contests.rowStarts')} <DateDisplay tone="inherit" value={startsAt} />
    </span>
  ) : null;
  const facts = date || details ? (
    <span className="flex flex-wrap items-center gap-x-1">
      {date}
      {date && details ? <span aria-hidden="true">·</span> : null}
      {details}
    </span>
  ) : null;

  return (
    <SectionRow
      aside={status ? <FactValue fact={status} testId={`${testId}-status`} /> : undefined}
      facts={facts}
      isHighlighted={isHighlighted}
      name={name}
      note={note}
      testId={testId}
      to={to ?? undefined}
      value={trailing}
      valueTestId={`${testId}-trailing`}
    />
  );
}
