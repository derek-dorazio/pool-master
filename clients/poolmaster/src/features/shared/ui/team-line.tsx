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
  /** A line that is pressed on a phone (a pick, or a seat's chooser): 44px high, its names wrapped instead of cut. */
  isTouchSize?: boolean;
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
 * A name too long for its line is cut short and shown whole on hover; a touch-size line wraps it,
 * since a phone has no hover. The line saves nothing: a
 * line the entry can still pick is what is inside a `PickChoice`, and a line given `opens` is a
 * button that only opens its chooser.
 */
export function TeamLine({
  actualName = null,
  isMirrored = false,
  isOpen = false,
  isTouchSize = false,
  mark = "none",
  name,
  opens,
  seed = null,
  testId,
}: TeamLineProps) {
  const lineClassName = cn(
    "flex h-7 w-full min-w-0 items-center gap-1 rounded-md border bg-card px-1.5 text-xs",
    isMirrored && "flex-row-reverse text-right",
    isOpen ? "border-dashed text-muted-foreground" : MARK_CLASS_NAMES[mark],
    isTouchSize && "h-auto min-h-11 py-1 leading-tight",
  );
  const nameClassName = isTouchSize ? "min-w-0 whitespace-normal break-words" : "min-w-0 truncate";
  const content = (
    <>
      {seed === null || isOpen ? null : <SeedChip seed={seed} />}
      <span className={cn(nameClassName, mark === "wrong" && "line-through")} title={name}>{name}</span>
      {mark === "right" ? <Check aria-label={displayString('page.shared.teamLineRight')} className="shrink-0" size={12} strokeWidth={3} /> : null}
      {mark === "wrong" ? <X aria-label={displayString('page.shared.teamLineWrong')} className="shrink-0" size={12} strokeWidth={3} /> : null}
      {mark === "wrong" && actualName ? (
        <span className={cn(nameClassName, "font-normal text-muted-foreground")} data-actual="" title={actualName}>{actualName}</span>
      ) : null}
    </>
  );
  if (opens) {
    return (
      <button
        className={cn(buttonVariants({ size: "xs", variant: "secondary" }), lineClassName, "justify-start font-normal normal-case tracking-normal hover:bg-muted/40", isMirrored && "justify-start")}
        data-mark={isOpen ? undefined : mark}
        data-mirrored={isMirrored || undefined}
        data-open={isOpen || undefined}
        data-testid={testId}
        data-touch-size={isTouchSize || undefined}
        onClick={opens}
        type="button"
      >
        {content}
      </button>
    );
  }
  return (
    <div className={lineClassName} data-mark={isOpen ? undefined : mark} data-mirrored={isMirrored || undefined} data-open={isOpen || undefined} data-testid={testId} data-touch-size={isTouchSize || undefined}>
      {content}
    </div>
  );
}
