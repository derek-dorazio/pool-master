/**
 * Every production call in core-api to a core-api function or a repository port method, with what
 * the caller reads of the answer: which properties, whether it only counts the rows or asks if
 * there is one, whether it picks one row out of a list, and where it hands the whole answer on.
 *
 * What it shows: a call many callers use for different parts of its answer is one name over
 * several questions, a caller that reads none of a relation loads it unread, and a caller that
 * picks one row from a list wanted a read by key (`rules/architecture-rules.md` §5 *Every data
 * call says what it is for*). Whether any of those is a fault is for the person reading: the
 * caller's purpose is not in the code.
 *
 * A tool of the `wide-scan` skill and nothing else. It is no check: it is in no gate, it exits
 * zero whatever it finds, and its output is never committed or compared with an earlier run.
 *
 * Limits: a value is followed into the functions it is handed to, five deep. A value put in an
 * object, an array or a return is not followed further and is marked as handed on.
 *
 * Usage: `node scripts/data-access-scan/answer-uses.mjs [--json | --show <Name>]`
 */
import { pathToFileURL } from 'node:url';

import ts from 'typescript';

import { createScanProgram, enclosingName, isPortPath, isTestPath, repoPath } from './program.mjs';

const MAX_DEPTH = 5;
const CALLBACK_METHODS = new Set(['map', 'filter', 'find', 'some', 'every', 'flatMap', 'forEach', 'findLast', 'reduce', 'sort', 'toSorted']);
const KEEPS_ROWS = new Set(['filter', 'sort', 'toSorted', 'slice', 'values', 'entries', 'concat']);
const PICKS_ROW = new Set(['find', 'findLast', 'at', 'get']);

/** What the code around a value reads of it. Marks: `#length`, `#exists`, `#picked`, `>fn` (handed on), `>returned`, `>field`, `>spread`. */
function readsOfValue(checker, isFollowed, node, out, depth, memo) {
  let current = node;
  let parent = current.parent;
  while (parent && (ts.isAwaitExpression(parent) || ts.isParenthesizedExpression(parent) || ts.isNonNullExpression(parent) || ts.isAsExpression(parent))) {
    current = parent;
    parent = parent.parent;
  }
  if (!parent) return;
  const follow = (next) => readsOfValue(checker, isFollowed, next, out, depth, memo);
  const bind = (name, nextDepth = depth) => readsOfBinding(checker, isFollowed, name, out, nextDepth, memo);
  if (ts.isPropertyAccessExpression(parent) && parent.expression === current) {
    const name = parent.name.text;
    const call = ts.isCallExpression(parent.parent) && parent.parent.expression === parent ? parent.parent : null;
    if (name === 'length') out.add('#length');
    else if (call && CALLBACK_METHODS.has(name)) {
      const callback = call.arguments[0];
      if (callback && (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))) {
        const row = callback.parameters[name === 'reduce' ? 1 : 0];
        if (row) bind(row.name);
        if ((name === 'sort' || name === 'toSorted') && callback.parameters[1]) bind(callback.parameters[1].name);
      } else if (callback) out.add(`>${callback.getText().slice(0, 40)}`);
      if (PICKS_ROW.has(name)) out.add('#picked');
      if (PICKS_ROW.has(name) || KEEPS_ROWS.has(name)) follow(call);
    } else if (call && (PICKS_ROW.has(name) || KEEPS_ROWS.has(name))) {
      if (PICKS_ROW.has(name)) out.add('#picked');
      follow(call);
    } else out.add(name);
    return;
  }
  if (ts.isElementAccessExpression(parent) && parent.expression === current) {
    out.add('#picked');
    follow(parent);
    return;
  }
  if (ts.isVariableDeclaration(parent) && parent.initializer === current) return bind(parent.name);
  if (ts.isReturnStatement(parent) || (ts.isArrowFunction(parent) && parent.body === current)) return void out.add('>returned');
  if (ts.isCallExpression(parent) && parent.arguments.includes(current)) {
    const declaration = checker.getResolvedSignature(parent)?.declaration;
    const parameter = declaration?.parameters?.[parent.arguments.indexOf(current)];
    if (declaration?.body && parameter && !parameter.dotDotDotToken && depth < MAX_DEPTH && isFollowed(declaration.getSourceFile().fileName)) {
      if (!memo.has(parameter)) {
        const reads = new Set();
        memo.set(parameter, reads);
        readsOfBinding(checker, isFollowed, parameter.name, reads, depth + 1, memo);
      }
      for (const read of memo.get(parameter)) out.add(read);
      return;
    }
    return void out.add(`>${parent.expression.getText().replace(/\s+/g, '').slice(-40)}`);
  }
  if (ts.isNewExpression(parent)) return void out.add(`>new ${parent.expression.getText()}`);
  if (ts.isForOfStatement(parent) && parent.expression === current) {
    if (ts.isVariableDeclarationList(parent.initializer)) bind(parent.initializer.declarations[0].name);
    return;
  }
  if (ts.isSpreadElement(parent) || ts.isSpreadAssignment(parent)) return void out.add('>spread');
  if (ts.isPropertyAssignment(parent) || ts.isShorthandPropertyAssignment(parent)) return void out.add('>field');
  if (ts.isArrayLiteralExpression(parent)) return follow(parent);
  if (ts.isBinaryExpression(parent) && [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(parent.operatorToken.kind)) return follow(parent);
  if (ts.isConditionalExpression(parent) && parent.condition !== current) return follow(parent);
  if (ts.isPrefixUnaryExpression(parent) || ts.isIfStatement(parent) || ts.isBinaryExpression(parent) || ts.isConditionalExpression(parent)) out.add('#exists');
}

