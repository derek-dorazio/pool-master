// What `npm install` and `npm ci` run last: the git hooks, then the contract output, so a fresh
// clone type-checks without anyone remembering a command (rules/architecture-rules.md §2
// *Contract Output Is Built, Never Committed*).
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

try {
  const husky = await import('husky');
  console.log(husky.default());
} catch (error) {
  // An install without dev dependencies (an image's runtime stage) has no husky.
  if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
}

// Only in a clone with its dev dependencies. CI restores the output its first job built, and an
// image build installs before it copies the sources and runs the step itself.
const inClone = existsSync('.git') && existsSync('node_modules/.bin/turbo') && !process.env.CI;
if (inClone) {
  const result = spawnSync('npm', ['run', '-s', 'api:refresh'], { stdio: 'inherit' });
  if (result.status !== 0) {
    // The install itself worked, and it is what fixing the cause needs. Every build, typecheck,
    // lint and test runs the same step first and fails on it, so nothing reads a missing output.
    console.warn(
      '\nThe contract output (packages/contract/generated) was not built: `npm run api:refresh` failed.\n'
      + 'Fix what it reports above and run it again.\n',
    );
  }
}
