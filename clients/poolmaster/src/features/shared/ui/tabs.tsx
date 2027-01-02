import * as TabsPrimitive from "@radix-ui/react-tabs";
import { useId, type ComponentProps, type ReactNode } from "react";
import { cn, type Unstyled } from "./class-names";
import { radioGroupKeyboard } from "./radio-group-keys";
import type { StatedRefusal } from "./refusal";
import { Text } from "./text";

/**
 * The tab root `PageTabs` `variant="state"` sits in, and a segmented choice of one value.
 */
export const Tabs = TabsPrimitive.Root as (props: Unstyled<ComponentProps<typeof TabsPrimitive.Root>>) => ReactNode;

/** A tab's content that still takes classes, for `PanelTabbedCard`. Not exported from `index.ts`. */
export const TabsContentFrame = TabsPrimitive.Content;

/** A tab's content, which takes the keyboard as a whole. */
export function TabsContent(props: Unstyled<ComponentProps<typeof TabsPrimitive.Content>>) {
  return <TabsPrimitive.Content {...props} className="rounded-lg focus-ring" />;
}

type SegmentedControlOption = {
  disabled?: boolean;
  label: string;
  /** Why the API says it cannot be chosen now: said under the segments, and the segment is off and still in the tab order. */
  refusal?: StatedRefusal | null;
  testId?: string;
  value: string;
};

type SegmentedControlProps = {
  /** For a field that wraps it: what describes it, whether its value was refused, and its id. */
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
  id?: string;
  "aria-label": string;
  onChange: (value: string) => void;
  options: SegmentedControlOption[];
  value: string;
};

export function SegmentedControl({
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
  "aria-label": ariaLabel,
  id,
  onChange,
  options,
  value,
}: SegmentedControlProps) {
  const reasonId = useId();
  const keyboard = radioGroupKeyboard(options.map((option) => ({ disabled: option.disabled || Boolean(option.refusal), value: option.value })), value, onChange);
  const refused = options.flatMap(({ label, refusal, testId, value: of }) => (refusal ? [{ label, of, refusal, testId }] : []));
  const segments = (
    <div
      aria-describedby={ariaDescribedBy}
      aria-invalid={ariaInvalid}
      aria-label={ariaLabel}
      className="inline-flex max-w-full flex-wrap rounded-2xl border border-border bg-background p-1"
      id={id}
      role="radiogroup"
      {...keyboard.group}
    >
      {options.map((option) => (
        <button
          aria-checked={value === option.value}
          aria-describedby={option.refusal ? `${reasonId}-${option.value}` : undefined}
          aria-disabled={option.refusal ? true : undefined}
          className={cn(
            "min-h-11 rounded-xl px-4 py-2 text-sm font-medium sm:min-h-0 text-muted-foreground transition focus-ring disabled:cursor-not-allowed disabled:opacity-60 aria-disabled:cursor-not-allowed aria-disabled:opacity-60",
            value === option.value
              ? "bg-selected text-on-inverse"
              : !option.refusal && "hover:bg-muted/40",
          )}
          data-testid={option.testId}
          disabled={option.disabled}
          key={option.value}
          onClick={option.refusal ? undefined : () => onChange(option.value)}
          role="radio"
          tabIndex={option.refusal ? 0 : keyboard.tabIndexFor(option.value)}
          type="button"
        >
          {option.label}
        </button>
      ))}
    </div>
  );
  if (refused.length === 0) return segments;
  return (
    <div className="flex flex-col items-start gap-1">
      {segments}
      {refused.map(({ label, of, refusal, testId }) => (
        <Text data-testid={testId && `${testId}-refused`} id={`${reasonId}-${of}`} key={of} tone="muted" variant="caption">
          <Text as="span" size="inherit" tone="inherit" weight="semibold">{label}</Text> {refusal.words}
        </Text>
      ))}
    </div>
  );
}