/** What is read of a bound name (a variable, a parameter or a destructuring pattern) in its function. */
function readsOfBinding(checker, isFollowed, name, out, depth, memo) {
  if (depth > MAX_DEPTH + 1) return void out.add('>deeper');
  if (ts.isObjectBindingPattern(name)) {
    for (const element of name.elements) out.add(element.dotDotDotToken ? '>spread' : (element.propertyName ?? element.name).getText());
    return;
  }
  if (ts.isArrayBindingPattern(name)) {
    out.add('#picked');
    for (const element of name.elements) if (ts.isBindingElement(element)) readsOfBinding(checker, isFollowed, element.name, out, depth + 1, memo);
    return;
  }
  const symbol = checker.getSymbolAtLocation(name);
  if (!symbol) return;
  let scope = name.parent;
  while (scope && !ts.isFunctionLike(scope) && !ts.isSourceFile(scope)) scope = scope.parent;
  const visit = (node) => {
    if (ts.isIdentifier(node) && node !== name && node.text === name.text && checker.getSymbolAtLocation(node) === symbol) {
      if (ts.isShorthandPropertyAssignment(node.parent)) out.add('>field');
      else readsOfValue(checker, isFollowed, node, out, depth + 1, memo);
    }
    ts.forEachChild(node, visit);
  };
  visit(scope);
}

/** Whether a property holds a related record or a row list, not a plain column: an object or an array of objects, a `Date` and a list of plain values (ids, codes) aside. */
function isRelation(checker, type, depth = 0) {
  if (depth > 4) return true;
  const parts = (type.isUnion() ? type.types : [type]).filter((part) => !(part.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)));
  return parts.some((part) => {
    const element = checker.isArrayType(part) ? checker.getTypeArguments(part)[0] : null;
    if (element) return isRelation(checker, element, depth + 1);
    return Boolean(part.flags & ts.TypeFlags.Object) && checker.typeToString(part) !== 'Date';
  });
}

