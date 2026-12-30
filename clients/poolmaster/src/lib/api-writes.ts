import {
  useMutation,
  useQueryClient,
  type DataTag,
  type QueryClient,
  type QueryKey,
  type UseMutationOptions,
} from '@tanstack/react-query';
import { useCallback, useMemo, useState } from 'react';
import { ApiError } from './errors';
import { getLogger } from './logger';
import { showToast, type ToastMessage } from './toast-store';

/** What a generated `xMutation` is: a module-level function, so its request can only arrive as the variables. */
type GeneratedMutation<TAnswer, TRequest> = () => Pick<UseMutationOptions<TAnswer, never, TRequest>, 'mutationFn'>;

/** A request as the generated SDK takes it; its path's ids are all of it that a log line carries. */
type NamesItsPath = { path?: object };

/**
 * The ids a request's path names, for the log: the values under `id` and names ending in `Id`.
 * Nothing else in a path is logged, since a path can carry a value that works as a credential
 * (an invite link's join code), and nothing of the body or query ever is.
 */
function idsOf(request: NamesItsPath): Record<string, unknown> {
  return Object.fromEntries(Object.entries(request.path ?? {}).filter(([name]) => name === 'id' || name.endsWith('Id')));
}

/**
 * Marks the reads stale and starts reading the shown ones again, cancelling first any read
 * already in flight: it may have left before the write, and its answer must not land as fresh.
 * The reads are stale when this answers; what it answers is their re-reads, still running.
 */
async function markStale(queryClient: QueryClient, queryKeys: readonly QueryKey[]): Promise<{ rereads: Promise<unknown> }> {
  await Promise.all(queryKeys.map((queryKey) => queryClient.cancelQueries({ queryKey })));
  return { rereads: Promise.all(queryKeys.map((queryKey) => queryClient.invalidateQueries({ queryKey }))) };
}

/**
 * What a write's answer does to the cache: one read's entry filled with it, or the cached reads
 * of one operation each given the part of it they show. Made only by the `fill` and `merge`
 * handed to `caches`.
 */
type FilledRead =
  | { readonly queryKey: QueryKey; readonly data: unknown }
  | { readonly queryKey: QueryKey; readonly next: (current: unknown) => unknown };

/**
 * Fills a read with a write's answer. It takes the read's generated options, so it compiles only
 * when the answer is that read's own data: an answer is never reshaped to fit a cache.
 */
export type FillRead = <TData>(read: { queryKey: DataTag<QueryKey, TData, unknown> }, answer: NoInfer<TData>) => FilledRead;

const fillRead: FillRead = (read, answer) => ({ queryKey: read.queryKey, data: answer });

/**
 * Places an answer that is part of a read into the cached reads of that operation asked with the
 * path or query values given, where the API's contract says the answer is merged (a room pick's
 * "only what changed"). It takes the read's generated options function, so `next` is typed to the
 * read's data. `next` is pure and module level, and places what the answer carries: rows replaced
 * or removed by id, numbers from the answer. It works nothing out; a number the answer lacks is a
 * gap to raise on the answer. One write uses it (the selection room's pick); a second is a
 * review trigger.
 */
export type MergeRead = <TOptions extends { path?: object; query?: object }, TData>(
  optionsOf: (options: TOptions) => { queryKey: DataTag<QueryKey, TData, unknown> },
  asked: { path?: Partial<TOptions['path']>; query?: Partial<TOptions['query']> },
  next: (current: NoInfer<TData>) => NoInfer<TData>,
) => FilledRead;

const mergeRead: MergeRead = (optionsOf, asked, next) => ({
  // The generated key holds whatever it is handed, so a part of a read's path and query is the key every fuller one matches.
  queryKey: optionsOf(asked as Parameters<typeof optionsOf>[0]).queryKey,
  next: next as (current: unknown) => unknown,
});

