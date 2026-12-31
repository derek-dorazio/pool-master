import { useRef, type ReactNode } from "react";
import { Button, LinkButton, type ButtonPlacement } from "./button";
import { cn } from "./class-names";
import { FormPageRefusal } from "./form-page";
import { Heading } from "./heading";
import type { PrimaryAction } from "./primary-action";
import { StickyActionBar } from "./sticky-action-bar";
import { PanelCard } from "./tile";

/** A primary action that goes somewhere, such as Sign in: drawn as a link. */
type PrimaryLinkAction = Pick<PrimaryAction, "label" | "testId"> & {
  /** What the page it opens reads from the router, such as where to come back to. */
  state?: unknown;
  to: string;
};

type JoinAction = PrimaryAction | PrimaryLinkAction;

export type PublicInviteJoinPageProps = {
  children: ReactNode;
  className?: string;
  context?: ReactNode;
  /** Join, or Sign in: drawn in the card, and in the phone's bar while the card's row is out of view. */
  primaryAction?: JoinAction | null;
  /**
   * Why the join was refused: a `Notice`, drawn above the actions. It scrolls into view and takes
   * focus when it appears, since Join can be pressed from the phone's bar, far from it.
   */
  refusal?: ReactNode;
  secondaryAction?: ReactNode;
  testId?: string;
  title: ReactNode;
};

function JoinActionButton({ action, placement, testId }: { action: JoinAction; placement?: ButtonPlacement; testId: string }) {
  if ("to" in action) {
    return (
      <LinkButton data-testid={testId} placement={placement} state={action.state} to={action.to}>
        {action.label}
      </LinkButton>
    );
  }
  return (
    <Button data-testid={testId} disabled={action.disabled} isLoading={action.isBusy} onClick={action.onClick} placement={placement}>
      {action.label}
    </Button>
  );
}

/**
 * The frame of a public invitation or join page: a card with the page's title, its content and
 * its actions. On a phone, while the action row is out of view, a bar at the bottom of the screen
 * keeps the primary action in reach.
 *
 * - Use when: someone arrives from an invite link and is asked to join.
 * - Props that matter: `primaryAction` is data, a `PrimaryAction` or a link (`label`, `to`,
 *   `testId`), because the template draws it twice: in its row, and in the phone's
 *   `StickyActionBar` while that row is out of view (the row's test id with `-sticky`). `refusal`
 *   is the `Notice` saying why the join was refused: drawn above the row, scrolled into view and
 *   focused when it appears, as a refused save is on `FormPage`.
 */
export function PublicInviteJoinPage({
  children,
  className,
  context,
  primaryAction,
  refusal,
  secondaryAction,
  testId,
  title,
}: PublicInviteJoinPageProps) {
  const actionRow = useRef<HTMLDivElement>(null);
  return (
    <main
      className={cn("mx-auto flex min-h-screen w-full max-w-3xl items-center px-4 pb-20 pt-10 md:pb-10", className)}
      data-testid={testId}
    >
      <PanelCard className="w-full" padding="lg">
        <Heading level={1} variant="page">
          {title}
        </Heading>
        {context ? <div className="mt-5">{context}</div> : null}
        <div className="mt-6">{children}</div>
        {refusal ? <div className="mt-6"><FormPageRefusal>{refusal}</FormPageRefusal></div> : null}
        {primaryAction || secondaryAction ? (
          <div className="mt-6 flex flex-wrap gap-3" ref={actionRow}>
            {primaryAction ? <JoinActionButton action={primaryAction} testId={primaryAction.testId} /> : null}
            {secondaryAction}
          </div>
        ) : null}
      </PanelCard>
      {primaryAction ? (
        <StickyActionBar testId={`${testId ?? "join-page"}-sticky`} watch={actionRow}>
          <JoinActionButton action={primaryAction} placement={{ width: "full" }} testId={`${primaryAction.testId}-sticky`} />
        </StickyActionBar>
      ) : null}
    </main>
  );
}
