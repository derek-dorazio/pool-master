import { CircleAlert, CircleCheck, CircleHelp, Info, Lock, Timer, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Heading } from "./heading";
import { Text } from "./text";
import { TileFrame } from "./tile";
import { hasActions, type OneActionSlotValue } from "./action-data";
import { ActionSlot } from "./action-slot";

/** What the page is saying, which picks its symbol. */
export type StatusPageKind = "notFound" | "noAccess" | "error" | "expired" | "done" | "confirm";

const SYMBOLS: Record<StatusPageKind, { icon: LucideIcon; tone: string }> = {
  notFound: { icon: CircleHelp, tone: "text-muted-foreground" },
  noAccess: { icon: Lock, tone: "text-muted-foreground" },
  error: { icon: CircleAlert, tone: "text-destructive" },
  expired: { icon: Timer, tone: "text-muted-foreground" },
  done: { icon: CircleCheck, tone: "[color:var(--status-active-text)]" },
  confirm: { icon: Info, tone: "text-primary" },
};

type StatusPageProps = {
  /** The one primary action, as `actionOf` data. A `LinkButton` or a `Button` the page drew is the old form. */
  action?: OneActionSlotValue;
  /** One plain line under the title, where there is more to say. */
  body?: string;
  bodyTestId?: string;
  /** Anything that must sit above the action, such as a danger `Notice` after a failed try. */
  children?: ReactNode;
  kind: StatusPageKind;
  testId?: string;
  title: string;
};

/**
 * A page that is only a status: not found, a crash, a dead or expired link, or a done or
 * confirm step after a link from an email. A symbol (? not found, a lock for no access, ! error, ⏱ expired, ✓ done,
 * i confirm), a title, one plain line and one primary action, centred in the standard card.
 * Never more sentences: how something works goes behind a (?) elsewhere.
 *
 * - Props that matter: `kind` picks the symbol; a title, one plain line and one primary action,
 *   centred in the 8px card; a failed try's `Notice` goes in as children above the action.
 */
export function StatusPage({ action, body, bodyTestId, children, kind, testId, title }: StatusPageProps) {
  const { icon: Icon, tone } = SYMBOLS[kind];
  return (
    <TileFrame
      as="section"
      aria-labelledby={testId ? `${testId}-title` : undefined}
      className="mx-auto flex max-w-md flex-col items-center gap-4 text-center"
      data-kind={kind}
      data-testid={testId}
    >
      <Icon aria-hidden className={`size-10 ${tone}`} data-testid={testId ? `${testId}-symbol` : undefined} />
      <Heading id={testId ? `${testId}-title` : undefined} level={1} variant="section">{title}</Heading>
      {body ? <Text as="p" data-testid={bodyTestId} variant="meta">{body}</Text> : null}
      {children}
      {hasActions(action) ? <div className="flex flex-wrap justify-center gap-3"><ActionSlot actions={action} place="state" /></div> : null}
    </TileFrame>
  );
}
