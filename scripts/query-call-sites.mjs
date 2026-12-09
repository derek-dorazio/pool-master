/**
 * Every Prisma query call in core-api source: the static half of the repository query gate
 * (rules/testing-rules.md §9C *Every Query Runs In A Repository Test*).
 *
 * A query call is a call of a Prisma model operation (`db.contest.findMany(...)`,
 * `tx.entry.updateMany(...)`), found with the TypeScript type checker: the callee's receiver is a
 * Prisma model delegate (`Prisma.<Model>Delegate`), however it was reached (a client, a
 * transaction client, a delegate held in a variable). Each call gets a key that survives edits
 * elsewhere in its file:
 *
 *   <file>#<enclosing function>#<model>.<operation>[#<n>]
 *
 * where the enclosing function is `Class.method`, a function's name, or the name of the variable
 * an arrow function is assigned to, and `#<n>` (from 2) tells apart repeats of the same model and
 * operation inside one function. Its location (line and column of the operation's name) is what
 * the integration run's recorder sees in Prisma's call-site stack, so a run maps back to keys.
 *
 * Usage: `node scripts/query-call-sites.mjs` prints every key with its location.
 */
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

export const QUERY_SOURCE_ROOT = 'packages/core-api/src';

/** The model operations a query call can name. `$transaction` and raw SQL are not model calls. */
export const QUERY_OPERATIONS = new Set([
  'aggregate',
  'count',
  'create',
  'createMany',
  'createManyAndReturn',
  'delete',
  'deleteMany',
  'findFirst',
  'findFirstOrThrow',
  'findMany',
  'findUnique',
  'findUniqueOrThrow',
  'groupBy',
  'update',
  'updateMany',
  'updateManyAndReturn',
  'upsert',
]);

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function isDelegateType(type) {
  const symbol = type.aliasSymbol ?? type.getSymbol();
  if (symbol && /Delegate$/.test(symbol.getName())) return true;
  if (type.isUnion()) return type.types.every(isDelegateType);
  return false;
}

function nameOf(node) {
  if (!node) return null;
  if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) return node.text;
  if (ts.isStringLiteral(node) || ts.isNumericLiteral(node)) return node.text;
  if (ts.isComputedPropertyName(node)) return null;
  return null;
}

/** `Class.method`, `function`, or the variable/property an arrow is assigned to; outermost first. */
function enclosingName(node) {
  const parts = [];
  for (let current = node.parent; current; current = current.parent) {
    let name = null;
    if (ts.isMethodDeclaration(current) || ts.isGetAccessor(current) || ts.isSetAccessor(current)) {
      name = nameOf(current.name);
    } else if (ts.isConstructorDeclaration(current)) {
      name = 'constructor';
    } else if (ts.isFunctionDeclaration(current)) {
      name = nameOf(current.name);
    } else if (ts.isFunctionExpression(current) || ts.isArrowFunction(current)) {
      const parent = current.parent;
      if (parent && (ts.isVariableDeclaration(parent) || ts.isPropertyDeclaration(parent) || ts.isPropertyAssignment(parent))) {
        name = nameOf(parent.name);
      }
    } else if (ts.isClassDeclaration(current) || ts.isClassExpression(current)) {
      name = nameOf(current.name) ?? '(class)';
    }
    if (name) parts.unshift(name);
  }
  return parts.length > 0 ? parts.join('.') : '(module)';
}

/** The nearest named method or function around `node` (what `enclosing` names), or null. */
export function enclosingFunction(node) {
  for (let current = node.parent; current; current = current.parent) {
    if (ts.isMethodDeclaration(current) || ts.isFunctionDeclaration(current) || ts.isConstructorDeclaration(current)) return current;
    if ((ts.isFunctionExpression(current) || ts.isArrowFunction(current)) && current.parent &&
      (ts.isVariableDeclaration(current.parent) || ts.isPropertyDeclaration(current.parent) || ts.isPropertyAssignment(current.parent))) {
      return current;
    }
  }
  return null;
}

export function createProgram() {
  const configPath = join(repoRoot, 'packages/core-api/tsconfig.json');
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, dirname(configPath));
  return ts.createProgram({ rootNames: parsed.fileNames, options: { ...parsed.options, noEmit: true } });
}

/**
 * Every query call: `{ key, file, line, column, model, operation, enclosing, call, owner }`, `file`
 * relative to the repo root, `line`/`column` 1-based at the operation's name, `call` the call's
 * node and `owner` the method or function node `enclosing` names.
 */
export function findQueryCallSites(program = createProgram()) {
  const checker = program.getTypeChecker();
  const sourceRoot = join(repoRoot, QUERY_SOURCE_ROOT) + '/';
  const sites = [];
  for (const sourceFile of program.getSourceFiles()) {
    if (!sourceFile.fileName.startsWith(sourceRoot) || sourceFile.isDeclarationFile) continue;
    const file = relative(repoRoot, sourceFile.fileName);
    const seen = new Map();
    const visit = (node) => {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        QUERY_OPERATIONS.has(node.expression.name.text)
      ) {
        const receiver = node.expression.expression;
        const type = checker.getTypeAtLocation(receiver);
        if (isDelegateType(checker.getApparentType(type))) {
          const operation = node.expression.name.text;
          const model = ts.isPropertyAccessExpression(receiver)
            ? receiver.name.text
            : receiver.getText(sourceFile);
          const enclosing = enclosingName(node);
          const base = `${file}#${enclosing}#${model}.${operation}`;
          const count = (seen.get(base) ?? 0) + 1;
          seen.set(base, count);
          const position = sourceFile.getLineAndCharacterOfPosition(node.expression.name.getStart(sourceFile));
          sites.push({
            key: count === 1 ? base : `${base}#${count}`,
            file,
            line: position.line + 1,
            column: position.character + 1,
            model,
            operation,
            enclosing,
            call: node,
            owner: enclosingFunction(node),
          });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }
  if (sites.length === 0) {
    // An empty inventory means the type checker could not see Prisma's delegate types, almost
    // always because the Prisma client was not generated. Passing then would wave every query through.
    throw new Error(
      'Found no Prisma query calls in packages/core-api/src. Run `npx prisma generate --schema=packages/core-api/prisma/schema.prisma` first.',
    );
  }
  return sites.sort((a, b) => a.key.localeCompare(b.key));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  for (const site of findQueryCallSites()) {
    console.log(`${site.key}\t${site.file}:${site.line}:${site.column}`);
  }
}
