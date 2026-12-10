/**
 * The one place core-api reads the wall clock (#3082, rules/architecture-rules.md §5 *One clock*).
 *
 * Every service, job runner, cache and adapter takes `now` from its dependencies as a `Clock`;
 * the composition root (`index.ts`, and the `wiring.ts` and `routes.ts` files that build a
 * module's services) hands them `systemClock`. A job
 * reads `now` once at its start and passes that moment down, so every decision in one run uses the
 * same moment, and a test sets the moment by injecting its own clock. `poolmaster/one-clock`
 * refuses a no-argument `new Date()` or `Date.now()` anywhere else in core-api, and `systemClock`
 * outside the composition root.
 */
export type Clock = () => Date;

/** The wall clock. Only the composition root passes it in. */
export const systemClock: Clock = () => new Date();
