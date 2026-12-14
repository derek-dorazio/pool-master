/**
 * No `as unknown as` and no `as never` in tests (rules/testing-rules.md §1B *Test doubles are typed by the contract
 * they stand in for*).
 *
 * Both tell the compiler to stop checking: a fixture missing fields, or carrying a shape the real
 * code never returns, compiles anyway, and a test passes against data production cannot produce
 * (the retro's "fakes restating the defect" class). `as never` does it in one step, since `never`
 * fits any parameter. A test builds a complete object with a typed builder (`tests/factories`),
 * overriding only the fields it is about, or types a partial double through one of the shared
 * escape hatches, which hold the one cast each: `asPrismaClient` (`tests/support/prisma-double.ts`),
 * `asFastifyRequest` and `asFastifyReply` (`tests/support/fastify-doubles.ts`), and `stubInstance`
 * (`tests/support/stub-instance.ts`), whose instance comes from `Object.create`. Those files are
 * not linted by this rule. There is no baseline: every cast is reported.
 *
 * With type information (#2935), a single `x as T` (or `<T>x`) is reported too when `x` is typed
 * `unknown` or `any`: claiming a type for a value nothing has checked is the same escape hatch
 * (`JSON.parse(text) as Contest`, `mock.calls[0][0] as Request`). Parse it with its schema, read it
 * through a typed double or builder, or narrow it with a check. `as const` and a cast to `unknown`
 * or `any` claim nothing and pass. An array or tuple with an element typed `unknown` or `any` is
 * reported too (#2952): `JSON.parse(text).rows as Contest[]` is the same claim, element by element.
 *
 * Rule: rules/testing-rules.md §1B *Test doubles are typed by the contract they stand in for*
 * Why lint: `as unknown as` is the language's own escape hatch; no type can forbid a cast.
 */

// TypeScript's TypeFlags.Any and TypeFlags.Unknown.
const ANY_FLAG = 1;
const UNKNOWN_FLAG = 2;

/** `x as never` or `<never>x`: a value made to fit any type at all, so nothing is checked. */
function isNeverCast(node) {
  return node.typeAnnotation.type === 'TSNeverKeyword';
}

/** A cast to `unknown`, `any` or `const`, which claims no type for the value. */
function claimsNothing(node) {
  const target = node.typeAnnotation;
  if (target.type === 'TSUnknownKeyword' || target.type === 'TSAnyKeyword') return true;
  return target.type === 'TSTypeReference' && target.typeName.type === 'Identifier' && target.typeName.name === 'const';
}

/** `x as unknown as T`: the inner `as unknown` drops the value's type so the outer cast can claim any. */
function isDoubleCast(node) {
  const inner = node.expression;
  return (inner.type === 'TSAsExpression' || inner.type === 'TSTypeAssertion') && inner.typeAnnotation.type === 'TSUnknownKeyword';
}

export default {
  meta: {
    type: 'problem',
    docs: { description: 'No `as unknown as` and no `as never` in tests: build a complete object with a typed builder, or use a shared escape hatch.' },
    schema: [],
    messages: {
      neverCast:
        '`as never` turns off the type check as `as unknown as` does: the value fits any parameter, so a fixture can lack fields or carry a shape production never returns. Build the object with a typed builder from tests/factories, or use a typed double (rules/testing-rules.md §1B).',
      narrowCast:
        '`as {{target}}` claims a type for a value typed `{{source}}`, which nothing has checked, so a fixture can carry a shape production never returns. Parse it with its schema, read it through a typed double or builder, or narrow it with a check (rules/testing-rules.md §1B).',
      doubleCast:
        '`as unknown as` turns off the type check, so a fixture can lack fields or carry a shape production never returns. Build the object with a typed builder from tests/factories, overriding the fields the test is about, or use asPrismaClient / asFastifyRequest (rules/testing-rules.md §1B).',
    },
  },
  create(context) {
    const services = context.sourceCode.parserServices;
    // Without type information the unknown/any check would switch itself off and pass every file,
    // so a lint config that loses its typed parser fails loudly instead (#2935 review).
    if (!services?.program || !services.esTreeNodeToTSNodeMap) {
      throw new Error(`poolmaster/no-test-double-cast needs type information (parserOptions.project) to check ${context.filename}.`);
    }
    const checker = services.program.getTypeChecker();
    /** `unknown` or `any` when the cast value has that type, else null. */
    const untypedSource = (expression) => {
      const tsNode = services.esTreeNodeToTSNodeMap.get(expression);
      if (!tsNode) return null;
      return untypedName(checker.getTypeAtLocation(tsNode));
    };
    /**
     * `any` or `unknown` for such a type, and `any[]`, `unknown[]` or `[…, any]` for an array or
     * tuple with such an element (#2952): `rows as Contest[]` claims each unchecked element.
     */
    const untypedName = (type) => {
      if (type.flags & ANY_FLAG) return 'any';
      if (type.flags & UNKNOWN_FLAG) return 'unknown';
      if (checker.isArrayType(type) || checker.isTupleType(type)) {
        const elements = checker.getTypeArguments(type).map(untypedName);
        const untyped = elements.find((name) => name !== null);
        if (!untyped) return null;
        return checker.isArrayType(type) ? `${untyped}[]` : `[${elements.map((name) => name ?? '…').join(', ')}]`;
      }
      return null;
    };
    const visit = (node) => {
      if (isNeverCast(node)) context.report({ node, messageId: 'neverCast' });
      else if (isDoubleCast(node)) context.report({ node, messageId: 'doubleCast' });
      else if (!claimsNothing(node)) {
        const source = untypedSource(node.expression);
        if (source) context.report({ node, messageId: 'narrowCast', data: { source, target: context.sourceCode.getText(node.typeAnnotation) } });
      }
    };
    return { TSAsExpression: visit, TSTypeAssertion: visit };
  },
};
