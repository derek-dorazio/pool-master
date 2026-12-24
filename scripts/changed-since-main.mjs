// The files a branch changes against main, for the gates' local `--changed` modes: everything
// `git diff` shows from the merge base with main to the working tree, plus untracked files. It runs
// no tests. CI never uses it: CI's gates judge the whole suite.
import { execFileSync } from 'node:child_process';

export const DEFAULT_BASE = 'origin/main';

const git = (args) => execFileSync('git', args, { encoding: 'utf8' }).trim();

/** Repository-relative paths changed since the merge base of `base` and HEAD, untracked files included. */
export function changedSinceMain(base = DEFAULT_BASE) {
  const mergeBase = git(['merge-base', base, 'HEAD']);
  const lines = (text) => text.split('\n').filter((line) => line !== '');
  return new Set([
    ...lines(git(['diff', '--name-only', '--diff-filter=d', mergeBase])),
    // --full-name: repository-relative like `git diff --name-only`, from whatever directory this runs in.
    ...lines(git(['ls-files', '--others', '--exclude-standard', '--full-name'])),
  ]);
}

/** `--changed` or `--changed=<ref>` among `argv`: the ref to diff against, or null when absent. */
export function changedArg(argv) {
  const arg = argv.find((each) => each === '--changed' || each.startsWith('--changed='));
  if (arg === undefined) return null;
  return arg === '--changed' ? DEFAULT_BASE : arg.slice('--changed='.length);
}
