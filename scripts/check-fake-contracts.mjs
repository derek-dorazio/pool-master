/**
 * In-memory fakes match their Postgres adapter (rules/testing-rules.md §2 *In-memory fakes*).
 *
 * A fake in `tests/support/in-memory-*.ts` stores rows and answers a service test's reads itself.
 * When one of its port methods picks or orders rows (a `.filter`, `.find`, `.some`, `.every`,
 * `.findIndex`, `.findLast`, `.sort` or `.toSorted` in its body, or a call of a helper in the same
 * file that does), it re-implements the adapter's query, and a service test passes on the fake's
 * version of it: how code-scan finding A1 shipped. So each such method runs in a shared contract
 * suite against both the fake and the Postgres adapter:
 *
 *   - a file `tests/integration/contracts/<name>.contract.integration.ts` imports the fake's module
 *     and calls `describeRepositoryContract(...)` (`tests/integration/repository-contract.ts`),
 *     which runs every case against both targets;
 *   - some test title path in it names the method with its port, `<Port>.<method>` or the method
 *     nested under a describe naming the port, as `rules:check:query-cases` reads titles.
 *
 * It fails on a filtering port method of a fake that no contract suite names. There is no
 * baseline: a fake whose filtering cannot be made to match its adapter is deleted instead.
 *
 * Usage: `node scripts/check-fake-contracts.mjs` (`--list` prints every filtering method).
 */
import { readFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

import { walkFiles } from './rule-check-utils.mjs';
import { namesOwnMethod, readTestTitlePaths } from './check-query-cases.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const FAKES_DIR = 'tests/support';
export const CONTRACTS_DIR = 'tests/integration/contracts';
const PORTS_DIR = join(repoRoot, 'packages/shared/db') + '/';

/** Array methods that pick or order rows. */
const SELECTING_CALLS = new Set(['filter', 'find', 'findLast', 'some', 'every', 'findIndex', 'findLastIndex', 'sort', 'toSorted']);

export function isFakeFile(path) {
  return /^in-memory-.*\.ts$/.test(basename(path)) && dirname(relative(repoRoot, path)) === FAKES_DIR;
}

function bodyOf(member) {
  if (ts.isMethodDeclaration(member) || ts.isFunctionDeclaration(member)) return member.body ?? null;
  const value = member.initializer;
  if (value && (ts.isArrowFunction(value) || ts.isFunctionExpression(value))) return value.body;
  return null;
}

function memberName(member) {
  return member.name && (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)) ? member.name.text : null;
}

/** Whether the type checker resolves a called name to the standard library only (a Map's `get`, an array's `map`). */
function isLibraryCall(checker, name) {
  const declarations = checker?.getSymbolAtLocation(name)?.getDeclarations() ?? [];
  return declarations.length > 0 && declarations.every((declaration) => /[\\/]typescript[\\/]lib[\\/]lib\.[^\\/]*\.d\.ts$/.test(declaration.getSourceFile().fileName));
}

/**
 * The names a body calls: `name(...)`, `x.name(...)`, `this.name(...)`. Given the type checker, a
 * call it resolves to the standard library keeps only its own name for the selecting calls, so a
 * Map's `get` is not taken for a helper of the fake's named `get`.
 */
