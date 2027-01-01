import { Link } from "react-router";
import { cn, PHONE_TAP_TARGET } from "./class-names";

/**
 * Where a section leads: a right-aligned link in blue small caps with an arrow, in a ruled
 * footer, so it never reads as a row. Going to another page is always this, never a button.
 */
export function SectionFooterLink({ label, testId, to }: { label: string; testId: string; to: string }) {
  return (
    <div className="flex justify-end border-t border-border px-4 py-2.5">
      <Link
        className={cn("inline-flex items-center gap-1.5 font-display text-xs font-bold uppercase tracking-button text-label hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", PHONE_TAP_TARGET)}
        data-testid={testId}
        to={to}
      >
        {label}
        <span aria-hidden="true">→</span>
      </Link>
    </div>
  );
}