type WriteEffects<TAnswer, TRequest> = {
  /**
   * The reads the write makes stale, from its answer and its request: `readsOf` over generated
   * keys, or a feature's named list of them (`rules/react-ui-rules.md` §4). Never a key by hand.
   */
  invalidates: (answer: TAnswer, request: TRequest) => readonly QueryKey[];
  /**
   * The reads the answer is the whole data of, each filled with `fill(xOptions(...), answer)`, and,
   * for the one write whose answer the contract says is merged, `merge(xOptions, asked, next)`.
   */
  caches?: (answer: TAnswer, request: TRequest, fill: FillRead, merge: MergeRead) => readonly FilledRead[];
  /** The reads to ask again when the write is refused, because what the screen shows is then not the server's. */
  rereadsWhenRefused?: (request: TRequest) => readonly QueryKey[];
  /**
   * An optimistic change: shows the write's outcome before the API answers, and returns how to
   * take it back, which runs when the write fails. One write uses it (the selection room's pick).
   * A second is a review trigger, since it shows the member something the API has not decided.
   */
  before?: (queryClient: QueryClient, request: TRequest) => Promise<(() => void) | undefined>;
  /** Names the write in the log: `action` is the prefix of `.started`, `.succeeded` and `.failed`. */
  log: { feature: string; action: string };
};

/**
 * One write as its screens run it. The fields are for `useWrite`; a screen only names the value.
 * `TShown` is what the confirmation's words need that neither the request nor the answer carries.
 */
export type ApiWrite<TAnswer, TRequest, TShown = undefined> = {
  readonly mutationOf: GeneratedMutation<TAnswer, TRequest>;
  readonly effects: WriteEffects<TAnswer, TRequest>;
  readonly saved: ((answer: TAnswer, request: TRequest, shown: TShown) => ToastMessage | null) | null;
};

/** A save on a press, as `apiSaveOnPress` defines it. `useWrite` answers its `savedInPlace` only for this kind. */
export type ApiSaveOnPress<TAnswer, TRequest> = ApiWrite<TAnswer, TRequest> & { readonly savesOnPress: true };

/**
 * Defines a save: a write whose success the person is told about. Called once, at module level in
 * the feature's hook file, with the operation's generated mutation. Every function it takes sees
 * only the answer and the request, so nothing of a render can ride in (#3613), and `saved` is
 * required, so a screen cannot leave the confirmation out (#3452, `rules/ux-rules.md` §3 *Save,
 * Submit and Cancel*).
 *
 * `saved` answers the toast. Where its words need what neither the request nor the answer carries
 * (the name of the entry withdrawn), type its third parameter and each press hands that over:
 * `run(request, { entryName })`. Display values only; it reaches nothing else.
 */
export function apiWrite<TAnswer, TRequest extends NamesItsPath, TShown = undefined>(
  mutationOf: GeneratedMutation<TAnswer, TRequest>,
  does: WriteEffects<TAnswer, TRequest> & { saved: (answer: TAnswer, request: TRequest, shown: TShown) => ToastMessage },
): ApiWrite<TAnswer, TRequest, TShown> {
  const { saved, ...effects } = does;
  return { mutationOf, effects, saved };
}

/**
 * Defines a step: a write whose result is a page, so it says nothing of its own. There are
 * seven: sign in, sign out, the token refresh, an unsubscribe link, forgot password, reset
 * password and undo email change. A save is never a step, and nothing in the types stops one
 * being written as a step, so an eighth step is a review trigger (`rules/react-ui-rules.md` §4
 * *Writes*).
 */
export function apiStep<TAnswer, TRequest extends NamesItsPath>(
  mutationOf: GeneratedMutation<TAnswer, TRequest>,
  does: WriteEffects<TAnswer, TRequest>,
): ApiWrite<TAnswer, TRequest> {
  return { mutationOf, effects: does, saved: null };
}

