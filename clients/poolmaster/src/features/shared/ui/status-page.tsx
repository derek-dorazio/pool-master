import { CircleAlert, CircleCheck, CircleHelp, Info, Lock, Timer, type LucideIcon } from "lucide-react";
import { useContext, useEffect, useRef, type ReactNode } from "react";
import { EmailedLinkContext } from "@/lib/emailed-link";
import { HeadingFrame } from "./heading";
import { IconFrame, type IconProps } from "./icon";
import { Notice } from "./notice";
import { Text } from "./text";
import { TileFrame } from "./tile";
import { hasActions, type OneActionSlotValue } from "./action-data";
import { ActionSlot } from "./action-slot";

/** What the page is saying, which picks its symbol. */
export type StatusPageKind = "notFound" | "noAccess" | "error" | "expired" | "done" | "confirm";

const SYMBOLS: Record<StatusPageKind, { icon: LucideIcon; tone: IconProps["tone"] }> = {
  notFound: { icon: CircleHelp, tone: "muted" },
  noAccess: { icon: Lock, tone: "muted" },
  error: { icon: CircleAlert, tone: "danger" },
  expired: { icon: Timer, tone: "muted" },
  done: { icon: CircleCheck, tone: "default" },
  confirm: { icon: Info, tone: "accent" },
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
  /** The title takes the keyboard as the page appears: for a state that replaces what the person was using. */
  takesKeyboard?: boolean;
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
 *   centred in the 8px card; a failed try's `Notice` goes in as children above the action. Inside
 *   `EmailedLinkPage` a refused action's words show there by themselves.
 */
export function StatusPage({ action, body, bodyTestId, children, kind, takesKeyboard = false, testId, title }: StatusPageProps) {
  const { icon, tone } = SYMBOLS[kind];
  const heading = useRef<HTMLHeadingElement>(null);
  const refusal = useContext(EmailedLinkContext)?.refusal;
  useEffect(() => {
    if (takesKeyboard) heading.current?.focus();
  }, [takesKeyboard]);
  return (
    <TileFrame
      as="section"
      aria-labelledby={testId ? `${testId}-title` : undefined}
      className="mx-auto flex max-w-md flex-col items-center gap-4 text-center"
      data-kind={kind}
      data-testid={testId}
    >
      <IconFrame className="size-10" data-testid={testId ? `${testId}-symbol` : undefined} icon={icon} tone={tone} />
      <HeadingFrame id={testId ? `${testId}-title` : undefined} className={takesKeyboard ? "outline-none" : undefined} level={1} ref={heading} tabIndex={takesKeyboard ? -1 : undefined} variant="section">{title}</HeadingFrame>
      {body ? <Text as="p" data-testid={bodyTestId} variant="meta">{body}</Text> : null}
      {children}
      {refusal ? <Notice data-testid={testId ? `${testId}-refusal` : undefined} tone="danger">{refusal}</Notice> : null}
      {hasActions(action) ? <div className="flex flex-wrap justify-center gap-3"><ActionSlot actions={action} place="state" /></div> : null}
    </TileFrame>
  );
}
