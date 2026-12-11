/**
 * Prisma's `strictUndefinedChecks` stays on (rules/architecture-rules.md §5 *One function per
 * question*, "No value that may be undefined in a query"): with it off, an `undefined` in a
 * `where` silently reads every row again.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SCHEMA = join(__dirname, '../../../packages/core-api/prisma/schema.prisma');

function previewFeaturesOf(schema: string): string[] {
  const generator = /generator\s+client\s*\{([^}]*)\}/.exec(schema)?.[1] ?? '';
  const list = /previewFeatures\s*=\s*\[([^\]]*)\]/.exec(generator)?.[1] ?? '';
  return [...list.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
}

describe('Prisma client generator', () => {
  it('keeps strictUndefinedChecks on, so an undefined value in a query throws instead of dropping the filter', () => {
    expect(previewFeaturesOf(readFileSync(SCHEMA, 'utf8'))).toContain('strictUndefinedChecks');
  });
});
