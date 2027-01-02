import { displayString } from '@poolmaster/contract/display-strings';
import { Check, X } from "lucide-react";
import { buttonVariants } from "./button-variants";
import { cn } from "./class-names";
import { SeedChip } from "./seed-chip";

/** How a picked team stands against the results: right, wrong (or already out), or not played yet. */
export type TeamLineMark = "right" | "wrong" | "none";

export type TeamLineProps = {
  /** The team's name, or for an open line, whose winner fills it ("Sweet 16 winner"). */
  name: string;
  seed?: number | null;
  mark?: TeamLineMark;
  /** On a wrong line, the team that really won its place, shown in grey after the struck name. */
  actualName?: string | null;
  /** An open line, waiting for an earlier pick to fill it. */
  isOpen?: boolean;
  /** The right half of a bracket reads toward the middle: the seed after the name. */
  isMirrored?: boolean;
  /** What a press on the line opens on the page (a bracket seat's chooser); it writes nothing. Without it the line is not a button. A line that is picked stands inside a `PickChoice` instead. */
  opens?: () => void;
  /** Why the team cannot be picked, in the API's words ("Withdrawn"), muted at the line's end. It is never cut short or wrapped: the name gives way. */
  reason?: string;
  /** The pick choice around the line already speaks the reason as its description, so the drawing of it is not read twice. */
  reasonIsSpokenElsewhere?: boolean;
  testId?: string;
};

const MARK_CLASS_NAMES: Record<TeamLineMark, string> = {
  right: "border-done/60 font-semibold text-done",
  wrong: "border-destructive/50 text-destructive",
  none: "border-border text-foreground",
};

/**
 * One team on one line of a bracket (#1753): its seed in a navy square, its name, and once its
 * game is decided a green ✓ or a red ✗ with the name struck through and the real winner in grey.
 * A name too long for its line is cut short and shown whole on hover. On a phone a line that is
 * pressed (inside a `PickChoice`, or with `opens`) is a 44px tap target and wraps its names,
 * since a phone has no hover. The line saves nothing: a
 * line the entry can still pick is what is inside a `PickChoice`, and a line given `opens` is a
 * button that only opens its chooser.
 */
export function TeamLine({
  actualName = null,
  isMirrored = false,
  isOpen = false,
  mark = "none",
  name,
  opens,
  reason,
  reasonIsSpokenElsewhere = false,
  seed = null,
  testId,
}: TeamLineProps) {
  const lineClassName = cn(
    "flex h-7 w-full min-w-0 items-center gap-1 rounded-md border bg-card px-1.5 text-xs",
    isMirrored && "flex-row-reverse text-right",
    isOpen ? "border-dashed text-muted-foreground" : MARK_CLASS_NAMES[mark],
    // Pressed on a phone (`rules/ux-rules.md` §3): inside a pick choice here, and as its own button below.
    "max-sm:[[data-pick-choice]_&]:h-auto max-sm:[[data-pick-choice]_&]:min-h-11 max-sm:[[data-pick-choice]_&]:py-1 max-sm:[[data-pick-choice]_&]:leading-tight",
  );
  const nameClassName = cn(
    "min-w-0 truncate max-sm:[[data-pick-choice]_&]:whitespace-normal max-sm:[[data-pick-choice]_&]:break-words",
    opens && "max-sm:whitespace-normal max-sm:break-words",
  );
  const content = (
    <>
      {seed === null || isOpen ? null : <SeedChip seed={seed} />}
      <span className={cn(nameClassName, mark === "wrong" && "line-through")} title={name}>{name}</span>
      {mark === "right" ? <Check aria-label={displayString('page.shared.teamLineRight')} className="shrink-0" size={12} strokeWidth={3} /> : null}
      {mark === "wrong" ? <X aria-label={displayString('page.shared.teamLineWrong')} className="shrink-0" size={12} strokeWidth={3} /> : null}
      {mark === "wrong" && actualName ? (
        <span className={cn(nameClassName, "font-normal text-muted-foreground")} data-actual="" title={actualName}>{actualName}</span>
      ) : null}
      {reason === undefined ? null : (
        <>{" "}<span aria-hidden={reasonIsSpokenElsewhere || undefined} className={cn("shrink-0 whitespace-nowrap font-normal text-muted-foreground", isMirrored ? "me-auto" : "ms-auto")}>{reason}</span></>
      )}
    </>
  );
  if (opens) {
    return (
      <button
        className={cn(buttonVariants({ size: "xs", variant: "secondary" }), lineClassName, "max-sm:h-auto max-sm:min-h-11 max-sm:py-1 max-sm:leading-tight justify-start font-normal normal-case tracking-normal hover:bg-muted/40", isMirrored && "justify-start")}
        data-mark={isOpen ? undefined : mark}
        data-mirrored={isMirrored || undefined}
        data-open={isOpen || undefined}
        data-testid={testId}
        onClick={opens}
        type="button"
      >
        {content}
      </button>
    );
  }
  return (
    <div className={lineClassName} data-mark={isOpen ? undefined : mark} data-mirrored={isMirrored || undefined} data-open={isOpen || undefined} data-testid={testId}>
      {content}
    </div>
  );
}
