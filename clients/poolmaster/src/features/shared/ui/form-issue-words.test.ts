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

  it("says to check a field whose failed pattern has no words, rather than show the check library's own English or nothing", () => {
    expect(issueWords(failedCheck(z.string().regex(/^[a-z]+$/), "ABC"), "Web address", false)).toBe("Check Web address.");
  });
});
