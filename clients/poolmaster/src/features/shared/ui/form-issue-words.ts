import { NO_SPACES_PATTERN } from '@poolmaster/contract';
import { displayString } from '@poolmaster/contract/display-strings';
import type { z } from "zod";
import { getLogger } from "@/lib/logger";
import { formatMoneyTypedWithMark } from "./format";

/**
 * A failed check on a money field in words. The check is on cents, as the API holds them; the
 * words are in the dollars the person typed. A part of a cent is a third decimal.
 */
export function moneyIssueWords(issue: z.core.$ZodIssue, label: string, isMissing: boolean): string {
  if (!isMissing && issue.code === "invalid_type") {
    return displayString(issue.expected === "int" ? 'page.shared.formMoneyDecimals' : 'page.shared.formNotMoney', { label });
  }
  if (issue.code === "too_small" && issue.origin !== "string") return displayString('page.shared.formMoneyTooSmall', { label, min: formatMoneyTypedWithMark(Number(issue.minimum)) });
  if (issue.code === "too_big" && issue.origin !== "string") return displayString('page.shared.formMoneyTooBig', { label, max: formatMoneyTypedWithMark(Number(issue.maximum)) });
  return issueWords(issue, label, isMissing);
}

/**
 * The failed entries of a list of lines in words, in the order typed: the first is quoted, and the
 * rest are counted. An entry alone that is the wrong length says its limit.
 */
export function lineIssueWords(first: z.core.$ZodIssue, line: string, more: number): string {
  if (more > 0) return displayString('page.shared.formLinesNotValid', { line, more });
  return first.code === "invalid_format" ? displayString('page.shared.formLineNotValid', { line }) : issueWords(first, `"${line}"`, false);
}

/**
 * A failed check in words, from the kind of failure and the field's label. A kind with no words
 * here is a gap in this table, to be added with its first field: the field says to check it, so a
 * press that sends nothing says why, and the gap is logged. It never shows the checking library's
 * own English.
 */
export function issueWords(issue: z.core.$ZodIssue, label: string, isMissing: boolean): string {
  if (isMissing || (issue.code === "too_small" && issue.origin === "string" && issue.minimum === 1)) {
    return displayString('page.shared.formRequired', { label });
  }
  if (issue.code === "too_big" && issue.origin === "string") {
    return displayString('page.shared.formTooLong', { label, max: Number(issue.maximum) });
  }
  if (issue.code === "too_small" && issue.origin === "string") {
    return displayString('page.shared.formTooShort', { label, min: Number(issue.minimum) });
  }
  if (issue.code === "too_small" && issue.origin === "number") {
    return displayString('page.shared.formTooSmall', { label, min: Number(issue.minimum) });
  }
  if (issue.code === "too_big" && issue.origin === "number") {
    return displayString('page.shared.formTooBig', { label, max: Number(issue.maximum) });
  }
  if (issue.code === "too_small" && (issue.origin === "array" || issue.origin === "set")) {
    return issue.minimum === 1 ? displayString('page.shared.formRequired', { label }) : displayString('page.shared.formTooFew', { label, min: Number(issue.minimum) });
  }
  if (issue.code === "too_big" && (issue.origin === "array" || issue.origin === "set")) {
    return displayString('page.shared.formTooMany', { label, max: Number(issue.maximum) });
  }
  if (issue.code === "invalid_format" && issue.format === "email") {
    return displayString('page.shared.formNotEmail');
  }
  if (issue.code === "invalid_format" && issue.format === "datetime") {
    return displayString('page.shared.formNotDateTime', { label });
  }
  if (issue.code === "invalid_format" && issue.format === "regex" && issue.pattern === String(NO_SPACES_PATTERN)) {
    // The contract's own pattern, the only one with words. Before a second one gets a row here, ask the API to state what kind of rule it is.
    return displayString('page.shared.formNoSpaces', { label });
  }
  if (issue.code === "invalid_type" && issue.expected === "number") {
    return displayString('page.shared.formNotNumber', { label });
  }
  if (issue.code === "invalid_type" && issue.expected === "int") {
    return displayString('page.shared.formNotWhole', { label });
  }
  getLogger().child({ feature: 'shared-form' }).error(
    { action: 'form.check-without-words', data: { check: issue.code, label } },
    'The form has no words for a failed check',
  );
  return displayString('page.shared.formCheckField', { label });
}
