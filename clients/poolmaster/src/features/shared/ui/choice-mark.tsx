import { CircleCheck } from "lucide-react";
import { Icon } from "./icon";

/**
 * The small mark a choice can carry (`mark` on a `ChoiceList` line, a `ChoiceChips` chip or a
 * `PageTabs` tab), such as Create contest's "used this year" on a sport league: a tick named by
 * `label`, on hover and for screen readers. Indication only; the choice still works the same.
 */
export function ChoiceMark({ label, testId }: { label: string; testId?: string }) {
  return (
    <span className="inline-flex shrink-0 items-center" data-testid={testId} title={label}>
      <Icon className="h-3.5 w-3.5" icon={CircleCheck} tone="done" />
      <span className="sr-only">{label}</span>
    </span>
  );
}
