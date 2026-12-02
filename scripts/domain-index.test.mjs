// The domain module index (packages/shared/domain/README.md) is the concept→owner map
// planners, implementers and reviewers read before computing a fact. It rots the moment a
// module is added without a row or a row names a module that is gone; these tests hold it to
// the folder and to the service files it names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const repoRoot = new URL('..', import.meta.url).pathname;
const domainDir = join(repoRoot, 'packages/shared/domain');
const modulesDir = join(repoRoot, 'packages/core-api/src/modules');
const readme = readFileSync(join(domainDir, 'README.md'), 'utf8');
const named = [...readme.matchAll(/`([\w./-]+\.ts)`/g)].map((m) => m[1]);

test('every domain module has a row in the domain index, so a new rule is findable before it is copied', () => {
  const modules = readdirSync(domainDir).filter(
    (file) => file.endsWith('.ts') && file !== 'index.ts' && !file.includes('.test.'),
  );
  const missing = modules.filter((file) => !named.includes(file));
  assert.deepEqual(missing, [], `add a row to packages/shared/domain/README.md for: ${missing.join(', ')}`);
});

test('every file the domain index names exists, so no row points at a module that is gone', () => {
  const gone = named.filter(
    (file) => !existsSync(join(domainDir, file)) && !existsSync(join(modulesDir, file)) && !existsSync(join(repoRoot, file)),
  );
  assert.deepEqual(gone, [], `packages/shared/domain/README.md names missing files: ${gone.join(', ')}`);
});
