/**
 * No `as unknown as` and no `as never` in tests (rules/testing-rules.md §1B *Test doubles are typed by the contract
 * they stand in for*).
 *
 * A double cast tells the compiler to stop checking: a fixture missing fields, or carrying a shape
 * the real code never returns, compiles anyway, and a test passes against data production cannot
 * produce (the retro's "fakes restating the defect" class). A test builds a complete object with a
 * typed builder (`tests/factories`), overriding only the fields it is about, or types a partial
 * double through one of the shared escape hatches, which hold the one cast each:
 * `asPrismaClient` (`tests/support/prisma-double.ts`), `asFastifyRequest` and `asFastifyReply`
 * (`tests/support/fastify-doubles.ts`). Those files are not linted by this rule.
 *
 * `as never` does the same as a double cast (the value fits any type) and has no baseline: every
 * one is reported.
 *
 * The `as unknown as` casts each test file still has are counted per file (`eslint-rules/test-double-cast-baseline.json`).
 * The count only goes down: the baseline ratchet refuses a raise unless `scripts/baseline-raises.json`
 * declares it with its reason.
 */
import { relative, sep } from 'node:path';

/** `x as never` or `<never>x`: a value made to fit any type at all, so nothing is checked. */
function isNeverCast(node) {
  return (node.type === 'TSAsExpression' || node.type === 'TSTypeAssertion') && node.typeAnnotation.type === 'TSNeverKeyword';
}

function isUnknownCast(node) {
  return (node.type === 'TSAsExpression' || node.type === 'TSTypeAssertion')
    && node.typeAnnotation.type === 'TSUnknownKeyword';
}

export default {
  meta: {
    type: 'problem',
    docs: { description: 'No `as unknown as` in tests: build a complete object with a typed builder, or use a shared escape hatch.' },
    schema: [{
      type: 'object',
      properties: { baseline: { type: 'object', additionalProperties: { type: 'integer', minimum: 0 } } },
      additionalProperties: false,
    }],
    messages: {
      neverCast:
        '`as never` turns off the type check as `as unknown as` does: the value fits any parameter, so a fixture can lack fields or carry a shape production never returns. Build the object with a typed builder from tests/factories, or use a typed double (rules/testing-rules.md §1B).',
      doubleCast:
        '`as unknown as` turns off the type check, so a fixture can lack fields or carry a shape production never returns. Build the object with a typed builder from tests/factories, overriding the fields the test is about, or use asPrismaClient / asFastifyRequest (rules/testing-rules.md §1B).',
      overBaseline:
        'This file has {{found}} `as unknown as` casts and eslint-rules/test-double-cast-baseline.json allows {{allowed}}. Replace the new one with a typed builder (rules/testing-rules.md §1B).',
      underBaseline:
        'This file has {{found}} `as unknown as` casts and eslint-rules/test-double-cast-baseline.json allows {{allowed}}. Lower its entry to {{found}} (delete it at 0), so the casts removed cannot come back.',
    },
  },
  create(context) {
    const baseline = context.options[0]?.baseline ?? {};
    const file = relative(context.cwd, context.filename).split(sep).join('/');
    const allowed = baseline[file] ?? 0;
    const casts = [];
    const visit = (node) => {
      if (isNeverCast(node)) context.report({ node, messageId: 'neverCast' });
      if (isUnknownCast(node.expression)) casts.push(node);
    };
    return {
      TSAsExpression: visit,
      TSTypeAssertion: visit,
      'Program:exit'() {
        if (allowed === 0) {
          for (const node of casts) context.report({ node, messageId: 'doubleCast' });
          return;
        }
        if (casts.length > allowed) {
          for (const node of casts) context.report({ node, messageId: 'overBaseline', data: { found: casts.length, allowed } });
        } else if (casts.length < allowed) {
          context.report({ loc: { line: 1, column: 0 }, messageId: 'underBaseline', data: { found: casts.length, allowed } });
        }
      },
    };
  },
};
