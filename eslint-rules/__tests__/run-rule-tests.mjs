/**
 * RuleTester suite for the local plugin. Run directly (`node
 * eslint-rules/__tests__/run-rule-tests.mjs`) or via the Jest wrapper in
 * tests/unit/poolmaster/, which asserts this exits 0.
 *
 * It is a standalone script rather than a Jest test because the rules are ESM and
 * the backend suite transpiles to CommonJS -- the same reason the scanner tests
 * spawn their scripts instead of importing them.
 */
import { RuleTester } from 'eslint';
import tseslintParser from '@typescript-eslint/parser';

import noAdHocMoreInfo from '../no-ad-hoc-more-info.mjs';
import noBareUiControls from '../no-bare-ui-controls.mjs';
import noInlinePageText from '../no-inline-page-text.mjs';
import noDisabledTests from '../no-disabled-tests.mjs';
import noDuplicateExtractErrorMessage from '../no-duplicate-extract-error-message.mjs';
import noEnvFallbacks from '../no-env-fallbacks.mjs';
import noHandWrittenQueryStates from '../no-hand-written-query-states.mjs';
import noInlineDisplayFormat from '../no-inline-display-format.mjs';
import noLiteralFormBounds from '../no-literal-form-bounds.mjs';
import noInlineQueryKeys from '../no-inline-query-keys.mjs';
import noParallelApiTypes from '../no-parallel-api-types.mjs';
import noWidenedEnumFields from '../no-widened-enum-fields.mjs';
import noBareEnumLiterals from '../no-bare-enum-literals.mjs';
import noInlineThemeStyles from '../no-inline-theme-styles.mjs';
import noMockedApi from '../no-mocked-api.mjs';
import noNodeEnvReads from '../no-node-env-reads.mjs';
import oneClock from '../one-clock.mjs';
import noSportBranching from '../no-sport-branching.mjs';
import noClockYearOrLeagueTables from '../no-clock-year-or-league-tables.mjs';
import noEnumStringLiterals from '../no-enum-string-literals.mjs';
import noDtoShapedLocalTypes from '../no-dto-shaped-local-types.mjs';
import noLocalEnums from '../no-local-enums.mjs';
import noPositionalPick from '../no-positional-pick.mjs';
import noRawSql from '../no-raw-sql.mjs';
import noFindFirstByUniqueKey from '../no-find-first-by-unique-key.mjs';
import noTestDoubleCast from '../no-test-double-cast.mjs';
import noNameMatch from '../no-name-match.mjs';
import noPlanBranching from '../no-plan-branching.mjs';
import noArbitraryTypeSizes from '../no-arbitrary-type-sizes.mjs';
import noRawThemeColors from '../no-raw-theme-colors.mjs';
import noUnawaitedSendError from '../no-unawaited-send-error.mjs';
import noQueryInLoop from '../no-query-in-loop.mjs';
import noListLookup from '../no-list-lookup.mjs';
import followUpsViaDomainEvents from '../follow-ups-via-domain-events.mjs';
import jobPayloadShape from '../job-payload-shape.mjs';
import guardedStatusWrites from '../guarded-status-writes.mjs';
import noCatchAllUpdates from '../no-catch-all-updates.mjs';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslintParser,
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

ruleTester.run('no-inline-query-keys', noInlineQueryKeys, {
  valid: [
    // The factory call is the whole point of the rule.
    "useQuery({ queryKey: QueryKeys.leagues.all(), queryFn: f });",
    // A non-array value is a different mistake, and not this rule's.
    "useQuery({ queryKey: someVariable, queryFn: f });",
    // A computed key that happens to evaluate to 'queryKey' is not a literal
    // property name; the scanner did not match it either.
    "useQuery({ [dynamic]: ['a'], queryFn: f });",
    // Arrays elsewhere are unrelated.
    "const other = { mutationKey: ['a'] };",
  ],
  invalid: [
    {
      code: "useQuery({ queryKey: ['a', 1], queryFn: f });",
      errors: [{ messageId: 'inlineQueryKey' }],
    },
    {
      // `as const` is the common shape and must not hide the array.
      code: "useQuery({ queryKey: ['a'] as const, queryFn: f });",
      errors: [{ messageId: 'inlineQueryKey' }],
    },
    {
      code: "useQuery({ queryKey: ['a'] satisfies readonly string[], queryFn: f });",
      errors: [{ messageId: 'inlineQueryKey' }],
    },
    {
      // A quoted property name is the same violation.
      code: "useQuery({ 'queryKey': ['a'], queryFn: f });",
      errors: [{ messageId: 'inlineQueryKey' }],
    },
    {
      code: "useQuery({ queryKey: (['a']), queryFn: f });",
      errors: [{ messageId: 'inlineQueryKey' }],
    },
  ],
});

ruleTester.run('no-mocked-api', noMockedApi, {
  valid: [
    // Mocking something that is not the generated boundary is fine.
    "vi.mock('./local-helper');",
    "jest.mock('node:fs');",
    // A near-miss module name must not match.
    "vi.mock('@/lib/api-helpers');",
    // Not a mock call.
    "vi.spyOn(api, 'listLeagues');",
  ],
  invalid: [
    {
      code: "vi.mock('@/lib/api');",
      errors: [{ messageId: 'mockedApi' }],
    },
    {
      code: "vi.mock('@/lib/api-client');",
      errors: [{ messageId: 'mockedApi' }],
    },
    {
      // Widened past the scanner, which only matched `vi`. The backend runs Jest.
      code: "jest.mock('@/lib/api');",
      errors: [{ messageId: 'mockedApi' }],
    },
  ],
});

ruleTester.run('no-ad-hoc-more-info', noAdHocMoreInfo, {
  valid: [
    // The four patterns come from shared/ui.
    "import { DetailsPeek, HelpTip } from '@/features/shared/ui';",
    // A component's title prop is a heading, not a tooltip.
    'const a = <SectionCard title="Standings" />;',
    'const b = <Notice title="Invite failed">Two bounced.</Notice>;',
    // Other attributes on DOM elements are fine.
    'const c = <span aria-label="Event winner" />;',
    // A frame's title is its accessible name, not a tooltip.
    'const d = <iframe sandbox="" srcDoc={html} title="Final results as sent" />;',
  ],
  invalid: [
    { code: "import { InfoPopover } from '@/features/shared/ui';", errors: [{ messageId: 'infoPopover' }] },
    { code: "import { InfoPopover as Pop } from './info-popover';", errors: [{ messageId: 'infoPopover' }] },
    { code: 'const a = <span title="Set when the contest was made">x</span>;', errors: [{ messageId: 'titleTooltip' }] },
    { code: 'const b = <abbr title={text}>W</abbr>;', errors: [{ messageId: 'titleTooltip' }] },
  ],
});

ruleTester.run('no-bare-ui-controls', noBareUiControls, {
  valid: [
    // Shared primitives are the point.
    'const a = <Button onClick={f}>go</Button>;',
    'const b = <Input value={v} onChange={f} />;',
    // A DOM element that is not one of the three.
    'const c = <div role="button" />;',
    // Tables come from SimpleTable and its parts.
    'const d = <SimpleTable><TableBody><TableRow><TableCell>1</TableCell></TableRow></TableBody></SimpleTable>;',
  ],
  invalid: [
    { code: 'const a = <button type="button">go</button>;', errors: [{ messageId: 'bareControl' }] },
    { code: 'const d = <table><tbody /></table>;', errors: [{ messageId: 'bareTable' }] },
    { code: 'const b = <input value="" readOnly />;', errors: [{ messageId: 'bareControl' }] },
    { code: 'const c = <textarea readOnly />;', errors: [{ messageId: 'bareControl' }] },
  ],
});

ruleTester.run('no-duplicate-extract-error-message', noDuplicateExtractErrorMessage, {
  valid: [
    // Importing and calling the canonical one is the intended usage.
    "import { extractErrorMessage } from '@/lib/errors';",
    "const msg = extractErrorMessage(error, { fallback: 'x' });",
    // A wrapper that calls it is fine -- only fresh definitions are flagged.
    'function showError(e) { return extractErrorMessage(e); }',
    // A same-named property is not a definition.
    'const handlers = { extractErrorMessage: someImportedFn };',
  ],
  invalid: [
    {
      code: 'function extractErrorMessage(e) { return String(e); }',
      errors: [{ messageId: 'duplicateExtractor' }],
    },
    {
      code: 'const extractErrorMessage = (e) => String(e);',
      errors: [{ messageId: 'duplicateExtractor' }],
    },
    {
      code: 'export async function extractErrorMessage(e) { return String(e); }',
      errors: [{ messageId: 'duplicateExtractor' }],
    },
  ],
});

ruleTester.run('no-inline-theme-styles', noInlineThemeStyles, {
  valid: [
    // A computed value is what the rule pushes toward.
    'const a = <span style={{ color: theme.accent }} />;',
    // Not a theme-bearing prop, whatever the value.
    'const b = <span style={{ gap: 8 }} />;',
    // A template WITH interpolation is computed, not hardcoded.
    'const c = <span style={{ color: `var(--${name})` }} />;',
    // Not a style prop.
    'const d = <span data-color="#fff" />;',
  ],
  invalid: [
    { code: "const a = <span style={{ color: '#fff' }} />;", errors: [{ messageId: 'inlineThemeStyle' }] },
    // The plan called this rule "raw color literals"; it is not. A number on a
    // theme-bearing prop is a violation too, and dropping these was the risk.
    { code: 'const b = <span style={{ fontSize: 14 }} />;', errors: [{ messageId: 'inlineThemeStyle' }] },
    { code: "const c = <span style={{ color: 'inherit' }} />;", errors: [{ messageId: 'inlineThemeStyle' }] },
    { code: 'const d = <span style={{ background: `red` }} />;', errors: [{ messageId: 'inlineThemeStyle' }] },
  ],
});

ruleTester.run('no-raw-theme-colors', noRawThemeColors, {
  valid: [
    // Semantic tokens are what the rule pushes toward.
    'const a = <div className="bg-primary text-muted-foreground border-border" />;',
    // An issue number in a comment is not a colour. The scanner's regex pass
    // reported `#206` here, which cost two PRs a lint round each.
    '// see #206 and #abc\nconst b = 1;',
    '/* #fff */ const c = 2;',
    // A colour scale name without a shade is not a raw scale class.
    "const d = 'text-red';",
    // Not a colour-bearing utility prefix.
    "const e = 'p-500 gap-200';",
  ],
  invalid: [
    {
      code: 'const a = <div className="rounded bg-red-500 text-slate-700/80" />;',
      errors: [{ messageId: 'rawThemeColor', data: { matches: 'bg-red-500, text-slate-700/80' } }],
    },
    { code: "const b = cn('p-2', 'border-gray-200');", errors: [{ messageId: 'rawThemeColor' }] },
    // Template chunks are checked; the interpolation itself is not a literal.
    { code: 'const c = `ring-blue-300 ${extra}`;', errors: [{ messageId: 'rawThemeColor' }] },
    { code: "const d = { color: '#1a2b3c' };", errors: [{ messageId: 'rawThemeColor' }] },
    { code: "const e = 'rgba(0, 0, 0, 0.5)';", errors: [{ messageId: 'rawThemeColor' }] },
    { code: 'const f = <span>hsl(10, 20%, 30%)</span>;', errors: [{ messageId: 'rawThemeColor' }] },
  ],
});

ruleTester.run('no-inline-page-text', noInlinePageText, {
  valid: [
    // Words through the display-string modules.
    "const a = <p>{displayString('word.anyTime')}</p>;",
    "const b = <Button aria-label={displayString('word.next')}>{label}</Button>;",
    // Punctuation, numbers and a lone letter are not words.
    'const c = <span>{count} · {total} / 3 (x)</span>;',
    // Attributes nobody reads: classes, ids, routes, test ids, variants.
    'const d = <Link className="text-sm font-medium" to="/leagues/new" data-testid="new-league" variant="secondary" id="league-name">{name}</Link>;',
    // A condition and a call argument are not shown.
    "const e = <div>{status === 'Open' && <Badge />}{format(date, 'short date')}</div>;",
  ],
  invalid: [
    { code: 'const a = <p>No entries yet</p>;', errors: [{ messageId: 'typedText', data: { text: 'No entries yet' } }] },
    { code: "const b = <Button>{saving ? 'Saving...' : 'Save'}</Button>;", errors: [{ messageId: 'typedText' }, { messageId: 'typedText' }] },
    { code: 'const c = <span>{`${n} picks`}</span>;', errors: [{ messageId: 'typedText', data: { text: 'picks' } }] },
    { code: 'const d = <input placeholder="Search leagues" aria-label="Search" />;', errors: [{ messageId: 'typedText' }, { messageId: 'typedText' }] },
    { code: "const e = <ConfirmDialog confirmLabel=\"Delete\" emptyMessage={none ?? 'Nothing here'} />;", errors: [{ messageId: 'typedText' }, { messageId: 'typedText' }] },
  ],
});

ruleTester.run('no-arbitrary-type-sizes', noArbitraryTypeSizes, {
  valid: [
    // Theme spacing names and Tailwind's size steps are what the rule pushes toward.
    'const a = <div className="text-xs tracking-eyebrow uppercase" />;',
    // An arbitrary colour in text-[…] is a colour, not a size.
    "const b = 'text-[color:var(--status-warning-text)]';",
    "const b2 = 'text-[var(--status-warning-text)]';",
    // Other arbitrary values are not this rule's.
    "const c = 'aspect-[5/2] rounded-[inherit]';",
    // A comment is never a class.
    '// tracking-[0.2em] text-[11px]\nconst d = 1;',
  ],
  invalid: [
    {
      code: 'const a = <p className="text-[11px] font-semibold tracking-[0.18em]" />;',
      errors: [{ messageId: 'arbitraryTypeSize', data: { matches: 'text-[11px], tracking-[0.18em]' } }],
    },
    { code: "const b = cn('p-2', 'sm:text-[0.7rem]');", errors: [{ messageId: 'arbitraryTypeSize' }] },
    { code: 'const c = `tracking-[.06em] ${extra}`;', errors: [{ messageId: 'arbitraryTypeSize' }] },
    // Every size form, not only a bare length.
    { code: "const d = 'text-[length:12px]';", errors: [{ messageId: 'arbitraryTypeSize' }] },
    { code: "const e = 'text-[clamp(1rem,2vw,2rem)]';", errors: [{ messageId: 'arbitraryTypeSize' }] },
    { code: "const f = 'text-[2vw]';", errors: [{ messageId: 'arbitraryTypeSize' }] },
  ],
});

