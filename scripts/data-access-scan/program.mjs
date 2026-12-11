/**
 * The TypeScript program the data-access scans read: everything `tests/tsconfig.json` compiles,
 * which is core-api, shared and the tests, so a scan can tell production callers from test ones.
 */
import { dirname, join, relative } from 'node:path';

import ts from 'typescript';

export const repoRoot = new URL('../..', import.meta.url).pathname;

export function createScanProgram(configFile = join(repoRoot, 'tests/tsconfig.json')) {
  const config = ts.readConfigFile(configFile, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, dirname(configFile));
  return ts.createProgram({ rootNames: parsed.fileNames, options: { ...parsed.options, noEmit: true } });
}

export const repoPath = (fileName, root = repoRoot) => relative(root, fileName);

/** A test file: anything under `tests/`, a `*.test.ts`, or a `__tests__` folder. */
export const isTestPath = (path) => path.startsWith('tests/') || /\.test\.tsx?$|\/__tests__\//.test(path);

export const isPortPath = (path) => /(?:^|\/)packages\/shared\/db\/[\w-]*ports\.ts$/.test(path);
export const isAdapterPath = (path) => /(?:^|\/)packages\/core-api\/src\/adapters\//.test(path);

/** `Class.method` / `function` names of the functions around a node, outermost first. */
export function enclosingName(node) {
  const parts = [];
  for (let current = node.parent; current; current = current.parent) {
    if ((ts.isMethodDeclaration(current) || ts.isFunctionDeclaration(current)) && current.name) parts.unshift(current.name.getText());
    else if ((ts.isArrowFunction(current) || ts.isFunctionExpression(current)) && current.parent && ts.isVariableDeclaration(current.parent)) parts.unshift(current.parent.name.getText());
    else if (ts.isClassDeclaration(current) && current.name) {
      parts.unshift(current.name.text);
      break;
    }
  }
  return parts.join('.');
}
