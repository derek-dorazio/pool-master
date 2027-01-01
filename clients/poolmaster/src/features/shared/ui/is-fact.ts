import type { ReactNode } from "react";
import type { Fact } from "./fact-kinds";

/** Whether a slot was given a fact as data, not something the page drew. */
export function isFact(value: ReactNode | Fact): value is Fact {
  return typeof value === "object" && value !== null && "kind" in value;
}