ruleTester.run('no-env-fallbacks', noEnvFallbacks, {
  valid: [
    // An empty fallback is a "not configured" sentinel, not a default identity.
    "const x = process.env.SES_CONFIGURATION_SET ?? '';",
    // Tunables: a wrong number is not a deployment lying about what it is.
    'const x = Number(process.env.PORT ?? 3000);',
    'const x = process.env.POOL_SIZE ?? DEFAULT_POOL_SIZE;',
    'const x = process.env.GIT_REF ?? null;',
    // A chain with no literal tail is the bootstrap reader's own shape.
    'const x = process.env.RELEASE_VERSION || process.env.APP_VERSION;',
    // A literal fallback on something that is not an env read is unrelated.
    "const x = config.name ?? 'default';",
    // The allow option is how a genuine tunable opts out.
    {
      code: "const x = process.env.LOG_LEVEL ?? 'info';",
      options: [{ allow: ['LOG_LEVEL'] }],
    },
    // Logical assignment with a non-fallback right-hand side.
    "process.env.OK ??= '';",
    'process.env.PORT ??= 3000;',
    // A plain assignment sets a value, it does not absorb a missing one.
    "process.env.PLAIN = 'assigned';",
  ],
  invalid: [
    // The shape the line-based scanner failed open on: the read and the literal
    // never share a physical line, so its per-line regex never saw both.
    {
      code: "const x = process.env.APP_ENV\n  ?? process.env.NODE_ENV\n  ?? 'development';",
      errors: [{ messageId: 'envFallback', data: { name: 'APP_ENV' } }],
    },
    // The other shape it missed: its regex required [A-Z_][A-Z0-9_]*.
    {
      code: "const x = process.env.npm_package_version ?? '0.1.0';",
      errors: [{ messageId: 'envFallback', data: { name: 'npm_package_version' } }],
    },
    // Computed access is the same read.
    {
      code: "const x = process.env['APP_ENV'] ?? 'development';",
      errors: [{ messageId: 'envFallback' }],
    },
    // A conditional tail is a fallback with extra steps -- the obvious way
    // around a rule that only looks for a bare literal.
    {
      code: "const x = process.env.APP_ENV ?? (isCi ? 'ci' : 'development');",
      errors: [{ messageId: 'envFallback' }],
    },
    // `||` absorbs a miss just as `??` does.
    {
      code: "const x = process.env.APP_ENV || 'development';",
      errors: [{ messageId: 'envFallback' }],
    },
    // The baseline the scanner did catch, kept so the migration is provably
    // a superset rather than a trade.
    {
      code: "const x = process.env.JWT_SECRET ?? 'poolmaster-dev-secret';",
      errors: [{ messageId: 'envFallback' }],
    },
    {
      code: 'const x = process.env.JWT_SECRET ?? `dev-secret`;',
      errors: [{ messageId: 'envFallback' }],
    },
    // A chain reports once, not once per operand.
    {
      code: "const x = process.env.A ?? process.env.B ?? 'lit';",
      errors: [{ messageId: 'envFallback', data: { name: 'A' } }],
    },
    // Logical ASSIGNMENT is the same defect in a different node type. The first
    // version of this rule walked only LogicalExpression and missed it entirely.
    {
      code: "process.env.POOLMASTER_ENVIRONMENT ??= 'development';",
      errors: [{ messageId: 'envFallback', data: { name: 'POOLMASTER_ENVIRONMENT' } }],
    },
    {
      code: "process.env.FOO ||= 'bar';",
      errors: [{ messageId: 'envFallback', data: { name: 'FOO' } }],
    },
  ],
});

ruleTester.run('one-clock', oneClock, {
  valid: [
    // A date built from a value is not a clock read.
    { code: 'const at = new Date(row.startsAt);', filename: '/r/packages/core-api/src/modules/a/service.ts' },
    { code: 'const later = new Date(now.getTime() + 60_000);', filename: '/r/packages/core-api/src/modules/a/service.ts' },
    // The injected clock.
    { code: 'const now = this.deps.now();', filename: '/r/packages/core-api/src/modules/a/service.ts' },
    // The composition root hands the wall clock in.
    {
      code: "import { systemClock } from '../../core/clock';\nconst service = new Service({ now: systemClock });",
      filename: '/r/packages/core-api/src/modules/a/wiring.ts',
      options: [{ roots: ['packages/core-api/src/index.ts', '/wiring.ts'] }],
    },
    { code: "import type { Clock } from '../../core/clock';", filename: '/r/packages/core-api/src/modules/a/service.ts', options: [{ roots: ['/wiring.ts'] }] },
    {
      code: "import * as clock from '../../core/clock';\nconst service = new Service({ now: clock.systemClock });",
      filename: '/r/packages/core-api/src/modules/a/wiring.ts',
      options: [{ roots: ['/wiring.ts'] }],
    },
  ],
  invalid: [
    { code: 'const now = new Date();', filename: '/r/packages/core-api/src/modules/a/service.ts', errors: [{ messageId: 'inlineClock' }] },
    { code: 'const stamp = Date.now();', filename: '/r/packages/core-api/src/modules/a/service.ts', errors: [{ messageId: 'inlineClock' }] },
    // Passed on as a clock.
    { code: 'this.now = options.now ?? Date.now;', filename: '/r/packages/core-api/src/modules/a/service.ts', errors: [{ messageId: 'inlineClock' }] },
    { code: 'this.now = deps.now ?? (() => new Date());', filename: '/r/packages/core-api/src/modules/a/service.ts', errors: [{ messageId: 'inlineClock' }] },
    // The test seam: a default the caller never passes.
    { code: 'function settle(id: string, now: Date = new Date()) {}', filename: '/r/packages/core-api/src/modules/a/service.ts', errors: [{ messageId: 'defaultClock' }] },
    { code: 'class C { constructor(private readonly now: () => number = () => Date.now()) {} }', filename: '/r/packages/core-api/src/core/c.ts', errors: [{ messageId: 'inlineClock' }] },
    // A wiring file passes systemClock; it does not read the clock inline either.
    {
      code: 'const service = new Service({ now: () => new Date() });',
      filename: '/r/packages/core-api/src/modules/a/wiring.ts',
      options: [{ roots: ['/wiring.ts'] }],
      errors: [{ messageId: 'inlineClock' }],
    },
    // A service may not fall back to the wall clock.
    {
      code: "import { systemClock } from '../../core/clock';\nconst now = deps.now ?? systemClock;",
      filename: '/r/packages/core-api/src/modules/a/service.ts',
      options: [{ roots: ['/wiring.ts'] }],
      errors: [{ messageId: 'systemClockOutsideRoot' }],
    },
    // A root passes the clock in; it does not read it.
    {
      code: "import { systemClock } from '../../core/clock';\nreply.send({ at: systemClock() });",
      filename: '/r/packages/core-api/src/modules/a/routes.ts',
      options: [{ roots: ['routes.ts'] }],
      errors: [{ messageId: 'inlineClock' }],
    },
    // Date() without new is the current time as a string, whatever its arguments.
    { code: 'const stamp = Date();', filename: '/r/packages/core-api/src/modules/a/service.ts', errors: [{ messageId: 'inlineClock' }] },
    { code: 'const stamp = Date(row.startsAt);', filename: '/r/packages/core-api/src/modules/a/service.ts', errors: [{ messageId: 'inlineClock' }] },
    // An aliased import is still systemClock: outside a root, and called in one.
    {
      code: "import { systemClock as wallClock } from '../../core/clock';\nconst now = deps.now ?? wallClock;",
      filename: '/r/packages/core-api/src/modules/a/service.ts',
      options: [{ roots: ['/wiring.ts'] }],
      errors: [{ messageId: 'systemClockOutsideRoot' }],
    },
    {
      code: "import { systemClock as wallClock } from '../../core/clock';\nreply.send({ at: wallClock() });",
      filename: '/r/packages/core-api/src/modules/a/routes.ts',
      options: [{ roots: ['routes.ts'] }],
      errors: [{ messageId: 'inlineClock' }],
    },
    // A namespace import reaches the same value.
    {
      code: "import * as clock from '../../core/clock';\nconst now = deps.now ?? clock.systemClock;",
      filename: '/r/packages/core-api/src/modules/a/service.ts',
      options: [{ roots: ['/wiring.ts'] }],
      errors: [{ messageId: 'systemClockOutsideRoot' }],
    },
    {
      code: "import * as clock from '../../core/clock';\nreply.send({ at: clock.systemClock() });",
      filename: '/r/packages/core-api/src/modules/a/routes.ts',
      options: [{ roots: ['routes.ts'] }],
      errors: [{ messageId: 'inlineClock' }],
    },
  ],
});

ruleTester.run('no-node-env-reads', noNodeEnvReads, {
  valid: [
    // The one variable our code reads for which environment this is.
    'const env = process.env.POOLMASTER_ENVIRONMENT;',
    'const level = process.env.LOG_LEVEL;',
    // A different name that merely contains it.
    'const x = process.env.NODE_ENV_LABEL;',
  ],
  invalid: [
    { code: "if (process.env.NODE_ENV === 'production') {}", errors: [{ messageId: 'nodeEnvRead' }] },
    // The injected-env shape backend code uses.
    { code: "const runtime = env.NODE_ENV ?? '';", errors: [{ messageId: 'nodeEnvRead' }] },
    { code: "const runtime = process.env['NODE_ENV'];", errors: [{ messageId: 'nodeEnvRead' }] },
    { code: 'const { NODE_ENV } = process.env;', errors: [{ messageId: 'nodeEnvRead' }] },
    { code: "const { 'NODE_ENV': mode } = process.env;", errors: [{ messageId: 'nodeEnvRead' }] },
  ],
});

ruleTester.run('no-disabled-tests', noDisabledTests, {
  valid: [
    "describe('suite', () => {});",
    "it('runs', () => {});",
    "test('runs', () => {});",
    "it.each([1, 2])('runs %s', () => {});",
    // `concurrent` changes scheduling, not whether the test runs.
    "it.concurrent('runs', () => {});",
    // `.skip` on something that is not a test runner is unrelated.
    "obj.skip('not a runner');",
    "lodash.pending();",
    // Reading the TestInfo is not skipping the test.
    "test('t', async ({ page }, testInfo) => { void testInfo.project.use.baseURL; });",
  ],
  invalid: [
    {
      code: "describe.skip('suite', () => {});",
      errors: [{ messageId: 'disabledTest', data: { form: 'describe.skip' } }],
    },
    {
      code: "it.skip('t', () => {});",
      errors: [{ messageId: 'disabledTest', data: { form: 'it.skip' } }],
    },
    {
      code: "test.todo('t');",
      errors: [{ messageId: 'disabledTest', data: { form: 'test.todo' } }],
    },
    {
      code: "it.fails('t', () => {});",
      errors: [{ messageId: 'disabledTest' }],
    },
    {
      code: "it.failing('t', () => {});",
      errors: [{ messageId: 'disabledTest' }],
    },
    // Playwright's own skip, in the e2e suites since #616.
    {
      code: "test.fixme('t', async () => {});",
      errors: [{ messageId: 'disabledTest', data: { form: 'test.fixme' } }],
    },
    {
      code: "test.describe.fixme('suite', () => {});",
      errors: [{ messageId: 'disabledTest' }],
    },
    // Playwright's expected-failure marker, its `it.fails` (#634).
    {
      code: "test.fail('t', async () => {});",
      errors: [{ messageId: 'disabledTest', data: { form: 'test.fail' } }],
    },
    {
      code: "test('t', async () => { test.fail(); });",
      errors: [{ messageId: 'disabledTest', data: { form: 'test.fail' } }],
    },
    // The same three on the TestInfo a test receives (#634).
    {
      code: "test('t', async ({ page }, testInfo) => { testInfo.skip(); });",
      errors: [{ messageId: 'disabledTest', data: { form: 'testInfo.skip' } }],
    },
    {
      code: "test('t', async ({ page }, testInfo) => { testInfo.fixme(true, 'why'); });",
      errors: [{ messageId: 'disabledTest', data: { form: 'testInfo.fixme' } }],
    },
    {
      code: "test('t', async ({ page }, testInfo) => { testInfo.fail(); });",
      errors: [{ messageId: 'disabledTest', data: { form: 'testInfo.fail' } }],
    },
    {
      code: "xit('t', () => {});",
      errors: [{ messageId: 'disabledTest', data: { form: 'xit' } }],
    },
    {
      code: "xdescribe('s', () => {});",
      errors: [{ messageId: 'disabledTest' }],
    },
    {
      code: 'pending();',
      errors: [{ messageId: 'disabledTest', data: { form: 'pending()' } }],
    },
    // The chained form the line-based scanner's regex did not anticipate.
    {
      code: "it.skip.each([1])('t %s', () => {});",
      errors: [{ messageId: 'disabledTest' }],
    },
    // The policy change: a SKIP marker is no longer an escape.
    {
      code: "// SKIP: #123\nit.skip('t', () => {});",
      errors: [{ messageId: 'disabledTest' }],
    },
  ],
});

// This rule reads the generated type names from disk, so its cases depend on the
// real `packages/contract/generated/hey-api/types.gen.ts` rather than fixtures. The
// names below are asserted to exist first, so a regeneration that removes one
// fails loudly here instead of turning these cases into silent no-ops.
const GENERATED_SAMPLE = ['GetHealthData', 'GetRootVersionResponse', 'ClientOptions'];
{
  const { Linter } = await import('eslint');
  const linter = new Linter();
  const stale = GENERATED_SAMPLE.filter((name) => {
    const messages = linter.verify(`interface ${name} { a: string }`, [
      {
        files: ['**/*.ts'],
        plugins: { poolmaster: { rules: { r: noParallelApiTypes } } },
        languageOptions: { parser: tseslintParser },
        rules: { 'poolmaster/r': 'error' },
      },
    ], 'clients/poolmaster/src/probe.ts');
    // Match the rule's own finding, not just "some message" -- a config or parse
    // error also produces one, which is how the first version of this guard
    // managed to pass while checking nothing.
    return !messages.some((m) => m.messageId === 'parallelType');
  });
  if (stale.length > 0) {
    throw new Error(
      `no-parallel-api-types test fixtures are stale: ${stale.join(', ')} is no longer a `
      + 'generated hey-api type. Pick current names from '
      + 'packages/contract/generated/hey-api/types.gen.ts.',
    );
  }
}

ruleTester.run('no-parallel-api-types', noParallelApiTypes, {
  valid: [
    // A name the generator does not emit is just an ordinary local type.
    'interface NotAGeneratedName { a: string }',
    'type AlsoNotGenerated = { a: string };',
    // A value binding that happens to share a generated name is not a type.
    'const GetHealthResponses = 1;',
    // Importing the generated type is the intended usage.
    "import type { GetHealthData } from '@poolmaster/shared';",
  ],
  invalid: [
    {
      code: 'interface GetHealthData { a: string }',
      errors: [{ messageId: 'parallelType', data: { name: 'GetHealthData' } }],
    },
    {
      code: 'type GetRootVersionResponse = { a: string };',
      errors: [{ messageId: 'parallelType' }],
    },
    // A non-exported local shadow is the same drift.
    {
      code: 'type ClientOptions = { a: string };',
      errors: [{ messageId: 'parallelType' }],
    },
  ],
});

