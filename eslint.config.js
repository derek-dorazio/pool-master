import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import tanstackQuery from '@tanstack/eslint-plugin-query';
import { createTypeScriptImportResolver } from 'eslint-import-resolver-typescript';
import importX from 'eslint-plugin-import-x';
import jest from 'eslint-plugin-jest';
import jestDom from 'eslint-plugin-jest-dom';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import react from 'eslint-plugin-react';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import testingLibrary from 'eslint-plugin-testing-library';
import vitest from '@vitest/eslint-plugin';
import { createRequire } from 'node:module';
import poolmaster from './eslint-rules/index.mjs';

// eslint-plugin-react's `version: 'detect'` calls `context.getFilename()`, which
// ESLint 10 removed (#1384). Read the installed React version here instead.
const REACT_VERSION = createRequire(import.meta.url)('react/package.json').version;

/**
 * Selector sets are hoisted to module scope on purpose.
 *
 * ESLint flat config does NOT merge rule OPTIONS across config objects. A later
 * `{ files: [...], rules: { 'no-restricted-syntax': [...] } }` block supplies its
 * own options array, which REPLACES this one inside that scope rather than adding
 * to it -- SILENTLY DISABLING every selector below there, while `npm run lint`
 * stays green and nothing reports the loss.
 *
 * The precise rule, measured with `--print-config`, because the sloppy version of
 * it ("the last matching object always wins") is wrong and leads people to restate
 * options they did not need to:
 *
 *   later entry is a bare severity      -> earlier options are RETAINED
 *     'rule': 'error'                      => [2, {...inherited options}]
 *   later entry supplies an options array -> earlier options are DISCARDED
 *     'rule': ['error', {}]                => [2, {}]
 *
 * So severity-only overrides and additive plugin blocks are safe. Only a scoped
 * re-declaration WITH options is the trap. It is not hypothetical: the migration
 * that produced this plugin (#134) originally proposed five scanners as layered
 * `no-restricted-syntax` blocks, which caught 4 of 16 planted violations while
 * `npm run lint` stayed green. That measurement is why named rules exist below.
 *
 * Rule: any scoped re-declaration must spread these, e.g.
 *   'no-restricted-syntax': ['error', ...CAST_SELECTORS, ...YOUR_NEW_SELECTORS]
 */
const CAST_SELECTORS = [
  {
    // `x as unknown as T` parses as an outer TSAsExpression whose expression is
    // an inner TSAsExpression annotated `unknown`; this matches the inner node.
    // Deliberately NOT no-explicit-any + the no-unsafe-* family, which plan 135
    // proposed: all 20 findings this replaced were `as unknown as`, involving no
    // `any` at all, so that replacement would have matched none of them.
    selector: 'TSAsExpression > TSAsExpression[typeAnnotation.type="TSUnknownKeyword"]',
    message:
      'Do not bridge generated/domain contract gaps with "as unknown as"; fix the contract or mapper.',
  },
  {
    selector: 'TSAsExpression[typeAnnotation.type="TSAnyKeyword"]',
    message: 'Avoid "as any" in application code; use a real type, helper, or documented boundary.',
  },
];

const WEBAPP_FILES = ['clients/poolmaster/src/**/*.{ts,tsx}'];

/**
 * Several plugin presets ship some rules at `warn`. Under `--max-warnings 0` a
 * warning fails CI anyway, so `warn` only misleads; this pins every rule a preset
 * enables to `error`, keeping its options and leaving its `off` rules off.
 */
function asErrors(rules) {
  return Object.fromEntries(
    Object.entries(rules).map(([name, entry]) => {
      const [severity, ...options] = Array.isArray(entry) ? entry : [entry];
      const off = severity === 'off' || severity === 0;
      return [name, off ? entry : ['error', ...options]];
    }),
  );
}

/**
 * How import-x resolves a TS file's imports. `flatConfigs.typescript` is what puts .ts/.tsx into
 * `import-x/extensions`: without it the module graph is empty for every TS file and `no-cycle`
 * reports zero forever, however many cycles exist. `resolver-next` takes precedence over the
 * preset's legacy `import-x/resolver`; naming the projects is what resolves the webapp's `@/`
 * alias, and each file resolves against the tsconfig that includes it.
 */
const IMPORT_X_SETTINGS = {
  ...importX.flatConfigs.typescript.settings,
  'import-x/resolver-next': [
    createTypeScriptImportResolver({
      project: ['clients/poolmaster/tsconfig.json', 'packages/*/tsconfig.json'],
      noWarnOnMultipleProjects: true,
    }),
  ],
};

/** #3162 — what the web may not import: it reads the contract alone. */
const WEB_CONTRACT_ONLY = [
  { group: ['@poolmaster/shared', '@poolmaster/shared/*'], message: 'The web imports only the contract: @poolmaster/contract, or the SDK through @/lib/api (#3162).' },
  { group: ['@poolmaster/core-api', '@poolmaster/core-api/*'], message: 'The web imports only the contract: @poolmaster/contract, or the SDK through @/lib/api (#3162).' },
];

/** #4251 — a page takes a shared piece from the index, which leaves out what would let it restyle one. */
const SHARED_UI_BY_ITS_INDEX = {
  group: ['**/shared/ui/*'],
  message: 'Import from @/features/shared/ui. Its other files hold the class helpers and frames only shared pieces use (rules/react-ui-rules.md §5).',
};

/** #4376 — the web reads what a contest type is from the API or its one table, and names a type nowhere else. A type-only import is fine. */
const CONTEST_TYPE_IN_ITS_TABLE = {
  name: '@poolmaster/contract',
  importNames: ['ContestType'],
  allowTypeImports: true,
  message: 'Read the fact from the contest answer (board, entryMethod, membersPick), or ask the row in features/contests/contest-type-table.ts. Import the type with `import type` (rules/react-ui-rules.md §5).',
};

/** Frontend HTTP goes through the generated SDK. */
const NO_AXIOS = { name: 'axios', message: 'Non-SDK HTTP call — use generated SDK operations from @/lib/api.' };

/** #3162 — the contract imports nothing of the shared package or the API. */
const CONTRACT_IMPORTS_ITSELF = [
  { group: ['@poolmaster/shared', '@poolmaster/shared/*', '@poolmaster/core-api', '@poolmaster/core-api/*'], message: 'The contract imports only itself and its own dependencies; the shared package and the API import it (#3162).' },
];

/** #149 — `ZodTypeAny` is `ZodType<any, any, any>`. */
const NO_ZOD_TYPE_ANY = {
  name: 'zod',
  importNames: ['ZodTypeAny'],
  message: 'ZodTypeAny is ZodType<any, any, any>. Use ZodType<unknown>, or a generic bounded by it.',
};

/**
 * Repo conventions live here rather than in `scripts/check-*.mjs` wherever ESLint
 * can express them, so violations surface in the editor at write time instead of
 * at push time in CI. The migration was #134; the failure modes it hit are
 * codified in `rules/workflow-rules.md §2` *Retiring an enforcement script*.
 *
 * Every migrated rule was verified against the scanner it replaces by diffing
 * findings across the real tree. A rule that merely looks equivalent is not.
 *
 * Severity is `error` throughout: `npm run lint` runs with `--max-warnings 0`,
 * so a `warn` would fail CI anyway while reading as advisory. The backlogs these
 * rules would have inherited were cleared first rather than tolerated.
 */
/** core-api production source never imports the mock contest feed (#2039); two blocks carry it. */
const MOCK_CONTEST_FEED_IMPORTS = {
  group: ['@poolmaster/mock-contest-feed-provider', '@poolmaster/mock-contest-feed-provider/**', '**/mock-contest-feed-provider/**'],
  message: 'The mock contest feed is test infrastructure; production source never imports it (#2039).',
};

