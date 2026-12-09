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
 * `scripts/untested-rules-baseline.json` lists the codes no test named when the check began, the
 * unreachable ones (#2738) among them, each with its reason. It only shrinks: a new code lands
 * with the test that asserts it, and a test for a listed code takes its line out.
 *
 * Usage: `node scripts/check-untested-rules.mjs` (`--write-baseline` at setup only).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import ts from 'typescript';

import { walkFiles } from './rule-check-utils.mjs';

export const UNTESTED_RULES_BASELINE_FILE = 'scripts/untested-rules-baseline.json';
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

function main(argv) {
  const errorCodes = readErrorCodes(readFileSync(ERROR_CODES_FILE, 'utf8'));
  const findingKinds = readFindingKinds(readFileSync(ENUMS_FILE, 'utf8'));
  const testText = walkFiles(TEST_ROOTS, { extensions: ['ts'] }).map((file) => codeWithoutComments(readFileSync(file, 'utf8'))).join('\n');
  const untested = findUntestedRules({ errorCodes, findingKinds, testText });
  const baseline = existsSync(UNTESTED_RULES_BASELINE_FILE) ? JSON.parse(readFileSync(UNTESTED_RULES_BASELINE_FILE, 'utf8')) : {};
  if (argv.includes('--write-baseline')) {
    const next = Object.fromEntries(untested.map((key) => [key, baseline[key] ?? 'no API test asserted it when the check began']));
    writeFileSync(UNTESTED_RULES_BASELINE_FILE, `${JSON.stringify(next, null, 2)}\n`);
    console.log(`Wrote ${untested.length} untested rules to ${UNTESTED_RULES_BASELINE_FILE}.`);
    return 0;
  }
  const all = errorCodes.length + findingKinds.length;
  console.log(
    `Untested rules: ${untested.length} of ${all} (${errorCodes.length} refusal codes, ${findingKinds.length} finding kinds) ` +
      `named by no integration or functional test; ${Object.keys(baseline).length} in ${UNTESTED_RULES_BASELINE_FILE}.`,
  );
  const known = new Set([...errorCodes.map((c) => `error:${c}`), ...findingKinds.map((k) => `finding:${k}`)]);
  const untestedNew = untested.filter((key) => !(key in baseline));
  const nowTested = Object.keys(baseline).filter((key) => known.has(key) && !untested.includes(key));
  const gone = Object.keys(baseline).filter((key) => !known.has(key));
  let failed = false;
  const report = (title, keys, advice) => {
    if (keys.length === 0) return;
    failed = true;
    console.error(`\n${title} (${keys.length}):\n${keys.map((key) => `  ${key}`).join('\n')}\n${advice}`);
  };
  report(
    'Refusal codes or finding kinds no API test asserts',
    untestedNew,
    'Add an integration (app.inject, or the real job or sync) or functional test that makes the API refuse with the code, or raise the finding, and asserts it.',
  );
  report('Baseline entries now asserted by a test', nowTested, `Remove them from ${UNTESTED_RULES_BASELINE_FILE}.`);
  report('Baseline entries that no longer exist', gone, `Remove them from ${UNTESTED_RULES_BASELINE_FILE}.`);
  return failed ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = main(process.argv.slice(2));
}