// Reads schema.prisma, so the fixtures below name real columns. `inviteType` is an enum on
// every model that declares it; `status` is an enum on some and String on others, which
// is exactly the case the rule must NOT flag. `code` is that case: an enum on some models and a
// String on others (a position's code). `role` was one until #2025 dropped Participant.role, so
// LeagueMembership.role, an enum, is the only `role` left and typing it `string` is flagged.
ruleTester.run('no-widened-enum-fields', noWidenedEnumFields, {
  valid: [
    // Already the enum type.
    'interface R { role: LeagueRole }',
    // Not an enum column at all.
    'interface R { name: string }',
    'interface R { id: string }',
    // A non-string annotation is a different question.
    'interface R { role: number }',
    // `code` is String on some models, so a row typing it `string` may be correct.
    'interface R { code: string }',
  ],
  invalid: [
    {
      code: 'interface R { role: string }',
      errors: [{ messageId: 'widenedEnum' }],
    },
    // #186 made `status` an enum on every model that declares it, so the rule covers it with no
    // edit to it.
    {
      code: 'interface R { status: string }',
      errors: [{ messageId: 'widenedEnum' }],
    },
    {
      code: 'interface R { inviteType: string }',
      errors: [{ messageId: 'widenedEnum', data: { name: 'inviteType', enums: 'PrismaLeagueInviteType' } }],
    },
    {
      code: 'interface R { participantType: string }',
      errors: [{ messageId: 'widenedEnum' }],
    },
    {
      code: 'interface R { scoringFamily: string }',
      errors: [{ messageId: 'widenedEnum' }],
    },
    {
      // Nested inline object literals count — that is where row shapes hide.
      code: 'function f(x: { invitation: { inviteType: string } }) { return x; }',
      errors: [{ messageId: 'widenedEnum' }],
    },
  ],
});

ruleTester.run('no-bare-enum-literals', noBareEnumLiterals, {
  valid: [
    // Naming the member is the point of the rule.
    'const a = x.scoringFamily === ScoringFamily.HEAD_TO_HEAD;',
    // Not an enum-backed column.
    "const a = x.name === 'HEAD_TO_HEAD';",
    // A value that is not a member of the column's enum is a different bug (tsc's).
    "const a = x.scoringFamily === 'NOT_A_MEMBER';",
    // Not a comparison this rule owns.
    "const a = x.scoringFamily > 'HEAD_TO_HEAD';",
  ],
  invalid: [
    {
      // #186 made `status` an enum on every model, so it is covered with no edit to the rule.
      code: "const a = x.status === 'ACTIVE';",
      errors: [{ messageId: 'bareLiteral', data: { field: 'status', value: 'ACTIVE' } }],
    },
    {
      code: "const a = x.scoringFamily === 'HEAD_TO_HEAD';",
      errors: [{ messageId: 'bareLiteral', data: { field: 'scoringFamily', value: 'HEAD_TO_HEAD' } }],
    },
    {
      code: "const a = x.participantType !== 'TEAM';",
      errors: [{ messageId: 'bareLiteral' }],
    },
    {
      // Reversed operands — the literal can sit on either side.
      code: "const a = 'LINK' === x.inviteType;",
      errors: [{ messageId: 'bareLiteral' }],
    },
  ],
});

ruleTester.run('no-unawaited-send-error', noUnawaitedSendError, {
  valid: [
    'async function gate(reply) { await sendError(reply, 403, "X", "x"); return; }',
    'function handler(reply) { return sendError(reply, 404, "X", "x"); }',
    'const handler = (reply) => sendError(reply, 400, "X", "x");',
    'async function gate(reply) { const sent = sendError(reply, 403, "X", "x"); await sent; }',
    // A different function with a similar name is not this rule's concern.
    'async function gate(reply) { void sendErrorLater(reply); }',
    // The last operand of a sequence is its value.
    'function handler(reply) { return (log(), sendError(reply, 400, "X", "x")); }',
  ],
  invalid: [
    {
      // The #193 shape: the hook resolves before the reply has finished.
      code: 'async function gate(reply) { void sendError(reply, 403, "X", "x"); return; }',
      errors: [{ messageId: 'unawaitedSendError' }],
    },
    {
      code: 'async function gate(reply) { sendError(reply, 403, "X", "x"); }',
      errors: [{ messageId: 'unawaitedSendError' }],
    },
    {
      code: 'async function gate(reply) { void errors.sendError(reply, 403, "X", "x"); }',
      errors: [{ messageId: 'unawaitedSendError' }],
    },
    {
      // A cast does not change that the value is thrown away.
      code: 'async function gate(reply) { void (sendError(reply, 403, "X", "x") as unknown); }',
      errors: [{ messageId: 'unawaitedSendError' }],
    },
    {
      code: 'async function gate(reply) { sendError(reply, 403, "X", "x"), log(); }',
      errors: [{ messageId: 'unawaitedSendError' }],
    },
  ],
});

ruleTester.run('no-sport-branching', noSportBranching, {
  valid: [
    // Comparing two sport values is a lookup, not a branch on one sport.
    'const same = event.sport === row.sport;',
    // Naming a sport as an argument is not a comparison.
    'const golf = findSportRow(rows, Sport.GOLF);',
    // Other fields compared to literals are other rules' business.
    "const live = result.category === 'GOLF';",
    'switch (event.status) { case Status.OPEN: break; }',
  ],
  invalid: [
    { code: 'if (event.sport === Sport.GOLF) {}', errors: [{ messageId: 'sportBranch' }] },
    { code: 'if (Sport.GOLF !== sport) {}', errors: [{ messageId: 'sportBranch' }] },
    { code: "if (event.sport !== 'GOLF') {}", errors: [{ messageId: 'sportBranch' }] },
    { code: "const isGolf = 'GOLF' == sport;", errors: [{ messageId: 'sportBranch' }] },
    { code: 'switch (event.sport) { default: break; }', errors: [{ messageId: 'sportBranch' }] },
    { code: 'switch (kind) { case Sport.GOLF: break; }', errors: [{ messageId: 'sportBranch' }] },
  ],
});

ruleTester.run('no-plan-branching', noPlanBranching, {
  valid: [
    // Comparing two plan values is "did the plan change", not a branch on one plan.
    'const changed = league.plan !== previous.plan;',
    // Naming a plan as an argument is not a comparison.
    'const free = entitlements.forPlan(LeaguePlan.FREE);',
    // Other fields compared to literals are other rules' business.
    "const open = contest.status === 'OPEN';",
    'switch (contest.status) { case Status.OPEN: break; }',
    // Listing every plan is iteration, not a comparison.
    'const rows = LEAGUE_PLANS.map((plan) => limits[plan]);',
    'const known = OTHER_LIST.includes(plan);',
  ],
  invalid: [
    { code: 'const paid = LEAGUE_PLANS.indexOf(league.plan) >= 1;', errors: [{ messageId: 'planBranch' }] },
    { code: 'if (LEAGUE_PLANS.includes(plan)) {}', errors: [{ messageId: 'planBranch' }] },
    { code: 'if (league.plan === LeaguePlan.FREE) {}', errors: [{ messageId: 'planBranch' }] },
    { code: 'if (LeaguePlan.PLATINUM !== plan) {}', errors: [{ messageId: 'planBranch' }] },
    { code: "if (league.plan !== 'PRO') {}", errors: [{ messageId: 'planBranch' }] },
    { code: 'const paid = rank(plan) >= LeaguePlan.PRO;', errors: [{ messageId: 'planBranch' }] },
    { code: 'switch (league.plan) { default: break; }', errors: [{ messageId: 'planBranch' }] },
    { code: 'switch (kind) { case LeaguePlan.FREE: break; }', errors: [{ messageId: 'planBranch' }] },
  ],
});

ruleTester.run('no-query-in-loop', noQueryInLoop, {
  valid: [
    // The batched read the rule's message asks for: one IN query, then a map.
    'async function f(ids) { const rows = await this.contestRepo.findByIds(ids); return ids.map((id) => rows.find((row) => row.id === id)); }',
    'async function f(ids) { const rows = await prisma.contest.findMany({ where: { id: { in: ids } } }); for (const row of rows) { use(row); } }',
    // A set-based write built in a loop and sent once.
    'async function f(rows) { await tx.standing.createMany({ data: rows.map((row) => ({ id: row.id })) }); }',
    // The iterable of for...of and a for initialiser run once.
    'async function f() { for (const row of await this.contestRepo.list()) { use(row); } }',
    'async function f() { for (let rows = await squadRepo.list(); rows.length > 0; rows.pop()) { use(rows); } }',
    // A function stored inside a loop is a boundary: whoever calls it owns the loop.
    'for (const id of ids) { const load = async () => squadRepo.findById(id); loaders.push(load); }',
    'for (const id of ids) { loaders.push(async function load() { return squadRepo.findById(id); }.bind(null)); }',
    // A memo inside a loop reads once.
    'async function f(rows) { let games; for (const row of rows) { games ??= await this.matchRepo.findBySportEvent(id); use(row, games); } }',
    'async function f(rows) { let leagues; for (const row of rows) { leagues ||= await prisma.league.findMany(); use(row, leagues); } }',
    // Not a repository and not Prisma: other per-row calls are not this rule's business.
    'async function f(rows) { for (const row of rows) { await this.email.send(row); } }',
    'async function f(rows) { await Promise.all(rows.map((row) => this.mapper.toDto(row))); }',
    // A Prisma call that is not a delegate method (a transaction opener) is not a query per row.
    'async function f(rows) { for (const row of rows) { await prisma.$transaction(async () => undefined); } }',
    // The escape hatch with a reason, before the call or before the statement holding it.
    `async function f(rounds) {
      for (const round of rounds) {
        // poolmaster-allow-query-in-loop: a sport's handful of scoring periods
        await this.roundRepo.save(round);
      }
    }`,
    // A block comment works as a marker too.
    `async function f(rounds) {
      for (const round of rounds) {
        /* poolmaster-allow-query-in-loop: a sport's handful of scoring periods */
        await this.roundRepo.save(round);
      }
    }`,
    `async function f(rows) {
      // poolmaster-allow-query-in-loop: #1172
      await Promise.all(rows.map((row) =>
        prisma.standing.upsert({ where: { id: row.id }, create: row, update: row })));
    }`,
  ],
  invalid: [
    {
      code: 'async function f(ids) { for (const id of ids) { await this.contestRepo.findById(id); } }',
      errors: [{ messageId: 'queryInLoop' }],
    },
    {
      code: 'async function f(ids) { for (let i = 0; i < ids.length; i++) { await input.squadRepository.findById(ids[i]); } }',
      errors: [{ messageId: 'queryInLoop' }],
    },
    {
      // A while test runs once per iteration too.
      code: 'async function f() { while (await this.jobRepo.claimNext()) { work(); } }',
      errors: [{ messageId: 'queryInLoop' }],
    },
    {
      code: 'async function f() { do { await tx.contest.update({ where: { id }, data: {} }); } while (more()); }',
      errors: [{ messageId: 'queryInLoop' }],
    },
    {
      // The fan-out: Promise.all over a map is still one query per row.
      code: 'async function f(ids) { await Promise.all(ids.map((id) => this.prisma.user.findUnique({ where: { id } }))); }',
      errors: [{ messageId: 'queryInLoop' }],
    },
    {
      // A memo declared inside the loop starts empty on every pass.
      code: 'async function f(rows) { for (const row of rows) { let games; games ??= await this.matchRepo.findBySportEvent(row.id); use(games); } }',
      errors: [{ messageId: 'queryInLoop' }],
    },
    {
      // A property memo is a different object on every pass.
      code: 'async function f(rows) { for (const row of rows) { row.contest ??= await this.contestRepo.findById(row.id); } }',
      errors: [{ messageId: 'queryInLoop' }],
    },
    {
      code: 'async function f(rows) { await Promise.all(rows.map(async (row) => { let league; league ||= await leagueRepo.findById(row.leagueId); return league; })); }',
      errors: [{ messageId: 'queryInLoop' }],
    },
    {
      // A plain assignment is not a memo: it reads on every pass.
      code: 'async function f(rows) { let games; for (const row of rows) { games = await this.matchRepo.findBySportEvent(row.id); } }',
      errors: [{ messageId: 'queryInLoop' }],
    },
    {
      code: 'async function f(rows) { rows.forEach(async (row) => { await repo.save(row); }); }',
      errors: [{ messageId: 'queryInLoop' }],
    },
    {
      code: 'async function f(rows) { await Promise.all(rows.flatMap((row) => [tx.entry.delete({ where: { id: row.id } })])); }',
      errors: [{ messageId: 'queryInLoop' }],
    },
    {
      code: 'async function f(rows) { await rows.reduce(async (prev, row) => { await prev; await this.entryRepo.save(row); }, Promise.resolve()); }',
      errors: [{ messageId: 'queryInLoop' }],
    },
    {
      // A callback handed to another call runs where it is written: still inside the loop.
      code: 'async function f(rows) { for (const row of rows) { await prisma.$transaction(async (tx) => tx.entry.create({ data: row })); } }',
      errors: [{ messageId: 'queryInLoop' }],
    },
    {
      code: 'async function f(rows) { for (const row of rows) { await prisma.$executeRaw`UPDATE x SET y = ${row.y}`; } }',
      errors: [{ messageId: 'queryInLoop' }],
    },
    {
      // A marker without a reason is an error of its own, and does not excuse the call.
      code: `async function f(rows) {
        for (const row of rows) {
          // poolmaster-allow-query-in-loop:
          await this.entryRepo.save(row);
        }
      }`,
      errors: [{ messageId: 'missingReason' }],
    },
    {
      // A marker that covers nothing must go: a fix removes its own comment.
      code: `async function f(ids) {
        // poolmaster-allow-query-in-loop: #1172
        await this.contestRepo.findByIds(ids);
      }`,
      errors: [{ messageId: 'unusedAllow' }],
    },
    {
      // A marker two lines up covers nothing, and the call is still reported.
      code: `async function f(rows) {
        // poolmaster-allow-query-in-loop: #1172

        for (const row of rows) { await this.entryRepo.save(row); }
      }`,
      errors: [{ messageId: 'unusedAllow' }, { messageId: 'queryInLoop' }],
    },
  ],
});

