/**
 * One clock (#3082, rules/architecture-rules.md §5 *One clock*).
 *
 * core-api reads "now" one way: from the `Clock` its dependencies hand it. Reported:
 * - a no-argument `new Date()`, and `Date.now` called or passed on (the clock module, core/clock.ts, is not linted);
 * - the same read as a parameter default (`now: Date = new Date()`), a test seam the caller never
 *   passes, with its own message;
 * - `systemClock` named outside the composition roots given in `roots` (file path suffixes: the
 *   files that build a module's services), so a service cannot fall back to the wall clock with
 *   `deps.now ?? systemClock`; and `systemClock()` called anywhere, since a root passes the clock
 *   in and never reads it.
 *
 * `Date()` without `new` returns the current time as a string whatever its arguments, so it is
 * always a clock read. `systemClock` is followed through an aliased import
 * (`import { systemClock as wallClock }`) and a namespace import (`clock.systemClock`).
 *
 * `new Date(value)` builds a date from a value and is not a clock read.
 *
 * Rule: rules/architecture-rules.md §5 *One clock*
 * Why lint: `Date.now()` and `new Date()` are globals the compiler cannot take away; the Clock
 * is injected, and lint guards the global.
 */
/** `Date.now`, called or passed on as a clock (`options.now ?? Date.now`). */
function isDateNow(node) {
  return !node.computed
    && node.object.type === 'Identifier' && node.object.name === 'Date'
    && node.property.type === 'Identifier' && node.property.name === 'now';
}

function isDefaultValue(node) {
  return node.parent?.type === 'AssignmentPattern' && node.parent.right === node;
}

export default {
  meta: {
    type: 'problem',
    docs: { description: 'core-api reads the time only from an injected Clock; the composition root passes systemClock.' },
    schema: [{
      type: 'object',
      properties: { roots: { type: 'array', items: { type: 'string' } } },
      additionalProperties: false,
    }],
    messages: {
      inlineClock:
        'Do not read the wall clock here: take `now` from this class\'s or function\'s dependencies '
        + '(a `Clock` from core/clock.ts), and in a job read it once at the start and pass it down. '
        + 'See rules/architecture-rules.md §5 *One clock*.',
      defaultClock:
        'A parameter that defaults to the wall clock is a test seam the caller never passes. Make '
        + 'the moment a required argument, read from the caller\'s injected clock. See '
        + 'rules/architecture-rules.md §5 *One clock*.',
      systemClockOutsideRoot:
        '`systemClock` is handed in only by the composition root (index.ts, a module\'s wiring.ts or '
        + 'routes.ts). '
        + 'Take a `Clock` from your dependencies instead. See rules/architecture-rules.md §5 *One clock*.',
    },
  },
  create(context) {
    const roots = context.options[0]?.roots ?? [];
    const filename = context.filename.replaceAll('\\', '/');
    const inRoot = roots.some((suffix) => filename.endsWith(suffix));
    const report = (node) => context.report({ node, messageId: isDefaultValue(node) ? 'defaultClock' : 'inlineClock' });
    /** Local names bound to `systemClock` by an import, aliased or not. */
    const systemClockNames = new Set(['systemClock']);
    /** Local names of namespace imports, whose `.systemClock` is the same value. */
    const namespaceNames = new Set();
    const isCalled = (node) => node.parent.type === 'CallExpression' && node.parent.callee === node;
    const isNamespaceSystemClock = (node) => !node.computed
      && node.object.type === 'Identifier' && namespaceNames.has(node.object.name)
      && node.property.type === 'Identifier' && node.property.name === 'systemClock';
    return {
      NewExpression(node) {
        if (node.callee.type === 'Identifier' && node.callee.name === 'Date' && node.arguments.length === 0) report(node);
      },
      MemberExpression(node) {
        if (isDateNow(node)) report(isCalled(node) ? node.parent : node);
        else if (isNamespaceSystemClock(node)) {
          if (isCalled(node)) report(node.parent);
          else if (!inRoot) context.report({ node, messageId: 'systemClockOutsideRoot' });
        }
      },
      CallExpression(node) {
        if (node.callee.type !== 'Identifier') return;
        if (node.callee.name === 'Date' || systemClockNames.has(node.callee.name)) report(node);
      },
      ImportSpecifier(node) {
        const imported = node.imported.type === 'Identifier' ? node.imported.name : node.imported.value;
        if (imported !== 'systemClock') return;
        systemClockNames.add(node.local.name);
        if (!inRoot) context.report({ node, messageId: 'systemClockOutsideRoot' });
      },
      ImportNamespaceSpecifier(node) {
        namespaceNames.add(node.local.name);
      },
    };
  },
};
