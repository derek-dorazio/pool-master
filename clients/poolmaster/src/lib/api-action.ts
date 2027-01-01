/**
 * The actions on a contest that the API says a viewer may or may not take now, by the names the
 * screen-matches-API browser spec compares with what a screen offers (`e2e/helpers/screen-actions.ts`,
 * `rules/testing-rules.md` §6 *Browser E2E Tests*). The one list of them: the shared pieces draw a
 * name as `data-action` and the spec's rules are keyed by it, so a new action is added here and
 * given its rule there. Nothing in the app reads the attribute, no style and no script.
 */
export type ApiAction =
  | 'make-picks'
  | 'join-draw'
  | 'add-entry'
  | 'edit-picks'
  | 'week-picks'
  | 'withdraw'
  | 'send-reminder'
  | 'manage'
  | 'open'
  | 'edit-rules'
  | 'change-event'
  | 'change-box-limit'
  | 'run-draw'
  | 'draw-numbers';