// The same rule with type information, as `npm run lint` runs it: a repository reached under a
// name that does not say so (`this.deps.eventStandings`) is recognised by its declared type.
const typedRuleTester = new RuleTester({
  languageOptions: {
    parser: tseslintParser,
    parserOptions: {
      project: './tsconfig.json',
      // CI=true otherwise switches typescript-eslint to single-run mode, which builds the program
      // once from the fixture on disk and never sees each case's code.
      disallowAutomaticSingleRunInference: true,
      tsconfigRootDir: new URL('./fixtures/', import.meta.url).pathname,
    },
  },
});
const typedFixture = new URL('./fixtures/typed.ts', import.meta.url).pathname;
const typedDeclarations = `
  interface EventStandingRepository { upsert(row: { id: string }): Promise<void>; }
  interface Mailer { send(row: { id: string }): Promise<void>; }
  interface ContestDelegate { update(args: { where: { id: string } }): Promise<void>; }
  interface SquadRepository { findById(id: string): Promise<void>; list(): Promise<void>; }
  interface PredictionRepository { save(row: { id: string }): Promise<void>; }
  interface PrismaClient { $queryRaw(query: TemplateStringsArray, ...values: unknown[]): Promise<unknown>; $executeRawUnsafe(query: string): Promise<number>; }
  type Ports = { predictions: Pick<PredictionRepository, 'save'> };
  type Extra = { predictions: Readonly<{ count(): number }> };
  declare const deps: {
    eventStandings: EventStandingRepository;
    mailer: Mailer;
    store: { contest: ContestDelegate };
    squads: Pick<SquadRepository, 'findById'>;
    partial: Partial<Omit<SquadRepository, 'list'>>;
    predictions: Ports['predictions'] & Extra['predictions'];
    db: PrismaClient;
  };
  declare const rows: Array<{ id: string }>;
`;

typedRuleTester.run('no-query-in-loop (typed)', noQueryInLoop, {
  valid: [
    {
      // Typed as something other than a repository: not a database call.
      code: `${typedDeclarations} async function f() { for (const row of rows) { await deps.mailer.send(row); } }`,
      filename: typedFixture,
    },
  ],
  invalid: [
    {
      code: `${typedDeclarations} async function f() { for (const row of rows) { await deps.eventStandings.upsert(row); } }`,
      filename: typedFixture,
      errors: [{ messageId: 'queryInLoop' }],
    },
    {
      // A dependency slot declared as `Pick<…Repository, …>`, and one wrapped twice.
      code: `${typedDeclarations} async function f() { for (const row of rows) { await deps.squads.findById(row.id); await deps.partial.findById?.(row.id); } }`,
      filename: typedFixture,
      errors: [{ messageId: 'queryInLoop' }, { messageId: 'queryInLoop' }],
    },
    {
      // An intersection of slots: any member typed as a repository is enough.
      code: `${typedDeclarations} async function f() { await Promise.all(rows.map((row) => deps.predictions.save(row))); }`,
      filename: typedFixture,
      errors: [{ messageId: 'queryInLoop' }],
    },
    {
      // Raw SQL on a client reached under another name, as a tagged template and as a call.
      code: `${typedDeclarations} async function f() { for (const row of rows) { await deps.db.$queryRaw\`SELECT \${row.id}\`; await deps.db.$executeRawUnsafe(row.id); } }`,
      filename: typedFixture,
      errors: [{ messageId: 'queryInLoop' }, { messageId: 'queryInLoop' }],
    },
    {
      // A Prisma model delegate under another name, recognised by its `…Delegate` type.
      code: `${typedDeclarations} async function f() { await Promise.all(rows.map((row) => deps.store.contest.update({ where: { id: row.id } }))); }`,
      filename: typedFixture,
      errors: [{ messageId: 'queryInLoop' }],
    },
  ],
});

ruleTester.run('no-list-lookup', noListLookup, {
  valid: [
    // The single-item read the message asks for.
    'function C({ id }) { const leagueQuery = useLeagueQuery(id); return leagueQuery.data?.name; }',
    // Rendering the whole list is what a list query is for.
    'function C() { const q = useLeaguesQuery(); return (q.data ?? []).map((league) => league.name); }',
    // An emptiness check is not a count on screen.
    'function C() { const q = useLeaguesQuery(); return q.data?.length === 0 ? null : 1; }',
    // A filter on something other than id, status, year, team or user.
    'function C() { const q = useLeaguesQuery(); return (q.data ?? []).filter((league) => league.name.startsWith("A")); }',
    // An ordinary array, not a query result.
    'function C({ rows }) { const one = rows.find((row) => row.id === 1); return `${rows.length}`; }',
    'function C() { const data = loadRows(); return data.find((row) => row.id === 1); }',
    // A hook that is not a query (a mutation) has no list data.
    'function C() { const m = useSaveMutation(); return m.data?.find((row) => row.id === 1); }',
    // `.some` on anything but a known field is not a lookup.
    'function C() { const q = useLeaguesQuery(); return q.data?.some((league) => league.name === "A"); }',
    // A property that only ends in "count" letters is not a count: `accountId`, `discount`.
    'function C() { const q = useLeaguesQuery(); return [{ accountId: q.data?.length }, { discount: q.data?.length }]; }',
    // The escape hatch with a reason, as a line comment or a JSX block comment.
    `function C({ id }) {
      const q = useEventsQuery();
      // poolmaster-allow-list-lookup: the selected row of the list on screen
      const selected = q.data?.find((event) => event.id === id);
      return selected;
    }`,
    `function C() {
      const q = useResultsQuery();
      return (
        <div>
          {/* poolmaster-allow-list-lookup: counts the results listed right below it */}
          {q.data ? <Chip>{q.data.length}</Chip> : null}
        </div>
      );
    }`,
  ],
  invalid: [
    {
      code: 'function C({ id }) { const q = useLeaguesQuery(); return q.data?.find((league) => league.id === id); }',
      errors: [{ messageId: 'lookupInList' }],
    },
    {
      code: 'function C({ id }) { const { data } = useLeaguesQuery(); return data?.findIndex((league) => league.id === id); }',
      errors: [{ messageId: 'lookupInList' }],
    },
    {
      // Destructured with a default, and the data read straight off the hook call.
      code: 'function C({ id }) { const { data: leagues = [] } = useSportLeaguesQuery(); return [leagues.find((l) => l.id === id), useSportLeaguesQuery().data?.find((l) => l.id === id)]; }',
      errors: [{ messageId: 'lookupInList' }, { messageId: 'lookupInList' }],
    },
    {
      // A list envelope one property down, and an alias carrying the list on.
      code: 'function C({ id }) { const q = useLeaguesQuery(); const leagues = q.data?.leagues ?? []; return [q.data?.leagues.find((l) => l.id === id), leagues.find((l) => l.id === id)]; }',
      errors: [{ messageId: 'lookupInList' }, { messageId: 'lookupInList' }],
    },
    {
      code: 'function C({ me }) { const q = useEntriesQuery(); return q.data?.filter((entry) => entry.userId === me).length; }',
      errors: [{ messageId: 'countInBrowser' }],
    },
    {
      // A count on screen: in JSX, in a template literal, or as a count property.
      code: 'function C() { const q = useEntriesQuery(); return [<b>{q.data?.length}</b>, `Entries (${q.data?.length})`, { entryCount: q.data?.length }]; }',
      errors: [{ messageId: 'countInBrowser' }, { messageId: 'countInBrowser' }, { messageId: 'countInBrowser' }],
    },
    {
      code: 'function C() { const q = useContestsQuery(); return (q.data ?? []).filter((contest) => contest.status === ContestStatus.OPEN); }',
      errors: [{ messageId: 'filterInBrowser' }],
    },
    {
      code: 'function C({ year }) { const q = useEventsQuery(); return (q.data ?? []).filter((event) => event.eventYear === year); }',
      errors: [{ messageId: 'filterInBrowser' }],
    },
    {
      code: 'function C({ team }) { const q = useInvitationsQuery(); return (q.data ?? []).filter((invitation) => invitation.squadId === team.id); }',
      errors: [{ messageId: 'filterInBrowser' }],
    },
    {
      // `.some` with an id compare is a lookup of one row.
      code: 'function C({ id }) { const q = useLeaguesQuery(); return q.data?.some((league) => league.id === id); }',
      errors: [{ messageId: 'lookupInList' }],
    },
    {
      // The repo's usual alias: a list memoised off the query data, with or without a block body.
      code: `function C({ id }) {
        const q = useFieldQuery();
        const rows = useMemo(() => q.data ?? [], [q.data]);
        const field = React.useMemo(() => { return q.data?.participants ?? []; }, [q.data]);
        return [rows.find((row) => row.id === id), field.filter((entry) => entry.status === 'ACTIVE').length];
      }`,
      errors: [{ messageId: 'lookupInList' }, { messageId: 'countInBrowser' }],
    },
    {
      // A count property by its name, `count` or `total` (`entryCount` is above).
      code: 'function C() { const q = useEntriesQuery(); return { count: q.data?.length, total: q.data?.length }; }',
      errors: [{ messageId: 'countInBrowser' }, { messageId: 'countInBrowser' }],
    },
    {
      // A marker name with more after it is another word, not a marker: the lookup stays flagged.
      code: `function C({ id }) {
        const q = useLeaguesQuery();
        // poolmaster-allow-list-lookup-foo: not a marker
        return q.data?.find((league) => league.id === id);
      }`,
      errors: [{ messageId: 'lookupInList' }],
    },
    {
      // A marker without the colon has no reason.
      code: `function C({ id }) {
        const q = useLeaguesQuery();
        // poolmaster-allow-list-lookup the list on screen
        return q.data?.find((league) => league.id === id);
      }`,
      errors: [{ messageId: 'missingReason' }],
    },
    {
      // A marker without a reason is an error of its own.
      code: `function C({ id }) {
        const q = useLeaguesQuery();
        // poolmaster-allow-list-lookup:
        return q.data?.find((league) => league.id === id);
      }`,
      errors: [{ messageId: 'missingReason' }],
    },
    {
      // A marker that covers nothing must go: a fix removes its own comment.
      code: `function C({ id }) {
        const q = useLeagueQuery(id);
        // poolmaster-allow-list-lookup: #1251
        return q.data?.name;
      }`,
      errors: [{ messageId: 'unusedAllow' }],
    },
  ],
});

typedRuleTester.run('no-list-lookup (typed)', noListLookup, {
  valid: [
    {
      // An array inside a detail response came with the screen's own read: not a list query.
      code: `
        declare function useContestQuery(): { data?: { id: string; name: string; events: Array<{ id: string }> } };
        function c(id: string) { const q = useContestQuery(); return q.data?.events.find((event) => event.id === id); }`,
      filename: typedFixture,
    },
    {
      // Query data that is not an array.
      code: `
        declare function useSummaryQuery(): { data?: { total: number; label: string } };
        function c() { const q = useSummaryQuery(); return \`\${q.data?.label.length}\`; }`,
      filename: typedFixture,
    },
  ],
  invalid: [
    {
      code: `
        declare function useLeaguesQuery(): { data?: Array<{ id: string }> };
        function c(id: string) { const q = useLeaguesQuery(); return q.data?.find((league) => league.id === id); }`,
      filename: typedFixture,
      errors: [{ messageId: 'lookupInList' }],
    },
    {
      // An intersection with an array part is still a list.
      code: `
        declare function useLeaguesQuery(): { data?: Array<{ id: string }> & { fetchedAt: string } };
        function c(id: string) { const q = useLeaguesQuery(); return q.data?.find((league) => league.id === id); }`,
      filename: typedFixture,
      errors: [{ messageId: 'lookupInList' }],
    },
    {
      // A typed envelope list carried through useMemo, looked up with `.some`.
      code: `
        declare function useMemo<T>(factory: () => T, deps: unknown[]): T;
        declare function useLeaguesQuery(): { data?: { leagues: ReadonlyArray<{ id: string }> } };
        function c(id: string) { const q = useLeaguesQuery(); const leagues = useMemo(() => q.data?.leagues ?? [], [q.data]); return leagues.some((league) => league.id === id); }`,
      filename: typedFixture,
      errors: [{ messageId: 'lookupInList' }],
    },
    {
      // The one array in a list envelope.
      code: `
        declare function useLeaguesQuery(): { data?: { leagues: Array<{ id: string }> } };
        function c(id: string) { const q = useLeaguesQuery(); const leagues = q.data?.leagues ?? []; return leagues.find((league) => league.id === id); }`,
      filename: typedFixture,
      errors: [{ messageId: 'lookupInList' }],
    },
  ],
});

ruleTester.run('no-hand-written-query-states', noHandWrittenQueryStates, {
  valid: [
    // The words belong to a shared state's props.
    'const a = <LoadingState body="Loading members..." rows={3} />;',
    'const a = <QueryState error="We couldn\'t load the standings." loading="Loading standings..." query={q}>{render}</QueryState>;',
    // A computed body, a template literal and a conditional all stay inside the prop.
    'const a = <LoadingState body={`Loading ${year} events...`} />;',
    'const a = <ErrorState body={extractErrorMessage(e, { fallback: "We could not load the payments." })} onRetry={retry} />;',
    'const a = <ErrorState body={isYear ? "We couldn\'t load the year." : "We couldn\'t load it."} onRetry={retry} />;',
    // The league guard draws the shared loading state from its options.
    "useLeagueContextGuard(query, { loadingBody: 'Loading members...' });",
    // A log line says what failed for the reader of the logs, not the screen.
    "logger.warn({ err }, 'Start could not load the page');",
    // A button's pending label is not a page state.
    'const a = <Button isLoading>Saving...</Button>;',
    // A template given a state passes Retry along.
    'const a = <ManagementListPage onRetry={retry} state={state} />;',
    // A template with no state never draws an error.
    'const a = <AsyncPage header={header}>{children}</AsyncPage>;',
    // A spread may carry onRetry.
    'const a = <ErrorState {...props} />;',
    // A paging button's label and an accessible label are not page states.
    'const a = <Button onClick={more}>Loading more...</Button>;',
    'const a = <LinkButton to={to}>{"Loading more..."}</LinkButton>;',
    'const a = <span aria-label="Loading more..." />;',
    // "Loading" that is not a loading line.
    'const a = <p>Loading is fast</p>;',
    // A permanent failure (not found, no access) says so with onRetry={null}.
    'const a = <ErrorState onRetry={null} title="League not found." />;',
  ],
  invalid: [
    {
      code: "const a = <p>{query.isLoading ? 'Loading invitation...' : null}</p>;",
      errors: [{ messageId: 'handWrittenLoading' }],
    },
    {
      // JSX text cut by an expression still reads as loading words.
      code: 'const a = <li>Loading {year} events...</li>;',
      errors: [{ messageId: 'handWrittenLoading' }],
    },
    {
      code: 'const a = <Alert tone="danger">{extractErrorMessage(e, { fallback: "We could not load your settings." })}</Alert>;',
      errors: [{ messageId: 'handWrittenError' }],
    },
    {
      code: 'const a = <p>We couldn&apos;t load the games.</p>;',
      errors: [{ messageId: 'handWrittenError' }],
    },
    {
      // Words in another component's props are still hand-written.
      code: 'const a = <InlineError>{"We couldn\'t load pending invites."}</InlineError>;',
      errors: [{ messageId: 'handWrittenError' }],
    },
    {
      code: 'const a = <ErrorState body="We couldn\'t load the plans." />;',
      errors: [{ messageId: 'errorWithoutRetry', data: { component: 'ErrorState' } }],
    },
    {
      code: 'const a = <AsyncPage state={state}>{children}</AsyncPage>;',
      errors: [{ messageId: 'errorWithoutRetry', data: { component: 'AsyncPage' } }],
    },
  ],
});

