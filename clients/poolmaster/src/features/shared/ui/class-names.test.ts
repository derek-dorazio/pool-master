import { describe, expect, it } from "vitest";
import { cn } from "./class-names";

describe("joining class names", () => {
  it("keeps only the last focus ring form, so a row drawn on a button's look is not given two rings", () => {
    expect(cn("px-3 focus-ring-spaced", "focus-ring-inset")).toBe("px-3 focus-ring-inset");
    expect(cn("focus-ring-inset", "focus-ring")).toBe("focus-ring");
  });
});
