import type { ContestDetailDto } from '@/lib/api';
import { Button } from '@/features/shared/ui';
import type { StartEntryAction } from './start-entry-action';
import { useStartEntryPress } from './use-start-entry';

/**
 * Make your picks / Create another entry (#1739): starts a new entry for the viewer's team and
 * opens its pick screen at once, so the button never lands on the contest page. A refusal, such
 * as the team's entry limit, shows in the app message and the viewer stays where they are. For a
 * row that still draws its own buttons; a slot that takes actions as data takes `useStartEntry`'s.
 */
export function StartEntryButton({
  action,
  contest,
  label,
  leagueCode,
  size,
  testId,
  variant,
}: {
  /** Which way in it is, which the browser spec compares with what the API allows: `firstEntryAction` for a first entry. */
  action: StartEntryAction;
  /** The contest the entry is started in. */
  contest: Pick<ContestDetailDto, 'id'>;
  /** The button's words, which follow the action and where it stands. */
  label: string;
  leagueCode: string;
  size?: 'sm';
  testId: string;
  /** `secondary` beside another action, such as Add entry beside Edit picks on League Home; `inverse` beside it on a navy hero. */
  variant?: 'inverse' | 'secondary';
}) {
  const press = useStartEntryPress(contest.id, leagueCode);

  return (
    <Button
      action={press}
      data-action={action}
      data-testid={testId}
      size={size}
      variant={variant}
    >
      {label}
    </Button>
  );
}