/**
 * Defines a save on a press: the press on a choice is itself the save, there is no Save button,
 * and the person makes many in a row (owner's decision, 2026-12-30, on #3452). A toast for each
 * would bury the screen, so a saved run says so in place: the screen shows the shared `SavedLine`
 * beside the choices, fed by the `savedInPlace` that `useWrite` answers for this kind alone.
 *
 * `toastWhen` is required and answers the toast for the saves that change more than the choice
 * pressed, or null. It reads only the answer and the request, so the reason is a fact the API
 * states (a picks save's `returnedToDraft`), never one a screen works out from before and after.
 *
 * It is used by: a game pick on a bracket, a pick'em week or a survivor week, with the tiebreaker
 * saved through the same operation (`contests/use-game-picks.ts`); a squares box claimed or
 * cleared (`contests/use-squares-board.ts`); a pick or an unpick in the selection room
 * (`contests/use-selection-state.ts`). A new user is a screen whose
 * every press on a choice saves; a form with a Save button is `apiWrite`.
 */
export function apiSaveOnPress<TAnswer, TRequest extends NamesItsPath>(
  mutationOf: GeneratedMutation<TAnswer, TRequest>,
  does: WriteEffects<TAnswer, TRequest> & { toastWhen: (answer: TAnswer, request: TRequest) => ToastMessage | null },
): ApiSaveOnPress<TAnswer, TRequest> {
  const { toastWhen, ...effects } = does;
  return { mutationOf, effects, saved: toastWhen, savesOnPress: true };
}

declare const madeByUseWrite: unique symbol;

/**
 * Whether the last save on a press landed: true from a saved run until the next run starts, and
 * never after a refused one. Only `useWrite` makes it and only `SavedLine` reads it, so a screen
 * cannot show "Saved" from a state of its own. `startedAt` orders the runs of every write on the
 * page: a choice that is two operations (claim and clear a box) has two writes and one line,
 * which shows the state of the write that ran last.
 */
export type SavedInPlace = { readonly isShown: boolean; readonly startedAt: number; readonly [madeByUseWrite]: true };

/** Counts runs across every write, so two writes behind one Saved line can be told apart by which ran last. */
let runsStarted = 0;

/**
 * How a run ended. A refusal and a failure to reach the API are both `saved: false`, with the
 * reason: the hook's `error` shows it in place, and `error` here is for a handler whose place is
 * gone by then (a row the refusal removed) or which puts it on the form's fields.
 */
export type WriteOutcome<TAnswer> = { saved: true; answer: TAnswer } | { saved: false; error: Error };

type Run<TAnswer, TRequest, TShown> = undefined extends TShown
  ? (request: TRequest) => Promise<WriteOutcome<TAnswer>>
  : (request: TRequest, shown: TShown) => Promise<WriteOutcome<TAnswer>>;

export type WriteAction<TAnswer, TRequest, TShown = undefined> = {
  /** Why the last run did not save, for the form, dialog or bar that shows it in place. Null otherwise. */
  error: Error | null;
  /** True from the press until the reads the write made stale are back, so a Save is not live again before its page changes. */
  isPending: boolean;
  /** Forgets the last run's failure: a dialog opened again starts clean. */
  reset: () => void;
  /**
   * Sends the request, built in the press handler from what the person sees. It never rejects:
   * what the screen does next (close, navigate, clear a draft) follows `await run(...)` on
   * `saved`. It answers as soon as the API does: by then the caches are filled, the reads are
   * marked stale and the confirmation is showing. It does not wait for the re-reads.
   */
  run: Run<TAnswer, TRequest, TShown>;
};

type Sent<TAnswer, TRequest, TShown> = { request: TRequest; shown: TShown; settle: (outcome: WriteOutcome<TAnswer>) => void };

/**
 * The one way a screen writes. It takes the write's definition and nothing else, so no function
 * of a render reaches the request, the cache or the confirmation. Each use has its own pending
 * state and error.
 */
