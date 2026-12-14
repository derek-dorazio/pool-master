/**
 * Every background job request names a dedupe key (#3015). A job queued twice for the same
 * thing (a double-submitted request, a retried write, two sweeps before the first job runs) runs
 * twice: two re-settles, two emails, two fan-outs. The key holds one waiting per thing, so the
 * second request queues nothing (`rules/architecture-rules.md` §4 *Background jobs run on one server task*).
 *
 * A request is a call `<queue>.request(<type>, payload, options)` (or the queue's `enqueue` or
 * `enqueueReturning`) whose type is
 * `BackgroundJobType.<TYPE>` or a variable named `...type`. It passes when `options` is an object
 * literal with a `dedupeKey` property (or a spread, which may carry one), or the enclosing
 * function's own options parameter passed straight through, which its caller keys. Where a duplicate is harmless, the line before the call or before the statement holding
 * it says why:
 *   // No dedupe: <why a second job does no harm>
 * A marker without a reason is an error, and so is one that covers no request.
 *
 * Rule: rules/architecture-rules.md §4 *Background jobs run on one server task*
 * Why lint until #3152: `dedupeKey` becomes required on every JobRequest type; today it is
 * optional, so only lint sees a request without one.
 */
import { allowMarkers } from './allow-markers.mjs';

const MARKER = 'No dedupe';

/** The job type argument: `BackgroundJobType.X`, or a variable holding one in a builder shared by several types. */
function jobTypeName(node) {
  if (node?.type === 'MemberExpression' && !node.computed && node.object.type === 'Identifier' && node.object.name === 'BackgroundJobType' && node.property.type === 'Identifier') {
    return node.property.name;
  }
  return node?.type === 'Identifier' && /type$/i.test(node.name) ? node.name : null;
}

/** The methods that queue a job from a type and payload: `request`, and the queue's own `enqueue` and `enqueueReturning`. */
const REQUEST_METHODS = new Set(['request', 'enqueue', 'enqueueReturning']);

/** Options passed straight through from a parameter of the enclosing function: the caller's to key. */
function isPassedThrough(options) {
  if (options.type !== 'Identifier') return false;
  for (let current = options.parent; current; current = current.parent) {
    if (current.type === 'FunctionDeclaration' || current.type === 'FunctionExpression' || current.type === 'ArrowFunctionExpression') {
      return current.params.some((param) => (param.type === 'Identifier' && param.name === options.name)
        || (param.type === 'AssignmentPattern' && param.left.type === 'Identifier' && param.left.name === options.name));
    }
  }
  return false;
}

function namesDedupeKey(options) {
  if (options?.type !== 'ObjectExpression') return false;
  return options.properties.some((property) => property.type === 'SpreadElement'
    || (property.type === 'Property' && !property.computed
      && ((property.key.type === 'Identifier' && property.key.name === 'dedupeKey')
        || (property.key.type === 'Literal' && property.key.value === 'dedupeKey'))));
}

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    // The comment word that excuses a finding; scripts/check-allow-markers.mjs reads it here.
    allowMarker: MARKER,
    type: 'problem',
    docs: {
      description: 'Every background job request names a dedupe key, or says why a duplicate is harmless (#3015).',
    },
    schema: [],
    messages: {
      missingDedupeKey:
        'This `{{type}}` request names no `dedupeKey`, so a second request for the same thing queues a second job. ' +
        'Key it by what it is about (`{{type}}:<id>`), or, where a duplicate does no harm, say why on the line before: ' +
        '`// No dedupe: <reason>`.',
      missingReason: '`No dedupe` needs a reason after a colon: why a second job does no harm.',
      unusedAllow: 'This `No dedupe` comment covers no job request; remove it.',
    },
  },
  create(context) {
    const allow = allowMarkers(context, MARKER);
    return {
      CallExpression(node) {
        const { callee } = node;
        if (callee.type !== 'MemberExpression' || callee.computed || callee.property.type !== 'Identifier' || !REQUEST_METHODS.has(callee.property.name)) return;
        const [type, payload, options] = node.arguments;
        const typeName = jobTypeName(type);
        if (typeName === null || payload === undefined) return;
        // Options passed through from the enclosing function's parameter are its caller's to key.
        if (options !== undefined && isPassedThrough(options)) return;
        if (namesDedupeKey(options)) return;
        if (allow.covers(node)) return;
        context.report({ node, messageId: 'missingDedupeKey', data: { type: typeName } });
      },
      'Program:exit'() {
        allow.reportUnused();
      },
    };
  },
};
