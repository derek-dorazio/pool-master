/**
 * #1144. Feature code takes letter spacing and text size from the theme, so a type change lands
 * everywhere at once. A hand-typed `tracking-[0.2em]` or `text-[11px]` opts that one element out
 * silently. Use the theme's spacing names (`tracking-eyebrow`, `tracking-label`), Tailwind's
 * size steps (`text-xs`), or a shared UI primitive such as `Eyebrow`.
 *
 * Like `no-raw-theme-colors`, it reads string literals, template-literal chunks and JSX text from
 * the AST, so a comment never matches. Every `text-[…]` is reported except a colour
 * (`text-[color:…]`, `text-[var(--x)]`), so `text-[length:12px]`, `text-[clamp(…)]` and
 * `text-[2vw]` are caught too.
 *
 * Rule: rules/react-ui-rules.md §5 *Theme And Styling Discipline*
 * Why lint until #3163: text components that take a type-scale token, not a class string
 * (step 3), hold this; until then Tailwind arbitrary values live inside class strings the
 * compiler does not parse.
 */
const ARBITRARY_TYPE_SIZE = /(?<![\w-])(?:[\w-]+:)*(?:tracking-\[[^\]\s]+\]|text-\[(?!color:|var\()[^\]\s]+\])/g;

export default {
  meta: {
    type: 'problem',
    docs: {
      description: 'Feature code uses the theme letter spacing and text sizes, not hand-typed tracking-[…] or text-[Npx].',
    },
    schema: [],
    messages: {
      arbitraryTypeSize:
        'Hand-typed type size "{{matches}}" in feature code — use a theme letter spacing (tracking-eyebrow, tracking-label), a text size step, or Eyebrow.',
    },
  },
  create(context) {
    function check(node, text) {
      const matches = text.match(ARBITRARY_TYPE_SIZE);
      if (matches) {
        context.report({ node, messageId: 'arbitraryTypeSize', data: { matches: matches.join(', ') } });
      }
    }

    return {
      Literal(node) {
        if (typeof node.value === 'string') check(node, node.value);
      },
      TemplateElement(node) {
        check(node, node.value.raw);
      },
      JSXText(node) {
        check(node, node.value);
      },
    };
  },
};
