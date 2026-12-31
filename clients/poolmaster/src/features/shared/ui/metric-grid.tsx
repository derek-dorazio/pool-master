import type { ReactNode } from "react";
import { cn } from "./class-names";

/** Two across on a phone, so a page's figures do not push its content a screen further down; six short ones go three across. */
const COLUMNS = {
  3: "grid-cols-2 sm:grid-cols-3",
  4: "grid-cols-2 sm:grid-cols-4",
  6: "grid-cols-3 sm:grid-cols-6",
} as const;

type MetricGridProps = {
  children: ReactNode;
  /** How many figures share a line above a phone's width. */
  columns?: keyof typeof COLUMNS;
  testId?: string;
};

/**
 * A page's headline numbers, each a figure over its label.
 *
 * - Props that matter: `columns` (`3`, or `4` or `6`), which a phone shows two across, and six
 *   three across. `MetricTile` takes `label`, `value` and an optional `helperText`.
 */
export function MetricGrid({ children, columns = 3, testId }: MetricGridProps) {
  return <div className={cn("grid gap-3 sm:gap-4", COLUMNS[columns])} data-testid={testId}>{children}</div>;
}

type MetricTileProps = {
  helperText?: string;
  label: string;
  value: number | string;
};

export function MetricTile({ helperText, label, value }: MetricTileProps) {
  return (
    <div className="min-w-0 rounded-2xl bg-background px-3 py-3 sm:px-4 sm:py-4">
      <div className="text-xs uppercase text-muted-foreground">
        {label}
      </div>
      <div className="mt-1 text-lg font-semibold text-foreground">{value}</div>
      {helperText ? (
        <div className="mt-1 text-xs text-muted-foreground">{helperText}</div>
      ) : null}
    </div>
  );
}
