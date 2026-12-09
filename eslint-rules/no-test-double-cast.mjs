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
 * `asFastifyRequest` and `asFastifyReply` (`tests/support/fastify-doubles.ts`). Those files are
 * not linted by this rule. There is no baseline: every cast is reported.
 */

/** `x as never` or `<never>x`: a value made to fit any type at all, so nothing is checked. */
function isNeverCast(node) {
  return node.typeAnnotation.type === 'TSNeverKeyword';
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
      doubleCast:
        '`as unknown as` turns off the type check, so a fixture can lack fields or carry a shape production never returns. Build the object with a typed builder from tests/factories, overriding the fields the test is about, or use asPrismaClient / asFastifyRequest (rules/testing-rules.md §1B).',
    },
  },
  create(context) {
    const visit = (node) => {
      if (isNeverCast(node)) context.report({ node, messageId: 'neverCast' });
      else if (isDoubleCast(node)) context.report({ node, messageId: 'doubleCast' });
    };
    return { TSAsExpression: visit, TSTypeAssertion: visit };
  },
};
