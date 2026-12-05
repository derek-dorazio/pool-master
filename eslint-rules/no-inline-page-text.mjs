/**
 * #1962. A page's sentences (headings, button text, dialog text, empty states, help) come from the
 * display-string modules under `page.<feature>.*` keys, read through `displayString`, so every
 * word a member, commissioner or visitor reads can be translated once
 * (rules/ux-rules.md §16 *Display Strings*). This rule reports English typed in a page:
 *
 * - a JSX text node with a word in it (`<p>No entries yet</p>`);
 * - a string a JSX child expression gives (`{open ? 'Hide' : 'Show'}`, `` {`${n} picks`} ``);
 * - a string given to a user-facing attribute: `aria-label`, `alt`, `placeholder`, `title`,
 *   `label`, `body`, `help`, `description` and the other names `USER_FACING_ATTRIBUTE` lists, and
 *   any attribute whose name ends in `Label`, `Message`, `Text`, `Title`, `Body`, `Note`,
 *   `Heading`, `Hint`, `Caption` or `Fallback`.
 *
 * A word is two letters or more in a row, so punctuation, numbers and a lone letter pass. The
 * strings are read from literals, template literal chunks and the branches of a conditional or a
 * `||` / `??` / `&&`, never a call's arguments (`displayString('word.anyTime')` is a key) nor a
 * condition. A string reached through a variable is not seen: an accepted limit.
 *
 * Root admin pages (`features/root-admin/**`) are not localized (Derek, 2026-12-04), so the
 * config leaves them out, with tests and stories.
 *
 * GRANDFATHERED FILES — the `baseline` option maps a file, from the repo root, to the typed
 * strings it may still have (`eslint-rules/page-text-baseline.json`). A file at or under its count
 * passes; one over it reports every string it has, so a listed file cannot add one. The counts
 * only go down (`rules:check:baseline-ratchet`), and `scripts/page-text-baseline.test.mjs` fails a
 * count above what the file has now.
 */
import { relative, sep } from 'node:path';

const WORD = /[A-Za-z]{2}/;

/** Attributes whose string the reader sees or hears, by exact name. */
const USER_FACING_ATTRIBUTE = new Set([
  'aria-label',
  'aria-description',
  'aria-valuetext',
  'alt',
  'placeholder',
  'title',
  'label',
  'body',
  'help',
  'description',
  'detail',
  'empty',
  'error',
  'fallback',
  'loading',
  'intro',
  'heading',
  'subtitle',
  'eyebrow',
  'hint',
  'tooltip',
  'message',
  'caption',
]);

/** Attributes whose name says they hold words: `confirmLabel`, `emptyMessage`, `helperText`. */
const USER_FACING_SUFFIX = /(Label|Message|Text|Title|Body|Note|Heading|Hint|Caption|Fallback)$/;

function attributeName(attribute) {
  return attribute.name.type === 'JSXNamespacedName' ? `${attribute.name.namespace.name}:${attribute.name.name.name}` : attribute.name.name;
}

function isUserFacingAttribute(name) {
  return USER_FACING_ATTRIBUTE.has(name) || USER_FACING_SUFFIX.test(name);
}

/** The strings an expression can show: literals, template chunks and branches, never a call's arguments or a condition. */
function shownStrings(node, found) {
  if (!node || typeof node !== 'object') return found;
  switch (node.type) {
    case 'Literal':
      if (typeof node.value === 'string') found.push([node, node.value]);
      return found;
    case 'TemplateLiteral':
      node.quasis.forEach((quasi) => found.push([quasi, quasi.value.cooked ?? quasi.value.raw]));
      return found;
    case 'JSXExpressionContainer':
      return shownStrings(node.expression, found);
    case 'ConditionalExpression':
      shownStrings(node.consequent, found);
      return shownStrings(node.alternate, found);
    case 'LogicalExpression':
      // `a && 'text'` shows only its right side; `a || 'text'` and `a ?? 'text'` may show either.
      if (node.operator !== '&&') shownStrings(node.left, found);
      return shownStrings(node.right, found);
    case 'TSAsExpression':
    case 'TSSatisfiesExpression':
      return shownStrings(node.expression, found);
    default:
      return found;
  }
}

export default {
  meta: {
    type: 'problem',
    docs: {
      description: 'A page shows its sentences through displayString (page.<feature>.* keys), never English typed in JSX.',
    },
    schema: [{
      type: 'object',
      properties: { baseline: { type: 'object', additionalProperties: { type: 'integer', minimum: 0 } } },
      additionalProperties: false,
    }],
    messages: {
      typedText:
        '"{{text}}" is English typed in a page. Add it to the display-string modules under a page.<feature>.* key and show it with displayString (rules/ux-rules.md §16 *Display Strings*).',
      overBaseline:
        '"{{text}}" is English typed in a page — this file has {{found}} typed strings and eslint-rules/page-text-baseline.json allows {{allowed}}. Remove the new one: add it under a page.<feature>.* key and show it with displayString (rules/ux-rules.md §16 *Display Strings*).',
    },
  },
  create(context) {
    const baseline = context.options[0]?.baseline ?? {};
    const file = relative(context.cwd, context.filename).split(sep).join('/');
    const allowed = baseline[file] ?? 0;
    const typed = [];
    const add = (node, text) => {
      if (WORD.test(text)) typed.push({ node, text: text.trim().replace(/\s+/g, ' ').slice(0, 60) });
    };

    return {
      JSXText(node) {
        add(node, node.value);
      },
      JSXExpressionContainer(node) {
        // A child expression; an attribute's value is read with its attribute.
        if (node.parent?.type !== 'JSXElement' && node.parent?.type !== 'JSXFragment') return;
        for (const [found, text] of shownStrings(node.expression, [])) add(found, text);
      },
      JSXAttribute(attribute) {
        if (!attribute.value || !isUserFacingAttribute(attributeName(attribute))) return;
        for (const [found, text] of shownStrings(attribute.value, [])) add(found, text);
      },
      'Program:exit'() {
        if (typed.length <= allowed) return;
        for (const { node, text } of typed) {
          if (allowed === 0) context.report({ node, messageId: 'typedText', data: { text } });
          else context.report({ node, messageId: 'overBaseline', data: { text, found: String(typed.length), allowed: String(allowed) } });
        }
      },
    };
  },
};