ruleTester.run('no-literal-form-bounds', noLiteralFormBounds, {
  valid: [
    // A bound read from the request schema is the intended route.
    "z.string().max(requestMaxLength(RegisterRequestSchema.shape.firstName));",
    "const MAX = requestMaxLength(Schema.shape.name); z.string().max(MAX);",
    // .min(1) on text or a list says it must be filled in.
    "z.string().trim().min(1, 'Name is required');",
    "z.array(tier).min(1, 'Keep at least one tier');",
    // A chain that does not start at zod is somebody else's min/max.
    "Math.max(10, value);",
    "range.min(3);",
    // A bound the schema field already carries is reused whole.
    "z.object({ password: RegisterRequestSchema.shape.password });",
  ],
  invalid: [
    {
      code: "z.string().trim().min(1).max(50, 'Too long');",
      errors: [{ messageId: 'literalBound', data: { method: 'max', value: '50' } }],
    },
    {
      code: "z.string().min(8);",
      errors: [{ messageId: 'literalBound', data: { method: 'min', value: '8' } }],
    },
    {
      // A same-file const holding a number is still a typed bound.
      code: "const MAX_BANDS = 10; z.array(band).max(MAX_BANDS);",
      errors: [{ messageId: 'literalBound', data: { method: 'max', value: '10' } }],
    },
    {
      code: "z.number().int().min(0).max(10_000);",
      errors: [
        { messageId: 'literalBound', data: { method: 'min', value: '0' } },
        { messageId: 'literalBound', data: { method: 'max', value: '10000' } },
      ],
    },
    {
      // On a number, .min(1) is a floor the API owns.
      code: "z.number().int().min(1).nullable();",
      errors: [{ messageId: 'literalBound', data: { method: 'min', value: '1' } }],
    },
    {
      // Arithmetic on literals is still a typed bound.
      code: "z.number().max(10 * 1000);",
      errors: [{ messageId: 'literalBound', data: { method: 'max', value: '10000' } }],
    },
    {
      code: "z.string().length(2);",
      errors: [{ messageId: 'literalBound', data: { method: 'length', value: '2' } }],
    },
    {
      code: "z.number().gte(-5);",
      errors: [{ messageId: 'literalBound', data: { method: 'gte', value: '-5' } }],
    },
  ],
});

ruleTester.run('no-inline-display-format', noInlineDisplayFormat, {
  valid: [
    // The shared formatters are the intended route.
    "formatNumber(limit, locale);",
    "formatCupPoints(points, locale);",
    // Reading the browser's settings is not formatting.
    "Intl.supportedValuesOf('timeZone');",
    // A computed member is somebody else's method, not the built-in.
    "x['toFixed'](1);",
    // Other number methods are unrelated.
    "value.toString();",
  ],
  invalid: [
    { code: "limit.toLocaleString('en-US');", errors: [{ messageId: 'inlineMethod' }] },
    { code: "date.toLocaleDateString(locale);", errors: [{ messageId: 'inlineMethod' }] },
    { code: "date.toLocaleTimeString();", errors: [{ messageId: 'inlineMethod' }] },
    { code: "points.toFixed(1);", errors: [{ messageId: 'inlineMethod' }] },
    { code: "points.toPrecision(3);", errors: [{ messageId: 'inlineMethod' }] },
    { code: "new Intl.NumberFormat('en-US');", errors: [{ messageId: 'inlineIntl' }] },
    { code: "new Intl.DateTimeFormat(locale, { dateStyle: 'medium' });", errors: [{ messageId: 'inlineIntl' }] },
    { code: "Intl.NumberFormat(locale).format(1);", errors: [{ messageId: 'inlineIntl' }] },
    { code: "new Intl.PluralRules('en-US');", errors: [{ messageId: 'inlineIntl' }] },
  ],
});

// A write's follow-up jobs come from the domain event handler map: a queuing call is recognised by
// its receiver's declared type, so the names in the cases say nothing the types do not.
const jobDeclarations = `
  interface BackgroundJobRequest { type: string }
  declare class BackgroundJobQueue {
    request(type: string, payload: unknown): BackgroundJobRequest;
    enqueue(type: string, payload: unknown): Promise<boolean>;
    enqueueReturning(type: string, payload: unknown): Promise<unknown>;
    enqueueRequestReturning(request: BackgroundJobRequest): Promise<unknown>;
    enqueueAll(requests: readonly BackgroundJobRequest[]): Promise<number>;
    queued(): void;
  }
  interface BackgroundJobRepository { enqueue(request: BackgroundJobRequest): Promise<boolean>; enqueueAll(requests: readonly BackgroundJobRequest[]): Promise<number>; claimDue(): Promise<unknown[]>; }
  interface LeaderboardRebuilds { eventsChanged(ids: readonly string[]): Promise<void>; contestsChanged(ids: readonly string[]): Promise<void>; }
  declare class JobLeaderboardRebuilds implements LeaderboardRebuilds { eventsChanged(ids: readonly string[]): Promise<void>; contestsChanged(ids: readonly string[]): Promise<void>; }
  interface Http { request(url: string): Promise<unknown>; }
  interface Collector { collect(event: { type: string }): Promise<{ jobs: BackgroundJobRequest[]; queued(): void }>; }
  declare const deps: {
    queue: BackgroundJobQueue;
    jobs: Pick<BackgroundJobQueue, 'request' | 'enqueueAll'>;
    wake: Pick<BackgroundJobQueue, 'queued'>;
    rows: Pick<BackgroundJobRepository, 'enqueueAll' | 'claimDue'>;
    leaderboards?: Pick<LeaderboardRebuilds, 'eventsChanged'>;
    rebuilds: JobLeaderboardRebuilds;
    client: Http;
    domainEvents: Collector;
  };
`;

typedRuleTester.run('follow-ups-via-domain-events', followUpsViaDomainEvents, {
  valid: [
    {
      // The map's way: collect the change's jobs and hand them to the write.
      code: `${jobDeclarations} async function f() { const followUps = await deps.domainEvents.collect({ type: 'X' }); followUps.queued(); }`,
      filename: typedFixture,
    },
    {
      // Waking the runner after a write that carried its jobs queues nothing.
      code: `${jobDeclarations} deps.wake.queued();`,
      filename: typedFixture,
    },
    {
      // A method of the same name on something that is not a job queue.
      code: `${jobDeclarations} async function f() { await deps.client.request('https://example.test'); }`,
      filename: typedFixture,
    },
    {
      // A repository method that writes no job.
      code: `${jobDeclarations} async function f() { await deps.rows.claimDue(); }`,
      filename: typedFixture,
    },
    {
      // An entry point that starts work says so where it queues.
      code: `${jobDeclarations} async function f() {
        // poolmaster-allow-direct-job: a root admin's Sync now starts the sync
        await deps.queue.enqueue('SYNC', {});
      }`,
      filename: typedFixture,
    },
    {
      // The marker covers the statement holding the call.
      code: `${jobDeclarations} async function f() {
        // poolmaster-allow-direct-job: a provider's webhook starts the syncs
        const syncs = ['a', 'b'].map((id) =>
          deps.jobs.request('SYNC', { id }));
        return syncs;
      }`,
      filename: typedFixture,
    },
  ],
  invalid: [
    {
      code: `${jobDeclarations} deps.jobs.request('SYNC', {});`,
      filename: typedFixture,
      errors: [{ messageId: 'directJob', data: { method: 'request', receiver: 'BackgroundJobQueue' } }],
    },
    {
      code: `${jobDeclarations} async function f() { await deps.queue.enqueue('SYNC', {}); await deps.queue.enqueueReturning('SYNC', {}); }`,
      filename: typedFixture,
      errors: [{ messageId: 'directJob', data: { method: 'enqueue', receiver: 'BackgroundJobQueue' } }, { messageId: 'directJob', data: { method: 'enqueueReturning', receiver: 'BackgroundJobQueue' } }],
    },
    {
      code: `${jobDeclarations} async function f(request: BackgroundJobRequest) { await deps.queue.enqueueRequestReturning(request); await deps.jobs.enqueueAll([request]); }`,
      filename: typedFixture,
      errors: [{ messageId: 'directJob', data: { method: 'enqueueRequestReturning', receiver: 'BackgroundJobQueue' } }, { messageId: 'directJob', data: { method: 'enqueueAll', receiver: 'BackgroundJobQueue' } }],
    },
    {
      // The job table written to directly, past the queue.
      code: `${jobDeclarations} async function f(request: BackgroundJobRequest) { await deps.rows.enqueueAll([request]); }`,
      filename: typedFixture,
      errors: [{ messageId: 'directJob', data: { method: 'enqueueAll', receiver: 'BackgroundJobRepository' } }],
    },
    {
      // An optional dependency is still a queue, and a class implementing the interface is one too.
      code: `${jobDeclarations} async function f() { await deps.leaderboards?.eventsChanged(['e']); await deps.rebuilds.contestsChanged(['c']); }`,
      filename: typedFixture,
      errors: [{ messageId: 'directJob', data: { method: 'eventsChanged', receiver: 'LeaderboardRebuilds' } }, { messageId: 'directJob', data: { method: 'contestsChanged', receiver: 'LeaderboardRebuilds' } }],
    },
    {
      // A marker with no reason is an error of its own.
      code: `${jobDeclarations} async function f() {
        // poolmaster-allow-direct-job
        await deps.queue.enqueue('SYNC', {});
      }`,
      filename: typedFixture,
      errors: [{ messageId: 'missingReason' }],
    },
    {
      // A marker left behind once its call is gone is reported, so a fix removes it.
      code: `${jobDeclarations} async function f() {
        // poolmaster-allow-direct-job: a sweep's timer starts it
        await deps.client.request('https://example.test');
      }`,
      filename: typedFixture,
      errors: [{ messageId: 'unusedAllow' }],
    },
  ],
});

ruleTester.run('no-clock-year-or-league-tables', noClockYearOrLeagueTables, {
  valid: [
    // The Season and its year come from the model.
    'const year = season.championshipYear;',
    // Month and day are not a year.
    'const month = date.getUTCMonth();',
    // Date arithmetic that is not a season, with its reason.
    '// poolmaster-allow-clock-year: the last day of a month for billing\nconst last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0));',
    // A whole Record<Sport, …> names every sport, so the compiler holds it complete.
    'const scenes: Record<Sport, Scene> = { GOLF: golf };',
    // A table keyed by a status or a plan is not a fact about a league.
    'const tones: Record<SportEventStatus, string> = {};',
    'const caps: Record<LeaguePlan, number> = {};',
    // A table of behaviour keyed by sport is a dispatch.
    'const readers: Record<Sport, (id: string) => Reader> = {};',
    // A lookup by id.
    'const byId = new Map<string, League>();',
    'const bySport = new Map<Sport, SportLeagueDto>();',
  ],
  invalid: [
    { code: 'const year = new Date().getUTCFullYear();', errors: [{ messageId: 'clockYear' }] },
    { code: 'const year = today.getFullYear() - 1;', errors: [{ messageId: 'clockYear' }] },
    { code: 'const windows: Readonly<Record<ProviderLeagueCode, string>> = {};', errors: [{ messageId: 'leagueTable' }] },
    { code: 'const editions = new Map<SportLeagueCode, number>([[SportLeagueCode.NFL, 1]]);', errors: [{ messageId: 'leagueTable' }] },
    { code: 'type T = Record<NcaaTournamentLeague, { window: string }>;', errors: [{ messageId: 'leagueTable' }] },
    // A marker needs a reason, and one that excuses nothing is reported.
    { code: '// poolmaster-allow-clock-year\nconst y = d.getUTCFullYear();', errors: [{ messageId: 'missingReason' }] },
    { code: '// poolmaster-allow-clock-year: nothing here\nconst m = d.getUTCMonth();', errors: [{ messageId: 'unusedAllow' }] },
    // A marker never excuses a table, and a partial sport table or a league-keyed one still fails.
    {
      code: '// poolmaster-allow-clock-year: a drawing per league\nconst scenes: Record<SportLeagueCode, Scene> = {};',
      errors: [{ messageId: 'unusedAllow' }, { messageId: 'leagueTable' }],
    },
    { code: 'const some: Partial<Record<Sport, number>> = {};', errors: [{ messageId: 'leagueTable' }] },
  ],
});

// #2107: a shared enum value is named, not written as a string, in comparisons, case labels and
// literal types. The values come from the real shared domain (ContestStatus, LeagueRole).
ruleTester.run('no-enum-string-literals', noEnumStringLiterals, {
  valid: [
    // The enum member, and the enum's type.
    'if (contest.status === ContestStatus.OPEN) {}',
    'let status: ContestStatus;',
    // A string that is no enum value, and an enum value that is only displayed or passed on.
    "if (tone === 'success') {}",
    "const label = 'OPEN';",
    "send({ status: 'OPEN' });",
    // A string that only happens to match takes a marker with its reason.
    "// poolmaster-allow-enum-literal: a CSS keyword, not the contest status\nif (value === 'OPEN') {}",
  ],
  invalid: [
    { code: "if (contest.status === 'OPEN') {}", errors: [{ messageId: 'enumLiteral' }] },
    // ContestType's members carry doc comments; its values are found all the same.
    { code: "type Mode = 'PICK_EM' | 'SURVIVOR';", errors: [{ messageId: 'enumLiteral' }, { messageId: 'enumLiteral' }] },
    // Optional chains and plain variables, which no-bare-enum-literals does not see.
    { code: "if (a?.status !== 'COMPLETED') {}", errors: [{ messageId: 'enumLiteral' }] },
    { code: "if ('COMMISSIONER' == role) {}", errors: [{ messageId: 'enumLiteral' }] },
    { code: "switch (role) { case 'COMMISSIONER': break; }", errors: [{ messageId: 'enumLiteral' }] },
    // A literal union is a local copy of the enum.
    { code: "type Role = 'MEMBER' | 'COMMISSIONER';", errors: [{ messageId: 'enumLiteral' }, { messageId: 'enumLiteral' }] },
    { code: "// poolmaster-allow-enum-literal\nif (a === 'OPEN') {}", errors: [{ messageId: 'missingReason' }] },
    { code: "// poolmaster-allow-enum-literal: nothing here\nconst x = 1;", errors: [{ messageId: 'unusedAllow' }] },
  ],
});

// #2107: no local copy of a generated hey-api type under another name. Shapes come from the real
// generated file (LeagueDto: id, leagueCode, name, description, isActive, memberCount, ...).
ruleTester.run('no-dto-shaped-local-types', noDtoShapedLocalTypes, {
  valid: [
    // The DTO itself, and Pick<>.
    'type Row = LeagueDto;',
    "type Row = Pick<LeagueDto, 'id' | 'name'>;",
    // Component props are left alone.
    'interface LeagueCardProps { id: string; name: string; leagueCode: string; memberCount: number }',
    // Fewer than 3 fields, or under 75% shared.
    'interface Row { id: string; name: string }',
    'interface Row { id: string; name: string; leagueCode: string; tone: string; width: number }',
    // Other values under the DTO's names map its keys, so a renamed field fails to compile.
    "type FormValues = { [Field in keyof Pick<LeagueDto, 'id' | 'name' | 'leagueCode'>]: string };",
  ],
  invalid: [
    { code: 'interface LeagueRow { id: string; name: string; leagueCode: string; memberCount: number }', errors: [{ messageId: 'dtoCopy' }] },
    { code: 'export type LeagueRow = { id: string; name: string; isActive: boolean };', errors: [{ messageId: 'dtoCopy' }] },
    // No marker excuses a copy: the comment is not read.
    { code: '// poolmaster-allow-dto-shape: form values, not the league\ninterface FormValues { id: string; name: string; leagueCode: string }', errors: [{ messageId: 'dtoCopy' }] },
  ],
});

