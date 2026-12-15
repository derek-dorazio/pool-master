import { displayString } from '@poolmaster/contract/display-strings';
import { Check } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button, LockedChoice, Text } from '@/features/shared/ui';

/**
 * One choice on a pick screen (#1278): a team in a pick'em, survivor or bracket game, or a pick'em
 * game's tie. Pressed and marked "Your pick" once it is the entry's pick; tapping it again does
 * nothing, since the other side is how a pick changes. A survivor team the entry used in another
 * week says when ("Used · Week 11", #1757), greyed, and cannot be picked.
 */
export function PickOption({
  children,
  isBusy,
  isPicked,
  usedIn = null,
  onPick,
  testId,
}: {
  /** What the choice is: the team's name, with its spread when the pool has one, or "Tie". */
  children: ReactNode;
  /** A pick is saving, so no other can start. */
  isBusy: boolean;
  isPicked: boolean;
  /** The week a survivor entry picked the team in, such as "Week 11", so cannot pick it again; null for a team not used. */
  usedIn?: string | null;
  onPick: () => void;
  testId: string;
}) {
  const isUsed = usedIn !== null;
  return (
    <Button
      aria-pressed={isPicked}
      data-testid={testId}
      data-used={isUsed || undefined}
      disabled={isBusy || isUsed}
      layout="row"
      onClick={() => {
        if (!isPicked) {
          onPick();
        }
      }}
      size="sm"
      variant={isPicked ? 'subtle' : 'secondary'}
    >
      <span className="min-w-0 flex-1">{children}</span>
      {isPicked ? <Check aria-label={displayString('page.contests.optionYourPick')} size={16} /> : null}
      {isUsed && !isPicked ? <Text tone="muted" variant="caption">{displayString('page.contests.optionUsed', { where: usedIn })}</Text> : null}
    </Button>
  );
}

/**
 * A choice once picks are locked: the same line as `PickOption`, no longer a button, marked
 * "Picked" when it was the entry's pick.
 */
export function PickedLine({ children, isPicked, testId }: { children: ReactNode; isPicked: boolean; testId: string }) {
  return (
    <LockedChoice chosenLabel={displayString('page.contests.optionPicked')} isChosen={isPicked} testId={testId}>
      {children}
    </LockedChoice>
  );
}
