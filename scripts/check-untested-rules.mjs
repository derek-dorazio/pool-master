/**
 * Every rule the API refuses with, and every sync finding, is asserted by an API test
 * (rules/testing-rules.md §10 *What Must Be Tested*, *Every refusal and finding is asserted*).
 *
 * A typed refusal (`ApiErrorCode`, `packages/shared/dto/api-error-codes.ts`) and a sync finding
 * (`ProviderSyncFindingKind`, `packages/shared/domain/enums.ts`) are business rules with a name.
 * The 12-07 test-gap scan found 150 refusal codes and 9 finding kinds no API test asserted, and
 * the defects behind them. This check repeats its search on every PR: a code counts as asserted
 * when an integration or functional test (`tests/integration`, `tests/functional`) names it, as a
 * string (`'MATCH_CANCELLED'`) or a member (`ProviderSyncFindingKind.GAMES_UNPLACED`).
 *
 * There is no baseline and no allow list (#2820): a new code lands with the test that asserts it,
 * and a code no request can reach is dead code to delete, its guard a plain `Error` (a 500).
 *
 * Usage: `node scripts/check-untested-rules.mjs`
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import ts from 'typescript';

import { walkFiles } from './rule-check-utils.mjs';

const ERROR_CODES_FILE = 'packages/shared/dto/api-error-codes.ts';
const ENUMS_FILE = 'packages/shared/domain/enums.ts';
const TEST_ROOTS = ['tests/integration', 'tests/functional'];

/** A test file's code with its comments left out, so a code named only in a comment does not count as asserted. */
export function codeWithoutComments(text) {
  const words = [];
  const visit = (node) => {
    if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) words.push(node.text);
    else if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node) || ts.isRegularExpressionLiteral(node)) words.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile('test.ts', text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX));
  return words.join(' ');
}

/** The quoted codes in `API_ERROR_CODES`. */
export function readErrorCodes(text) {
  const body = /export const API_ERROR_CODES = \[([\s\S]*?)\]/.exec(text);
  if (!body) throw new Error(`API_ERROR_CODES not found in ${ERROR_CODES_FILE}`);
  return [...body[1].matchAll(/'([A-Z][A-Z0-9_]*)'/g)].map((match) => match[1]);
}

/** The values of `ProviderSyncFindingKind`. */
export function readFindingKinds(text) {
  const body = /export const ProviderSyncFindingKind = \{([\s\S]*?)\n\}/.exec(text);
  if (!body) throw new Error(`ProviderSyncFindingKind not found in ${ENUMS_FILE}`);
  return [...body[1].matchAll(/^\s*([A-Z][A-Z0-9_]*):\s*'\1'/gm)].map((match) => match[1]);
}

/** Whether `code` is named in `testText` as a whole word (so `MATCH_NOT_FOUND` is not `BRACKET_MATCH_NOT_FOUND`). */
export function isNamed(code, testText) {
  return new RegExp(`(^|[^A-Z0-9_])${code}([^A-Z0-9_]|$)`).test(testText);
}

/** Keys `error:<code>` and `finding:<kind>` that no test text names. */
export function findUntestedRules({ errorCodes, findingKinds, testText }) {
  return [
    ...errorCodes.filter((code) => !isNamed(code, testText)).map((code) => `error:${code}`),
    ...findingKinds.filter((kind) => !isNamed(kind, testText)).map((kind) => `finding:${kind}`),
  ].sort();
}

function main() {
  const errorCodes = readErrorCodes(readFileSync(ERROR_CODES_FILE, 'utf8'));
  const findingKinds = readFindingKinds(readFileSync(ENUMS_FILE, 'utf8'));
  const testText = walkFiles(TEST_ROOTS, { extensions: ['ts'] }).map((file) => codeWithoutComments(readFileSync(file, 'utf8'))).join('\n');
  const untested = findUntestedRules({ errorCodes, findingKinds, testText });
  const all = errorCodes.length + findingKinds.length;
  console.log(
    `Untested rules: ${untested.length} of ${all} (${errorCodes.length} refusal codes, ${findingKinds.length} finding kinds) ` +
      'named by no integration or functional test.',
  );
  if (untested.length === 0) return 0;
  console.error(
    `\nRefusal codes or finding kinds no API test asserts (${untested.length}):\n${untested.map((key) => `  ${key}`).join('\n')}\n` +
      'Add an integration (app.inject, or the real job or sync) or functional test that makes the API refuse with the code, ' +
      'or raise the finding, and asserts it. A code no request can reach is dead code: delete it, and let its guard throw a plain Error (a 500).',
  );
  return 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = main();
}
