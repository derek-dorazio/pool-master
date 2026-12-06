import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

/** Knows the theme's own letter spacing names, so `tracking-normal` replaces `tracking-eyebrow`. */
const twMerge = extendTailwindMerge({
  extend: { classGroups: { tracking: [{ tracking: ["eyebrow", "label", "button"] }] } },
});

/**
 * A text link or small control at least 44px tall on a phone (Apple's guideline, #930), its
 * content centred in that height, so a thumb can hit it. Desktop layout is unchanged.
 */
export const PHONE_TAP_TARGET = "max-sm:inline-flex max-sm:min-h-11 max-sm:items-center";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
