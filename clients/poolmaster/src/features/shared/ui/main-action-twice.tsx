import { useRef, type ReactNode, type RefObject } from "react";
import { Button } from "./action-button";
import { ActionData, type ActionInMenu, type DrawnAction } from "./action-data";
import { Button as BaseButton, LinkButton, type ButtonPlacement } from "./button";
import { cn } from "./class-names";
import { HELD } from "./held-button";
import { StickyActionBar } from "./sticky-action-bar";

/** Where the row of actions sits: at the end of a card, the main one last, or under a hero's words, the main one first. */
type RowPlace = "cardEnd" | "hero";

/**
 * A page frame's actions, the main one drawn twice: in their row, and alone in the phone's bar
 * while the row is out of view. The page states it once. Internal to shared UI, for the frames that bring the
 * bar (`PublicInviteJoinPage`, `LandingPage`); the frame leaves the room under it.
 */
export function MainActionTwice({ actions, barTestId, place, rowTestId }: {
  /** In order of importance: the first is the main one. */
  actions: readonly ActionData[];
  barTestId: string;
  place: RowPlace;
  rowTestId?: string;
}) {
  const row = useRef<HTMLDivElement>(null);
  if (actions.length === 0) return null;
  const [main, ...others] = actions.map((action) => ActionData.drawnOf(action));
  const rest = (place === "cardEnd" ? others.reverse() : others).map((action) => <span className="contents" key={action.label}>{action.button({ isMain: false, size: "md" })}</span>);
  const given = { action: main, barTestId, place, rest, row, rowTestId };
  const { menu } = main;
  if (main.refusal === null && "useRun" in menu) return <RunningMain {...given} useRun={menu.useRun} />;
  return <MainInBothPlaces {...given} draw={(copy) => <StillButton action={main} {...copy} />} />;
}

type MainPlace = { action: DrawnAction; barTestId: string; place: RowPlace; rest: ReactNode; row: RefObject<HTMLDivElement | null>; rowTestId: string | undefined };
type Copy = { placement?: ButtonPlacement; testId: string | undefined };

/** The main action drawn twice: in its row, and in the phone's bar. */
function MainInBothPlaces({ action, barTestId, draw, place, rest, row, rowTestId }: MainPlace & { draw: (copy: Copy) => ReactNode }) {
  const main = draw({ testId: action.testId });
  return (
    <>
      <div className={cn("flex flex-wrap items-center gap-3", place === "cardEnd" ? "justify-end" : undefined)} data-testid={rowTestId} ref={row}>
        {place === "cardEnd" ? <>{rest}{main}</> : <>{main}{rest}</>}
      </div>
      <StickyActionBar testId={barTestId} watch={row}>
        {draw({ placement: { width: "full" }, testId: action.testId === undefined ? undefined : `${action.testId}-sticky` })}
      </StickyActionBar>
    </>
  );
}

/** A main action that goes or opens somewhere, or cannot be pressed now. */
function StillButton({ action: { label, menu, refusal }, placement, testId }: Copy & { action: DrawnAction }) {
  if (refusal) return <Button data-testid={testId} placement={placement} refusal={refusal}>{label}</Button>;
  if ("to" in menu) return <LinkButton data-testid={testId} placement={placement} state={menu.state} to={menu.to}>{label}</LinkButton>;
  return <Button data-testid={testId} onClick={"onSelect" in menu ? menu.onSelect : undefined} placement={placement}>{label}</Button>;
}

/** A main action that runs a write: one run behind both of its buttons, so it cannot be sent once from each. */
function RunningMain({ useRun, ...given }: MainPlace & { useRun: Extract<ActionInMenu, { useRun: unknown }>["useRun"] }) {
  const { isBusy, isHeld, press, question } = useRun({ onRunEnd: () => undefined });
  return (
    <>
      <MainInBothPlaces
        {...given}
        draw={({ placement, testId }) => (
          <BaseButton {...(isHeld ? HELD : null)} busy={isBusy} data-testid={testId} onClick={press} placement={placement}>{given.action.label}</BaseButton>
        )}
      />
      {question}
    </>
  );
}
