import { zUserProfileUpdateRequest } from "@poolmaster/contract/sdk/schemas";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { issueWords } from "./form-issue-words";

/** The first check a value fails, as the form is given it. */
function failedCheck(schema: z.ZodType, value: unknown) {
  const issue = schema.safeParse(value).error?.issues[0];
  if (issue === undefined) throw new Error("The value passed the check.");
  return issue;
}

describe("a failed check in words", () => {
  it("says a username the API refuses for its space can't contain spaces", () => {
    expect(issueWords(failedCheck(zUserProfileUpdateRequest.shape.username, "derek d"), "Username", false)).toBe("Username can't contain spaces.");
  });

  it("says a number finer than its step goes in steps of that size", () => {
    expect(issueWords(failedCheck(z.number().multipleOf(0.01), 4.999), "Price", false)).toBe("Price goes in steps of 0.01.");
  });

  it("throws while developing on a pattern it has no words for, rather than show the check library's own English", () => {
    expect(() => issueWords(failedCheck(z.string().regex(/^[a-z]+$/), "ABC"), "Web address", false)).toThrow('The form has no words for a "invalid_format" check on "Web address"');
  });
});
