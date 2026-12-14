/**
 * Local ESLint rules for repo conventions that no off-the-shelf plugin expresses.
 *
 * These are named rules rather than `no-restricted-syntax` selectors on purpose.
 * Flat config does not merge rule OPTIONS: a second scoped block declaring its own
 * `no-restricted-syntax` array replaces the first inside that scope, silently, while
 * `npm run lint` stays green. Measured at 4 of 16 planted violations caught when five
 * scanners were layered that way.
 *
 * Distinct rule ids cannot clobber each other, so each rule composes its own
 * `files`/`ignores` exactly as its scanner's exclusion list reads. You also get a real
 * rule name in the output, per-rule `eslint-disable`, and RuleTester unit tests.
 */
import followUpsViaDomainEvents from './follow-ups-via-domain-events.mjs';
import guardedStatusWrites from './guarded-status-writes.mjs';
import noCatchAllUpdates from './no-catch-all-updates.mjs';
import jobRequestDedupeKey from './job-request-dedupe-key.mjs';
import jobPayloadShape from './job-payload-shape.mjs';
import noAdHocMoreInfo from './no-ad-hoc-more-info.mjs';
import noBareEnumLiterals from './no-bare-enum-literals.mjs';
import noBareUiControls from './no-bare-ui-controls.mjs';
import noButtonRowOverride from './no-button-row-override.mjs';
import noButtonStyleOverride from './no-button-style-override.mjs';
import noInlinePageText from './no-inline-page-text.mjs';
import noLiteralFormBounds from './no-literal-form-bounds.mjs';
import noPanelCorner from './no-panel-corner.mjs';
import noRawModal from './no-raw-modal.mjs';
import noDisabledTests from './no-disabled-tests.mjs';
import noDuplicateExtractErrorMessage from './no-duplicate-extract-error-message.mjs';
import noFindFirstByUniqueKey from './no-find-first-by-unique-key.mjs';
import noEnvFallbacks from './no-env-fallbacks.mjs';
import noWidenedEnumFields from './no-widened-enum-fields.mjs';
import noParallelApiTypes from './no-parallel-api-types.mjs';
import noHandWrittenQueryStates from './no-hand-written-query-states.mjs';
import noInlineDisplayFormat from './no-inline-display-format.mjs';
import noInlineQueryKeys from './no-inline-query-keys.mjs';
import noInlineThemeStyles from './no-inline-theme-styles.mjs';
import noListLookup from './no-list-lookup.mjs';
import noMockedApi from './no-mocked-api.mjs';
import noNodeEnvReads from './no-node-env-reads.mjs';
import oneClock from './one-clock.mjs';
import noQueryInLoop from './no-query-in-loop.mjs';
import noPlanBranching from './no-plan-branching.mjs';
import noSportBranching from './no-sport-branching.mjs';
import noClockYearOrLeagueTables from './no-clock-year-or-league-tables.mjs';
import noEnumStringLiterals from './no-enum-string-literals.mjs';
import noDtoShapedLocalTypes from './no-dto-shaped-local-types.mjs';
import noLocalEnums from './no-local-enums.mjs';
import noPositionalPick from './no-positional-pick.mjs';
import noRawSql from './no-raw-sql.mjs';
import noTestDoubleCast from './no-test-double-cast.mjs';
import noNameMatch from './no-name-match.mjs';
import noArbitraryTypeSizes from './no-arbitrary-type-sizes.mjs';
import noRawThemeColors from './no-raw-theme-colors.mjs';
import noUnawaitedSendError from './no-unawaited-send-error.mjs';

export default {
  meta: { name: 'poolmaster-local', version: '1.0.0' },
  rules: {
    'follow-ups-via-domain-events': followUpsViaDomainEvents,
    'job-request-dedupe-key': jobRequestDedupeKey,
    'job-payload-shape': jobPayloadShape,
    'no-ad-hoc-more-info': noAdHocMoreInfo,
    'no-bare-enum-literals': noBareEnumLiterals,
    'no-bare-ui-controls': noBareUiControls,
    'no-button-row-override': noButtonRowOverride,
    'no-button-style-override': noButtonStyleOverride,
    'no-inline-page-text': noInlinePageText,
    'no-panel-corner': noPanelCorner,
    'no-raw-modal': noRawModal,
    'no-disabled-tests': noDisabledTests,
    'no-hand-written-query-states': noHandWrittenQueryStates,
    'no-duplicate-extract-error-message': noDuplicateExtractErrorMessage,
    'no-find-first-by-unique-key': noFindFirstByUniqueKey,
    'no-env-fallbacks': noEnvFallbacks,
    'no-inline-display-format': noInlineDisplayFormat,
    'no-literal-form-bounds': noLiteralFormBounds,
    'no-inline-query-keys': noInlineQueryKeys,
    'no-parallel-api-types': noParallelApiTypes,
    'no-widened-enum-fields': noWidenedEnumFields,
    'no-inline-theme-styles': noInlineThemeStyles,
    'no-list-lookup': noListLookup,
    'no-mocked-api': noMockedApi,
    'no-node-env-reads': noNodeEnvReads,
    'one-clock': oneClock,
    'no-plan-branching': noPlanBranching,
    'no-query-in-loop': noQueryInLoop,
    'no-sport-branching': noSportBranching,
    'no-clock-year-or-league-tables': noClockYearOrLeagueTables,
    'no-enum-string-literals': noEnumStringLiterals,
    'no-dto-shaped-local-types': noDtoShapedLocalTypes,
    'no-local-enums': noLocalEnums,
    'no-positional-pick': noPositionalPick,
    'no-raw-sql': noRawSql,
    'no-test-double-cast': noTestDoubleCast,
    'no-name-match': noNameMatch,
    'no-raw-theme-colors': noRawThemeColors,
    'no-arbitrary-type-sizes': noArbitraryTypeSizes,
    'no-unawaited-send-error': noUnawaitedSendError,
    'no-catch-all-updates': noCatchAllUpdates,
    'guarded-status-writes': guardedStatusWrites,
  },
};
