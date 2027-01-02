import type { ReactNode } from "react";
import { AccentMark } from "./accent-mark";
import { cn } from "./class-names";
import { Heading } from "./heading";
import { TileFrame } from "./tile";

export type NumberedStep = {
  title: string;
  /** What the step means; left out where the titles say enough, such as the sign-in page. */
  body?: string;
  /** A picture across the top of the step's tile. */
  picture?: ReactNode;
};

/** `compact` sets each tile tighter, for three steps side by side beside a form or on a phone. */
export type NumberedStepsDensity = "comfortable" | "compact";

/**
 * Steps in order, each in its own tile under a gold numeral. `className` sets the list's layout
 * (a phone scroller, say); the default is a stack that turns into three columns on wide screens.
 *
 * - Which one: `NumberedSteps` when the steps are the page's subject (tiles with an optional body
 *   and picture; `density="compact"` for three side by side beside a form or on a phone);
 *   `StepStrip` when they are a reminder (slim tiles, title and picture only).
 */
export function NumberedSteps({
  density = "comfortable",
  steps,
  testId,
}: {
  density?: NumberedStepsDensity;
  steps: readonly NumberedStep[];
  testId?: string;
}) {
  const compact = density === "compact";
  return (
    <ol className={cn("grid", compact ? "grid-cols-3 gap-3" : "gap-4 md:grid-cols-3")} data-testid={testId}>
      {steps.map((step, index) => (
        <li className="list-none" key={step.title}>
          <TileFrame className="h-full overflow-hidden" padding="none">
            {/* The tile clips its picture to its own corner. */}
            {step.picture}
            <div className={compact ? "p-2 sm:p-3" : "p-4"}>
              <p className={cn("font-display font-bold", compact ? "text-lg" : "text-2xl")}><AccentMark>{index + 1}</AccentMark></p>
              <Heading level={3} size={compact ? "sm" : undefined} variant="card">{step.title}</Heading>
              {step.body ? <p className="mt-1 text-sm text-muted-foreground">{step.body}</p> : null}
            </div>
          </TileFrame>
        </li>
      ))}
    </ol>
  );
}
