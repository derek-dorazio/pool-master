import { Check } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "./class-names";

/**
 * A choice once it can no longer be changed: the same line and corners as a small choice button,
 * not a button, marked as the pick when it was chosen. The pick screens show it in place of their
 * choice buttons once picks lock.
 *
 * - Props that matter: `isChosen`, and `chosenLabel` for the check's announced words.
 */
export function LockedChoice({
  children,
  isChosen,
  chosenLabel,
  testId,
}: {
  children: ReactNode;
  isChosen: boolean;
  /** What the mark on the chosen line is announced as, such as "Picked". */
  chosenLabel: string;
  testId?: string;
}) {
  return (
    <div
      className={cn(
        "flex h-9 items-center justify-between gap-2 rounded-2xl border px-3 text-sm",
        isChosen ? "border-primary/30 bg-primary/10 font-semibold" : "border-border text-muted-foreground",
      )}
      data-picked={isChosen || undefined}
      data-testid={testId}
    >
      {children}
      {isChosen ? <Check aria-label={chosenLabel} size={16} /> : null}
    </div>
  );
}