/**
 * #4374, #4399 — page folders whose files draw no raw element at all and work out no status, rule
 * or time, such as 'clients/poolmaster/src/features/teams'. A folder is added by the last PR of its page group
 * (epic #4368), with every finding fixed; no single file is ever listed. When the list is all of
 * `features/**` except `shared/ui`, the list goes and the block names `features/**`.
 */
const CLOSED_PAGE_FOLDERS = [
  'clients/poolmaster/src/features/app-shell',
  'clients/poolmaster/src/features/clutch-card',
  'clients/poolmaster/src/features/contest-types',
  'clients/poolmaster/src/features/event-pages',
];

export default tseslint.config(
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  {
    ignores: [
      '**/dist/**',
      '**/node_modules/**',
      '**/*.js',
      '**/*.cjs',
      '**/*.mjs',
      // Built from the route schemas by `npm run api:refresh`, never committed. A finding here
      // is not fixable by hand and would block CI on generated output, so it is excluded
      // — matching the scanners, which never walked the generated tree.
      '**/generated/**',
      // Declaration files: generated output, and module augmentations, whose type parameters
      // must repeat the library's own to merge whether or not they are used.
      '**/*.d.ts',
    ],
  },
  {
    // #2825 — a suppression the code no longer needs fails lint, so none outlives its reason.
    // `@ts-ignore` and `@ts-nocheck` are refused, and `@ts-expect-error` needs a description, by
    // `@typescript-eslint/ban-ts-comment` in `strictTypeChecked`; only a type test, which proves
    // that something does not compile, has a use for it.
    linterOptions: { reportUnusedDisableDirectives: 'error' },
  },
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {

      // #525 — `strictTypeChecked` (spread above) measured 1,254 findings over this lint
      // scope at its own options. These overrides are what made it adoptable; each says
      // why. Re-measure them when typescript-eslint is upgraded, since the preset can grow.
      //
      // Options, not rules: strict's options account for most of the count.
      // `ignoreArrowShorthand` clears 479 of no-confusing-void-expression's 481 findings;
      // those were `onClick={() => setOpen(true)}`-style arrows, where returning the void
      // call is the idiom, not a confusion. The other 2 (`void navigate(...)`) were fixed.
      '@typescript-eslint/no-confusing-void-expression': ['error', { ignoreArrowShorthand: true }],
      // Strict's options forbid numbers in templates: all 291 findings were numbers
      // (`${count} entries`). Everything else strict rejects (nullish, boolean, any,
      // objects) stays rejected.
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      '@typescript-eslint/return-await': 'error',
      // Off: all 7 findings delete a key from a real dictionary where deleting is the
      // operation — `process.env`, an OpenAPI schema node rewritten in place, and
      // `Record`-typed React state. The rule's alternative, a `Map`, fits none of them.
      '@typescript-eslint/no-dynamic-delete': 'off',
      // A promise may pass on a failure whose type is unknown (a caught error, a library's
      // rejection); only one made here, of a known non-Error type, is refused.
      '@typescript-eslint/prefer-promise-reject-errors': ['error', { allowThrowingUnknown: true }],
      // node:test registers each top-level `test(...)` and awaits it itself, so the promise it
      // returns is not one a caller drops: the rule's own option for such a call.
      '@typescript-eslint/no-floating-promises': ['error', {
        allowForKnownSafeCalls: [{ from: 'package', name: 'test', package: 'node:test' }],
      }],
      // #550: a check the types say can never matter is either dead code or a sign the
      // type is wrong. Where a value really can be missing but its type says otherwise (an
      // index lookup, a record keyed by input, a browser API absent on some origins), widen
      // the type or use `.at()` so the check stays honest. (`no-non-null-assertion` is on
      // through the preset since #549; tests narrow with `expectDefined` from
      // `tests/support/expect-defined.ts` instead.)
      '@typescript-eslint/no-unnecessary-condition': 'error',

      // #345 Phase 0 (from #160's survey of all 61 type-aware rules) — type-aware rules
      // outside every preset this config spreads, measured at 0 findings at default
      // options. Six more from that survey are now inside `strictTypeChecked` and were
      // dropped from this list when it was adopted (#525). Listed individually so a
      // typescript-eslint upgrade cannot add one here unreviewed.
      '@typescript-eslint/no-unnecessary-qualifier': 'error',
      '@typescript-eslint/prefer-find': 'error',
      '@typescript-eslint/prefer-includes': 'error',
      '@typescript-eslint/prefer-string-starts-ends-with': 'error',
      '@typescript-eslint/require-array-sort-compare': 'error',

      // #602 — a `switch` over a union or enum must name every member, or end in
      // `default: assertNever(x)`. A plain `default` would let a new sport, scoring family or
      // live-score category fall through silently.
      '@typescript-eslint/switch-exhaustiveness-check': ['error', {
        considerDefaultExhaustiveForUnions: false,
        requireDefaultForNonUnion: false,
      }],

      // #162 — a type-only import that is not marked `import type` is emitted as a real
      // import by the transpiler. Under `isolatedModules` that is how a build ends up with a
      // runtime dependency on a module it only needed types from, and how a circular import
      // appears between two modules that only reference each other's types.
      //
      // `fixStyle: 'inline-type-imports'` keeps a mixed import in one statement
      // (`import { a, type B }`) rather than splitting it into two, which is the style already
      // used across the codebase. `import()` type annotations are forbidden by default and stay
      // so: there are two, both in files that can say it as a normal import.
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],

      // Was 'warn'. Baseline is 0, so promoting it costs nothing and stops an
      // unused symbol from riding in behind --max-warnings 0 being relaxed later.
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],

      // Replaces scripts/check-unsafe-casts.mjs.
      //
      // Deliberately NOT '@typescript-eslint/no-explicit-any' plus the no-unsafe-*
      // family, which plan 135 proposed: all 20 findings the scanner reported were
      // `as unknown as`, which involves no `any` at all, so that replacement would
      // have matched none of them.
      //
      // `x as unknown as T` parses as an outer TSAsExpression whose expression is
      // an inner TSAsExpression annotated `unknown`; the first selector matches
      // that inner node. The second covers the `as any` half the scanner also
      // checked. Verified a strict superset of the scanner's findings.
      'no-restricted-syntax': ['error', ...CAST_SELECTORS],
    },
  },
  {
    // #524, #539, #616 — build-tool configs, tsx scripts and the Playwright suites. Each
    // sits outside its package's `tsconfig.json` on purpose (they run in Node, and must
    // stay out of `dist`), so
    // `projectService`, which only finds the nearest `tsconfig.json`, cannot place
    // them and reports a hard parse error. Naming the programs that include them is
    // what lets the type-aware rules reach them at all. The `.mjs` scripts stay out of
    // lint with every other `.js` flavour, above.
    files: [
      'clients/poolmaster/*.config.ts',
      'clients/poolmaster/e2e/**/*.ts',
      'packages/*/openapi-ts.config.ts',
      // Reads the generated zod definitions the API's build leaves out (#3557).
      'packages/contract/error-details.ts',
      'packages/*/scripts/**/*.ts',
      'scripts/**/*.ts',
    ],
    languageOptions: {
      parserOptions: {
        projectService: false,
        project: [
          'clients/poolmaster/tsconfig.node.json',
          'clients/poolmaster/tsconfig.e2e.json',
          'packages/contract/tsconfig.node.json',
          'packages/mock-contest-feed-provider/tsconfig.node.json',
          'packages/core-api/tsconfig.node.json',
        ],
      },
    },
  },
  {
    // The scanner exempted test files, and that exemption is kept: a cast in a
    // test is usually building a deliberate partial fixture, which is a different
    // act from bridging a contract gap in production code.
    files: ['**/*.test.{ts,tsx}', '**/*.spec.{ts,tsx}', '**/test/**/*.{ts,tsx}', '**/tests/**/*.{ts,tsx}'],
    rules: { 'no-restricted-syntax': 'off' },
  },
  {
    // #3162 — the web imports only the contract (rules/architecture-rules.md §5 *The contract
    // package*): never the shared package or the API, by package name or by a relative path into
    // another package. The block after this one repeats the patterns for production web source,
    // because a later block's options replace this one's.
    files: ['clients/poolmaster/**/*.{ts,tsx}'],
    plugins: { 'import-x': importX },
    settings: IMPORT_X_SETTINGS,
    rules: {
      'no-restricted-imports': ['error', { patterns: WEB_CONTRACT_ONLY }],
      'import-x/no-relative-packages': 'error',
      // An import must be a declared dependency of the web package, and the contract is the only
      // workspace package it declares.
      'import-x/no-extraneous-dependencies': ['error', { packageDir: [`${import.meta.dirname}/clients/poolmaster`] }],
    },
  },
  {
    // Replaces scripts/check-no-non-sdk-fetch.mjs. Frontend HTTP goes through the
    // generated SDK; these are the two escape hatches the scanner also allowed.
    files: ['clients/poolmaster/src/**/*.{ts,tsx}'],
    ignores: [
      'clients/poolmaster/src/lib/api.ts',
      'clients/poolmaster/src/lib/logger/network-sink.ts',
      '**/*.test.{ts,tsx}',
      '**/*.spec.{ts,tsx}',
      '**/test/**',
      '**/tests/**',
    ],
    rules: {
      'no-restricted-globals': [
        'error',
        { name: 'fetch', message: 'Non-SDK HTTP call — use generated SDK operations from @/lib/api.' },
        { name: 'XMLHttpRequest', message: 'Non-SDK HTTP call — use generated SDK operations from @/lib/api.' },
      ],
      'no-restricted-imports': [
        'error',
        { paths: [NO_AXIOS, CONTEST_TYPE_IN_ITS_TABLE], patterns: [...WEB_CONTRACT_ONLY, SHARED_UI_BY_ITS_INDEX] },
      ],
    },
  },
  {
    // #4376 — the contest type table and its rules modules are where the web names a contest type
    // (rules/react-ui-rules.md §5). A story names one as a test does, to draw its data.
    files: [
      'clients/poolmaster/src/features/contests/contest-type-table.ts',
      'clients/poolmaster/src/features/contests/contest-rules/**/*.{ts,tsx}',
      'clients/poolmaster/src/**/*.stories.tsx',
    ],
    rules: {
      'no-restricted-imports': ['error', { paths: [NO_AXIOS], patterns: [...WEB_CONTRACT_ONLY, SHARED_UI_BY_ITS_INDEX] }],
    },
  },
  {
    // #4373 — the same pattern for web tests and test support, which the block above leaves out.
    // Production source and stories take it there.
    files: ['clients/poolmaster/src/**/*.{test,spec}.{ts,tsx}', 'clients/poolmaster/src/test/**/*.{ts,tsx}'],
    ignores: ['clients/poolmaster/src/features/shared/ui/**'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [...WEB_CONTRACT_ONLY, SHARED_UI_BY_ITS_INDEX] }],
    },
  },
  {
    // #2039 — the mock contest feed is test infrastructure: production source never imports it.
    // Functional and integration tests register their fake provider through buildApp's provider
    // factory (tests/support/mock-contest-feed-provider.ts).
    files: ['packages/core-api/src/**/*.ts'],
    ignores: ['**/*.test.ts', '**/*.spec.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: [MOCK_CONTEST_FEED_IMPORTS] },
      ],
    },
  },
  {
    // #149 — `ZodTypeAny` is `ZodType<any, any, any>`. The `any`s sit inside a named import,
    // so no-explicit-any cannot see them; this is the only rule that does.
    files: ['packages/shared/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', { paths: [NO_ZOD_TYPE_ANY] }],
    },
  },
  {
    // The same for the contract, which also points one way (#3162; rules/architecture-rules.md §5
    // *The contract package*): the shared package and the API import it, never the reverse, and
    // no relative path leaves the package.
    files: ['packages/contract/**/*.ts'],
    plugins: { 'import-x': importX },
    rules: {
      'no-restricted-imports': ['error', { paths: [NO_ZOD_TYPE_ANY], patterns: CONTRACT_IMPORTS_ITSELF }],
      'import-x/no-relative-packages': 'error',
    },
  },

  // ---------------------------------------------------------------------------
  // Local rules — see eslint-rules/index.mjs for why these are named rules
  // rather than more `no-restricted-syntax` selectors.
  //
  // Each block carries its own `files`/`ignores`, transcribed from the exclusion
  // list of the scanner it replaces. That is the whole reason for the plugin:
  // distinct rule ids compose, where a second `no-restricted-syntax` block would
  // have replaced the first.
  // ---------------------------------------------------------------------------
  {
    // Tests included deliberately: the scanner walked them, and a mocked API
    // boundary in a test is the only place this pattern ever appears.
    files: ['clients/poolmaster/src/**/*.{ts,tsx}'],
    plugins: { poolmaster },
    rules: { 'poolmaster/no-mocked-api': 'error' },
  },
  {
    // Feature code only. The shared primitives are where a bare control is
    // supposed to live, and a test rendering a raw <button> is building a
    // fixture rather than shipping UI.
    files: ['clients/poolmaster/src/features/**/*.tsx'],
    ignores: [
      'clients/poolmaster/src/features/shared/ui/**',
      '**/*.test.tsx',
      '**/*.spec.tsx',
    ],
    plugins: { poolmaster },
    rules: {
      'poolmaster/no-ad-hoc-more-info': 'error',
      'poolmaster/no-bare-ui-controls': 'error',
    },
  },
  // #4374: a finished page folder names components only. Its product pieces draw their own
  // elements, in `components/`, where the gallery build asks each for a story and an entry.
  // #4399: the API's answer says every status, rule and time, so the whole folder, its product
  // pieces, hooks and helpers included, works none out.
  ...CLOSED_PAGE_FOLDERS.flatMap((folder) => {
    // A feature's `test/` holds fixtures that play the API, so stating a status is their job.
    const tests = ['**/*.test.{ts,tsx}', '**/*.spec.{ts,tsx}', '**/*.stories.tsx', 'clients/poolmaster/src/features/*/test/**'];
    return [
      {
        files: [`${folder}/**/*.{ts,tsx}`],
        ignores: tests,
        plugins: { poolmaster },
        rules: { 'poolmaster/no-bare-ui-controls': ['error', { logic: 'none' }] },
      },
      {
        files: [`${folder}/**/*.tsx`],
        ignores: ['clients/poolmaster/src/features/*/components/**', ...tests],
        plugins: { poolmaster },
        rules: { 'poolmaster/no-bare-ui-controls': ['error', { elements: 'all', logic: 'none' }] },
      },
    ];
  }),
  {
    // #1962: a page shows its sentences through displayString (page.<feature>.* keys). Root admin
    // pages are not localized (Derek, 2026-12-04).
    files: ['clients/poolmaster/src/**/*.tsx'],
    ignores: [
      'clients/poolmaster/src/features/root-admin/**',
      'clients/poolmaster/src/test/**',
      '**/*.test.tsx',
      '**/*.spec.tsx',
      '**/*.stories.tsx',
    ],
    plugins: { poolmaster },
    rules: { 'poolmaster/no-inline-page-text': 'error' },
  },
  {
    // #3130: a form bound is read from the API request schema (rules/react-ui-rules.md §5
    // *Form State Discipline*). Tests build their own schemas and are left out.
    files: ['clients/poolmaster/src/**/*.{ts,tsx}'],
    ignores: ['**/*.test.{ts,tsx}', '**/*.spec.{ts,tsx}', '**/*.stories.tsx', 'clients/poolmaster/src/test/**'],
    plugins: { poolmaster },
    rules: { 'poolmaster/no-literal-form-bounds': 'error' },
  },
  {
    // #1588: one loading, error and empty look. Shared primitives are where the states are
    // drawn.
    files: ['clients/poolmaster/src/features/**/*.tsx', 'clients/poolmaster/src/routes/**/*.tsx'],
    ignores: [
      'clients/poolmaster/src/features/shared/ui/**',
      '**/*.test.tsx',
      '**/*.spec.tsx',
    ],
    plugins: { poolmaster },
    rules: { 'poolmaster/no-hand-written-query-states': 'error' },
  },
  {
    // #1587: values on screen are written by the shared format module, in the viewer's locale.
    // The module and the date helpers it re-exports are where the Intl calls live; the time
    // zone options read the browser's settings rather than format. Tests may build expected
    // strings however they like.
    files: ['clients/poolmaster/src/**/*.{ts,tsx}'],
    ignores: [
      'clients/poolmaster/src/features/shared/ui/format.ts',
      'clients/poolmaster/src/features/shared/ui/date-time-format.ts',
      'clients/poolmaster/src/features/shared/ui/date-time.tsx',
      'clients/poolmaster/src/features/shared/ui/time-zone-options.ts',
      '**/*.test.{ts,tsx}',
      '**/*.spec.{ts,tsx}',
    ],
    plugins: { poolmaster },
    rules: { 'poolmaster/no-inline-display-format': 'error' },
  },
  {
    // lib/errors.ts is the canonical definition; tests may build local stand-ins.
    files: ['clients/poolmaster/src/**/*.{ts,tsx}'],
    ignores: [
      'clients/poolmaster/src/lib/errors.ts',
      '**/*.test.{ts,tsx}',
      '**/*.spec.{ts,tsx}',
    ],
    plugins: { poolmaster },
    rules: { 'poolmaster/no-duplicate-extract-error-message': 'error' },
  },
  {
    // .tsx only -- an inline style prop is JSX. Tests excluded, matching the
    // scanner.
    files: ['clients/poolmaster/src/**/*.tsx'],
    ignores: ['**/*.test.tsx', '**/*.spec.tsx'],
    plugins: { poolmaster },
    rules: { 'poolmaster/no-inline-theme-styles': 'error' },
  },
  {
    // Feature code only, tests included, minus the shared primitives -- the scanner's
    // walk root and exclusion list. The primitives are where raw colour classes are
    // allowed to live.
    files: ['clients/poolmaster/src/features/**/*.{ts,tsx}'],
    ignores: ['clients/poolmaster/src/features/shared/ui/**'],
    plugins: { poolmaster },
    rules: { 'poolmaster/no-raw-theme-colors': 'error', 'poolmaster/no-arbitrary-type-sizes': 'error' },
  },
  {
    // Matches the scanner: all of clients/poolmaster/src, tests excluded, because
    // a test may legitimately build a local stand-in named after the real shape.
    files: ['clients/poolmaster/src/**/*.{ts,tsx}'],
    ignores: ['**/*.test.{ts,tsx}', '**/*.spec.{ts,tsx}'],
    plugins: { poolmaster },
    rules: { 'poolmaster/no-parallel-api-types': 'error' },
  },
  {
    // Web app source, tests excluded: a list query reduced in the browser to one row, a count
    // or an id/status filter is a request the server should answer (#1158, #1241).
    files: ['clients/poolmaster/src/**/*.{ts,tsx}'],
    ignores: ['**/*.test.{ts,tsx}', '**/*.spec.{ts,tsx}'],
    plugins: { poolmaster },
    rules: { 'poolmaster/no-list-lookup': 'error' },
  },
  {
    // Backend source: a gate that sends its rejection without awaiting lets Fastify run the
    // handler behind it (#193, #458).
    files: ['packages/core-api/src/**/*.ts'],
    plugins: { poolmaster },
    rules: { 'poolmaster/no-unawaited-send-error': 'error' },
  },
  {
    // #2982: a repository port names each change, never a Partial<Entity> catch-all update; and a
    // write that sets a status column says which status it moves from, or why not
    // (rules/architecture-rules.md §5 One function per question). No baseline.
    files: ['packages/shared/db/**/*ports.ts'],
    plugins: { poolmaster },
    rules: { 'poolmaster/no-catch-all-updates': 'error' },
  },
  {
    files: ['packages/core-api/src/**/*.ts'],
    plugins: { poolmaster },
    rules: {
      'poolmaster/guarded-status-writes': ['error', {
        // One entry per transition table in packages/shared/domain: its Prisma model, its status
        // column, and the one adapter file that writes it. The rule refuses to run without one.
        owners: {
          CONTEST_STATUS_MOVES: { model: 'contest', column: 'status', file: 'packages/core-api/src/adapters/prisma-contest-repository.ts' },
          CONTEST_ENTRY_STATUS_MOVES: { model: 'contestEntrySlot', column: 'status', file: 'packages/core-api/src/adapters/contest-entry-slot-status.ts' },
          SPORT_EVENT_STATUS_MOVES: { model: 'sportEvent', column: 'status', file: 'packages/core-api/src/adapters/prisma-sport-catalog-repositories.ts' },
          SEASON_SLOT_STATUS_MOVES: { model: 'sportLeagueSeasonCompetitionSlot', column: 'status', file: 'packages/core-api/src/adapters/season-slot-status.ts' },
          SEASON_COMPETITION_STATUS_MOVES: { model: ['sportLeagueSeasonCompetition', 'sportLeagueSeasonPhase'], column: 'status', file: 'packages/core-api/src/adapters/season-competition-status.ts' },
          MATCH_STATUS_MOVES: { model: ['sportEventRoundMatch', 'sportEventRoundMatchGame'], column: 'status', file: 'packages/core-api/src/adapters/match-status.ts' },
          USER_STATUS_MOVES: { model: 'user', column: 'status', file: 'packages/core-api/src/adapters/prisma-user-repository.ts' },
          LEAGUE_MEMBERSHIP_STATUS_MOVES: { model: 'leagueMembership', column: 'status', file: 'packages/core-api/src/adapters/prisma-league-membership-repository.ts' },
          SQUAD_MEMBERSHIP_STATUS_MOVES: { model: 'squadMembership', column: 'status', file: 'packages/core-api/src/adapters/prisma-squad-membership-repository.ts' },
          SQUAD_STATUS_MOVES: { model: 'squad', column: 'status', file: 'packages/core-api/src/adapters/prisma-squad-repository.ts' },
          LEAGUE_STATUS_MOVES: { model: 'league', column: 'status', file: 'packages/core-api/src/adapters/prisma-league-repository.ts' },
          LEAGUE_INVITATION_STATUS_MOVES: { model: 'leagueInvitation', column: 'status', file: 'packages/core-api/src/adapters/prisma-league-invitation-repository.ts' },
          SQUAD_OWNER_INVITATION_STATUS_MOVES: { model: 'squadOwnerInvitation', column: 'status', file: 'packages/core-api/src/adapters/prisma-squad-owner-invitation-repository.ts' },
          ADMIN_OVERRIDE_STATUS_MOVES: { model: 'adminOverride', column: 'status', file: 'packages/core-api/src/adapters/prisma-admin-override-repository.ts' },
          CHAMPIONSHIP_YEAR_STATUS_MOVES: { model: 'championshipYear', column: 'status', file: 'packages/core-api/src/adapters/prisma-championship-year-repository.ts' },
          CUP_STATUS_MOVES: { model: 'cup', column: 'status', file: 'packages/core-api/src/adapters/prisma-cup-repository.ts' },
          SLOT_WINDOW_STATUS_MOVES: { model: 'sportLeagueSeasonCompetitionSlot', column: 'windowStatus', file: 'packages/core-api/src/adapters/season-slot-status.ts' },
          PARTICIPANT_STATUS_MOVES: { model: 'sportLeagueParticipant', column: 'status', file: 'packages/core-api/src/adapters/prisma-sport-league-participant-repository.ts' },
          SPORT_EVENT_PARTICIPANT_STATUS_MOVES: { model: 'sportEventParticipant', column: 'status', file: 'packages/core-api/src/adapters/sport-event-participant-status.ts' },
          GAME_SIDE_STATUS_MOVES: { model: 'sportEventRoundMatchGameSideResult', column: 'status', file: 'packages/core-api/src/adapters/match-status.ts' },
          PARTICIPANT_STANDING_STATUS_MOVES: { model: 'sportEventParticipantStanding', column: 'status', file: 'packages/core-api/src/adapters/prisma-standing-rewrite.ts' },
          BACKGROUND_JOB_STATUS_MOVES: { model: 'backgroundJob', column: 'status', file: 'packages/core-api/src/adapters/prisma-background-job-repository.ts' },
          JOB_ITEM_STATUS_MOVES: { model: 'jobItem', column: 'status', file: 'packages/core-api/src/adapters/prisma-job-item-repository.ts' },
          EMAIL_MESSAGE_STATUS_MOVES: { model: 'emailMessage', column: 'status', file: 'packages/core-api/src/adapters/prisma-email-message-repository.ts' },
          PROVIDER_SYNC_RUN_STATUS_MOVES: { model: 'providerSyncRun', column: 'status', file: 'packages/core-api/src/adapters/prisma-provider-sync-run-repository.ts' },
          PROVIDER_SYNC_FINDING_STATUS_MOVES: { model: 'providerSyncFinding', column: 'status', file: 'packages/core-api/src/adapters/prisma-provider-sync-finding-repository.ts' },
        },
      }],
    },
  },
  {
    // Backend source reads "now" one way: from the Clock its dependencies hand it; only the
    // composition root (index.ts, the wiring.ts and routes.ts files that build a module's services)
    // passes systemClock (#3082,
    // rules/architecture-rules.md §5 *One clock*). All of core-api, with no baseline.
    files: ['packages/core-api/src/**/*.ts'],
    // The log line's own timestamp (core/logger.ts) is not a decision.
    ignores: ['packages/core-api/src/core/clock.ts', 'packages/core-api/src/core/logger.ts', '**/*.test.ts', '**/__tests__/**'],
    plugins: { poolmaster },
    rules: {
      'poolmaster/one-clock': ['error', {
        roots: ['packages/core-api/src/index.ts', 'wiring.ts', 'routes.ts'],
      }],
    },
  },
  {
    // Backend source: one database call per loop iteration is the N+1 / fan-out shape most of
    // the performance audit found (#1158, #1240). Seeds and scripts sit outside src/.
    files: ['packages/core-api/src/**/*.ts'],
    plugins: { poolmaster },
    rules: { 'poolmaster/no-query-in-loop': 'error' },
  },
  {
    // Backend source: a read by a table's unique key is a findUnique, which says one row answers
    // and is batched; findFirst stays for "does any row exist" reads (#2980).
    files: ['packages/core-api/src/**/*.ts'],
    plugins: { poolmaster },
    rules: { 'poolmaster/no-find-first-by-unique-key': 'error' },
  },
  {
    // Test files across every workspace, matching the scanner's walk roots
    // (tests/, packages/, clients/poolmaster/src/), plus the Playwright suites in
    // clients/poolmaster/e2e/ since they joined lint (#616). The rule also fires on the
    // file path itself, so a parked `*.skip.test.ts` is caught by being linted
    // at all -- which is why the glob covers those names too.
    files: [
      'tests/**/*.{ts,tsx}',
      'packages/**/*.{test,spec}.{ts,tsx}',
      'packages/**/__tests__/**/*.{ts,tsx}',
      'clients/poolmaster/src/**/*.{test,spec}.{ts,tsx}',
      'clients/poolmaster/e2e/**/*.ts',
      '**/*.skip.{test,spec}.{ts,tsx}',
      '**/skipped/**/*.{ts,tsx}',
    ],
    plugins: { poolmaster },
    rules: { 'poolmaster/no-disabled-tests': 'error' },
  },
  {
    // Hand-written types that mirror a Prisma row. The ignores are integration
    // boundaries where the value genuinely is an unvalidated string -- each one
    // was inspected, not guessed:
    //   bulk-service.ts        a parsed CSV row, before validation
    //   participants/handler.ts an unvalidated HTTP request body
    //   user-account-summary   a display label ("Root admin"), not an enum value
    files: ['packages/core-api/src/**/*.ts', 'packages/shared/domain/**/*.ts', 'packages/contract/*.ts',
            'clients/poolmaster/src/**/*.{ts,tsx}'],
    ignores: [
      'packages/core-api/src/modules/leagues/bulk-service.ts',
      'packages/core-api/src/modules/participants/handler.ts',
      // HTTP request bodies — a string until the route schema validates it.
      'packages/core-api/src/modules/leagues/handler.ts',
      'packages/core-api/src/modules/squads/handler.ts',
      'clients/poolmaster/src/features/account/user-account-summary.tsx',
      '**/*.test.{ts,tsx}',
      '**/*.spec.{ts,tsx}',
    ],
    plugins: { poolmaster },
    rules: {
      'poolmaster/no-widened-enum-fields': 'error',
      'poolmaster/no-bare-enum-literals': 'error',
    },
  },
  {
    // Backend source only, matching the scanner's SCAN_ROOT. Deployment identity
    // must come from the bootstrap readers in core/config.ts, which throw.
    //
    // Deliberately not the build tools and scripts (#539). A default there is what a local
    // `vite`/`tsx` run with no CI variables set gets (asset base `/`, git SHA `local`), not
    // a running service reporting itself as an environment it is not. Their variables are
    // still declared in types/process-env.d.ts, so an undeclared name fails typecheck.
    files: ['packages/core-api/src/**/*.ts'],
    plugins: { poolmaster },
    rules: {
      'poolmaster/no-env-fallbacks': ['error', {
        // LOG_LEVEL is a tunable, not an identity: a wrong verbosity is a nuisance,
        // not a deployment reporting itself as something it is not. Everything
        // else that reads an env name gets a reader that throws.
        allow: ['LOG_LEVEL'],
      }],
    },
  },
  {
    // Sport-specific behaviour lives in the sport registry or a scoring family (#602,
    // rules/architecture-rules.md §4 *Sport extension*). Those folders are where the
    // difference belongs, so they are exempt; tests compare sports freely in fakes and
    // assertions.
    files: ['packages/*/src/**/*.ts', 'packages/shared/**/*.ts', 'packages/contract/**/*.ts', 'packages/core-api/scripts/**/*.ts',
            'clients/poolmaster/src/**/*.{ts,tsx}'],
    ignores: [
      'packages/shared/domain/sports/**',
      'packages/core-api/src/modules/scoring-families/**',
      'packages/contract/generated/**',
      'packages/shared/dist/**',
      'packages/contract/dist/**',
      // A stand-in for an external provider: its sports are the provider's own strings.
      'packages/mock-contest-feed-provider/**',
      '**/*.test.{ts,tsx}',
      '**/*.spec.{ts,tsx}',
    ],
    plugins: { poolmaster },
    rules: { 'poolmaster/no-sport-branching': 'error' },
  },
  {
    // #1927: no year worked out from a date and no table of facts keyed by league, sport or
    // Season (rules/domain-model-conventions-rules.md §17). The frozen sport registry, the
    // scoring families and the display strings are exempt; so is core-api's calendar module
    // beside the one Clock (#3155), which moves a given date by months or years and never
    // reads today; tests build dates and per-sport fixtures freely.
    files: ['packages/core-api/src/**/*.ts', 'packages/shared/**/*.ts', 'packages/contract/**/*.ts', 'clients/poolmaster/src/**/*.{ts,tsx}'],
    ignores: [
      'packages/core-api/src/core/calendar.ts',
      'packages/shared/domain/sports/**',
      'packages/core-api/src/modules/scoring-families/**',
      'packages/contract/display-strings/**',
      'packages/contract/generated/**',
      'packages/shared/dist/**',
      'packages/contract/dist/**',
      'clients/poolmaster/src/test/**',
      '**/*.test.{ts,tsx}',
      '**/*.spec.{ts,tsx}',
      '**/*.stories.tsx',
    ],
    plugins: { poolmaster },
    rules: { 'poolmaster/no-clock-year-or-league-tables': 'error' },
  },
  {
    // #2115: no domain item picked by array position when the model gives it a meaning
    // (rules/domain-model-conventions-rules.md §17). Tests and stories index freely.
    files: ['packages/core-api/src/**/*.ts', 'packages/shared/**/*.ts', 'packages/contract/**/*.ts', 'clients/poolmaster/src/**/*.{ts,tsx}'],
    ignores: [
      'packages/contract/generated/**',
      'packages/shared/dist/**',
      'packages/contract/dist/**',
      'clients/poolmaster/src/test/**',
      '**/*.test.{ts,tsx}',
      '**/*.spec.{ts,tsx}',
      '**/*.stories.tsx',
    ],
    plugins: { poolmaster },
    rules: { 'poolmaster/no-positional-pick': 'error' },
  },
  {
    // #2114: no domain row looked up by its name (rules/domain-model-conventions-rules.md §17).
    // Tests build rows by name freely.
    files: ['packages/core-api/src/**/*.ts', 'packages/shared/**/*.ts', 'packages/contract/**/*.ts', 'clients/poolmaster/src/**/*.{ts,tsx}'],
    ignores: [
      'packages/contract/generated/**',
      'packages/shared/dist/**',
      'packages/contract/dist/**',
      '**/test/**',
      '**/__tests__/**',
      '**/*.test.{ts,tsx}',
      '**/*.spec.{ts,tsx}',
      '**/*.stories.tsx',
    ],
    plugins: { poolmaster },
    rules: { 'poolmaster/no-name-match': 'error' },
  },
  {
    // #2107: the web app names a shared enum member, never its value as a string, in a
    // comparison, a case label or a literal type (rules/domain-model-conventions-rules.md §17).
    // Tests and stories write values freely.
    files: ['clients/poolmaster/src/**/*.{ts,tsx}'],
    ignores: ['clients/poolmaster/src/**/test/**', '**/*.test.{ts,tsx}', '**/*.spec.{ts,tsx}', '**/*.stories.tsx'],
    plugins: { poolmaster },
    rules: {
      'poolmaster/no-enum-string-literals': 'error',
      // #2107: no local copy of a generated hey-api type under another name.
      'poolmaster/no-dto-shaped-local-types': 'error',
      // #2107: no enum of the web app's own.
      'poolmaster/no-local-enums': 'error',
    },
  },
  {
    // What a league plan allows comes from the plan entitlements service (#944), the one place
    // that compares plans; tests compare plans freely in fakes and assertions.
    files: ['packages/*/src/**/*.ts', 'packages/shared/**/*.ts', 'packages/contract/**/*.ts', 'packages/core-api/scripts/**/*.ts',
            'clients/poolmaster/src/**/*.{ts,tsx}'],
    ignores: [
      'packages/core-api/src/modules/plans/**',
      'packages/contract/generated/**',
      'packages/shared/dist/**',
      'packages/contract/dist/**',
      '**/*.test.{ts,tsx}',
      '**/*.spec.{ts,tsx}',
    ],
    plugins: { poolmaster },
    rules: { 'poolmaster/no-plan-branching': 'error' },
  },
  {
    // Which environment this is comes from POOLMASTER_ENVIRONMENT via the system config; NODE_ENV
    // is the Node ecosystem's and is "production" in every deployment (#184). No allowlist.
    files: ['packages/*/src/**/*.ts'],
    plugins: { poolmaster },
    rules: { 'poolmaster/no-node-env-reads': 'error' },
  },

  // ---------------------------------------------------------------------------
  // Third-party plugins (#156). Each was measured at zero findings against the
  // tree, with a planted positive control proving the rule actually ran, before
  // being adopted -- a zero without a control is indistinguishable from a rule
  // that matched no files.
  //
  // Appended last so nothing here can sit between the shared-rules block and the
  // test-file override above. None of these plugins declares any rule name that
  // block declares, so they cannot replace its options in either order.
  //
  // Every block carries an explicit `files` key: without one, a block matches only
  // ESLint's default js/mjs/cjs extensions and the rules silently lint nothing.
  // ---------------------------------------------------------------------------
  {
    files: WEBAPP_FILES,
    plugins: { 'react-hooks': reactHooks },
    // `exhaustive-deps` is on; deliberate exceptions cite rules/react-ui-rules.md §5 inline.
    //
    // The React Compiler rules from react-hooks 7 (#1384) are on as plain lint rules,
    // `set-state-in-effect` among them (rules/react-ui-rules.md §5 *Use Effect Only For
    // External Synchronization*), with one exception: `incompatible-library` only says the
    // Compiler would skip a component that uses react-hook-form's `watch` or TanStack Table.
    // We don't run the Compiler, so it reports nothing to fix.
    rules: {
      ...asErrors(reactHooks.configs['recommended-latest'].rules),
      'react-hooks/exhaustive-deps': 'error',
      'react-hooks/incompatible-library': 'off',
    },
  },
  {
    // #345 Phase 0 (from #167). A module that exports both a React component and a
    // non-component value breaks Fast Refresh: editing the component triggers a
    // full page reload instead of a hot update, silently losing component state.
    // Nothing else in the toolchain reports that.
    //
    // 14 findings across 10 files on this branch (#167 measured 12 across 8 on
    // 2026-09-23). Every one was resolved by moving the non-component export to
    // its own module -- extraction, not suppression, per #167's acceptance.
    //
    // `allowConstantExport` is not set because it would buy nothing: measured at
    // 14 findings with the option on, the same 14 as without it. None of these is
    // a bare `export const FOO = 'literal'` -- they are hooks, helpers, variant
    // maps and two HOCs. The option is documented as the cheap escape hatch for
    // this rule, so the measurement is recorded here to save the next reader
    // reaching for it.
    files: WEBAPP_FILES,
    plugins: { 'react-refresh': reactRefresh },
    rules: { 'react-refresh/only-export-components': 'error' },
  },
  {
    files: WEBAPP_FILES,
    plugins: { react },
    // eslint-plugin-react runs under ESLint 10 through a package.json override (#1384).
    // Its recommended rules work, but `react/jsx-filename-extension` and
    // `react/forward-ref-uses-ref` still call `context.getFilename()` and
    // `context.getSourceCode()`, which ESLint 10 removed: enabling either crashes lint.
    settings: { react: { version: REACT_VERSION } },
    rules: asErrors({
      ...react.configs.flat.recommended.rules,
      ...react.configs.flat['jsx-runtime'].rules,
    }),
  },
  {
    // Tests included: the one `aria-role` finding the option below answers was in
    // a test file, and an inaccessible fixture is still worth knowing about.
    files: ['clients/poolmaster/src/**/*.tsx'],
    plugins: { 'jsx-a11y': jsxA11y },
    rules: {
      ...asErrors(jsxA11y.flatConfigs.recommended.rules),
      // The plugin cannot see through the shared primitives: in
      // `<label><span>Text</span><Input /></label>` it does not know `Input`
      // renders an <input>. Naming the primitives is the configuration answer.
      'jsx-a11y/label-has-associated-control': ['error', {
        controlComponents: ['Input', 'Textarea', 'Checkbox', 'Select'],
      }],
      // The repo uses `role` as a domain prop (a league-membership role such as
      // "Member") on its own components. Those are not ARIA roles; DOM elements
      // are still checked.
      'jsx-a11y/aria-role': ['error', { ignoreNonDOM: true }],
    },
  },
  {
    files: ['packages/**/*.ts', ...WEBAPP_FILES],
    plugins: { 'import-x': importX },
    settings: IMPORT_X_SETTINGS,
    rules: {
      'import-x/no-cycle': 'error',
      'import-x/no-unresolved': 'error',
      'import-x/no-self-import': 'error',
      'import-x/no-useless-path-segments': 'error',
      // #159 — a barrel that `export *`s one module and explicitly re-exports the
      // same name from another hands consumers the type of one definition and the
      // value of the other. tsc does not report that; this does.
      'import-x/export': 'error',

      // -----------------------------------------------------------------------
      // #345 Phase 1 (from #168) — the rest of `flatConfigs.recommended`.
      //
      // Listed rule by rule rather than spread from the preset, because the preset
      // does not survive contact with this codebase: of its eight rules, five are
      // at zero and three are pure CommonJS-interop noise. Adopting it wholesale
      // would add 21 permanent findings that are all correct code, and the usual
      // answer to that -- a per-site disable comment -- would spread 21 of them
      // through files that have nothing wrong with them.
      //
      // So each rule's disposition is recorded HERE, where the next reader who
      // wonders why the preset is not simply spread will actually look.
      // -----------------------------------------------------------------------

      // ADOPTED at zero. Measured on this branch, not inherited from #168.
      'import-x/namespace': 'error',
      'import-x/no-named-as-default': 'error',

      // ADOPTED with fixes: 16 findings across 8 files, all `import type` + value
      // import from the same module, merged into one statement each.
      //
      // Pairs with `consistent-type-imports` above and must keep agreeing with it:
      // that rule wants type imports marked, this one wants them merged with the
      // value import from the same module. `fixStyle: 'inline-type-imports'` is
      // what makes both satisfiable at once (`import { a, type B } from 'm'`); the
      // default separate-import style would have the two rules undo each other.
      // A `?raw` or `?url` import is a different module from the plain one (Vite serves the file's
      // text), so imports differing only in their query are not duplicates.
      'import-x/no-duplicates': ['error', { considerQueryString: true }],

      // ADOPTED (#2825): a CommonJS module's members are imported by name
      // (`import { sign } from 'jsonwebtoken'`), not through a default `esModuleInterop` makes up.
      'import-x/default': 'error',
      'import-x/no-named-as-default-member': 'error',

      // ADOPTED at zero since #421. Its one finding was a resolver false positive
      // on `import { v4 } from 'uuid'` in modules/auth/auth-service.ts; that
      // import is gone (crypto.randomUUID replaced the package), and the rule
      // reports nothing repo-wide.
      'import-x/named': 'error',
    },
  },
  {
    // #3004 B6: the backend boundary, held by imports. A module or plugin (route, service, job,
    // Fastify plugin) holds ports and services only: it never imports the Prisma client, a type
    // from it included, nor an adapter or the composition root that builds them
    // (rules/architecture-principles.md §4 *The target shape*). No exceptions.
    // This block's no-restricted-imports replaces the core-api one above for these files, so it
    // carries the mock contest feed's pattern too.
    files: ['packages/core-api/src/modules/**/*.ts', 'packages/core-api/src/plugins/**/*.ts'],
    ignores: ['**/*.test.ts', '**/*.spec.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [{
            name: '@prisma/client',
            message: 'Only adapters and the composition root hold the Prisma client: take a port from @poolmaster/shared/db (#3004).',
          }],
          patterns: [
            {
              group: ['@prisma/client/**'],
              message: 'Only adapters and the composition root hold the Prisma client: take a port from @poolmaster/shared/db (#3004).',
            },
            MOCK_CONTEST_FEED_IMPORTS,
          ],
        },
      ],
      'import-x/no-restricted-paths': [
        'error',
        {
          zones: [{
            target: ['packages/core-api/src/modules', 'packages/core-api/src/plugins'],
            // `RepositoryClient` is the adapters' client type: a module holding it would hold Prisma.
            from: ['packages/core-api/src/adapters', 'packages/core-api/src/composition', 'packages/core-api/src/core/repository-client.ts'],
            message: 'A module or plugin takes its ports and services as options; only the composition root builds adapters (#3004).',
          }],
        },
      ],
    },
  },
  {
    files: WEBAPP_FILES,
    plugins: { '@tanstack/query': tanstackQuery },
    // Recommended minus `exhaustive-deps`, which cannot see inside the query-key
    // factories `react-ui-rules.md` §4 mandates and so reports ids that are
    // already in the key. Listed rather than spread so a plugin upgrade cannot
    // add a rule here unreviewed.
    rules: {
      '@tanstack/query/no-rest-destructuring': 'error',
      '@tanstack/query/stable-query-client': 'error',
      '@tanstack/query/no-unstable-deps': 'error',
      '@tanstack/query/infinite-query-property-order': 'error',
      '@tanstack/query/no-void-query-fn': 'error',
      '@tanstack/query/mutation-property-order': 'error',
    },
  },
  {
    // Test-scoped blocks sit after the test-file override above.
    //
    // `no-disabled-tests` is deliberately not adopted from either test plugin:
    // `poolmaster/no-disabled-tests` already reports every form they do (and
    // `todo`, `fails`, and parked files besides), so a second rule would report
    // each violation twice.
    files: ['clients/poolmaster/src/**/*.{test,spec}.{ts,tsx}'],
    plugins: { vitest },
    rules: {
      ...asErrors(vitest.configs.recommended.rules),
      'vitest/no-focused-tests': 'error',
      'vitest/no-commented-out-tests': 'error',
    },
  },
  {
    // Component tests query the way a user does: rules/testing-rules.md §6
    // *React Testing Library Selector Rule*. `no-node-access` and `prefer-find-by`
    // are that rule enforced; the rest are the plugins' recommended sets.
    // Listed rather than spread so a plugin upgrade cannot add a rule here
    // unreviewed. `no-debugging-utils` is `warn` in the preset; it is `error`
    // here because `--max-warnings 0` would fail on it anyway.
    files: ['clients/poolmaster/src/**/*.{test,spec}.{ts,tsx}'],
    plugins: { 'testing-library': testingLibrary, 'jest-dom': jestDom },
    rules: {
      'testing-library/await-async-events': ['error', { eventModule: 'userEvent' }],
      'testing-library/await-async-queries': 'error',
      'testing-library/await-async-utils': 'error',
      'testing-library/no-await-sync-events': ['error', { eventModules: ['fire-event'] }],
      'testing-library/no-await-sync-queries': 'error',
      'testing-library/no-container': 'error',
      'testing-library/no-debugging-utils': 'error',
      'testing-library/no-dom-import': ['error', 'react'],
      'testing-library/no-global-regexp-flag-in-query': 'error',
      'testing-library/no-manual-cleanup': 'error',
      'testing-library/no-node-access': 'error',
      'testing-library/no-promise-in-fire-event': 'error',
      'testing-library/no-render-in-lifecycle': 'error',
      'testing-library/no-unnecessary-act': 'error',
      'testing-library/no-wait-for-multiple-assertions': 'error',
      'testing-library/no-wait-for-side-effects': 'error',
      'testing-library/no-wait-for-snapshot': 'error',
      'testing-library/prefer-find-by': 'error',
      'testing-library/prefer-presence-queries': 'error',
      'testing-library/prefer-query-by-disappearance': 'error',
      'testing-library/prefer-screen-queries': 'error',
      'testing-library/render-result-naming-convention': 'error',
      'jest-dom/prefer-checked': 'error',
      'jest-dom/prefer-empty': 'error',
      'jest-dom/prefer-enabled-disabled': 'error',
      'jest-dom/prefer-focus': 'error',
      'jest-dom/prefer-in-document': 'error',
      'jest-dom/prefer-required': 'error',
      'jest-dom/prefer-to-have-attribute': 'error',
      'jest-dom/prefer-to-have-class': 'error',
      'jest-dom/prefer-to-have-style': 'error',
      'jest-dom/prefer-to-have-text-content': 'error',
      'jest-dom/prefer-to-have-value': 'error',
    },
  },
  {
    // The Jest suites under tests/ entered the lint glob in #345 Phase 2 PR 1,
    // so these two rules now reach them. See the exemption block below for what
    // that widening is standing on.
    files: ['tests/**/*.{ts,tsx}'],
    plugins: { jest },
    // The two rules below do not read it, but any version-aware jest rule added
    // later would otherwise detect Jest from the cwd and throw "Unable to detect
    // Jest version" rather than report anything.
    settings: { jest: { version: 30 } },
    rules: {
      'jest/no-focused-tests': 'error',
      'jest/no-commented-out-tests': 'error',
    },
  },
  {
    // No `as unknown as` and no `as never` in tests (rules/testing-rules.md §1B): typed builders
    // instead. The shared escape hatches hold the one cast each. No baseline: every cast fails.
    files: ['tests/**/*.{ts,tsx}', 'clients/poolmaster/src/**/*.test.{ts,tsx}', 'clients/poolmaster/src/test/**/*.{ts,tsx}'],
    ignores: ['tests/support/prisma-double.ts', 'tests/support/fastify-doubles.ts', 'tests/support/stub-instance.ts'],
    plugins: { poolmaster },
    rules: { 'poolmaster/no-test-double-cast': 'error' },
  },
  {
    // A test builds its Fastify app with tests/support/test-fastify.ts, which carries the app's
    // Ajv options and serializer cache. A bare Fastify() compiles every serializer uncached and
    // timed out the root admin contract suite (PR 2609). The serializer cache's own test builds
    // its own controller.
    files: ['tests/**/*.{ts,tsx}'],
    ignores: ['tests/support/test-fastify.ts', 'tests/unit/core-api/serializer-cache.test.ts'],
    rules: {
      'no-restricted-imports': ['error', {
        paths: [{ name: 'fastify', importNames: ['default'], message: 'Build a test app with buildTestFastify() from tests/support/test-fastify.ts.' }],
        // asRouteRequest hands out a stub request as `never`, which fits any handler: only
        // callHandler (tests/support/handler-call.ts) may use it (#2884).
        patterns: [{ group: ['**/fastify-doubles'], importNames: ['asRouteRequest'], message: 'Call a route handler with callHandler from tests/support/handler-call.ts, not asRouteRequest.' }],
      }],
    },
  },
  {
    // The one file that may import asRouteRequest (see above).
    files: ['tests/support/handler-call.ts'],
    rules: {
      'no-restricted-imports': ['error', {
        paths: [{ name: 'fastify', importNames: ['default'], message: 'Build a test app with buildTestFastify() from tests/support/test-fastify.ts.' }],
      }],
    },
  },

  {
    // -------------------------------------------------------------------------
    // #345 Phase 2 PR 1 — `tests/**` joined the lint glob in this PR, and
    // `eslint.tests.config.mjs` (a second flat config running exactly one rule
    // over `tests/` with no type information) was deleted with it. Every
    // syntactic rule and all eleven of Phase 0's type-aware rules now reach the
    // 120-file test tree, and `poolmaster/no-disabled-tests` reaches it through
    // the main config with type information it never had before.
    //
    // This block is what lets the glob be live today. #345 records the owner's
    // ruling that switching the type-aware family off in `tests/` as POLICY is
    // declined -- a mock typed `any` does not break when the production
    // interface changes, so the suite keeps passing while the contract
    // underneath it moves. So two rules below are carve-outs and the
    // other five are debt with a schedule and a named owner.
    //
    // Measured on this branch, 2026-10-05, with the full config (not just
    // `recommendedTypeChecked`): 1476 findings across 64 of 120 files. PR 1
    // fixes 66 of them and exempts the rest under the schedule below.
    // -------------------------------------------------------------------------
    files: ['tests/**/*.{ts,tsx}'],
    rules: {
      // #3197 — the Jest-aware form: `expect(obj.method)` hands Jest a mock to read, never a call
      // that loses `this`, which the core rule cannot tell from `const f = obj.method; f()`.
      '@typescript-eslint/unbound-method': 'off',
      'jest/unbound-method': 'error',

      // PERMANENT, settled in #345 Phase 2 PR 2. 178 findings, and the fix the rule
      // accepts is wrong for every one of them.
      //
      // The findings are `async` arrows implementing a port method that returns
      // `Promise<T>` -- the in-memory fakes in `tests/support/` and the
      // `mockFn<Port['method']>(async (...) => ...)` overrides. Their `async` is
      // the contract, not an oversight: with the doubles typed, deleting it is a
      // type error (tried on `invitation-service.test.ts`: 7 of 7 sites stop
      // compiling), and the only form the rule accepts is wrapping every body in
      // `Promise.resolve(...)`, which buys no correctness and reads worse.
      //
      // Before PR 2, 66 of PR 1's 181 compiled without `async` -- only because
      // `jest.fn().mockImplementation(...)` was `jest.Mock<any, any>`, so a double
      // returning `T` where the port returns `Promise<T>` went unnoticed. Typing
      // the doubles closed that hole; the rule was never what would have caught it.
      '@typescript-eslint/require-await': 'off',

      // ---------------------------------------------------------------------
      // #345 Phase 2 is complete: every other type-aware rule is on for tests/.
      // PR 2 turned on `no-unsafe-call` / `-return`, PR 3 `no-explicit-any`, and
      // PR 4 `no-unsafe-assignment` / `-member-access` / `-argument`.
      //
      // DO NOT clear a finding by writing `as X` or `as unknown as T`. That
      // satisfies the rule and makes the double LIE -- strictly worse than `any`,
      // which is at least visible. Type the double at its source;
      // `rules/testing-rules.md` §1B *Test doubles are typed by the contract they
      // stand in for* has the idioms, including importing `expect` from
      // `@jest/globals` where an asymmetric matcher sits in an object literal
      // (`@types/jest` types every matcher as `any`). Cast counts in `tests/`
      // after PR 4: `as any` 0, `as unknown as` 30, `: any` 0.
      // ---------------------------------------------------------------------
    },
  },
);
