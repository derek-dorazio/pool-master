import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

/**
 * Knows the theme's own names: a letter spacing, so `tracking-normal` replaces `tracking-eyebrow`,
 * the headline size, which a text colour beside it would otherwise replace, and the focus ring's
 * forms, so a piece drawn on another's look can take the form its own place needs.
 */
const twMerge = extendTailwindMerge<"focus-ring">({
  extend: { classGroups: { "focus-ring": [{ "focus-ring": ["", "around", "inset", "over", "spaced"] }], "font-size": [{ text: ["headline"] }], tracking: [{ tracking: ["eyebrow", "label", "button"] }] } },
});

/**
 * A text link or small control at least 44px tall on a phone (Apple's guideline, #930), its
 * content centred in that height, so a thumb can hit it. Desktop layout is unchanged.
 */
export const PHONE_TAP_TARGET = "max-sm:inline-flex max-sm:min-h-11 max-sm:items-center";

/**
 * A phone's tap target that takes none of the page: the link reaches at least 44px tall, and the
 * margin gives back exactly what the padding added, so its neighbours stay where plain words would
 * leave them, on one line or wrapped over several. The two values must stay equal.
 */
export const PHONE_REACH = "max-sm:-my-3.5 max-sm:py-3.5";

/**
 * For a line of buttons centred on each other: where one is refused, with its reason under it,
 * they stand on their top edge instead, so the reason never pushes its neighbour down.
 */
export const TOP_EDGE_WHEN_REFUSED = "has-[[aria-disabled=true]+p]:items-start";

/**
 * For an action slot at the right edge: an action held with its reason under it keeps to that edge,
 * its reason in lines short enough to leave room for what stands beside it, as a held `Switch` does.
 */
export const HELD_AT_END = "[&>[data-refused]]:max-w-56 [&>[data-refused]]:items-end [&>[data-refused]]:text-right sm:[&>[data-refused]]:max-w-80";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * A shared piece's props without the two that would let a page restyle it (#4251). Every piece
 * `index.ts` exports has props like these; a look the piece lacks is a named option on the piece.
 */
export type Unstyled<TProps> = Omit<TProps, "className" | "style">;
