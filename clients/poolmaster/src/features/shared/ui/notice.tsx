import { CircleCheck, CircleX, Info, TriangleAlert, type LucideIcon } from "lucide-react";
import type { HTMLAttributes } from "react";
import { cn, type Unstyled } from "./class-names";
import { hasActions, type OneActionSlotValue } from "./action-data";
import { ActionSlot } from "./action-slot";

type NoticeTone = "danger" | "info" | "success" | "warning";

/** Each tone's mark and its colours, which the theme sets for the surface the notice sits on. */
const TONES: Record<NoticeTone, { Mark: LucideIcon; box: string; mark: string }> = {
  danger: {
    Mark: CircleX,
    box: "border-[color:var(--notice-danger-border)] bg-[var(--notice-danger-surface)] [color:var(--notice-danger-text)]",
    mark: "[color:var(--notice-danger-mark)]",
  },
  info: {
    Mark: Info,
    box: "border-[color:var(--notice-info-border)] bg-[var(--notice-info-surface)] [color:var(--notice-info-text)]",
    mark: "[color:var(--notice-info-mark)]",
  },
  success: {
    Mark: CircleCheck,
    box: "border-[color:var(--notice-success-border)] bg-[var(--notice-success-surface)] [color:var(--notice-success-text)]",
    mark: "[color:var(--notice-success-mark)]",
  },
  warning: {
    Mark: TriangleAlert,
    box: "border-[color:var(--notice-warning-border)] bg-[var(--notice-warning-surface)] [color:var(--notice-warning-text)]",
    mark: "[color:var(--notice-warning-mark)]",
  },
};

type NoticeProps = Unstyled<HTMLAttributes<HTMLDivElement>> & {
  /** The notice's one action, as `actionOf` data. A node the page drew is the old form. */
  action?: OneActionSlotValue;
  title?: string;
  tone?: NoticeTone;
};

/**
 * Notice (more-info pattern 4): "you need to know this now". Always visible, right above the
 * thing it affects: a deadline, a draft, a lock, an error, a plan limit. One sentence, plus
 * one action if there is one. It goes away when it no longer applies; it is never a page's
 * explanation of itself (that is a `HelpTip`).
 *
 * - Props that matter: `tone` (`info` by default, `warning`, `danger`, `success`), `title`,
 *   `action`. On a navy panel it takes the navy look by itself: the panel says what it is.
 */
export function Notice({ action, children, title, tone = "info", ...props }: NoticeProps) {
  const { Mark, box, mark } = TONES[tone];
  return (
    <div
      className={cn("flex items-start gap-3 rounded-lg border px-4 py-3 text-sm", box)}
      role={tone === "danger" ? "alert" : undefined}
      {...props}
    >
      <Mark aria-hidden className={cn("mt-0.5 size-4 shrink-0", mark)} />
      <div className="min-w-0 flex-1">
        {title ? <div className="font-semibold [color:var(--notice-title)]">{title}</div> : null}
        {children ? (
          <div className={title ? "mt-1" : undefined}>{children}</div>
        ) : null}
        {hasActions(action) ? <div className="mt-3"><ActionSlot actions={action} place="notice" /></div> : null}
      </div>
    </div>
  );
}
