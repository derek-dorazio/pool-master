/**
 * A background job payload holds only the ids of its subject, the moment of the change and who
 * asked (#3014, `rules/architecture-rules.md` §4 *Background jobs run on one server task*). A fact
 * a row already holds is read as the job runs, and feed data is never carried. A job that answers
 * more than one question names its case with a typed `of` (`z.discriminatedUnion('of', ...)`),
 * each case with its own required fields, so no field is optional.
 *
 * Over every `<Name>JobPayloadSchema` declaration, and every same-file `const` it names (a
 * sub-schema such as `change: ChangeSchema`, reported at the name), the rule refuses:
 * - an optional field: `.optional()`, `.nullable()`, `.nullish()`, `.default(...)`, `.partial()`,
 *   or `z.null()` / `z.undefined()` (in a `z.union`, say);
 * - a flag: `z.boolean()`;
 * - a list of anything but ids: `z.array(<x>)` or `<x>.array()` whose element is not
 *   `z.string()...` or `z.uuid()`;
 * - an open value: `z.unknown()`, `z.any()`, `z.record(...)`.
 * Where a payload is waiting on a decision, the line before the declaration says so:
 *   // poolmaster-allow-job-payload-shape: <the ticket that settles it>
 * A marker without a reason is an error, and so is one that excuses nothing.
 *
 * Rule: rules/architecture-rules.md §4 *Background jobs run on one server task*
 * Why lint, after #3152: the payload type a schema infers cannot see how it was built (a
 * `.default()` field is not optional in the output, a `.partial()` sub-schema reads as plain),
 * so the type of the payload does not refuse what this rule refuses. #3416 tries a typed
 * constraint on the schema's own type (`ZodDefault`, `ZodOptional`, `ZodRecord`) instead.
 */
import { allowMarkers } from './allow-markers.mjs';

const MARKER = 'poolmaster-allow-job-payload-shape';
const OPTIONAL = new Set(['optional', 'nullable', 'nullish', 'default', 'partial']);
const ABSENT = new Set(['null', 'undefined']);
const OPEN = new Set(['unknown', 'any', 'record']);
const ID_ROOTS = new Set(['string', 'uuid']);

/** `z.<name>(...)`: the zod builder a chain starts from, or null. */
function zodRoot(node) {
  let current = node;
  while (current?.type === 'CallExpression' && current.callee.type === 'MemberExpression') {
    const { object, property } = current.callee;
    if (object.type === 'Identifier' && object.name === 'z' && property.type === 'Identifier') return property.name;
    current = object;
  }
  return null;
}

function methodName(call) {
  return call.callee.type === 'MemberExpression' && !call.callee.computed && call.callee.property.type === 'Identifier'
    ? call.callee.property.name
    : null;
}

function isZodCall(call, name) {
  return call.callee.type === 'MemberExpression' && call.callee.object.type === 'Identifier' && call.callee.object.name === 'z' && methodName(call) === name;
}

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    // The comment word that excuses a finding; scripts/check-allow-markers.mjs reads it here.
    allowMarker: MARKER,
    type: 'problem',
    docs: {
      description: 'A job payload holds ids, the moment of the change and who asked: no optional field, flag or list of anything but ids (#3014).',
    },
    schema: [],
    messages: {
      optionalField:
        'A job payload field is never optional (`.{{method}}()`): read a fact its row holds as the job runs, or name the job\'s cases with a typed `of` (z.discriminatedUnion), each with its own required fields.',
      flag: 'A job payload carries no flag (`z.boolean()`): read the fact from its row as the job runs, or name the cases with a typed `of`.',
      notIds: 'A job payload lists only ids: `z.array(z.string()...)` or `z.array(z.uuid())`. Read the rest from its rows as the job runs, never carry it.',
      openValue: 'A job payload carries no open value (`z.{{method}}()`): ids, the moment of the change and who asked only.',
      missingReason: '`poolmaster-allow-job-payload-shape` needs a reason after a colon: the ticket that settles the payload.',
      unusedAllow: 'This `poolmaster-allow-job-payload-shape` comment excuses nothing; remove it.',
    },
  },
  create(context) {
    const allow = allowMarkers(context, MARKER);
    const report = (node, messageId, data) => {
      if (!allow.covers(node)) context.report({ node, messageId, data });
    };

    /** Same-file top-level `const` declarations by name: a payload's sub-schemas. */
    const declared = new Map();
    for (const statement of context.sourceCode.ast.body) {
      const declaration = statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement;
      if (declaration?.type !== 'VariableDeclaration' || declaration.kind !== 'const') continue;
      for (const declarator of declaration.declarations) {
        if (declarator.id.type === 'Identifier' && declarator.init) declared.set(declarator.id.name, declarator.init);
      }
    }

    /** A name in value position: not a property key, a member's property or a declaration's own name. */
    function isReference(node) {
      const { parent } = node;
      if (!parent) return true;
      if (parent.type === 'Property' && parent.key === node && !parent.computed && parent.value !== node) return false;
      if (parent.type === 'MemberExpression' && parent.property === node && !parent.computed) return false;
      if (parent.type === 'VariableDeclarator' && parent.id === node) return false;
      return true;
    }

    /**
     * Walks a payload schema. Inside a named sub-schema, `at` is the name as the payload wrote it:
     * the finding is reported there, so the payload's own marker covers it.
     */
    function check(node, at, seen) {
      if (node === null || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        node.forEach((item) => check(item, at, seen));
        return;
      }
      const where = at ?? node;
      if (node.type === 'Identifier' && isReference(node) && declared.has(node.name) && !seen.has(node.name)) {
        check(declared.get(node.name), at ?? node, new Set([...seen, node.name]));
        return;
      }
      if (node.type === 'CallExpression') {
        const method = methodName(node);
        if (method !== null && OPTIONAL.has(method)) report(where, 'optionalField', { method });
        if (method !== null && ABSENT.has(method) && isZodCall(node, method)) report(where, 'optionalField', { method });
        if (isZodCall(node, 'boolean')) report(where, 'flag');
        if (method !== null && OPEN.has(method) && isZodCall(node, method)) report(where, 'openValue', { method });
        if (isZodCall(node, 'array') && !ID_ROOTS.has(zodRoot(node.arguments[0]) ?? '')) report(where, 'notIds');
        if (method === 'array' && !isZodCall(node, 'array') && !ID_ROOTS.has(zodRoot(node.callee.object) ?? '')) report(where, 'notIds');
      }
      for (const [key, value] of Object.entries(node)) {
        if (key === 'parent' || key === 'loc' || key === 'range') continue;
        if (value && typeof value === 'object') check(value, at, seen);
      }
    }

    return {
      VariableDeclarator(node) {
        if (node.id.type !== 'Identifier' || !/JobPayloadSchema$/.test(node.id.name) || node.init === null) return;
        check(node.init, null, new Set([node.id.name]));
      },
      'Program:exit'() {
        allow.reportUnused();
      },
    };
  },
};
