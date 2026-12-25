/**
 * Every operation in the built OpenAPI document states what it is and what it answers with.
 *
 * Each operation must have:
 *   - an operationId, a summary and tags;
 *   - a success (2xx) response: a route that declares no response schema publishes none, and
 *     its answer then reaches the client unserialized and untyped;
 *   - JSON content on each success response but a 204, which has none.
 *
 * `scripts/check-openapi-named-schemas.mjs`, run after this by `api:validate`, then holds that each
 * body and response it finds is a named component.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HTTP_METHODS = ['get', 'post', 'put', 'delete', 'patch'];
const NO_CONTENT = '204';

/** What an operation's success responses miss: none at all, or JSON content on one that answers with a body. */
export function successResponseGaps(responses) {
  const successes = Object.entries(responses ?? {}).filter(([status]) => status.startsWith('2'));
  if (successes.length === 0) return ['a success (2xx) response'];
  return successes
    .filter(([status, response]) => status !== NO_CONTENT && !(response?.content && 'application/json' in response.content))
    .map(([status]) => `JSON content on its ${status} response`);
}

/** Each operation that misses an id, a summary, tags or its success responses, with what it misses. */
export function findIncompleteOperations(spec) {
  const issues = [];
  for (const [path, methods] of Object.entries(spec.paths ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
    for (const method of HTTP_METHODS) {
      const operation = methods?.[method];
      if (!operation) continue;
      const missing = [];
      if (!operation.operationId) missing.push('operationId');
      if (!operation.summary) missing.push('summary');
      if (!operation.tags?.length) missing.push('tags');
      missing.push(...successResponseGaps(operation.responses));
      if (missing.length > 0) issues.push({ operation: `${method.toUpperCase()} ${path}`, missing });
    }
  }
  return issues;
}

function main() {
  const specPath = resolve(dirname(fileURLToPath(import.meta.url)), '../packages/contract/generated/openapi.json');
  const issues = findIncompleteOperations(JSON.parse(readFileSync(specPath, 'utf-8')));
  if (issues.length === 0) {
    console.log('OpenAPI spec check: every operation has an id, a summary, tags and its success responses.');
    return;
  }
  console.error(`OpenAPI spec check: ${issues.length} operation(s) incomplete:`);
  for (const { operation, missing } of issues) console.error(`  ${operation}  missing: ${missing.join(', ')}`);
  process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
