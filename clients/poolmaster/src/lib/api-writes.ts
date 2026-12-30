import {
  useMutation,
  useQueryClient,
  type DataTag,
  type QueryClient,
  type QueryKey,
  type UseMutationOptions,
} from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';
import { ApiError } from './errors';
import { getLogger } from './logger';
import { refreshAfterWrite } from './mutation-hooks';
import { showToast, type ToastMessage } from './toast-store';

/** What a generated `xMutation` is: a module-level function, so its request can only arrive as the variables. */
type GeneratedMutation<TAnswer, TRequest> = () => Pick<UseMutationOptions<TAnswer, never, TRequest>, 'mutationFn'>;

/** The ids a request names, which is all of a request that a log line carries. */
type NamesItsPath = { path?: object };

/** One read's cache entry filled with a write's answer. Made only by the `fill` handed to `caches`. */
type FilledRead = { readonly queryKey: QueryKey; readonly data: unknown };

/**
 * Fills a read with a write's answer. It takes the read's generated options, so it compiles only
 * when the answer is that read's own data: an answer is never reshaped to fit a cache.
 */
type FillRead = <TData>(read: { queryKey: DataTag<QueryKey, TData, unknown> }, answer: NoInfer<TData>) => FilledRead;

const fillRead: FillRead = (read, answer) => ({ queryKey: read.queryKey, data: answer });

type WriteEffects<TAnswer, TRequest> = {
  /**
   * The reads the write makes stale, from its answer and its request: `readsOf` over generated
   * keys, or a feature's named list of them (`rules/react-ui-rules.md` §4). Never a key by hand.
   */
  invalidates: (answer: TAnswer, request: TRequest) => readonly QueryKey[];
  /** The reads the answer is the whole data of, each filled with `fill(xOptions(...), answer)`. */
  caches?: (answer: TAnswer, request: TRequest, fill: FillRead) => readonly FilledRead[];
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
  readonly saved: ((answer: TAnswer, request: TRequest, shown: TShown) => ToastMessage) | null;
};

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
 * Defines a step: a write whose result is the next page, so it says nothing of its own. There
 * are four: sign in, sign out, the token refresh, and an unsubscribe link. A save is never a
 * step, and nothing in the types stops one being written as a step, so a fifth step is a review
 * trigger (`rules/react-ui-rules.md` §4 *Writes*).
 */
export function apiStep<TAnswer, TRequest extends NamesItsPath>(
  mutationOf: GeneratedMutation<TAnswer, TRequest>,
  does: WriteEffects<TAnswer, TRequest>,
): ApiWrite<TAnswer, TRequest> {
  return { mutationOf, effects: does, saved: null };
}

/** How a run ended. A refusal and a failure to reach the API are both `saved: false`, with the reason in `error`. */
export type WriteOutcome<TAnswer> = { saved: true; answer: TAnswer } | { saved: false };

type Run<TAnswer, TRequest, TShown> = undefined extends TShown
  ? (request: TRequest) => Promise<WriteOutcome<TAnswer>>
  : (request: TRequest, shown: TShown) => Promise<WriteOutcome<TAnswer>>;

export type WriteAction<TAnswer, TRequest, TShown = undefined> = {
  /** Why the last run did not save, for the form, dialog or bar that shows it in place. Null otherwise. */
  error: Error | null;
  isPending: boolean;
  /** Forgets the last run's failure: a dialog opened again starts clean. */
  reset: () => void;
  /**
   * Sends the request, built in the press handler from what the person sees. It never rejects:
   * what the screen does next (close, navigate, clear a draft) follows `await run(...)` on
   * `saved`. By then the reads are refreshed and the confirmation is showing.
   */
  run: Run<TAnswer, TRequest, TShown>;
};

type Sent<TRequest, TShown> = { request: TRequest; shown: TShown };

/**
 * The one way a screen writes. It takes the write's definition and nothing else, so no function
 * of a render reaches the request, the cache or the confirmation. Each use has its own pending
 * state and error.
 */
export function useWrite<TAnswer, TRequest extends NamesItsPath, TShown = undefined>(
  write: ApiWrite<TAnswer, TRequest, TShown>,
): WriteAction<TAnswer, TRequest, TShown> {
  const queryClient = useQueryClient();
  const options = useMemo((): UseMutationOptions<TAnswer, Error, Sent<TRequest, TShown>, (() => void) | undefined> => {
    const { effects, saved } = write;
    const send = write.mutationOf().mutationFn;
    const logger = getLogger().child({ feature: effects.log.feature });
    const named = (request: TRequest) => ({ data: { ...request.path } });
    return {
      mutationFn: ({ request }, context) => {
        if (send === undefined) return Promise.reject(new Error(`${effects.log.action} has no generated mutation function`));
        return send(request, context);
      },
      onMutate: async ({ request }) => {
        logger.debug({ action: `${effects.log.action}.started`, ...named(request) }, 'Write started');
        return effects.before?.(queryClient, request);
      },
      onSuccess: async (answer, { request, shown }) => {
        logger.info({ action: `${effects.log.action}.succeeded`, ...named(request) }, 'Write succeeded');
        for (const filled of effects.caches?.(answer, request, fillRead) ?? []) {
          queryClient.setQueryData(filled.queryKey, filled.data);
        }
        await refreshAfterWrite(queryClient, effects.invalidates(answer, request));
        if (saved !== null) showToast(saved(answer, request, shown));
      },
      onError: async (error, { request }, undo) => {
        const payload = { action: `${effects.log.action}.failed`, ...named(request), err: error };
        // A refusal is the API's answer; anything else is a fault.
        if (error instanceof ApiError) logger.warn(payload, 'Write was refused');
        else logger.error(payload, 'Write failed unexpectedly');
        undo?.();
        await refreshAfterWrite(queryClient, effects.rereadsWhenRefused?.(request) ?? []);
      },
    };
  }, [queryClient, write]);

  const { error, isPending, mutateAsync, reset } = useMutation(options);
  const run = useCallback(
    (request: TRequest, shown: TShown) => mutateAsync({ request, shown }).then(
      (answer): WriteOutcome<TAnswer> => ({ saved: true, answer }),
      (): WriteOutcome<TAnswer> => ({ saved: false }),
    ),
    [mutateAsync],
  );

  return { error, isPending, reset, run: run as Run<TAnswer, TRequest, TShown> };
}