/** The answer of a callable: its row type's name, whether it is a list, the row's properties, and which of them are relations or row lists. */
function answerOf(checker, declaration) {
  const signature = checker.getSignatureFromDeclaration(declaration);
  if (!signature) return { type: '?', list: false, properties: [], relations: [] };
  let type = checker.getReturnTypeOfSignature(signature);
  type = checker.getAwaitedType(type) ?? type;
  if (type.isUnion()) type = type.types.find((part) => !(part.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined))) ?? type;
  const list = checker.isArrayType(type);
  if (list) type = checker.getTypeArguments(type)[0] ?? type;
  const name = checker.typeToString(type).slice(0, 80);
  const plain = type.flags & (ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike | ts.TypeFlags.VoidLike) || /^(Map|Set|Date|Promise)\b/.test(name);
  const properties = plain ? [] : checker.getPropertiesOfType(type);
  return {
    type: name,
    list,
    properties: properties.map((property) => property.getName()),
    relations: properties.filter((property) => isRelation(checker, checker.getTypeOfSymbolAtLocation(property, declaration))).map((property) => property.getName()),
  };
}

/** `Owner.name` of a called declaration, or null for one with no name. */
function nameOf(declaration) {
  const parent = declaration.parent;
  let name = declaration.name?.getText?.() ?? '';
  if (!name && (ts.isArrowFunction(declaration) || ts.isFunctionExpression(declaration)) && (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent) || ts.isPropertyDeclaration(parent))) name = parent.name.getText();
  if (!name) return null;
  if (ts.isClassLike(parent) || ts.isInterfaceDeclaration(parent)) return `${parent.name?.getText() ?? '?'}.${name}`;
  if (ts.isTypeLiteralNode(parent) && ts.isTypeAliasDeclaration(parent.parent)) return `${parent.parent.name.getText()}.${name}`;
  return name;
}

