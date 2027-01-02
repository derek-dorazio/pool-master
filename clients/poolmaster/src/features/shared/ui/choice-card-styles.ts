import { cn } from "./class-names";

/** The card's own drawing, for a choice that is a radio (`ChoiceCard`) and one that is a link (`ChoiceCards`). */
export function choiceCardClassName({ isOff, isSelected }: { isOff: boolean; isSelected: boolean }): string {
  return cn(
    "flex w-full items-center gap-3 rounded-xl border px-4 py-3 text-left transition",
    isSelected ? "border-primary bg-primary/5" : "border-border",
    isOff ? "cursor-not-allowed opacity-60" : !isSelected && "hover:border-primary/50",
  );
}

/** The ring round a card that is a link: a button has the browser's own. */
export const CHOICE_CARD_FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
