/**
 * #2863 — every id in a published route path is a UUID.
 *
 * A path parameter named `id` or `…Id` names a row by its primary key, and every key is a UUID. One
 * left untyped let any string reach Prisma, which threw "Error creating UUID": the route answered
 * 500 instead of 400. The API's route hook (`packages/core-api/src/plugins/id-path-parameters.ts`)
 * types each one `format: uuid`; this check holds the generated API
 * (`packages/contract/generated/openapi.json`) to the same rule, so a route that escapes the hook (a
 * params schema given by reference, a parameter declared with a shape of its own) is a finding.
 *
 * THE RULE. Each such path parameter carries `format: uuid`, or is listed below with the exact
 * pattern it carries instead and the reason. An entry that matches no parameter, or whose
 * parameter no longer carries its pattern, is a finding too, so the list cannot drift.
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { isIdPathParameter, ME_OR_USER_ID_PATTERN } from '../packages/core-api/src/plugins/id-path-parameters.ts';
import { parseRuleCheckArgs, reportFindings } from './rule-check-utils.mjs';

export const OPENAPI_FILE = 'packages/contract/generated/openapi.json';
const METHODS = ['get', 'post', 'put', 'patch', 'delete'];

/** Id path parameters that take something besides a UUID, each with the pattern it carries. */
export const ID_PATH_PARAMETER_EXCEPTIONS = [
  {
    parameter: 'userId',
    pattern: ME_OR_USER_ID_PATTERN,
    reason: 'The user routes also take `me`, the caller; the pattern admits only `me` or a UUID.',
  },
];

/**
 * Path parameters typed a bare string that are not a row's key, each with what it is. A new bare
 * string parameter must be named as an id (`…Id`, which makes it a UUID), carry a shape of its own
 * (a pattern or an enum), or be listed here: so an id under another name (`uid` once was) cannot
 * slip past both the hook and this check.
 */
export const NON_ID_PATH_PARAMETERS = [
  { parameter: 'code', reason: 'A league invite link\'s code.' },
  { parameter: 'inviteCode', reason: 'An invitation\'s emailed code.' },
  { parameter: 'leagueCode', reason: 'A league\'s public code.' },
  { parameter: 'sportUrlSegment', reason: 'The sport in an address a visitor can type.' },
  { parameter: 'sportLeagueUrlSegment', reason: 'The sport league in an address a visitor can type.' },
  { parameter: 'urlSegment', reason: 'The page in an address a visitor can type.' },
  { parameter: 'key', reason: 'A platform setting\'s key.' },
];

/** Each path parameter named as an id, with the operation it belongs to. */
export function idPathParameters(spec) {
  return Object.entries(spec.paths ?? {}).flatMap(([path, operations]) => METHODS.flatMap((method) => {
    const operation = operations[method];
    return (operation?.parameters ?? [])
      .filter((parameter) => parameter.in === 'path' && isIdPathParameter(parameter.name))
      .map((parameter) => ({ route: `${method.toUpperCase()} ${path}`, name: parameter.name, schema: parameter.schema ?? {} }));
  }));
}

/** Each path parameter that is not named as an id and is a string with no shape of its own. */
function bareStringPathParameters(spec) {
  return Object.entries(spec.paths ?? {}).flatMap(([path, operations]) => METHODS.flatMap((method) => {
    const operation = operations[method];
    return (operation?.parameters ?? [])
      .filter(({ in: where, name, schema = {} }) => where === 'path' && !isIdPathParameter(name)
        && schema.type === 'string' && schema.format === undefined && schema.pattern === undefined && schema.enum === undefined)
      .map(({ name, schema }) => ({ route: `${method.toUpperCase()} ${path}`, name, schema }));
  }));
}

export function evaluateIdPathParameters(spec, exceptions = ID_PATH_PARAMETER_EXCEPTIONS, nonIds = NON_ID_PATH_PARAMETERS) {
  const parameters = idPathParameters(spec);
  const findings = [];
  for (const { route, name, schema } of parameters) {
    if (schema.format === 'uuid') continue;
    const exception = exceptions.find((entry) => entry.parameter === name);
    if (exception !== undefined && schema.pattern === exception.pattern) continue;
    findings.push({
      location: `${OPENAPI_FILE} ${route}`,
      message: exception === undefined
        ? `path parameter \`${name}\` is not \`format: uuid\`. Declare it a UUID, or list it in ID_PATH_PARAMETER_EXCEPTIONS with its pattern and reason.`
        : `path parameter \`${name}\` does not carry the pattern its exception names (${exception.pattern}).`,
    });
  }
  for (const { route, name, schema } of bareStringPathParameters(spec)) {
    if (nonIds.some((entry) => entry.parameter === name)) continue;
    findings.push({
      location: `${OPENAPI_FILE} ${route}`,
      message: `path parameter \`${name}\` is a bare string. If it is a row's key, name it \`…Id\` (the hook then types it a UUID); otherwise give it a pattern or enum, or list it in NON_ID_PATH_PARAMETERS with what it is.`,
    });
  }
  for (const entry of nonIds) {
    if (!bareStringPathParameters(spec).some(({ name }) => name === entry.parameter)) {
      findings.push({ location: 'NON_ID_PATH_PARAMETERS', message: `\`${entry.parameter}\` names no bare string path parameter; remove the entry.` });
    }
  }
  for (const entry of exceptions) {
    if (entry.reason.trim() === '') findings.push({ location: 'ID_PATH_PARAMETER_EXCEPTIONS', message: `\`${entry.parameter}\` gives no reason.` });
    if (!parameters.some(({ name, schema }) => name === entry.parameter && schema.pattern === entry.pattern)) {
      findings.push({ location: 'ID_PATH_PARAMETER_EXCEPTIONS', message: `\`${entry.parameter}\` names no path parameter carrying its pattern; remove the entry.` });
    }
  }
  return findings;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { warnOnly } = parseRuleCheckArgs();
  reportFindings({
    title: 'OpenAPI id path parameters',
    findings: evaluateIdPathParameters(JSON.parse(readFileSync(OPENAPI_FILE, 'utf8'))),
    warnOnly,
    emptyMessage: 'OpenAPI id path parameters: every id in a route path is a UUID.',
  });
}
