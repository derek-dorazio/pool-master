/**
 * #2863 — every id in a published route path is a UUID.
 *
 * A path parameter named `id` or `…Id` names a row by its primary key, and every key is a UUID. One
 * left untyped let any string reach Prisma, which threw "Error creating UUID": the route answered
 * 500 instead of 400. The API's route hook (`packages/core-api/src/plugins/id-path-parameters.ts`)
 * types each one `format: uuid`; this check holds the generated API
 * (`packages/shared/generated/openapi.json`) to the same rule, so a route that escapes the hook (a
 * params schema given by reference, a parameter declared with a shape of its own) is a finding.
 *
 * THE RULE. Each such path parameter carries `format: uuid`, or is listed below with the exact
 * pattern it carries instead and the reason. An entry that matches no parameter, or whose
 * parameter no longer carries its pattern, is a finding too, so the list cannot drift.
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { isIdPathParameter } from '../packages/core-api/src/plugins/id-path-parameters.ts';
import { parseRuleCheckArgs, reportFindings } from './rule-check-utils.mjs';

export const OPENAPI_FILE = 'packages/shared/generated/openapi.json';
const METHODS = ['get', 'post', 'put', 'patch', 'delete'];
const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';

/** Id path parameters that take something besides a UUID, each with the pattern it carries. */
export const ID_PATH_PARAMETER_EXCEPTIONS = [
  {
    parameter: 'userId',
    pattern: `^(me|${UUID})$`,
    reason: 'The user routes also take `me`, the caller; the pattern admits only `me` or a UUID.',
  },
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

export function evaluateIdPathParameters(spec, exceptions = ID_PATH_PARAMETER_EXCEPTIONS) {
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
