/**
 * The web app uses the generated contract types instead of writing local copies of them (#2107;
 * rules/react-ui-rules.md §3 *API Integration*).
 *
 * `no-parallel-api-types` catches a local type that takes a generated type's name. A copy under
 * another name slips past it: `interface ContestRow { id; name; status; startsAt }` restates
 * `ContestSummaryDto` and drifts from it at the next `npm run api:refresh`, because nothing
 * compares the two. This rule compares field names: a local `interface`, or a `type` that is an
 * object literal, is reported when it has at least 3 fields and 75% or more of them (at least 3)
 * are fields of one generated hey-api type. Component props (`…Props`) are left alone.
 *
 * The fix is the DTO itself, `Pick<Dto, …>`, or a field the API adds. A shape that holds other
 * values under the DTO's names (a form's text for each setting) maps the DTO's keys
 * (`{ [K in keyof Pick<Dto, …>]: string }`), so a renamed field fails to compile. There is no list
 * of excused files and no marker: every finding is fixed.
 * The generated file is read once per lint process; a checkout without it reports nothing. The
 * lint scripts build it first (`npm run api:refresh`), so that is only a bare `eslint` run.
 *
 * Rule: rules/domain-model-conventions-rules.md §17 *The web app holds no domain values*
 * Why lint until #3162: once the web depends on the contract package alone (move D), the shapes it
 * may name are the generated ones; until then structural typing accepts a local copy of a DTO.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const GENERATED_TYPES_PATH = 'packages/contract/generated/hey-api/types.gen.ts';
const BLOCK = /^export type (\w+) = \{\n([\s\S]*?)^\};/gm;
const TOP_FIELD = /^ {4}['"]?([A-Za-z_$][\w$]*)['"]?\??:/;
const MIN_FIELDS = 3;
const MIN_SHARE = 0.75;

let cache = null;

/** Each generated object type's top-level field names, for types with at least 3 fields. */
export function generatedShapes(cwd) {
  if (cache !== null) return cache;
  const shapes = [];
  try {
    const text = readFileSync(resolve(cwd, GENERATED_TYPES_PATH), 'utf8');
    for (const [, name, body] of text.matchAll(BLOCK)) {
      const fields = new Set(body.split('\n').map((line) => line.match(TOP_FIELD)?.[1]).filter(Boolean));
      if (fields.size >= MIN_FIELDS) shapes.push({ name, fields });
    }
  } catch {
    // No generated file in this checkout: the lint scripts build it first (api:refresh).
  }
  cache = shapes;
  return shapes;
}

/** The generated type a set of local field names copies most closely, or null below the threshold. */
export function closestShape(fields, shapes) {
  if (fields.length < MIN_FIELDS) return null;
  let best = null;
  for (const shape of shapes) {
    const shared = fields.filter((field) => shape.fields.has(field)).length;
    const share = shared / fields.length;
    if (shared >= MIN_FIELDS && share >= MIN_SHARE && (!best || share > best.share)) best = { name: shape.name, shared, share };
  }
  return best;
}

function fieldNames(members) {
  return members
    .filter((member) => member.type === 'TSPropertySignature' && !member.computed)
    .map((member) => (member.key.type === 'Identifier' ? member.key.name : String(member.key.value)));
}

export default {
  meta: {
    type: 'problem',
    docs: {
      description: 'No local interface or object type in the web app that copies a generated hey-api type: use the DTO, Pick<> or a field the API adds.',
    },
    schema: [],
    messages: {
      dtoCopy:
        '{{local}} copies {{shared}} of its {{total}} fields from the generated {{dto}}. Use {{dto}}, Pick<{{dto}}, …> or a field the API adds (rules/react-ui-rules.md §3). Other values under the DTO\'s names map its keys: { [K in keyof Pick<{{dto}}, …>]: … }.',
    },
  },
  create(context) {
    const shapes = generatedShapes(context.cwd);

    function check(node, name, members) {
      if (/Props$/.test(name)) return;
      const fields = fieldNames(members);
      const match = closestShape(fields, shapes);
      if (!match) return;
      context.report({ node, messageId: 'dtoCopy', data: { local: name, dto: match.name, shared: String(match.shared), total: String(fields.length) } });
    }

    return {
      TSInterfaceDeclaration(node) {
        check(node, node.id.name, node.body.body);
      },
      TSTypeAliasDeclaration(node) {
        if (node.typeAnnotation.type === 'TSTypeLiteral') check(node, node.id.name, node.typeAnnotation.members);
      },
    };
  },
};