// #2107: no enum of the web app's own, declared or as a const object of codes.
ruleTester.run('no-local-enums', noLocalEnums, {
  valid: [
    // Display keys and mixed objects are not codes.
    "const tabs = { details: 'details', actions: 'actions' };",
    "const tone = { OPEN: 'success', FINAL: 'neutral' };",
    "const sizes = { SMALL: 1, LARGE: 2 };",
    // One entry is a constant, not a set of codes.
    "const only = { A: 'A' };",
    "let mutable = { A: 'A', B: 'B' };",
    // A map keyed by a shared enum's members is a lookup, not new codes.
    "const labels = { [SportEventStatus.DRAFT]: 'DRAFT_LABEL', [SportEventStatus.OPEN]: 'OPEN_LABEL' };",
  ],
  invalid: [
    { code: "export enum FeatureMark { INCLUDED = 'INCLUDED', LOCKED = 'LOCKED' }", errors: [{ messageId: 'localEnum' }] },
    { code: 'const enum Mode { A, B }', errors: [{ messageId: 'localEnum' }] },
    { code: "export const Mark = { INCLUDED: 'INCLUDED', LOCKED: 'LOCKED' } as const;", errors: [{ messageId: 'localEnum' }] },
    { code: "const Mode = { PICK_EM: 'PICK_EM', SURVIVOR: 'SURVIVOR' } satisfies Record<string, string>;", errors: [{ messageId: 'localEnum' }] },
    // No marker excuses a set of codes: the comment is not read.
    { code: "// poolmaster-allow-local-enum: the chart library's mode names\nconst ChartMode = { LINE: 'LINE', BAR: 'BAR' };", errors: [{ messageId: 'localEnum' }] },
  ],
});

// #2115: no domain item picked by array position when the model gives it a meaning.
ruleTester.run('no-positional-pick', noPositionalPick, {
  valid: [
    // Iterating and mapping read every item, not one by its place.
    'for (const round of rounds) visit(round);',
    'const labels = rounds.map((round) => round.label);',
    'const final = rounds.find((round) => round.slotKind === SlotKind.FINAL);',
    // Destructuring a parsed, non-domain tuple, and indexing a list that is not a domain list.
    "const [home, away] = line.split(',');",
    'const first = parts[0];',
    'const last = values.at(-1);',
    // A variable index is a lookup by number, not a fixed place.
    'const round = rounds[roundIndex];',
    // Sorted by a declared field, then first, says the order it relies on.
    'events.sort(byStartsAt);\n// poolmaster-allow-position: sorted by startsAt, the earliest event\nconst first = events.at(0);',
    '// poolmaster-allow-position: the one Season this nested create writes\nconst id = created.seasons[0]?.id;',
  ],
  invalid: [
    { code: 'const final = rounds.at(-1);', errors: [{ messageId: 'positionalPick' }] },
    { code: 'const gameOne = series.games[0];', errors: [{ messageId: 'positionalPick' }] },
    { code: 'const event = entry.events.at(0);', errors: [{ messageId: 'positionalPick' }] },
    { code: 'const final = league.rounds[league.rounds.length - 1];', errors: [{ messageId: 'positionalPick' }] },
    { code: 'const region = finalRound?.regions?.[0];', errors: [{ messageId: 'positionalPick' }] },
    { code: 'const away = match.sides[1];', errors: [{ messageId: 'positionalPick' }] },
    { code: '// poolmaster-allow-position\nconst final = rounds.at(-1);', errors: [{ messageId: 'missingReason' }] },
    { code: '// poolmaster-allow-position: nothing here\nconst x = 1;', errors: [{ messageId: 'unusedAllow' }] },
    // A marker excuses one pick: a second list in the same statement still needs its own reason.
    { code: '// poolmaster-allow-position: sorted ascending, the last round is the final\nconst pair = [rounds.at(-1), games[0]];', errors: [{ messageId: 'positionalPick' }] },
  ],
});

// #2935: with type information, a single `as T` on a value typed unknown or any is refused too.
const castDeclarations = `
  interface Contest { id: string }
  declare const caught: unknown;
  declare const parsed: any;
  declare const contest: { id: string; name: string };
  declare const rows: any[];
  declare const items: readonly unknown[];
  declare const pair: [string, any];
  declare const names: string[];
`;
// No `as unknown as` and no `as never` in tests: a typed builder instead. No baseline. The rule
// needs type information, so every case runs typed (#2935 review: without it the rule throws).
typedRuleTester.run('no-test-double-cast', noTestDoubleCast, {
  valid: [
    { code: 'const league = aSportLeague({ id: "l1" });', filename: typedFixture },
    { code: 'declare const input: { id: string }; const value = input as SportLeague;', filename: typedFixture },
    { code: 'declare const input: { id: string }; const value = input as unknown;', filename: typedFixture },
    // A value whose type is known: TypeScript checks the claim against it.
    { code: `${castDeclarations} const c = contest as Contest;`, filename: typedFixture },
    // `as const`, `as unknown` and `as any` claim nothing.
    { code: `${castDeclarations} const ids = ['a'] as const; const u = parsed as unknown;`, filename: typedFixture },
    // An array whose element type is known: TypeScript checks it (#2952).
    { code: `${castDeclarations} const n = names as readonly string[];`, filename: typedFixture },
  ],
  invalid: [
    { code: 'const repo = {} as unknown as LeagueRepository;', filename: typedFixture, errors: [{ messageId: 'doubleCast' }] },
    { code: 'const a = {} as unknown as A;\nconst b = {} as unknown as B;', filename: typedFixture, errors: [{ messageId: 'doubleCast' }, { messageId: 'doubleCast' }] },
    // `as never` fits any parameter, so it is the same escape hatch in one step.
    { code: 'service.handle({ id: "l1" } as never);', filename: typedFixture, errors: [{ messageId: 'neverCast' }] },
    // The angle-bracket form, which only a .ts file (not .tsx) can hold.
    { code: 'service.handle(<never>{ id: "l1" });', filename: typedFixture, errors: [{ messageId: 'neverCast' }] },
    { code: 'const repo = <LeagueRepository><unknown>{};', filename: typedFixture, errors: [{ messageId: 'doubleCast' }] },
    {
      code: `${castDeclarations} const c = caught as Contest;`,
      filename: typedFixture,
      errors: [{ messageId: 'narrowCast', data: { source: 'unknown', target: 'Contest' } }],
    },
    {
      // JSON.parse and an untyped mock's calls are `any`.
      code: `${castDeclarations} const c = parsed as Contest; const d = <Contest>JSON.parse('{}');`,
      filename: typedFixture,
      errors: [
        { messageId: 'narrowCast', data: { source: 'any', target: 'Contest' } },
        { messageId: 'narrowCast', data: { source: 'any', target: 'Contest' } },
      ],
    },
    {
      // #2952: an array or tuple of unchecked elements claims each one.
      code: `${castDeclarations} const a = rows as Contest[]; const b = items as readonly Contest[]; const c = pair as [string, Contest]; const d = [rows] as Contest[][];`,
      filename: typedFixture,
      errors: [
        { messageId: 'narrowCast', data: { source: 'any[]', target: 'Contest[]' } },
        { messageId: 'narrowCast', data: { source: 'unknown[]', target: 'readonly Contest[]' } },
        { messageId: 'narrowCast', data: { source: '[…, any]', target: '[string, Contest]' } },
        { messageId: 'narrowCast', data: { source: 'any[][]', target: 'Contest[][]' } },
      ],
    },
  ],
});

// #2113: no raw SQL unless a reviewed marker says what Prisma cannot express.
ruleTester.run('no-raw-sql', noRawSql, {
  valid: [
    'await prisma.contest.findMany({ where: { id } });',
    {
      code: '// poolmaster-allow-raw-sql: a row lock (SELECT … FOR UPDATE): Prisma has no row locks\nawait tx.$queryRaw`SELECT id FROM "contests" WHERE id = ${id}::uuid FOR UPDATE`;',
      filename: 'locks.ts',
    },
    {
      code: '// poolmaster-allow-raw-sql: a set-based update from unnest arrays\nawait prisma.$executeRaw<number>`UPDATE x SET y = 1`;',
      filename: 'locks.ts',
    },
  ],
  invalid: [
    { code: 'await tx.$queryRaw`SELECT 1`;', errors: [{ messageId: 'rawSql' }] },
    { code: 'await prisma.$executeRaw`UPDATE x SET y = 1`;', errors: [{ messageId: 'rawSql' }] },
    // The Unsafe forms are never excused, marker or not; the marker then excuses nothing.
    {
      code: '// poolmaster-allow-raw-sql: dynamic table name\nawait prisma.$queryRawUnsafe(sql);',
      filename: 'locks.ts',
      errors: [{ messageId: 'unusedAllow' }, { messageId: 'unsafe' }],
    },
    { code: 'await tx.$executeRawUnsafe(`DELETE FROM ${table}`);', errors: [{ messageId: 'unsafe' }] },
    // Prisma.raw splices a string into a tagged query, so it is as unsafe as the Unsafe forms.
    {
      code: '// poolmaster-allow-raw-sql: a row lock\nawait tx.$queryRaw`SELECT id FROM ${Prisma.raw(table)} FOR UPDATE`;',
      filename: 'locks.ts',
      errors: [{ messageId: 'unsafe' }],
    },
    { code: '// poolmaster-allow-raw-sql\nawait tx.$queryRaw`SELECT 1`;', filename: 'locks.ts', errors: [{ messageId: 'missingReason' }] },
    { code: '// poolmaster-allow-raw-sql: nothing here\nconst x = 1;', errors: [{ messageId: 'unusedAllow' }] },
    // Each marker excuses only its own call: a second raw query needs its own reason.
    {
      code: '// poolmaster-allow-raw-sql: a row lock\nawait tx.$queryRaw`SELECT 1 FOR UPDATE`;\nawait tx.$queryRaw`SELECT 2 FOR UPDATE`;',
      errors: [{ messageId: 'rawSql' }],
    },
  ],
});

// #2114: no domain row looked up by its name.
ruleTester.run('no-name-match', noNameMatch, {
  valid: [
    // Lookups by id or code.
    'const league = leagues.find((row) => row.id === leagueId);',
    "await prisma.participant.findFirst({ where: { code: { equals: code } } });",
    // Free-text search and writes.
    "await prisma.participant.findMany({ where: { name: { contains: term, mode: 'insensitive' } } });",
    "await prisma.participant.findMany({ where: { name: { startsWith: term } } });",
    "await prisma.participant.update({ where: { id }, data: { name: newName } });",
    // An error's name, a DOM target's name, and a presence check.
    "if (error.name === 'AbortError') return;",
    "const isAbort = errors.some((err) => err.name === 'AbortError');",
    'const field = fields.find(() => event.target.name === key);',
    'const missing = rows.filter((row) => row.name === undefined);',
    // A comparison that is not a lookup takes a marker with its reason.
    "// poolmaster-allow-name-match: the sync compares the feed's name with the stored one to update it\nconst changed = providerEvent.name !== event.name;",
  ],
  invalid: [
    { code: "await prisma.participant.findFirst({ where: { name: { equals: name, mode: 'insensitive' } } });", errors: [{ messageId: 'nameMatch' }] },
    // The plain Prisma lookup: shorthand, a value, and inside a nested relation filter.
    { code: 'await prisma.sportLeague.findFirst({ where: { name } });', errors: [{ messageId: 'nameMatch' }] },
    { code: 'await prisma.sportLeague.findFirst({ where: { name: leagueName } });', errors: [{ messageId: 'nameMatch' }] },
    { code: "await prisma.sportLeague.findFirst({ where: { name: 'NBA' } });", errors: [{ messageId: 'nameMatch' }] },
    { code: 'await prisma.event.findMany({ where: { sportLeague: { name: input.league } } });', errors: [{ messageId: 'nameMatch' }] },
    { code: 'const p = profiles.find((profile) => profile.name === profileName);', errors: [{ messageId: 'nameMatch' }] },
    { code: 'const hit = rows.some((row) => row.label.toLowerCase() === wanted);', errors: [{ messageId: 'nameMatch' }] },
    { code: 'const i = rows.findIndex(function (row) { return row.name !== skip; });', errors: [{ messageId: 'nameMatch' }] },
    { code: 'const same = left.name === right.name;', errors: [{ messageId: 'nameMatch' }] },
    { code: '// poolmaster-allow-name-match\nconst same = left.name === right.name;', errors: [{ messageId: 'missingReason' }] },
    { code: '// poolmaster-allow-name-match: nothing here\nconst x = 1;', errors: [{ messageId: 'unusedAllow' }] },
  ],
});


// #2980: a read by a unique key is a findUnique, never a findFirst.
{
  const field = (name, extra = {}) => ({ name, isRequired: true, isId: false, isUnique: false, ...extra });
  const models = [
    { name: 'League', fields: [field('id', { isId: true }), field('leagueCode', { isUnique: true }), field('name')], primaryKey: null, uniqueIndexes: [] },
    {
      name: 'SportLeagueProviderMapping',
      fields: [field('id', { isId: true }), field('sportLeagueId'), field('providerLeagueId')],
      primaryKey: null,
      uniqueIndexes: [{ name: null, fields: ['sportLeagueId', 'providerLeagueId'] }],
    },
    {
      name: 'Snapshot',
      fields: [field('id', { isId: true }), field('contestId'), field('slotId', { isRequired: false })],
      primaryKey: null,
      uniqueIndexes: [{ name: null, fields: ['contestId', 'slotId'] }],
    },
  ];
  const options = [{ models }];
  ruleTester.run('no-find-first-by-unique-key', noFindFirstByUniqueKey, {
    valid: [
      { code: 'await prisma.league.findUnique({ where: { id } });', options },
      { code: 'await prisma.league.findFirst({ where: { name } });', options },
      { code: 'await prisma.league.findFirst({ where: { id: { in: ids } } });', options },
      { code: 'await prisma.sportLeagueProviderMapping.findFirst({ where: { sportLeagueId } });', options },
      // A key with a nullable field cannot be a findUnique key, so a read that may ask for the null row stays.
      { code: 'await prisma.snapshot.findFirst({ where: { contestId, slotId } });', options },
      { code: 'await prisma.unknownModel.findFirst({ where: { id } });', options },
    ],
    invalid: [
      { code: 'await prisma.league.findFirst({ where: { id } });', options, errors: [{ messageId: 'byUniqueKey', data: { method: 'findFirst', model: 'league', key: 'id', orThrow: '' } }] },
      { code: 'await tx.league.findFirstOrThrow({ where: { leagueCode: code, isActive: true } });', options, errors: [{ messageId: 'byUniqueKey', data: { method: 'findFirstOrThrow', model: 'league', key: 'leagueCode', orThrow: 'OrThrow' } }] },
      { code: 'await prisma.sportLeagueProviderMapping.findFirst({ where: { sportLeagueId, providerLeagueId } });', options, errors: [{ messageId: 'byUniqueKey' }] },
      { code: 'await prisma.sportLeagueProviderMapping.findFirst({ where: { sportLeagueId_providerLeagueId: { sportLeagueId, providerLeagueId } } });', options, errors: [{ messageId: 'byUniqueKey' }] },
    ],
  });
}



