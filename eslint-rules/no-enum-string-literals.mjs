/**
 * The web app names a contract enum member instead of writing its value as a string (#2107;
 * rules/domain-model-conventions-rules.md §17 *Rules Live In The Model, Not In Code*).
 *
 * `status === 'OPEN'`, `case 'FINAL':` and `type Mode = 'PICK_EM' | 'SURVIVOR'` all spell out a
 * contract value by hand. The compiler keeps the spelling valid, but a renamed or retired member
 * leaves the literal behind, and a literal union is a local copy of an enum the contract already
 * exports. The fix is the enum member (`ContestStatus.OPEN`) or the enum's type.
 *
 * `no-bare-enum-literals` covers only `x.field === 'X'` where `field` is a Prisma enum column. This
 * rule reads every enum the contract exports (a `const` object whose every value equals its key) and
 * reports a string literal equal to one of their values when it is compared (`===`, `!==`, `==`,
 * `!=`), used as a `case` label, or written as a literal type.
 *
 * A string that only happens to equal an enum value (a local tone, a CSS keyword) takes
 * `// poolmaster-allow-enum-literal: <reason>` on the line before.
 *
 * Rule: rules/domain-model-conventions-rules.md §17 *The web app holds no domain values*
 * Why lint: a string-literal union accepts a bare literal wherever the enum is due, so the
 * compiler cannot see that the enum's member was not used.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import ts from 'typescript';

import { allowMarkers } from './allow-markers.mjs';

const MARKER = 'poolmaster-allow-enum-literal';

const COMPARISON = new Set(['===', '!==', '==', '!=']);

let cache = null;

/**
 * The enums a contract source file declares: each `const` object whose every value is a string
 * equal to its key, with its values. The one definition of a contract enum.
 */
export function contractEnumDeclarations(path, text) {
  const kind = path.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const enumValues = new Map();
  for (const statement of ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, kind).statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      let init = declaration.initializer;
      while (init && (ts.isAsExpression(init) || ts.isSatisfiesExpression(init))) init = init.expression;
      if (!init || !ts.isObjectLiteralExpression(init) || init.properties.length === 0 || !ts.isIdentifier(declaration.name)) continue;
      const isEnum = init.properties.every((property) => {
        if (!ts.isPropertyAssignment(property) || !ts.isStringLiteral(property.initializer)) return false;
        const key = ts.isIdentifier(property.name) || ts.isStringLiteral(property.name) ? property.name.text : null;
        return key === property.initializer.text;
      });
      if (isEnum) enumValues.set(declaration.name.text, init.properties.map((property) => property.initializer.text));
    }
  }
  return enumValues;
}

function listContractSource(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'generated' || entry.name === 'dist' || entry.name === 'node_modules' ? [] : listContractSource(path);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [path] : [];
  });
}

/** Every contract enum value on disk, mapped to the names of the enums that hold it. */
export function contractEnumValuesOnDisk(repoRoot) {
  const values = new Map();
  for (const path of listContractSource(resolve(repoRoot, 'packages/contract'))) {
    for (const [name, members] of contractEnumDeclarations(path, readFileSync(path, 'utf8'))) {
      for (const value of members) {
        if (!values.has(value)) values.set(value, []);
        values.get(value).push(name);
      }
    }
  }
  return values;
}

/**
 * Every value of an enum the contract exports, mapped to the names of the enums that hold it.
 * Read once per lint process.
 */
export function contractEnumValues(cwd) {
  if (cache !== null) return cache;
  try {
    cache = contractEnumValuesOnDisk(cwd);
  } catch {
    // No contract in this tree: nothing to compare against.
    cache = new Map();
  }
  return cache;
}

function isJudgedPosition(node) {
  const parent = node.parent;
  if (!parent) return false;
  if (parent.type === 'BinaryExpression' && COMPARISON.has(parent.operator)) return true;
  if (parent.type === 'SwitchCase' && parent.test === node) return true;
  return parent.type === 'TSLiteralType';
}

export default {
  meta: {
    // The comment word that excuses a finding; scripts/check-allow-markers.mjs reads it here.
    allowMarker: MARKER,
    type: 'problem',
    docs: {
      description: 'No contract enum value written as a string literal in a comparison, a case label or a literal type: name the enum member or use its type.',
    },
    schema: [],
    messages: {
      enumLiteral:
        "'{{value}}' is a value of {{enumNames}}. Name the member (for example {{enumName}}.{{value}}) or use the enum's type instead of the string (rules/domain-model-conventions-rules.md §17). A string that only happens to match takes \"// poolmaster-allow-enum-literal: <reason>\".",
      missingReason: 'poolmaster-allow-enum-literal needs a reason: "// poolmaster-allow-enum-literal: <why this string is not the enum value>".',
      unusedAllow: 'This poolmaster-allow-enum-literal marker excuses nothing; delete it.',
    },
  },
  create(context) {
    const values = contractEnumValues(context.cwd);
    const allow = allowMarkers(context, MARKER);
    const hits = [];

    return {
      Literal(node) {
        if (typeof node.value !== 'string' || !values.has(node.value) || !isJudgedPosition(node)) return;
        if (allow.covers(node)) return;
        const names = values.get(node.value);
        const enumNames = names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(' or ');
        hits.push({ node, data: { value: node.value, enumName: names[0], enumNames } });
      },
      'Program:exit'() {
        allow.reportUnused();
        for (const { node, data } of hits) {
          context.report({ node, messageId: 'enumLiteral', data });
        }
      },
    };
  },
};
