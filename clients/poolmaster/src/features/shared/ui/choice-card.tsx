import type { LucideIcon } from "lucide-react";
import { useId, type ReactNode } from "react";
import { choiceCardClassName } from "./choice-card-styles";
import { cn } from "./class-names";
import { Icon } from "./icon";
import type { StatedRefusal } from "./refusal";
import { Text } from "./text";

/** The round mark at a card's start, filled while it is chosen. */
export function ChoiceCardMark({ isSelected }: { isSelected: boolean }) {
  return (
    <span aria-hidden className={cn("grid h-4 w-4 flex-none place-items-center rounded-full border-2", isSelected ? "border-primary" : "border-border")}>
      {isSelected ? <span className="h-2 w-2 rounded-full bg-primary" /> : null}
    </span>
  );
}

/**
 * One choice drawn as a card, for a radio group whose options need more than a label: a radio
 * mark, then whatever the option shows. Put the cards in an element with `role="radiogroup"`.
 *
 * - Props that matter: `isSelected`, `onSelect`, `refusal` (why the API says it cannot be chosen
 *   now: the card is off, stays in the tab order and says why under itself); `ChoiceCardText` for a
 *   label and description. Put the cards in `role="radiogroup"`. `isDisabled` is in transition and
 *   takes no new caller (`rules/architecture-principles.md` §5 row J).
 * - Don't: use it for a choice kept in the page's address (`ChoiceCards`). In a form it is
 *   `field.choice` with `look="cards"`, which places these.
 */
export function ChoiceCard({
  children,
  isDisabled = false,
  isSelected,
  onSelect,
  refusal,
  testId,
}: {
  children: ReactNode;
  isDisabled?: boolean;
  isSelected: boolean;
  onSelect: () => void;
  /** Why the API says it cannot be chosen now. */
  refusal?: StatedRefusal | null;
  testId: string;
}) {
  const reasonId = useId();
  const isOff = isDisabled || Boolean(refusal);
  const card = (
    <button
      aria-checked={isSelected}
      aria-describedby={refusal ? reasonId : undefined}
      aria-disabled={refusal ? true : undefined}
      className={choiceCardClassName({ isOff, isSelected })}
      data-testid={testId}
      disabled={isDisabled}
      onClick={refusal ? undefined : onSelect}
      role="radio"
      type="button"
    >
      <ChoiceCardMark isSelected={isSelected} />
      {children}
    </button>
  );
  if (!refusal) return card;
  return (
    <div className="space-y-1">
      {card}
      {/* Under the card, not in it: a card that is off is dimmed, and the reason has to be read. */}
      <Text data-testid={`${testId}-refused`} id={reasonId} tone="muted" variant="caption">{refusal.words}</Text>
    </div>
  );
}

/**
 * A choice card's usual content: its name in bold over a one-line description. The name may
 * carry an icon before it.
 */
export function ChoiceCardText({ description, icon, label }: { description?: string; icon?: LucideIcon; label: string }) {
  return (
    <span className="min-w-0 flex-1">
      <span className="flex items-center gap-2 font-semibold">{icon ? <Icon icon={icon} size={16} /> : null}{label}</span>
      <Text as="div" variant="caption">{description}</Text>
    </span>
  );
}
