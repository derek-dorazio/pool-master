/**
 * This package's `generate` task: builds `generated/` from the API's route schemas. The output is
 * a build product, never committed (`rules/architecture-rules.md` §2 *Contract Output Is Built, Never Committed*).
 * Turbo caches it on the sources it is built from (`turbo.json`), so it runs only when one changed.
 *
 *   1. the Prisma client, which the API's modules import
 *   2. `openapi.json`, exported from the API's registered routes
 *   3. the hey-api SDK, types, form schemas and query options (`openapi-ts.config.ts`)
 *   4. `api-types.ts`, the spec's `paths`, `components` and `operations` types
 *   5. `api-routes.ts`, the few literal paths (`api-routes.mjs`)
 *
 * Every step runs the TypeScript sources of the API and the packages it imports
 * (`tsconfig.sources.json`), so the task needs an install and nothing built. That is what lets
 * the API's own build read these types: the export only strips types, it never checks them.
 */
import { renameSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { createClient } from '@hey-api/openapi-ts';

import { writeApiRoutes } from './api-routes.mjs';
import { errorMessage, runStep, STEP_TIMEOUT_MS, withTimeout } from './steps.mjs';

const packageDir = resolve(import.meta.dirname, '..');
const root = resolve(packageDir, '../..');
const generatedDir = resolve(packageDir, 'generated');
// Built beside the output and moved into place at the end, so a reader (a test run, an editor)
// never meets a half-written folder, and a failed build leaves the last good output.
const nextDir = resolve(packageDir, '.generated-next');
const specPath = resolve(nextDir, 'openapi.json');
// `--no-install`: a tool that is not installed fails the step. npx would otherwise fetch its
// latest version, which is not the one the lockfile pins.

async function main() {
  // Start from nothing: a file a removed plugin once wrote must not outlive it.
  rmSync(nextDir, { recursive: true, force: true });

  runStep('npx', ['--no-install', 'prisma', 'generate', '--schema', resolve(root, 'packages/core-api/prisma/schema.prisma')], { cwd: root });

  runStep('node', ['--import', 'tsx', resolve(root, 'packages/core-api/scripts/export-openapi.ts')], {
    cwd: root,
    env: { TSX_TSCONFIG_PATH: resolve(root, 'tsconfig.sources.json'), OPENAPI_OUTPUT_PATH: specPath },
  });

  const { default: config } = await import(pathToFileURL(resolve(packageDir, 'openapi-ts.config.ts')).href);
  // The config's own plugins; only the input and output move to the folder being built.
  await withTimeout(
    createClient({ ...config, input: specPath, output: { path: resolve(nextDir, 'hey-api') } }),
    STEP_TIMEOUT_MS,
    'hey-api client generation',
  );

  runStep('npx', ['--no-install', 'openapi-typescript', specPath, '-o', resolve(nextDir, 'api-types.ts')], { cwd: root });

  writeApiRoutes(specPath, resolve(nextDir, 'api-routes.ts'));

  rmSync(generatedDir, { recursive: true, force: true });
  renameSync(nextDir, generatedDir);
}

try {
  await main();
} catch (error) {
  console.error(errorMessage(error));
  process.exitCode = 1;
}
// Exit explicitly: a handle left open by the generator must not hold the task open.
process.exit(process.exitCode ?? 0);