function calledNames(body, checker) {
  const names = new Set();
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isIdentifier(callee) ? callee : ts.isPropertyAccessExpression(callee) ? callee.name : null;
      if (name && (SELECTING_CALLS.has(name.text) || !isLibraryCall(checker, name))) names.add(name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(body);
  return names;
}

/**
 * The names of the file's functions and methods that pick or order rows, directly or through
 * another one of them: a fixpoint over the file's own helpers, by name.
 */
export function selectingNames(source, checker) {
  const bodies = new Map();
  const visit = (node) => {
    const isMember = ts.isMethodDeclaration(node) || ts.isFunctionDeclaration(node)
      || ((ts.isPropertyAssignment(node) || ts.isPropertyDeclaration(node) || ts.isVariableDeclaration(node)) && bodyOf(node));
    if (isMember) {
      const name = memberName(node);
      const body = bodyOf(node);
      if (name && body) bodies.set(name, [...(bodies.get(name) ?? []), body]);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  const selecting = new Set();
  const called = new Map([...bodies].map(([name, list]) => [name, list.map((body) => calledNames(body, checker))]));
  for (const [name, list] of called) {
    if (list.some((names) => [...names].some((n) => SELECTING_CALLS.has(n)))) selecting.add(name);
  }
  let grew = true;
  while (grew) {
    grew = false;
    for (const [name, list] of called) {
      if (selecting.has(name)) continue;
      if (list.some((names) => [...names].some((n) => selecting.has(n) && bodies.has(n) && n !== name))) {
        selecting.add(name);
        grew = true;
      }
    }
  }
  return { selecting, bodySelects: (body) => [...calledNames(body, checker)].some((n) => SELECTING_CALLS.has(n) || (selecting.has(n) && bodies.has(n))) };
}

/** The port a property symbol is declared on, when that declaration is under packages/shared/db. */
function portsDeclaring(property) {
  const ports = [];
  for (const declaration of property?.getDeclarations() ?? []) {
    if (!declaration.getSourceFile().fileName.startsWith(PORTS_DIR)) continue;
    let holder = declaration.parent;
    if (holder && ts.isTypeLiteralNode(holder) && ts.isTypeAliasDeclaration(holder.parent)) holder = holder.parent;
    if (holder && (ts.isInterfaceDeclaration(holder) || ts.isTypeAliasDeclaration(holder) || ts.isClassDeclaration(holder)) && holder.name) ports.push(holder.name.text);
  }
  return ports;
}

function typesIn(type) {
  if (!type) return [];
  return type.isUnionOrIntersection() ? type.types.flatMap(typesIn) : [type];
}

/** The ports (interfaces under packages/shared/db) a fake's member implements, through any interface that extends them. */
function portOfMember(checker, member, name) {
  const holder = member.parent;
  let candidates = [];
  if (ts.isClassLike(holder)) {
    for (const clause of holder.heritageClauses ?? []) {
      if (clause.token !== ts.SyntaxKind.ImplementsKeyword) continue;
      for (const heritage of clause.types) candidates.push(...typesIn(checker.getTypeAtLocation(heritage)));
    }
  } else if (ts.isObjectLiteralExpression(holder)) {
    candidates = typesIn(checker.getContextualType(holder));
  }
  return [...new Set(candidates.flatMap((type) => portsDeclaring(checker.getPropertyOfType(type, name))))];
}

function where(node) {
  const source = node.getSourceFile();
  const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
  return `${relative(repoRoot, source.fileName)}:${line + 1}`;
}

export function createFakesProgram(files) {
  const configPath = join(repoRoot, 'tests/tsconfig.json');
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, dirname(configPath));
  return ts.createProgram({ rootNames: files, options: { ...parsed.options, noEmit: true } });
}

/** Every port method of every fake that picks or orders rows: `{ fake, port, name, at }`. */
export function findFilteringFakeMethods(files) {
  const program = createFakesProgram(files);
  const checker = program.getTypeChecker();
  const methods = [];
  for (const file of files) {
    const source = program.getSourceFile(file);
    if (!source) continue;
    const { bodySelects } = selectingNames(source, checker);
    const visit = (node) => {
      if ((ts.isMethodDeclaration(node) || ts.isPropertyAssignment(node) || ts.isPropertyDeclaration(node)) && bodyOf(node)) {
        const name = memberName(node);
        if (name && bodySelects(bodyOf(node))) {
          for (const port of portOfMember(checker, node, name)) {
            methods.push({ fake: relative(repoRoot, file), port, name, at: where(node) });
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return methods;
}

/** Whether a contract file imports the fake module at `fake` (repo-relative, `.ts`). */
export function importsFake(contractFile, contractText, fake) {
  const target = fake.replace(/\.ts$/, '');
  const source = ts.createSourceFile(contractFile, contractText, ts.ScriptTarget.Latest, true);
  return source.statements.some((statement) => ts.isImportDeclaration(statement)
    && ts.isStringLiteral(statement.moduleSpecifier)
    && relative(repoRoot, resolve(dirname(contractFile), statement.moduleSpecifier.text)) === target);
}

/** Findings: each filtering method no contract suite of its fake names, and suites that run on one target only. */
export function checkFakeContracts({ methods, contracts }) {
  const untested = [];
  const oneSided = contracts.filter((contract) => !/\bdescribeRepositoryContract\s*(<[^(]*>)?\s*\(/.test(contract.text)).map((contract) => contract.file);
  for (const method of methods) {
    const suites = contracts.filter((contract) => contract.fakes.includes(method.fake) && !oneSided.includes(contract.file));
    const named = suites.some((suite) => suite.titlePaths.some((path) => namesOwnMethod(path, { name: method.name, owners: [method.port] })));
    if (!named) untested.push(`${method.at} ${method.port}.${method.name}`);
  }
  return { untested, oneSided };
}

function main(argv) {
  const fakeFiles = walkFiles([FAKES_DIR], { include: isFakeFile });
  const methods = findFilteringFakeMethods(fakeFiles);
  if (argv.includes('--list')) {
    for (const method of methods) console.log(`${method.at}\t${method.port}.${method.name}`);
    return 0;
  }
  const contracts = walkFiles([CONTRACTS_DIR], { include: (path) => path.endsWith('.contract.integration.ts') }).map((file) => {
    const text = readFileSync(file, 'utf8');
    return {
      file: relative(repoRoot, file),
      text,
      fakes: fakeFiles.map((fake) => relative(repoRoot, fake)).filter((fake) => importsFake(file, text, fake)),
      titlePaths: readTestTitlePaths([file]),
    };
  });
  const result = checkFakeContracts({ methods, contracts });
  console.log(`Fake contracts: ${fakeFiles.length} fakes, ${methods.length} port methods that pick or order rows, each in a contract suite against Postgres.`);
  let failed = false;
  if (result.oneSided.length > 0) {
    failed = true;
    console.error(`\nContract files that do not run through describeRepositoryContract (${result.oneSided.length}):`);
    for (const file of result.oneSided) console.error(`  ${file}`);
    console.error('A contract suite runs each case against the fake and the Postgres adapter: call describeRepositoryContract (tests/integration/repository-contract.ts).');
  }
  if (result.untested.length > 0) {
    failed = true;
    console.error(`\nFake port methods that pick or order rows with no contract case (${result.untested.length}):`);
    for (const line of result.untested) console.error(`  ${line}`);
    console.error(
      `Add a case to the fake's contract suite in ${CONTRACTS_DIR} whose titles name "<Port>.<method>", seeding a row the method returns and one it leaves out, ` +
        "or delete the fake's filtering and script the service tests' answers with a typed double (rules/testing-rules.md §2 *In-memory fakes*).",
    );
  }
  return failed ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = main(process.argv.slice(2));
}
