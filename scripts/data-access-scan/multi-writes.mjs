/**
 * Service and job functions that write through two or more repository methods.
 *
 * Every write route and job is one unit of work, so such writes commit together
 * (`rules/architecture-rules.md` §5 *What shares a transaction*), unless they run under
 * `writesCommitOneByOne`, `storeFromRead`, `afterCommit` or `keepWhateverTheOutcome`, which this scan marks.
 * Read each marked one for a write that a later failure would leave half done, and each unmarked
 * one for a call that leaves the process between its writes.
 *
 * Usage: `node scripts/data-access-scan/multi-writes.mjs`
 */
import { relative } from 'node:path';
import { pathToFileURL } from 'node:url';

import ts from 'typescript';

import { createProgram } from '../query-call-sites.mjs';
import { isAdapterPath, isPortPath, repoRoot } from './program.mjs';

/** A repository method name that changes rows. */
export const WRITE_VERB = /^(create|update|delete|remove|record|apply|set|mark|replace|raise|resolve|waive|escalate|enqueue|transition|insert|upsert|save|add|accept|revoke|write|settle|clear|reset|move|assign|bind|attach|detach|seat|cancel|void|reopen|activate|inactivate|deactivate|extend|renew|grant|consume|claim|complete|fail|release|lock|rename|change|store)/;

/** The unit-of-work helpers that commit outside the request's or job's own transaction. */
export const OWN_COMMIT = new Set(['writesCommitOneByOne', 'storeFromRead', 'afterCommit', 'keepWhateverTheOutcome']);

function ownCommitAround(node, stop) {
  for (let current = node.parent; current && current !== stop; current = current.parent) {
    if (ts.isCallExpression(current)) {
      const callee = current.expression;
      const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : null;
      if (name && OWN_COMMIT.has(name)) return name;
    }
  }
  return null;
}

/** `{ file, line, name, writes, ownCommit }` for each function in `modules/` with two or more repository writes. */
export function findMultiWrites(program, { root = repoRoot } = {}) {
  const checker = program.getTypeChecker();
  const isRepositoryDeclaration = (declaration) => {
    const path = relative(root, declaration.getSourceFile().fileName);
    return isPortPath(path) || isAdapterPath(path);
  };
  const found = [];
  for (const source of program.getSourceFiles()) {
    const file = relative(root, source.fileName);
    if (source.isDeclarationFile || !file.startsWith('packages/core-api/src/modules/')) continue;
    const visitFunction = (fn) => {
      const writes = [];
      const marks = new Set();
      const visit = (node) => {
        if (node !== fn && ts.isFunctionLike(node) && !ownCommitAround(node, fn)) {
          visitFunction(node);
          return;
        }
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && WRITE_VERB.test(node.expression.name.text)) {
          const declarations = checker.getSymbolAtLocation(node.expression.name)?.getDeclarations() ?? [];
          if (declarations.some(isRepositoryDeclaration)) {
            writes.push(node.expression.name.text);
            const mark = ownCommitAround(node, fn);
            if (mark) marks.add(mark);
          }
        }
        ts.forEachChild(node, visit);
      };
      ts.forEachChild(fn, visit);
      if (writes.length >= 2) {
        const name = fn.name?.getText() ?? (fn.parent && ts.isVariableDeclaration(fn.parent) ? fn.parent.name.getText() : '(anonymous)');
        found.push({ file, line: source.getLineAndCharacterOfPosition(fn.getStart()).line + 1, name, writes, ownCommit: [...marks] });
      }
    };
    const top = (node) => {
      if (ts.isFunctionLike(node) && node.body) visitFunction(node);
      else ts.forEachChild(node, top);
    };
    top(source);
  }
  return found;
}

export function multiWritesReport(found) {
  const lines = ['## Functions with two or more repository writes', '', `${found.length} function(s); those marked commit outside their request's or job's unit of work.`, ''];
  for (const item of found) lines.push(`- ${item.file}:${item.line} \`${item.name}\`: ${item.writes.join(', ')}${item.ownCommit.length ? ` (${item.ownCommit.join(', ')})` : ''}`);
  return lines.join('\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  console.log(multiWritesReport(findMultiWrites(createProgram())));
}
