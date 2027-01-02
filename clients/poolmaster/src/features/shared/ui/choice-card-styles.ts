import { cn } from "./class-names";

/** The card's own drawing, for a choice that is a radio (`ChoiceCard`) and one that is a link (`ChoiceCards`). */
export function choiceCardClassName({ isOff, isSelected }: { isOff: boolean; isSelected: boolean }): string {
  return cn(
    "flex w-full items-center gap-3 rounded-xl border px-4 py-3 text-left transition focus-ring",
    isSelected ? "border-primary bg-primary/5" : "border-border",
    isOff ? "cursor-not-allowed opacity-60" : !isSelected && "hover:border-primary/50",
  );
}
