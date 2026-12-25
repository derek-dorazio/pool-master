#!/usr/bin/env npx tsx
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
 *
 * Usage: npx tsx scripts/validate-openapi-spec.ts
 * Exit code: 1 if any operation misses one of them.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

interface OpenAPISpec {
  paths: Record<string, Partial<Record<string, {
    operationId?: string;
    summary?: string;
    tags?: string[];
    responses?: Record<string, {
      content?: Record<string, unknown>;
    }>;
  }>>>;
}

const HTTP_METHODS = ['get', 'post', 'put', 'delete', 'patch'] as const;
const NO_CONTENT = '204';

/** What an operation's success responses miss: none at all, or JSON content on one that answers with a body. */
function successResponseGaps(responses: Record<string, { content?: Record<string, unknown> }> | undefined): string[] {
  const successes = Object.entries(responses ?? {}).filter(([status]) => status.startsWith('2'));
  if (successes.length === 0) return ['a success (2xx) response'];
  return successes
    .filter(([status, response]) => status !== NO_CONTENT && !(response.content && 'application/json' in response.content))
    .map(([status]) => `JSON content on its ${status} response`);
}

function main() {
  const specPath = resolve(__dirname, '../packages/contract/generated/openapi.json');
  const spec = JSON.parse(readFileSync(specPath, 'utf-8')) as OpenAPISpec;

  const issues: string[] = [];
  let checkedCount = 0;

  for (const [path, methods] of Object.entries(spec.paths).sort(([a], [b]) => a.localeCompare(b))) {
    for (const method of HTTP_METHODS) {
      const operation = methods[method];
      if (!operation) continue;
      checkedCount++;

      const missing: string[] = [];
      if (!operation.operationId) missing.push('operationId');
      if (!operation.summary) missing.push('summary');
      if (!operation.tags?.length) missing.push('tags');
      missing.push(...successResponseGaps(operation.responses));

      if (missing.length > 0) issues.push(`  ${method.toUpperCase().padEnd(6)} ${path}\n         missing: ${missing.join(', ')}`);
    }
  }

  console.log('OpenAPI spec quality check');
  console.log(`  Checked: ${checkedCount} operations`);
  console.log(`  Failing: ${issues.length}`);

  if (issues.length > 0) {
    console.log(`\nIssues:\n${issues.join('\n')}`);
    process.exit(1);
  } else {
    console.log('\nEvery operation has an id, a summary, tags and its success responses.');
  }
}

main();
