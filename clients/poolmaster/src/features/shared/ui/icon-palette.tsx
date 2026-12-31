import type { ReactNode } from "react";
import { cn } from "./class-names";

export type IconPaletteOption<Key extends string> = {
  key: Key;
  label: string;
};

type IconPaletteProps<Key extends string, Option extends IconPaletteOption<Key>> = {
  "aria-label": string;
  className?: string;
  disabled?: boolean;
  /** `primary` draws each option's icon in the brand colour, for line icons that take the
   *  current text colour (a league icon); left out, the icon keeps its own colours. */
  iconTone?: "primary";
  onSelect: (key: Key) => void;
  optionTestIdPrefix: string;
  options: readonly Option[];
  renderOptionIcon: (option: Option) => ReactNode;
  testId: string;
  value: Key;
};

/**
 * A grid of icons to choose one from; the chosen one is pressed. Tiles keep a minimum width
 *  and the grid fits as many columns as its container allows, so labels never overflow.
 *
 * - On a page, not a dialog: keep it closed behind the chosen icon and Change, in an
 *   `ExpandableRow`, as `TeamIconField` in `features/teams` does for Create team, Edit team and
 *   Join league.
 */
export function IconPalette<Key extends string, Option extends IconPaletteOption<Key>>({
  "aria-label": ariaLabel,
  className,
  disabled = false,
  iconTone,
  onSelect,
  optionTestIdPrefix,
  options,
  renderOptionIcon,
  testId,
  value,
}: IconPaletteProps<Key, Option>) {
  return (
    <div
      aria-label={ariaLabel}
      className={cn("grid max-h-80 grid-cols-[repeat(auto-fill,minmax(5.5rem,1fr))] gap-2 overflow-y-auto pr-1", className)}
      data-testid={testId}
      role="group"
    >
      {options.map((icon) => {
        const isSelected = value === icon.key;
        return (
          <button
            aria-pressed={isSelected}
            className={cn(
              "rounded-2xl border px-2 py-3 text-center transition",
              isSelected
                ? "border-primary bg-primary/10 text-foreground"
                : "border-border bg-card text-muted-foreground hover:bg-muted/40",
            )}
            data-testid={`${optionTestIdPrefix}-${icon.key}`}
            disabled={disabled}
            key={icon.key}
            onClick={() => onSelect(icon.key)}
            type="button"
          >
            <div
              className={cn("flex justify-center", iconTone === "primary" ? "text-primary" : null)}
              data-testid={`${optionTestIdPrefix}-${icon.key}-icon`}
            >
              {renderOptionIcon(icon)}
            </div>
            <div className="mt-2 break-words text-xs font-medium">{icon.label}</div>
          </button>
        );
      })}
    </div>
  );
}
