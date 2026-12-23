// `npm run api:diff [base]`: prints how this checkout's built OpenAPI spec differs from the spec
// the base builds (default: where this branch left origin/main). A reading tool for a reviewer who
// wants the spec's own diff; it gates nothing (rules/architecture-rules.md §2 *Contract Output Is
// Built, Never Committed*). The contract's source is the route schema and DTO diff the pull request already shows.
//
// The base's routes are exported from a temporary worktree with this checkout's installed
// dependencies, so a dependency the branch upgrades shows up as part of the diff.
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = process.cwd();
const scratch = resolve(root, '.turbo/api-diff');
const baseTree = resolve(scratch, 'base');
const baseSpec = resolve(scratch, 'base-openapi.json');
const currentSpec = resolve(root, 'packages/contract/generated/openapi.json');
const schemaIn = (tree) => resolve(tree, 'packages/core-api/prisma/schema.prisma');

function run(command, args, { env = {}, quiet = false, allowFailure = false } = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    stdio: quiet ? ['ignore', 'pipe', 'pipe'] : 'inherit',
  });
  if (result.status !== 0 && !allowFailure) {
    throw new Error(`${command} ${args.join(' ')} failed${quiet ? `:\n${result.stdout}${result.stderr}` : ''}`);
  }
  return result;
}

const baseRef = process.argv[2] ?? run('git', ['merge-base', 'HEAD', 'origin/main'], { quiet: true }).stdout.trim();

run('npm', ['run', '-s', 'api:refresh']);

let failed = false;
rmSync(scratch, { recursive: true, force: true });
run('git', ['worktree', 'prune'], { quiet: true });
mkdirSync(scratch, { recursive: true });
try {
  run('git', ['worktree', 'add', '--detach', baseTree, baseRef], { quiet: true });
  // The base's packages from its own sources; its tsconfig may predate tsconfig.sources.json.
  const sources = resolve(scratch, 'tsconfig.sources.json');
  writeFileSync(sources, JSON.stringify({
    extends: resolve(root, 'tsconfig.base.json'),
    compilerOptions: {
      paths: {
        '@poolmaster/contract': [resolve(baseTree, 'packages/contract/index.ts')],
        '@poolmaster/contract/*': [resolve(baseTree, 'packages/contract/*')],
        '@poolmaster/shared': [resolve(baseTree, 'packages/shared/index.ts')],
        '@poolmaster/shared/*': [resolve(baseTree, 'packages/shared/*')],
      },
    },
    files: [],
  }));
  // The one installed Prisma client is the base schema's while its routes are read.
  run('npx', ['--no-install', 'prisma', 'generate', '--schema', schemaIn(baseTree)], { quiet: true });
  run('node', ['--import', 'tsx', resolve(baseTree, 'packages/core-api/scripts/export-openapi.ts')], {
    env: { TSX_TSCONFIG_PATH: sources, OPENAPI_OUTPUT_PATH: baseSpec },
    quiet: true,
  });
  const diff = run('git', ['diff', '--no-index', '--no-color', baseSpec, currentSpec], { quiet: true, allowFailure: true });
  console.log(diff.stdout === '' ? `The built spec is the same as ${baseRef}'s.` : diff.stdout);
} catch (error) {
  console.error(error.message);
  failed = true;
} finally {
  run('npx', ['--no-install', 'prisma', 'generate', '--schema', schemaIn(root)], { quiet: true });
  run('git', ['worktree', 'remove', '--force', baseTree], { quiet: true, allowFailure: true });
  rmSync(scratch, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
