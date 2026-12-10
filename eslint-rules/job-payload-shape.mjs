/**
 * A background job payload holds only the ids of its subject, the moment of the change and who
 * asked (#3014, `rules/architecture-rules.md` §4 *Background jobs run on one server task*). A fact
 * a row already holds is read as the job runs, and feed data is never carried. A job that answers
 * more than one question names its case with a typed `of` (`z.discriminatedUnion('of', ...)`),
 * each case with its own required fields, so no field is optional.
 *
 * Over every `<Name>JobPayloadSchema` declaration, the rule refuses:
 * - an optional field: `.optional()`, `.nullable()`, `.nullish()`, `.default(...)`;
 * - a flag: `z.boolean()`;
 * - a list of anything but ids: `z.array(<x>)` whose element is not `z.string()...` or `z.uuid()`;
 * - an open value: `z.unknown()`, `z.any()`, `z.record(...)`.
 * Where a payload is waiting on a decision, the line before the declaration says so:
 *   // poolmaster-allow-job-payload-shape: <the ticket that settles it>
 * A marker without a reason is an error, and so is one that excuses nothing.
 */
import { allowMarkers } from './allow-markers.mjs';

const MARKER = 'poolmaster-allow-job-payload-shape';
const OPTIONAL = new Set(['optional', 'nullable', 'nullish', 'default']);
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

    function check(node) {
      if (node === null || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        node.forEach(check);
        return;
      }
      if (node.type === 'CallExpression') {
        const method = methodName(node);
        if (method !== null && OPTIONAL.has(method)) report(node, 'optionalField', { method });
        if (isZodCall(node, 'boolean')) report(node, 'flag');
        if (method !== null && OPEN.has(method) && isZodCall(node, method)) report(node, 'openValue', { method });
        if (isZodCall(node, 'array') && !ID_ROOTS.has(zodRoot(node.arguments[0]) ?? '')) report(node, 'notIds');
      }
      for (const [key, value] of Object.entries(node)) {
        if (key === 'parent' || key === 'loc' || key === 'range') continue;
        if (value && typeof value === 'object') check(value);
      }
    }

    return {
      VariableDeclarator(node) {
        if (node.id.type !== 'Identifier' || !/JobPayloadSchema$/.test(node.id.name) || node.init === null) return;
        check(node.init);
      },
      'Program:exit'() {
        allow.reportUnused();
      },
    };
  },
};
