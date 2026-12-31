import { displayString } from '@poolmaster/contract/display-strings';
import type { ReactNode } from 'react';
import type { WriteRequest } from '@/lib/api-writes';
import { LockedChoice, PickChoice, type PickAction } from '@/features/shared/ui';

/** What a press on a game's side does: the pick it saves, or a setup preview's trial, which saves nothing. */
export type GameSidePress<TAnswer, TRequest, TShown = undefined> = { pick: PickAction<TAnswer, TRequest, TShown>; trial?: undefined } | { pick?: undefined; trial: { choose: () => void; isHeld: boolean } };

/**
 * A game's side on a pick screen (#1278): a team in a pick'em or survivor game. It draws what is
 * inside the shared `PickChoice`, which owns the press, the save and the refusal. A survivor team
 * the entry used in another week says when ("Used · Week 11", #1757) and cannot be picked.
 */
export function PickOption<TAnswer, TRequest extends WriteRequest, TShown = undefined>({
  children,
  isPicked,
  press,
  usedIn = null,
  testId,
}: {
  /** What the choice is: the team's name, with its spread when the pool has one. */
  children: ReactNode;
  isPicked: boolean;
  press: GameSidePress<TAnswer, TRequest, TShown>;
  /** The week a survivor entry picked the team in, such as "Week 11", so cannot pick it again; null for a team not used. */
  usedIn?: string | null;
  testId: string;
}) {
  return (
    <PickChoice
      isChosen={isPicked}
      testId={testId}
      unavailable={usedIn === null ? undefined : displayString('page.contests.optionUsed', { where: usedIn })}
      {...press}
    >
      {children}
    </PickChoice>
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
