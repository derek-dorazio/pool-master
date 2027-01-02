import { describe, expect, it } from "vitest";
import { z } from "zod";
import { caseOf, casesOf } from "./form-cases";

const all = z.object({ type: z.enum(["GROUPS"]), size: z.int(), last: z.enum(["ALL"]) });
const capped = z.object({ type: z.enum(["GROUPS"]), size: z.int(), last: z.enum(["CAPPED"]), most: z.int() });
const ranges = z.object({ type: z.literal("RANGES"), from: z.int() });
const zLayout = z.union([z.union([all, capped]), ranges]);

describe("the case of a request a form's values put in force", () => {
  it("is the only object of a request that has one, whatever the form holds", () => {
    expect(caseOf(all, { type: "", size: "" }).object).toBe(all);
  });

  it.each([
    ["the capped groups", { type: "GROUPS", last: "CAPPED" }, capped],
    ["the groups that take everyone", { type: "GROUPS", last: "ALL" }, all],
    ["the ranges, whatever was chosen for the groups", { type: "RANGES", last: "CAPPED" }, ranges],
  ])("finds %s in a union inside a union", (_name, values, object) => {
    expect(caseOf(zLayout, values).object).toBe(object);
  });

  it("has only the keys the open cases share while a choice that decides it is still empty", () => {
    const undecided = caseOf(zLayout, { type: "GROUPS", last: "" });
    expect(Object.keys(undecided.object.shape)).toEqual(["type", "size", "last"]);
    expect(undecided.check({ type: "GROUPS", size: 2 }).success).toBe(false);
    expect(Object.keys(caseOf(zLayout, { type: "", last: "" }).object.shape)).toEqual(["type"]);
  });

  it("refuses values no case has together, though each is right by itself", () => {
    const pairs = z.union([z.object({ a: z.literal(1), b: z.literal(1) }), z.object({ a: z.literal(2), b: z.literal(2) })]);
    expect(caseOf(pairs, { a: 1, b: 2 }).check({ a: 1, b: 2 }).success).toBe(false);
  });

  it("refuses a request with two cases no key tells apart", () => {
    expect(() => casesOf(z.union([z.object({ name: z.string() }), z.object({ code: z.string() })]))).toThrow("no key that tells them apart");
  });
});
