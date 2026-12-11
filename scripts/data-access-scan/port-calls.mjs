/**
 * Every repository port method, its optional inputs, and every call of it, production or test,
 * with the shape of the arguments each call sends.
 *
 * What it finds: a method whose callers send many different shapes asks more than one question
 * (`rules/architecture-rules.md` §5 *One function per question*); an optional input only tests
 * send is a dead case (`rules/testing-rules.md` §9C *Every case has a production caller.*). The
 * checks fail the clear cases; this scan shows the rest for a person to read.
 *
 * Usage: `node scripts/data-access-scan/port-calls.mjs [--json]`
 */
import { pathToFileURL } from 'node:url';

import ts from 'typescript';

import { createScanProgram, enclosingName, isPortPath, isTestPath, repoPath } from './program.mjs';

const hasUndefined = (type) => type.flags & ts.TypeFlags.Undefined || (type.isUnion() && type.types.some((part) => part.flags & ts.TypeFlags.Undefined));

/** The optional inputs of a port method: `p?`, `p.field?`, and `p:union(n)`. */
export function optionalInputs(checker, method) {
  const inputs = [];
  for (const parameter of method.parameters) {
    const name = parameter.name.getText();
    if (parameter.questionToken || parameter.initializer) inputs.push(`${name}?`);
    const type = checker.getNonNullableType(checker.getTypeAtLocation(parameter));
    if (type.isUnion()) {
      if (type.types.some((part) => checker.getPropertiesOfType(part).length > 0 && !(part.flags & ts.TypeFlags.StringLike))) inputs.push(`${name}:union(${type.types.length})`);
      continue;
    }
    if (type.flags & ts.TypeFlags.StringLike || checker.isArrayType(type)) continue;
    for (const property of checker.getPropertiesOfType(type)) {
      if (property.flags & ts.SymbolFlags.Optional) inputs.push(`${name}.${property.getName()}?`);
    }
  }
  return inputs;
}

/** A call argument's shape: an object literal's keys (`key~` when the value may be absent), or its type. */
export function argumentShape(checker, argument) {
  if (!argument) return '-';
  if (ts.isObjectLiteralExpression(argument)) {
    const keys = argument.properties.map((property) => {
      if (ts.isSpreadAssignment(property)) return `...${property.expression.getText().replace(/\s+/g, ' ').slice(0, 30)}`;
      const key = property.name?.getText() ?? '?';
      const value = ts.isPropertyAssignment(property) ? property.initializer : ts.isShorthandPropertyAssignment(property) ? property.name : null;
      if (!value) return key;
      if (value.getText() === 'undefined') return '';
      const forks = ts.isConditionalExpression(value)
        || (ts.isBinaryExpression(value) && [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.AmpersandAmpersandToken].includes(value.operatorToken.kind));
      return forks || hasUndefined(checker.getTypeAtLocation(value)) ? `${key}~` : key;
    });
    return `{${keys.filter(Boolean).sort().join(',')}}`;
  }
  const type = checker.getTypeAtLocation(argument);
  if (type.flags & ts.TypeFlags.Undefined) return 'undefined';
  return `<${checker.typeToString(type).slice(0, 50)}>`;
}

/** The port method a called declaration is, directly or through a class that implements the port. */
function portKeyOf(checker, declaration, methods) {
  if (ts.isMethodSignature(declaration) && ts.isInterfaceDeclaration(declaration.parent) && isPortPath(declaration.getSourceFile().fileName)) {
    return `${declaration.parent.name.text}.${declaration.name.getText()}`;
  }
  if (ts.isMethodDeclaration(declaration) && ts.isClassLike(declaration.parent)) {
    for (const clause of declaration.parent.heritageClauses ?? []) {
      if (clause.token !== ts.SyntaxKind.ImplementsKeyword) continue;
      for (const heritage of clause.types) {
        const key = `${checker.getTypeAtLocation(heritage).symbol?.getName()}.${declaration.name.getText()}`;
        if (methods.has(key)) return key;
      }
    }
  }
  return null;
}

/** Every port method with its optional inputs and calls. */
export function collectPortCalls(program, { root } = {}) {
  const checker = program.getTypeChecker();
  const path = (fileName) => (root ? repoPath(fileName, root) : repoPath(fileName));
  const methods = new Map();
  for (const source of program.getSourceFiles()) {
    if (!isPortPath(path(source.fileName))) continue;
    ts.forEachChild(source, (node) => {
      if (!ts.isInterfaceDeclaration(node)) return;
      for (const member of node.members) {
        if (!ts.isMethodSignature(member)) continue;
        const key = `${node.name.text}.${member.name.getText()}`;
        methods.set(key, { key, file: path(source.fileName), line: source.getLineAndCharacterOfPosition(member.getStart()).line + 1, optional: optionalInputs(checker, member), calls: [] });
      }
    });
  }
  for (const source of program.getSourceFiles()) {
    if (source.isDeclarationFile || source.fileName.includes('node_modules')) continue;
    const file = path(source.fileName);
    const visit = (node) => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const declarations = checker.getSymbolAtLocation(node.expression.name)?.getDeclarations() ?? [];
        const key = declarations.map((declaration) => portKeyOf(checker, declaration, methods)).find(Boolean);
        if (key) {
          methods.get(key).calls.push({
            file,
            line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
            kind: isTestPath(file) ? 'test' : 'prod',
            caller: enclosingName(node),
            args: node.arguments.map((argument) => argumentShape(checker, argument)),
          });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return [...methods.values()];
}

/** Per method: production and test call counts and the distinct argument shapes production sends. */
export function summarize(methods) {
  return methods.map((method) => {
    const prod = method.calls.filter((call) => call.kind === 'prod');
    return {
      key: method.key,
      file: method.file,
      line: method.line,
      optional: method.optional,
      prodCalls: prod.length,
      testCalls: method.calls.length - prod.length,
      prodShapes: [...new Set(prod.map((call) => call.args.join(' ')))].sort(),
    };
  });
}

/** The scan's markdown: methods only tests call, and methods with optional inputs by distinct production shapes. */
export function portCallsReport(summary) {
  const lines = ['## Port methods', ''];
  const testOnly = summary.filter((method) => method.prodCalls === 0);
  lines.push(`### Called by no production code (${testOnly.length})`, '');
  for (const method of testOnly) lines.push(`- \`${method.key}\` (${method.file}:${method.line}), ${method.testCalls} test call(s)`);
  const forked = summary.filter((method) => method.optional.length > 0).sort((a, b) => b.prodShapes.length - a.prodShapes.length || b.optional.length - a.optional.length);
  lines.push('', `### Optional inputs and the shapes production sends (${forked.length})`, '', '| Method | Optional inputs | Prod calls | Distinct prod shapes |', '|---|---|---|---|');
  for (const method of forked) lines.push(`| \`${method.key}\` | ${method.optional.join(', ')} | ${method.prodCalls} | ${method.prodShapes.length}: ${method.prodShapes.map((shape) => `\`${shape}\``).join(', ')} |`);
  return lines.join('\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const methods = collectPortCalls(createScanProgram());
  console.log(process.argv.includes('--json') ? JSON.stringify(methods, null, 2) : portCallsReport(summarize(methods)));
}