ruleTester.run('no-catch-all-updates', noCatchAllUpdates, {
  valid: [
    'interface SquadRepository { rename(id: string, name: string): Promise<Squad>; }',
    // A typed edit that lists the columns it may change.
    'interface SquadRepository { editDetails(id: string, details: Partial<Pick<Squad, "name" | "iconKey">>): Promise<Squad>; }',
    'type SquadDetailsEdit = Partial<Pick<Squad, "name" | "iconKey">>;',
  ],
  invalid: [
    {
      code: 'interface SquadRepository { update(id: string, updates: Partial<Squad>): Promise<Squad>; }',
      errors: [{ messageId: 'catchAll' }],
    },
    // An Omit of the entity still takes every other column.
    { code: 'type LeagueUpdates = Partial<Omit<League, "id" | "leagueCode">>;', errors: [{ messageId: 'catchAll' }] },
    {
      code: 'interface ContestConfigurationRepository { update(id: string, updates: Partial<ContestConfigurationWrite> & { contestName?: string }): Promise<void>; }',
      errors: [{ messageId: 'catchAll' }],
    },
  ],
});

// One tabled status for the cases below: the rule reads the real tables from shared domain unless told.
const STATUS_OWNERS = [{ tables: ['POOL_STATUS_MOVES'], owners: { POOL_STATUS_MOVES: { model: 'pool', column: 'status', file: 'src/adapters/prisma-pool-repository.ts' } } }];
const withStatusOwners = (cases) => cases.map((each) => ({ ...(typeof each === 'string' ? { code: each } : each), options: STATUS_OWNERS }));

// #2982: a write that sets a status column says which status it moves from, or its JSDoc says why not.
ruleTester.run('guarded-status-writes', guardedStatusWrites, {
  valid: withStatusOwners([
    // Guarded: only while still PENDING.
    'class R { async revokePending(id) { return this.prisma.invitation.updateManyAndReturn({ where: { id, status: "PENDING" }, data: { status: "REVOKED" } }); } }',
    // A status read from a list of states it may move from.
    'class R { async resolve(ids) { await this.prisma.finding.updateMany({ where: { id: { in: ids }, status: { in: ["OPEN", "WAIVED"] } }, data: { status: "RESOLVED" } }); } }',
    // A write that sets no status column.
    'class R { async rename(id, name) { await this.prisma.squad.update({ where: { id }, data: { name } }); } }',
    // The JSDoc says why the status is not a move.
    'class R {\n  /**\n   * Writes the feed\'s result.\n   *\n   * Unguarded: the feed\'s value replaces the last one.\n   */\n  async apply(id, status) { await this.prisma.game.update({ where: { id }, data: { status } }); }\n}',
    // The reason on a method covers a write inside its transaction callback.
    'class R {\n  /** Unguarded: under the contest lock every entry is submitted. */\n  async draw(ids) { return this.prisma.$transaction(async (tx) => tx.entry.updateMany({ where: { id: { in: ids } }, data: { status: "SUBMITTED" } })); }\n}',
    // A function declaration documents its own writes.
    '/** Unguarded: a player\'s row follows the feed. */\nexport async function writeRows(prisma, ids) { await prisma.row.updateMany({ where: { id: { in: ids } }, data: { status: "WITHDRAWN" } }); }',
    // A guard spread into the where counts.
    'class R { async move(id, s, from) { await this.prisma.job.updateMany({ where: { id, ...(from && { status: from }) }, data: { ...(s && { status: s }) } }); } }',
    // A guarded upsert: its update sets no status.
    'class R { async touch(key) { await this.prisma.slot.upsert({ where: { key }, create: { key, status: "DRAFT" }, update: { seenAt: new Date() } }); } }',
  ]),
  invalid: withStatusOwners([
    {
      code: 'class R { async revoke(id) { await this.prisma.invitation.update({ where: { id }, data: { status: "REVOKED" } }); } }',
      errors: [{ messageId: 'unguarded' }],
    },
    // A column named for its status counts too.
    {
      code: 'class R { async setWindow(id, w) { await this.prisma.slot.update({ where: { id }, data: { windowStatus: w.status } }); } }',
      errors: [{ messageId: 'unguarded' }],
    },
    // An upsert's update is held the same way.
    {
      code: 'class R { async settle(key, next) { await this.prisma.slot.upsert({ where: { key }, create: { key, status: next }, update: { status: next } }); } }',
      errors: [{ messageId: 'unguarded' }],
    },
    // A JSDoc without the Unguarded line does not excuse it.
    {
      code: 'class R {\n  /** Moves the job on. */\n  async run(id) { await this.prisma.job.updateMany({ where: { id }, data: { status: "RUNNING" } }); }\n}',
      errors: [{ messageId: 'unguarded' }],
    },
    // A status spread in under a condition, as optional columns are written.
    {
      code: 'class R { async update(id, u) { await this.prisma.user.update({ where: { id }, data: { ...(u.status !== undefined && { status: u.status }) } }); } }',
      errors: [{ messageId: 'unguarded' }],
    },
    // Either branch of a conditional spread.
    {
      code: 'class R { async set(id, s) { await this.prisma.job.update({ where: { id }, data: { ...(s ? { status: s } : {}) } }); } }',
      errors: [{ messageId: 'unguarded' }],
    },
    // An Unguarded line needs its reason.
    {
      code: 'class R {\n  /**\n   * Unguarded:\n   */\n  async run(id) { await this.prisma.job.update({ where: { id }, data: { status: "RUNNING" } }); }\n}',
      errors: [{ messageId: 'emptyReason' }],
    },
  ]),
});

// #3160, #3223: every write of a model with a transition table is in its owner's adapter file.
ruleTester.run('guarded-status-writes (a status with a transition table)', guardedStatusWrites, {
  valid: withStatusOwners([
    // The owner's file moves it, creates it and writes its other columns.
    { filename: '/repo/packages/core-api/src/adapters/prisma-pool-repository.ts', code: 'class R { async moveStatus(ids, move) { return this.prisma.pool.updateManyAndReturn({ where: { id: { in: ids }, status: { in: move.from } }, data: { status: move.to } }); } }' },
    { filename: '/repo/packages/core-api/src/adapters/prisma-pool-repository.ts', code: 'class R { async create(pool) { return this.prisma.pool.create({ data: { name: pool.name, status: INITIAL } }); } }' },
    { filename: '/repo/packages/core-api/src/adapters/prisma-pool-repository.ts', code: 'export function updatePool(db, id, data) { return db.pool.updateMany({ where: { id }, data }); }' },
    // Another file calls the function the owner exports.
    { filename: '/repo/packages/core-api/src/adapters/prisma-other-repository.ts', code: 'class R { async rename(tx, id, name) { await updatePool(tx, id, { name }); } }' },
    // Another file reads by the status, and deletes rows.
    { filename: '/repo/packages/core-api/src/adapters/prisma-other-repository.ts', code: 'class R { async open() { return this.prisma.pool.findMany({ where: { status: "OPEN" } }); } }' },
    { filename: '/repo/packages/core-api/src/adapters/prisma-other-repository.ts', code: 'class R { async drop(tx, id) { await tx.pool.deleteMany({ where: { id } }); } }' },
    // A model with no table is not this half's.
    { filename: '/repo/packages/core-api/src/adapters/prisma-other-repository.ts', code: 'class R { async add(name) { return this.prisma.squad.create({ data: { name, status: "ACTIVE" } }); } }' },
    // Destructuring an untabled delegate, or a computed key on something that is not a client.
    { filename: '/repo/packages/core-api/src/adapters/prisma-other-repository.ts', code: 'class R { async add(tx, name) { const { squad } = tx; return squad.findMany({ where: { name } }); } }' },
    { filename: '/repo/packages/core-api/src/adapters/prisma-other-repository.ts', code: 'function pick(rows, key) { return rows[key]; }' },
    // The owner file may destructure its own model.
    { filename: '/repo/packages/core-api/src/adapters/prisma-pool-repository.ts', code: 'export async function f(tx, id) { const { pool } = tx; return pool.findUnique({ where: { id } }); }' },
  ]),
  invalid: withStatusOwners([
    // Another file writes the model's other columns: the rule does not read the data.
    {
      filename: '/repo/packages/core-api/src/adapters/prisma-other-repository.ts',
      code: 'class R { async rename(id, name) { await this.prisma.pool.update({ where: { id }, data: { name } }); } }',
      errors: [{ messageId: 'notOwner' }],
    },
    // Rows built elsewhere, with no status the rule could see.
    {
      filename: '/repo/packages/core-api/src/adapters/prisma-other-repository.ts',
      code: 'class R { async add(tx, rows) { await tx.pool.createMany({ data: rows.map(toRow) }); } }',
      errors: [{ messageId: 'notOwner' }],
    },
    // A guarded move in another file is still a second writer.
    {
      filename: '/repo/packages/core-api/src/adapters/prisma-other-repository.ts',
      code: 'class R { async open(id) { await this.prisma.pool.updateMany({ where: { id, status: "DRAFT" }, data: { status: "OPEN" } }); } }',
      errors: [{ messageId: 'notOwner' }],
    },
    // No JSDoc line excuses it.
    {
      filename: '/repo/packages/core-api/src/modules/pools/service.ts',
      code: 'class S {\n  /** Unguarded: the pool is locked. */\n  async open(tx, id) { await tx.pool.update({ where: { id }, data: { status: "OPEN" } }); }\n}',
      errors: [{ messageId: 'notOwner' }],
    },
    {
      filename: '/repo/packages/core-api/src/adapters/prisma-other-repository.ts',
      code: 'class R { async touch(tx, key) { await tx.pool.upsert({ where: { key }, create: { key }, update: { seenAt: NOW } }); } }',
      errors: [{ messageId: 'notOwner' }],
    },
    // The owner's own create, update or upsert with data the rule cannot read: it could hold a
    // nested write of another tabled model. A `*Many` write, which takes columns only, is the way.
    {
      filename: '/repo/packages/core-api/src/adapters/prisma-pool-repository.ts',
      code: 'export function updatePool(db, id, data) { return db.pool.update({ where: { id }, data }); }',
      errors: [{ messageId: 'unreadData' }],
    },
    // The delegate kept in a variable, passed on, or reached by a computed key.
    {
      filename: '/repo/packages/core-api/src/adapters/prisma-other-repository.ts',
      code: 'class R { async open(tx, id) { const pools = tx.pool; await pools.update({ where: { id }, data: { status: "OPEN" } }); } }',
      errors: [{ messageId: 'aliasedDelegate' }],
    },
    {
      filename: '/repo/packages/core-api/src/adapters/prisma-other-repository.ts',
      code: 'class R { async open(id) { await this.prisma["pool"].update({ where: { id }, data: { status: "OPEN" } }); } }',
      errors: [{ messageId: 'aliasedDelegate' }],
    },
    {
      filename: '/repo/packages/core-api/src/adapters/prisma-other-repository.ts',
      code: 'class R { async open(tx, id) { await writeVia(tx.pool, id); } }',
      errors: [{ messageId: 'aliasedDelegate' }],
    },
    // Taken out of the client by destructuring, renamed or not, declared or assigned.
    {
      filename: '/repo/packages/core-api/src/adapters/prisma-other-repository.ts',
      code: 'class R { async open(tx, id) { const { pool } = tx; await pool.update({ where: { id }, data: { status: "OPEN" } }); } }',
      errors: [{ messageId: 'aliasedDelegate' }],
    },
    {
      filename: '/repo/packages/core-api/src/adapters/prisma-other-repository.ts',
      code: 'class R { async open(id) { let p; ({ pool: p } = this.prisma); await p.update({ where: { id }, data: { status: "OPEN" } }); } }',
      errors: [{ messageId: 'aliasedDelegate' }],
    },
    // A key the rule cannot read may name a tabled model: a bracketed variable, a computed
    // destructured key, or the rest of the client.
    {
      filename: '/repo/packages/core-api/src/adapters/prisma-other-repository.ts',
      code: 'class R { async open(tx, key, id) { await tx[key].update({ where: { id }, data: { status: "OPEN" } }); } }',
      errors: [{ messageId: 'computedDelegate' }],
    },
    {
      filename: '/repo/packages/core-api/src/adapters/prisma-other-repository.ts',
      code: 'class R { async open(tx, key, id) { const { [key]: d } = tx; await d.update({ where: { id }, data: { status: "OPEN" } }); } }',
      errors: [{ messageId: 'computedDelegate' }],
    },
    {
      filename: '/repo/packages/core-api/src/adapters/prisma-other-repository.ts',
      code: 'class R { async open(tx, id) { const { squad, ...rest } = tx; await openVia(rest, id); } }',
      errors: [{ messageId: 'computedDelegate' }],
    },
  ]),
});

// The aliasing check knows a client by its name without types: a row's relation of the same name is not a delegate.
ruleTester.run('guarded-status-writes (a row named like a delegate)', guardedStatusWrites, {
  valid: withStatusOwners([
    { filename: '/repo/packages/core-api/src/adapters/prisma-other-repository.ts', code: 'function f(row) { return toPool(row.pool); }' },
    { filename: '/repo/packages/core-api/src/adapters/prisma-other-repository.ts', code: 'class R { async read(tx, id) { return tx.pool.findUnique({ where: { id } }); } }' },
  ]),
  invalid: [],
});