export function useWrite<TAnswer, TRequest extends NamesItsPath>(
  write: ApiSaveOnPress<TAnswer, TRequest>,
): WriteAction<TAnswer, TRequest> & { savedInPlace: SavedInPlace };
export function useWrite<TAnswer, TRequest extends NamesItsPath, TShown = undefined>(
  write: ApiWrite<TAnswer, TRequest, TShown>,
): WriteAction<TAnswer, TRequest, TShown>;
export function useWrite<TAnswer, TRequest extends NamesItsPath, TShown = undefined>(
  write: ApiWrite<TAnswer, TRequest, TShown>,
): WriteAction<TAnswer, TRequest, TShown> & { savedInPlace: SavedInPlace } {
  const queryClient = useQueryClient();
  const options = useMemo((): UseMutationOptions<TAnswer, Error, Sent<TAnswer, TRequest, TShown>, (() => void) | undefined> => {
    const { effects, saved } = write;
    const send = write.mutationOf().mutationFn;
    const logger = getLogger().child({ feature: effects.log.feature });
    return {
      mutationFn: ({ request }, context) => {
        if (send === undefined) return Promise.reject(new Error(`${effects.log.action} has no generated mutation function`));
        return send(request, context);
      },
      onMutate: async ({ request }) => {
        logger.debug({ action: `${effects.log.action}.started`, data: idsOf(request) }, 'Write started');
        return effects.before?.(queryClient, request);
      },
      onSuccess: async (answer, { request, shown, settle }) => {
        logger.info({ action: `${effects.log.action}.succeeded`, data: idsOf(request) }, 'Write succeeded');
        let rereads: Promise<unknown> = Promise.resolve();
        try {
          for (const filled of effects.caches?.(answer, request, fillRead, mergeRead) ?? []) {
            // A read of it already in flight left before the write: its answer must not land on top.
            if ('data' in filled) {
              await queryClient.cancelQueries({ queryKey: filled.queryKey, exact: true });
              queryClient.setQueryData(filled.queryKey, filled.data);
            } else {
              await queryClient.cancelQueries({ queryKey: filled.queryKey });
              // A read not yet answered has nothing to merge into, and stays that way.
              queryClient.setQueriesData({ queryKey: filled.queryKey }, (current: unknown) => (current === undefined ? current : filled.next(current)));
            }
          }
          ({ rereads } = await markStale(queryClient, effects.invalidates(answer, request)));
          const toast = saved === null ? null : saved(answer, request, shown);
          if (toast !== null) showToast(toast);
        } catch (fault) {
          // The API saved it: a definition's own function failing does not make the write a failure.
          logger.error({ action: `${effects.log.action}.effectsFailed`, data: idsOf(request), err: fault }, 'A saved write could not finish its own follow-ups');
        } finally {
          // Whatever a definition's functions do, the press is always answered.
          settle({ saved: true, answer });
        }
        // The write stays pending until the reads are back, though `run` has answered.
        await rereads;
      },
      onError: async (error, { request, settle }, undo) => {
        const payload = { action: `${effects.log.action}.failed`, data: idsOf(request), err: error };
        // A refusal is the API's answer; anything else is a fault.
        if (error instanceof ApiError) logger.warn(payload, 'Write was refused');
        else logger.error(payload, 'Write failed unexpectedly');
        let rereads: Promise<unknown> = Promise.resolve();
        try {
          undo?.();
          ({ rereads } = await markStale(queryClient, effects.rereadsWhenRefused?.(request) ?? []));
        } catch (fault) {
          logger.error({ action: `${effects.log.action}.effectsFailed`, data: idsOf(request), err: fault }, 'A refused write could not finish its own follow-ups');
        } finally {
          // Whatever a definition's functions do, the press is always answered.
          settle({ saved: false, error });
        }
        await rereads;
      },
    };
  }, [queryClient, write]);

  const { error, isPending, isSuccess, mutate, reset } = useMutation(options);
  const [startedAt, setStartedAt] = useState(0);
  const run = useCallback(
    (request: TRequest, shown: TShown) => new Promise<WriteOutcome<TAnswer>>((settle) => {
      runsStarted += 1;
      setStartedAt(runsStarted);
      mutate({ request, shown, settle });
    }),
    [mutate],
  );

  // A mutation is a success from the run that saved until the next one starts, and never after a refusal.
  const savedInPlace = useMemo(() => ({ isShown: isSuccess, startedAt }) as SavedInPlace, [isSuccess, startedAt]);
  return { error, isPending, reset, run: run as Run<TAnswer, TRequest, TShown>, savedInPlace };
}