/** Every callable production code calls, with each call's caller and what it reads of the answer. */
export function collectAnswerUses(program, { root } = {}) {
  const checker = program.getTypeChecker();
  const path = (fileName) => (root ? repoPath(fileName, root) : repoPath(fileName));
  const isProduction = (fileName) => /(?:^|\/)packages\/core-api\/src\//.test(path(fileName)) && !isTestPath(path(fileName));
  const isCallable = (fileName) => isProduction(fileName) || isPortPath(path(fileName));
  const callables = new Map();
  const memo = new Map();
  for (const source of program.getSourceFiles()) {
    if (source.isDeclarationFile || !isProduction(source.fileName)) continue;
    const visit = (node) => {
      if (ts.isCallExpression(node)) {
        const declaration = checker.getResolvedSignature(node)?.declaration;
        const name = declaration && !ts.isJSDocSignature(declaration) && isCallable(declaration.getSourceFile().fileName) ? nameOf(declaration) : null;
        if (name) {
          const file = path(declaration.getSourceFile().fileName);
          const id = `${file}#${name}`;
          if (!callables.has(id)) callables.set(id, { key: name, file, line: declaration.getSourceFile().getLineAndCharacterOfPosition(declaration.getStart()).line + 1, answer: answerOf(checker, declaration), calls: [] });
          const reads = new Set();
          readsOfValue(checker, isProduction, node, reads, 0, memo);
          callables.get(id).calls.push({ file: path(source.fileName), line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1, caller: enclosingName(node), reads: [...reads].sort() });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return [...callables.values()];
}

/**
 * Per callable: its calls, the files they are in, the distinct sets of properties callers read,
 * and what no caller reads directly, relations and row lists apart from plain columns: an unread
 * column of a row that is read is no finding, an unread relation or row list can be one.
 */
export function summarizeAnswerUses(callables) {
  return callables.map((callable) => {
    const properties = new Set(callable.answer.properties);
    const readSets = callable.calls.map((call) => call.reads.filter((read) => properties.has(read)));
    const readByAny = new Set(readSets.flat());
    return {
      ...callable,
      files: new Set(callable.calls.map((call) => call.file)).size,
      readSets: [...new Set(readSets.map((set) => set.join(',')))].sort(),
      handedOn: callable.calls.filter((call) => call.reads.some((read) => read.startsWith('>'))).length,
      pickedFromList: callable.answer.list ? callable.calls.filter((call) => call.reads.includes('#picked')) : [],
      onlyCountedOrTested: callable.calls.filter((call) => call.reads.length > 0 && call.reads.every((read) => read === '#length' || read === '#exists')),
      relationsNeverReadDirectly: callable.answer.relations.filter((property) => !readByAny.has(property)),
      columnsNeverReadDirectly: callable.answer.properties.filter((property) => !readByAny.has(property) && !callable.answer.relations.includes(property)),
    };
  });
}

const site = (call) => `${call.caller || '(module)'} (${call.file}:${call.line})`;

/** One callable's callers in full: what `--show` prints. */
export function showAnswerUses(summary, name) {
  const lines = [];
  for (const callable of summary.filter((item) => item.key === name || item.key.endsWith(`.${name}`))) {
    lines.push(`## \`${callable.key}\` (${callable.file}:${callable.line})`, '', `Answers ${callable.answer.list ? 'a list of ' : ''}\`${callable.answer.type}\`: ${callable.answer.properties.map((property) => (callable.answer.relations.includes(property) ? `${property}*` : property)).join(', ') || 'no properties'} (\`*\` is a relation or row list)`, '');
    for (const call of callable.calls) lines.push(`- ${site(call)}: ${call.reads.join(', ') || 'reads nothing of it'}`);
    lines.push('', `Relations and row lists no caller reads directly: ${callable.relationsNeverReadDirectly.join(', ') || 'none'}`, `Columns no caller reads directly (no finding by themselves): ${callable.columnsNeverReadDirectly.join(', ') || 'none'}`, '');
  }
  return lines.join('\n');
}

/** The scan's markdown: answers read in many different parts, lists a caller picks one row from, and answers only counted or tested. */
export function answerUsesReport(summary, { top = 60 } = {}) {
  const lines = ['## What callers read of each answer', '', 'A place to start reading, not a list of faults. `node scripts/data-access-scan/answer-uses.mjs --show <Name>` prints every caller of one.', ''];
  const shared = summary.filter((item) => item.answer.properties.length > 0 && item.files >= 2 && item.readSets.length >= 2).sort((a, b) => b.calls.length * b.readSets.length - a.calls.length * a.readSets.length);
  lines.push(`### One answer, callers reading different parts (first ${Math.min(top, shared.length)} of ${shared.length}, most calls and most different parts first)`, '', 'An unread column of a row that is read is no finding; an unread relation or row list can be one, so the two are apart.', '', '| Call | Answers | Calls | Files | Different parts read | Handed on whole | Relations and row lists no caller reads directly | Columns no caller reads directly |', '|---|---|---|---|---|---|---|---|');
  for (const item of shared.slice(0, top)) lines.push(`| \`${item.key}\` (${item.file}:${item.line}) | ${item.answer.list ? 'list of ' : ''}\`${item.answer.type}\` (${item.answer.properties.length}) | ${item.calls.length} | ${item.files} | ${item.readSets.length} | ${item.handedOn} | ${item.relationsNeverReadDirectly.join(', ') || '-'} | ${item.columnsNeverReadDirectly.join(', ') || '-'} |`);
  const picked = summary.filter((item) => item.pickedFromList.length > 0).sort((a, b) => b.pickedFromList.length - a.pickedFromList.length);
  lines.push('', `### A list a caller picks one row from (${picked.length})`, '');
  for (const item of picked) lines.push(`- \`${item.key}\` (${item.file}:${item.line}): ${item.pickedFromList.map(site).join('; ')}`);
  const counted = summary.filter((item) => item.answer.properties.length > 0 && item.onlyCountedOrTested.length > 0).sort((a, b) => b.onlyCountedOrTested.length - a.onlyCountedOrTested.length);
  lines.push('', `### An answer a caller only counts or tests for (${counted.length})`, '');
  for (const item of counted) lines.push(`- \`${item.key}\` (${item.file}:${item.line}): ${item.onlyCountedOrTested.map(site).join('; ')}`);
  return lines.join('\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const summary = summarizeAnswerUses(collectAnswerUses(createScanProgram()));
  const show = process.argv.indexOf('--show');
  if (process.argv.includes('--json')) console.log(JSON.stringify(summary, null, 2));
  else console.log(show > 0 ? showAnswerUses(summary, process.argv[show + 1]) : answerUsesReport(summary));
}