// #3223: a tabled model written under a relation of another model's write is the owner's too. The
// relations are read from the real schema, so these cases use its models.
const CONTEST_OWNERS = [{ tables: ['CONTEST_STATUS_MOVES'], owners: { CONTEST_STATUS_MOVES: { model: 'contest', column: 'status', file: 'src/adapters/prisma-contest-repository.ts' } } }];
ruleTester.run('guarded-status-writes (nested writes)', guardedStatusWrites, {
  valid: [
    // The parent's own columns, and a relation that only connects.
    { filename: '/repo/packages/core-api/src/adapters/prisma-configuration-repository.ts', code: 'class R { async edit(tx, id, n) { await tx.contestConfiguration.update({ where: { id }, data: { maxEntriesPerSquad: n } }); } }' },
    { filename: '/repo/packages/core-api/src/adapters/prisma-configuration-repository.ts', code: 'class R { async link(tx, id, contestId) { await tx.contestConfiguration.update({ where: { id }, data: { contest: { connect: { id: contestId } } } }); } }' },
    // The owner's file may write it nested.
    { filename: '/repo/packages/core-api/src/adapters/prisma-contest-repository.ts', code: 'class R { async rename(tx, id, name) { await tx.contestConfiguration.update({ where: { id }, data: { contest: { update: { name } } } }); } }' },
  ].map((each) => ({ ...each, options: CONTEST_OWNERS })),
  invalid: [
    {
      filename: '/repo/packages/core-api/src/adapters/prisma-configuration-repository.ts',
      code: 'class R { async rename(tx, id, name) { await tx.contestConfiguration.update({ where: { id }, data: { contest: { update: { name } } } }); } }',
      errors: [{ messageId: 'nestedNotOwner' }],
    },
    // A relation value the rule cannot read.
    {
      filename: '/repo/packages/core-api/src/adapters/prisma-configuration-repository.ts',
      code: 'class R { async edit(tx, id, contestWrite) { await tx.contestConfiguration.update({ where: { id }, data: { contest: contestWrite } }); } }',
      errors: [{ messageId: 'unreadNested' }],
    },
  ].map((each) => ({ ...each, options: CONTEST_OWNERS })),
});

// A list relation at the end of its schema line (`competitions SportLeagueSeasonCompetition[]`),
// and data the rule cannot read on a model whose relations reach a tabled one (#3223 review).
const COMPETITION_OWNERS = [{ tables: ['SEASON_COMPETITION_STATUS_MOVES'], owners: { SEASON_COMPETITION_STATUS_MOVES: { model: ['sportLeagueSeasonCompetition', 'sportLeagueSeasonPhase'], column: 'status', file: 'src/adapters/season-competition-status.ts' } } }];
ruleTester.run('guarded-status-writes (list relations and unread data)', guardedStatusWrites, {
  valid: [
    // A literal with literal spreads only.
    { filename: '/repo/packages/core-api/src/adapters/prisma-season-repository.ts', code: 'class R { async name(tx, id, n) { await tx.sportLeagueSeason.update({ where: { id }, data: { ...(n && { label: n }) } }); } }' },
    // A `*Many` write takes columns only, so its data need not be read.
    { filename: '/repo/packages/core-api/src/adapters/prisma-season-repository.ts', code: 'class R { async touch(tx, where, data) { await tx.sportLeagueSeason.updateMany({ where, data }); } }' },
  ].map((each) => ({ ...each, options: COMPETITION_OWNERS })),
  invalid: [
    {
      filename: '/repo/packages/core-api/src/adapters/prisma-season-repository.ts',
      code: 'class R { async add(tx, id) { await tx.sportLeagueSeason.update({ where: { id }, data: { competitions: { create: [] } } }); } }',
      errors: [{ messageId: 'nestedNotOwner' }],
    },
    // Data built elsewhere, a spread of a variable, an argument that is not a literal, and an upsert's create.
    {
      filename: '/repo/packages/core-api/src/adapters/prisma-season-repository.ts',
      code: 'class R { async add(tx, built) { await tx.sportLeagueSeason.create({ data: built }); } }',
      errors: [{ messageId: 'unreadData' }],
    },
    {
      filename: '/repo/packages/core-api/src/adapters/prisma-season-repository.ts',
      code: 'class R { async add(tx, built) { await tx.sportLeagueSeason.create({ data: { ...built } }); } }',
      errors: [{ messageId: 'unreadData' }],
    },
    {
      filename: '/repo/packages/core-api/src/adapters/prisma-season-repository.ts',
      code: 'class R { async change(tx, args) { await tx.sportLeagueSeason.update(args); } }',
      errors: [{ messageId: 'unreadData' }],
    },
    {
      filename: '/repo/packages/core-api/src/adapters/prisma-season-repository.ts',
      code: 'class R { async put(tx, key, row) { await tx.sportLeagueSeason.upsert({ where: { key }, create: row, update: {} }); } }',
      errors: [{ messageId: 'unreadData' }],
    },
    // A nested write whose own data cannot be read, under a relation that leads on to a tabled model.
    {
      filename: '/repo/packages/core-api/src/adapters/prisma-season-repository.ts',
      code: 'class R { async add(tx, id, rows) { await tx.sportLeague.update({ where: { id }, data: { seasons: { create: rows } } }); } }',
      errors: [{ messageId: 'unreadNested' }],
    },
  ].map((each) => ({ ...each, options: COMPETITION_OWNERS })),
});

// One table may cover two models (a match and its games): both are written only in the owner's file.
const TWO_MODEL_OWNERS = [{ tables: ['MATCH_STATUS_MOVES'], owners: { MATCH_STATUS_MOVES: { model: ['match', 'matchGame'], column: 'status', file: 'src/adapters/match-status.ts' } } }];
ruleTester.run('guarded-status-writes (one table, two models)', guardedStatusWrites, {
  valid: [
    { filename: '/repo/packages/core-api/src/adapters/match-status.ts', code: 'export async function moveGame(tx, ids, move) { await tx.matchGame.updateMany({ where: { id: { in: ids }, status: { in: move.from } }, data: { status: move.to } }); }' },
    { filename: '/repo/packages/core-api/src/adapters/match-status.ts', code: 'export function updateGame(db, id, data) { return db.matchGame.updateMany({ where: { id }, data }); }' },
  ].map((each) => ({ ...each, options: TWO_MODEL_OWNERS })),
  invalid: [
    { filename: '/repo/packages/core-api/src/adapters/prisma-match-repositories.ts', code: 'class R { async end(tx, id) { await tx.match.update({ where: { id }, data: { status: "COMPLETED" } }); } }', errors: [{ messageId: 'notOwner' }] },
    { filename: '/repo/packages/core-api/src/adapters/prisma-match-repositories.ts', code: 'class R { async end(tx, id) { await tx.matchGame.update({ where: { id }, data: { status: "COMPLETED" } }); } }', errors: [{ messageId: 'notOwner' }] },
    { filename: '/repo/packages/core-api/src/adapters/prisma-match-repositories.ts', code: 'class R { async score(tx, id, ending) { await tx.matchGame.update({ where: { id }, data: { ending } }); } }', errors: [{ messageId: 'notOwner' }] },
  ].map((each) => ({ ...each, options: TWO_MODEL_OWNERS })),
});

// With type information, data the rule cannot read is accepted when its type holds none of the
// model's relations that reach a tabled model, and refused when it holds one.
const statusTypedDeclarations = `
  declare const tx: { sportLeagueSeason: { update(args: unknown): Promise<void> } };
  declare const columns: { label: string; startsAt: Date };
  declare const withRelation: { label: string; competitions: unknown };
  declare const anything: any;
  declare const loose: Record<string, any>;
  declare const indexed: { label: string; [key: string]: unknown };
  declare const opaque: object;
  declare const built: { label: string } | undefined;
  declare const withRelationOrNone: { label: string; competitions: unknown } | undefined;
`;
typedRuleTester.run('guarded-status-writes (typed data)', guardedStatusWrites, {
  valid: [
    { code: `${statusTypedDeclarations} async function f() { await tx.sportLeagueSeason.update({ where: { id: 'a' }, data: columns }); }`, filename: typedFixture, options: COMPETITION_OWNERS },
    { code: `${statusTypedDeclarations} async function f() { await tx.sportLeagueSeason.update({ where: { id: 'a' }, data: { ...columns, label: 'b' } }); }`, filename: typedFixture, options: COMPETITION_OWNERS },
    { code: `${statusTypedDeclarations} async function f() { await tx.sportLeagueSeason.update({ where: { id: 'a' }, data: { ...(built ?? {}) } }); }`, filename: typedFixture, options: COMPETITION_OWNERS },
  ],
  invalid: [
    { code: `${statusTypedDeclarations} async function f() { await tx.sportLeagueSeason.update({ where: { id: 'a' }, data: withRelation }); }`, filename: typedFixture, options: COMPETITION_OWNERS, errors: [{ messageId: 'unreadData' }] },
    { code: `${statusTypedDeclarations} async function f() { await tx.sportLeagueSeason.update({ where: { id: 'a' }, data: anything }); }`, filename: typedFixture, options: COMPETITION_OWNERS, errors: [{ messageId: 'unreadData' }] },
    // An index signature or a type naming no columns can hold any key, a relation among them.
    { code: `${statusTypedDeclarations} async function f() { await tx.sportLeagueSeason.update({ where: { id: 'a' }, data: loose }); }`, filename: typedFixture, options: COMPETITION_OWNERS, errors: [{ messageId: 'unreadData' }] },
    { code: `${statusTypedDeclarations} async function f() { await tx.sportLeagueSeason.update({ where: { id: 'a' }, data: indexed }); }`, filename: typedFixture, options: COMPETITION_OWNERS, errors: [{ messageId: 'unreadData' }] },
    { code: `${statusTypedDeclarations} async function f() { await tx.sportLeagueSeason.update({ where: { id: 'a' }, data: opaque }); }`, filename: typedFixture, options: COMPETITION_OWNERS, errors: [{ messageId: 'unreadData' }] },
    // `a ?? b` and `a || b` spread either side: the left is read too.
    { code: `${statusTypedDeclarations} async function f() { await tx.sportLeagueSeason.update({ where: { id: 'a' }, data: { ...(withRelationOrNone ?? {}) } }); }`, filename: typedFixture, options: COMPETITION_OWNERS, errors: [{ messageId: 'unreadData' }] },
    { code: `${statusTypedDeclarations} async function f() { await tx.sportLeagueSeason.update({ where: { id: 'a' }, data: { ...(anything || {}) } }); }`, filename: typedFixture, options: COMPETITION_OWNERS, errors: [{ messageId: 'unreadData' }] },
  ],
});

// A transition table with no owner stops the lint run: the rule cannot hold a column nobody owns.
{
  let refused = null;
  try {
    new RuleTester().run('guarded-status-writes (a table with no owner)', guardedStatusWrites, {
      valid: [{ code: 'const a = 1;', options: [{ tables: ['POOL_STATUS_MOVES', 'ENTRY_STATUS_MOVES'], owners: STATUS_OWNERS[0].owners }] }],
      invalid: [],
    });
  } catch (error) {
    refused = error;
  }
  if (!String(refused?.message).includes('ENTRY_STATUS_MOVES in packages/shared/domain has no owner')) {
    throw new Error(`guarded-status-writes should refuse a table with no owner; got: ${String(refused?.message)}`);
  }
}

ruleTester.run('job-payload-shape', jobPayloadShape, {
  valid: [
    // Ids, the moment of the change, and lists of ids.
    'const SettleContestJobPayloadSchema = z.object({ contestId: z.string().min(1), settleAt: z.iso.datetime(), gameIds: z.array(z.uuid()).min(1), ids: z.array(z.string().min(1)) });',
    // Cases named by a typed `of`, each with its own required fields.
    "const SyncJobPayloadSchema = z.discriminatedUnion('of', [z.object({ of: z.literal('SEASON'), seasonId: z.uuid() }), z.object({ of: z.literal('ALL') })]);",
    'const SettleGameContestJobPayloadSchema = SettleGameContestsJobPayloadSchema.extend({ contestId: z.string().min(1) });',
    // Other schemas are not job payloads.
    'const RouteBodySchema = z.object({ name: z.string().optional(), on: z.boolean() });',
    // A payload waiting on a decision, with the ticket that settles it.
    `// poolmaster-allow-job-payload-shape: #3005 settles the games field
    export const GamesJobPayloadSchema = z.object({ eventId: z.string(), games: z.array(GameSchema).optional() });`,
    // A same-file sub-schema's finding is excused by the payload's own marker.
    `const ChangeSchema = z.object({ startsAt: z.iso.datetime().nullable() });
    // poolmaster-allow-job-payload-shape: #1 settles the change's start
    export const ChangedJobPayloadSchema = z.object({ change: ChangeSchema });`,
  ],
  invalid: [
    {
      code: 'const SyncJobPayloadSchema = z.object({ eventId: z.uuid(), syncRunId: z.uuid().optional() });',
      errors: [{ messageId: 'optionalField', data: { method: 'optional' } }],
    },
    {
      code: 'const BuildJobPayloadSchema = z.object({ slotId: z.string().nullable(), ratedAt: z.iso.datetime().nullable().default(null) });',
      errors: [{ messageId: 'optionalField' }, { messageId: 'optionalField' }, { messageId: 'optionalField' }],
    },
    {
      code: 'const SettleJobPayloadSchema = z.object({ slotId: z.string(), completed: z.boolean() });',
      errors: [{ messageId: 'flag' }],
    },
    {
      // Feed data, and a list of anything but ids.
      code: 'const GamesJobPayloadSchema = z.object({ games: z.array(GameSchema), rows: z.array(z.object({ id: z.string() })) });',
      errors: [{ messageId: 'notIds' }, { messageId: 'notIds' }],
    },
    {
      code: 'const OpenJobPayloadSchema = z.object({ extra: z.record(z.string(), z.unknown()) });',
      errors: [{ messageId: 'openValue', data: { method: 'record' } }, { messageId: 'openValue', data: { method: 'unknown' } }],
    },
    {
      // Inside a case, a field is still never optional.
      code: "const CaseJobPayloadSchema = z.discriminatedUnion('of', [z.object({ of: z.literal('A'), id: z.string().optional() })]);",
      errors: [{ messageId: 'optionalField' }],
    },
    {
      // A same-file sub-schema the payload names is part of the payload, reported where it is named.
      code: `const ChangeSchema = z.object({ kind: z.literal('MOVED'), startsAt: isoInstant.nullable() });
      const ChangedJobPayloadSchema = z.object({ contestId: z.string(), change: ChangeSchema });`,
      errors: [{ messageId: 'optionalField', data: { method: 'nullable' }, line: 2 }],
    },
    {
      // The method form of a list, a partial object, and null or undefined in a union.
      code: "const RowsJobPayloadSchema = z.object({ rows: z.object({ id: z.string() }).array(), ids: z.string().array(), part: z.object({ id: z.string() }).partial(), at: z.union([z.iso.datetime(), z.null()]), by: z.union([z.string(), z.undefined()]) });",
      errors: [
        { messageId: 'notIds' },
        { messageId: 'optionalField', data: { method: 'partial' } },
        { messageId: 'optionalField', data: { method: 'null' } },
        { messageId: 'optionalField', data: { method: 'undefined' } },
      ],
    },
    {
      code: `// poolmaster-allow-job-payload-shape
      const GamesJobPayloadSchema = z.object({ games: z.array(GameSchema) });`,
      errors: [{ messageId: 'missingReason' }],
    },
    {
      code: `// poolmaster-allow-job-payload-shape: nothing waits here
      const IdsJobPayloadSchema = z.object({ id: z.string() });`,
      errors: [{ messageId: 'unusedAllow' }],
    },
  ],
});

// Last, so the Jest wrapper's check of this line means every suite above ran.
console.log('Local ESLint rule tests passed.');
