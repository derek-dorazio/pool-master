import {
  useMutation,
  useMutationState,
  useQueryClient,
  type DataTag,
  type Mutation,
  type QueryClient,
  type QueryKey,
  type UseMutationOptions,
} from '@tanstack/react-query';
import { useCallback, useContext, useId, useMemo, useState } from 'react';
import { displayString } from '@poolmaster/contract/display-strings';
import { isApiErrorCode } from '@poolmaster/contract';
import { DeadLinkContext } from './dead-link';
import { ApiError, ApiUnexpectedAnswerError, errorCodeMessage, isDeadLink, isRefusal, type ExtractErrorMessageOptions } from './errors';
import { getLogger } from './logger';
import { showToast, type ToastMessage } from './toast-store';

/** What a generated `xMutation` is: a module-level function, so its request can only arrive as the variables. */
type GeneratedMutation<TAnswer, TRequest> = () => Pick<UseMutationOptions<TAnswer, never, TRequest>, 'mutationFn'>;

/**
 * A request as the generated SDK takes it; its path's ids are all of it that a log line carries.
 * `body` is named so a request with no path (join a league) counts as one.
 */
export type WriteRequest = { path?: object; body?: unknown };

/**
 * The ids a request's path names, for the log: the values under `id` and names ending in `Id`.
 * Nothing else in a path is logged, since a path can carry a value that works as a credential
 * (an invite link's join code), and nothing of the body or query ever is.
 */
function idsOf(request: WriteRequest): Record<string, unknown> {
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
type FillRead = <TData>(read: { queryKey: DataTag<QueryKey, TData, unknown> }, answer: NoInfer<TData>) => FilledRead;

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
type MergeRead = <TOptions extends { path?: object; query?: object }, TData>(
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
  readonly refused: WriteRefusedBy<TRequest, TShown>;
  readonly asks?: WriteAsks<TRequest, TShown>;
};

/**
 * The words for a run that did not save, when the API's refusal code has none of its own:
 * `fallback` is the sentence, `context` the screen's wording of a code (`extractErrorMessage`).
 * A code's own words always win. Left out or empty, the sentence is the shared "That did not go
 * through."; `useWrite` adds "Try again." itself when the API could not be reached or faulted.
 */
export type WriteRefused = Pick<ExtractErrorMessageOptions, 'context' | 'fallback' | 'values'>;

/**
 * A definition's refusal words: fixed, or worded for the press from its request and from what
 * the press showed (`shown`), the one channel a press's own display words travel by: the same
 * `(request, shown)` its `saved`, and its question's `title` and `sentence`, read (#4261). So a
 * refusal can name the team pressed or use the sport's word for a game, and a page still cannot
 * write a refusal sentence at the point of use.
 */
export type WriteRefusedBy<TRequest, TShown> = WriteRefused | ((request: TRequest, shown: TShown) => WriteRefused);

/**
 * A name the person types back before a write that cannot be taken back will run. It is a guard
 * for the person, not a check the API relies on.
 */
export type TypedName<TRequest, TShown> = {
  /** The field's label ("Type MASTERS"). */
  label: (request: TRequest, shown: TShown) => string;
  /** What must be typed: a name of the thing acted on that the screen already shows, never a fact about anything else. */
  expects: (request: TRequest, shown: TShown) => string;
};

/** Whether what was typed is the name asked for: spaces around it and letter case do not count. */
export function isTypedName(typed: string, expected: string): boolean {
  return typed.trim().toLowerCase() === expected.trim().toLowerCase();
}

type AsksCommon<TRequest, TShown> = {
  title: (request: TRequest, shown: TShown) => string;
  /** The word on the dialog's action: the verb itself ("Withdraw"), never "OK" or "Yes". Worded from the request only where one write has several outcomes ("Move to Free"). */
  confirmLabel: string | ((request: TRequest, shown: TShown) => string);
  /** `danger` for a write that destroys or removes. */
  tone?: 'default' | 'danger';
  /** The word on the way out, only where "Cancel" would read as the action itself ("Keep it" beside "Cancel invite"). */
  cancelLabel?: string;
  /** The action stays off until this name is typed back. For a delete that takes a whole league or account with it. */
  typed?: TypedName<TRequest, TShown>;
};

/** The fixed-sentence question. */
type AsksWithSentence<TRequest, TShown> = AsksCommon<TRequest, TShown> & {
  /** What will happen, as a fixed sentence. Only when it says more than the title, and never a fact beyond the thing's name. */
  sentence?: (request: TRequest, shown: TShown) => string;
  consequence?: undefined;
};

/** The question that reads what will happen from the API. */
type AsksWithConsequence<TRequest, TShown> = AsksCommon<TRequest, TShown> & {
  sentence?: undefined;
  /** Made with `askedConsequence`. */
  consequence: AskedConsequence<TRequest>;
};

/**
 * The question a write asks before it runs, for one that destroys, removes or cannot be undone.
 * It sits on the definition, so every piece that runs the write (a button, a menu row, a card's
 * dismiss) asks the same way and none can forget to.
 *
 * It has two shapes, and a definition picks one. The fixed sentence: a title, and a display
 * string that may name the thing acted on and states no other fact. The consequence: a question
 * that names a number, or anything besides the thing acted on (how many entries go, who loses
 * access, what still holds the action back), reads it from the API each time it opens and words
 * the answer's codes (#3300, #4261). Never count or word such a fact from what the page holds.
 */
export type WriteAsks<TRequest, TShown> = AsksWithSentence<TRequest, TShown> | AsksWithConsequence<TRequest, TShown>;

/** What a consequence says in the question. */
export type ConsequenceWords = {
  /** What will happen, as a sentence. */
  lead: string;
  /** Each thing the action takes with it or changes, one line each. */
  lines?: readonly string[];
  /** Why the action is not offered now, in the words of the read's own code. The question's action is then off, with this as its reason. */
  notOffered?: string;
};

/** A consequence's read: generated query options, with a `select` where the answer comes in an envelope. */
type ConsequenceRead<TConsequence> = { queryKey: QueryKey; queryFn?: unknown; select?: (answer: never) => TConsequence };

/** What the question does with a consequence. */
type ConsequenceParts<TRequest> = {
  read: (request: TRequest) => ConsequenceRead<unknown>;
  wordsOf: (consequence: unknown) => ConsequenceWords;
  requestWith: (request: TRequest, consequence: unknown) => TRequest;
};

/**
 * A consequence as a question holds it. Opaque: `askedConsequence` makes one and nothing else
 * can, and only the shared question reads its parts (`consequenceParts`).
 */
class Consequence<TRequest> {
  readonly #parts: ConsequenceParts<TRequest>;

  constructor(parts: ConsequenceParts<TRequest>) {
    this.#parts = parts;
  }

  static partsOf<TRequest>(consequence: Consequence<TRequest>): ConsequenceParts<TRequest> {
    return consequence.#parts;
  }
}

export type AskedConsequence<TRequest> = Consequence<TRequest>;

/**
 * Pairs an action's consequence read with its words, for `asks.consequence`. Called once, at
 * module level, beside the write's definition. `read` answers the generated query options of the
 * read that says what the action will do; `words` is pure and words every code the read can
 * answer. `confirms` is only for a route that needs the shown value sent back with the request
 * (a removal the API confirms by its count).
 */
export function askedConsequence<TRequest, TConsequence>(parts: {
  read: (request: TRequest) => ConsequenceRead<TConsequence>;
  words: (consequence: TConsequence) => ConsequenceWords;
  confirms?: (request: TRequest, consequence: TConsequence) => TRequest;
}): AskedConsequence<TRequest> {
  const { confirms, read, words } = parts;
  // The read and its two readers were typed together just above; the question hands the read's data straight back.
  return new Consequence<TRequest>({
    read,
    wordsOf: (consequence) => words(consequence as TConsequence),
    requestWith: (request, consequence) => (confirms === undefined ? request : confirms(request, consequence as TConsequence)),
  });
}

/** The parts of a consequence, for the shared question alone. */
export function consequenceParts<TRequest>(consequence: AskedConsequence<TRequest>): ConsequenceParts<TRequest> {
  return Consequence.partsOf(consequence);
}

/** A write that asks first. `DeleteButton` and `RemoveButton` take only these. */
export type ApiWriteThatAsks<TAnswer, TRequest, TShown = undefined> = ApiWrite<TAnswer, TRequest, TShown> & {
  readonly asks: WriteAsks<TRequest, TShown>;
};

/** The confirmation of a save whose definition names none: the one shared "Saved". */
const savedByDefault = (): ToastMessage => ({ title: displayString('page.shared.writeSaved'), tone: 'success' });

/** What a definition says of its own refusals and its question; each has a shared default. */
type WriteWords<TRequest, TShown> = { refused?: WriteRefusedBy<TRequest, TShown>; asks?: WriteAsks<TRequest, TShown> };

/** A save on a press, as `apiSaveOnPress` defines it. `useWrite` answers its `savedInPlace` only for this kind. */
export type ApiSaveOnPress<TAnswer, TRequest, TShown = undefined> = ApiWrite<TAnswer, TRequest, TShown> & { readonly savesOnPress: true };

/** What `apiWrite` takes: the write's effects, and its words where the shared ones are wrong. */
type SaveDoes<TAnswer, TRequest, TShown> = WriteEffects<TAnswer, TRequest> & WriteWords<TRequest, TShown> & {
  saved?: (answer: TAnswer, request: TRequest, shown: TShown) => ToastMessage;
};

/**
 * Defines a save: a write whose success the person is told about. Called once, at module level in
 * the feature's hook file, with the operation's generated mutation. Every function it takes sees
 * only the answer and the request, so nothing of a render can ride in (#3613). Every save
 * confirms and every refusal has words (#3452, `rules/ux-rules.md` §3 *Save, Submit and Cancel*):
 * a definition that names neither gets the shared "Saved" and "That did not go through.", and neither can be set to nothing (#4236).
 *
 * `saved` answers the toast; a delete says "Deleted" itself. `refused` is the sentence for a
 * refusal whose code has no words. `asks` is the question a one-way write puts first.
 * Where its words need what neither the request nor the answer carries
 * (the name of the entry withdrawn), type its third parameter and each press hands that over:
 * `run(request, { entryName })`. Display values only; it reaches nothing else.
 */
export function apiWrite<TAnswer, TRequest extends WriteRequest, TShown = undefined>(
  mutationOf: GeneratedMutation<TAnswer, TRequest>,
  does: SaveDoes<TAnswer, TRequest, TShown> & { asks: WriteAsks<TRequest, TShown> },
): ApiWriteThatAsks<TAnswer, TRequest, TShown>;
export function apiWrite<TAnswer, TRequest extends WriteRequest, TShown = undefined>(
  mutationOf: GeneratedMutation<TAnswer, TRequest>,
  does: SaveDoes<TAnswer, TRequest, TShown>,
): ApiWrite<TAnswer, TRequest, TShown>;
export function apiWrite<TAnswer, TRequest extends WriteRequest, TShown = undefined>(
  mutationOf: GeneratedMutation<TAnswer, TRequest>,
  does: SaveDoes<TAnswer, TRequest, TShown>,
): ApiWrite<TAnswer, TRequest, TShown> {
  const { asks, refused = {}, saved = savedByDefault, ...effects } = does;
  return { mutationOf, effects, saved, refused, asks };
}

/**
 * The definition a form holds when it saves nothing and only goes to an address (`FormDialog`'s
 * `goes`). It is never run: running it is a mistake, and rejects.
 */
export function nothingWritten<TAnswer, TRequest extends WriteRequest>(): ApiWrite<TAnswer, TRequest> {
  const mutationOf: GeneratedMutation<TAnswer, TRequest> = () => ({ mutationFn: () => Promise.reject(new Error('A form that only goes writes nothing.')) });
  return { mutationOf, effects: { invalidates: () => [], log: { feature: 'shared-form', action: 'form.goes' } }, saved: null, refused: {} };
}

/**
 * Defines a step: a write whose result is a page, so it says nothing of its own. There are
 * seven: sign in, sign out, the token refresh, an unsubscribe link, forgot password, reset
 * password and undo email change. A save is never a step, and nothing in the types stops one
 * being written as a step, so an eighth step is a review trigger (`rules/react-ui-rules.md` §4
 * *Writes*).
 */
export function apiStep<TAnswer, TRequest extends WriteRequest>(
  mutationOf: GeneratedMutation<TAnswer, TRequest>,
  does: WriteEffects<TAnswer, TRequest> & Pick<WriteWords<TRequest, undefined>, 'refused'>,
): ApiWrite<TAnswer, TRequest> {
  const { refused = {}, ...effects } = does;
  return { mutationOf, effects, saved: null, refused };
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
 * It is used by: a game pick on a bracket, a pick'em week or a survivor week
 * (`contests/use-game-picks.ts`); a pick or an unpick on a
 * tier's row in the selection room (`contests/use-selection-state.ts`); and a setting flipped by the
 * shared `Switch`, which takes no other kind and shows the `SavedLine` itself. A new user is a
 * screen whose every press on a choice saves; a form with a Save button is `apiWrite`.
 */
export function apiSaveOnPress<TAnswer, TRequest extends WriteRequest, TShown = undefined>(
  mutationOf: GeneratedMutation<TAnswer, TRequest>,
  does: WriteEffects<TAnswer, TRequest> & { refused?: WriteRefusedBy<TRequest, TShown> } & {
    /**
     * Required for this kind: a save on a press is over when the API answers, before any
     * re-read, so the reads its choices show are filled from the answer here. A fact only a
     * re-read would bring belongs on the answer.
     */
    caches: NonNullable<WriteEffects<TAnswer, TRequest>['caches']>;
    toastWhen: (answer: TAnswer, request: TRequest) => ToastMessage | null;
  },
): ApiSaveOnPress<TAnswer, TRequest, TShown> {
  const { refused = {}, toastWhen, ...effects } = does;
  return { mutationOf, effects, saved: toastWhen, refused, savesOnPress: true };
}

/**
 * A definition's refusal words for one press. A function that throws is logged and leaves the
 * shared words: whatever a definition's functions do, the press is answered and the page stands.
 */
function wordsOf<TRequest, TShown>(by: WriteRefusedBy<TRequest, TShown>, request: TRequest, shown: TShown): WriteRefused {
  if (typeof by !== 'function') return by;
  try {
    return by(request, shown);
  } catch (fault) {
    getLogger().child({ feature: 'api-writes' }).error({ action: 'write.refusalWordsFailed', err: fault }, "A write's refusal words could not be worked out");
    return {};
  }
}

/**
 * A run that did not save, in words. The API's refusal code has words of its own, and they win.
 * Otherwise it is the definition's sentence, or the shared "That did not go through.". "Try
 * again." follows only when trying again can help: the API could not be reached or its
 * answer was not a refusal (`isRefusal`, by the error's kind). A refusal is never worth a second press. The browser's own
 * words for a failed request ("Failed to fetch") are never shown.
 */
function refusalWords<TRequest, TShown>(error: Error, by: WriteRefusedBy<TRequest, TShown>, request: TRequest, shown: TShown): string {
  const refused = wordsOf(by, request, shown);
  // The API answered 2xx with no body: the write may have been saved, so it keeps its own words and never says "did not go through".
  if (error instanceof ApiUnexpectedAnswerError) return error.message;
  if (error instanceof ApiError && error.code !== undefined && isApiErrorCode(error.code)) return errorCodeMessage(error.code, refused);
  const sentence = refused.fallback === undefined || refused.fallback === '' ? displayString('page.shared.writeRefused') : refused.fallback;
  return isRefusal(error) ? sentence : displayString('page.shared.writeFailedTryAgain', { sentence });
}

declare const madeByUseWrite: unique symbol;

/**
 * Whether the last save on a press landed: true from a saved run until the next run starts, and
 * never after a refused one. Only `useWrite` makes it and only `SavedLine` reads it, so a screen
 * cannot show "Saved" from a state of its own.
 */
export type SavedInPlace = { readonly isShown: boolean; readonly [madeByUseWrite]: true };

/**
 * How a run ended. A refusal and a failure to reach the API are both `saved: false`, with the
 * reason: the hook's `error` shows it in place, and `error` here is for a handler whose place is
 * gone by then (a row the refusal removed) or which puts it on the form's fields. `refusal` is
 * the same reason in words, for a shared piece that says it in the app-level message.
 */
export type WriteOutcome<TAnswer> =
  | { saved: true; answer: TAnswer }
  /** `isSaidByPage`: the page around the press turns into its dead-link state, so the piece says nothing of its own. */
  | { saved: false; error: Error; refusal: string; isSaidByPage?: true };

type Run<TAnswer, TRequest, TShown> = undefined extends TShown
  ? (request: TRequest) => Promise<WriteOutcome<TAnswer>>
  : (request: TRequest, shown: TShown) => Promise<WriteOutcome<TAnswer>>;

export type WriteAction<TAnswer, TRequest, TShown = undefined> = {
  /** Why the last run did not save, for the form, dialog or bar that shows it in place. Null otherwise. */
  error: Error | null;
  /**
   * Why the last run did not save, in words: the refusal code's own, else the definition's
   * `refused` sentence, else the shared one. Null otherwise. The shared pieces show this.
   */
  refusal: string | null;
  /**
   * True from the press until the reads the write made stale are back, so a Save is not live
   * again before its page changes. For a save on a press, true only until the API answers: what
   * the choices show comes from the answer (`caches`), and a fact only a re-read would bring
   * belongs on the answer. A refused save on a press still waits for its re-reads.
   */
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
export function useWrite<TAnswer, TRequest extends WriteRequest, TShown = undefined>(
  write: ApiSaveOnPress<TAnswer, TRequest, TShown>,
): WriteAction<TAnswer, TRequest, TShown> & { savedInPlace: SavedInPlace };
export function useWrite<TAnswer, TRequest extends WriteRequest, TShown = undefined>(
  write: ApiWrite<TAnswer, TRequest, TShown>,
): WriteAction<TAnswer, TRequest, TShown>;
export function useWrite<TAnswer, TRequest extends WriteRequest, TShown = undefined>(
  write: ApiWrite<TAnswer, TRequest, TShown>,
): WriteAction<TAnswer, TRequest, TShown> & { savedInPlace: SavedInPlace } {
  return useWriteAs(write, useId());
}

/** `useWrite`, each of its runs marked with the definition it is of and the place (`runner`) that ran it. */
function useWriteAs<TAnswer, TRequest extends WriteRequest, TShown>(
  write: ApiWrite<TAnswer, TRequest, TShown>,
  runner: string,
): WriteAction<TAnswer, TRequest, TShown> & { savedInPlace: SavedInPlace } {
  const queryClient = useQueryClient();
  const onDeadLink = useContext(DeadLinkContext);
  const options = useMemo((): UseMutationOptions<TAnswer, Error, Sent<TAnswer, TRequest, TShown>, (() => void) | undefined> => {
    const { effects, saved } = write;
    const send = write.mutationOf().mutationFn;
    const logger = getLogger().child({ feature: effects.log.feature });
    return {
      meta: { write, runner },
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
        // The write stays pending until the reads are back, though `run` has answered. A save on a
        // press is over when the API answers: its answer already filled the reads the choices
        // show, so the next press is not kept waiting for a re-read that runs behind it.
        if (!('savesOnPress' in write)) await rereads;
      },
      onError: async (error, { request, shown, settle }, undo) => {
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
          const saysDeadLink = onDeadLink !== null && isDeadLink(error);
          settle({ saved: false, error, refusal: refusalWords(error, write.refused, request, shown), ...(saysDeadLink ? { isSaidByPage: true } : {}) });
          if (saysDeadLink) onDeadLink();
        }
        await rereads;
      },
    };
  }, [onDeadLink, queryClient, runner, write]);

  const { error, isPending, isSuccess, mutate, reset, variables } = useMutation(options);
  const run = useCallback(
    (request: TRequest, shown: TShown) => new Promise<WriteOutcome<TAnswer>>((settle) => {
      mutate({ request, shown, settle });
    }),
    [mutate],
  );

  // A mutation is a success from the run that saved until the next one starts, and never after a refusal.
  const savedInPlace = useMemo(() => ({ isShown: isSuccess }) as SavedInPlace, [isSuccess]);
  // The failed run's own request and shown words: `variables` is the last run's, which is the one `error` is of.
  const refusal = error === null ? null : refusalWords(error, write.refused, variables.request, variables.shown);
  return { error, isPending, refusal, reset, run: run as Run<TAnswer, TRequest, TShown>, savedInPlace };
}

/** What a group of writes is made of; any `ApiWrite` is one. */
type WaitingWrite = { readonly effects: { readonly log: { readonly action: string } } };

/** The writes each grouped write waits with, itself among them. A write in no group waits only with its own runs. */
const groupOf = new WeakMap<WaitingWrite, ReadonlySet<WaitingWrite>>();

/**
 * Names the writes that wait for each other: one of them runs at a time. While one runs, a shared
 * piece either holds a press on another (the `Switch`, the Submit) or takes it and sends it in
 * turn (the pick choice). A pick, its unpick, the Submit that must not pass a pick on its way and
 * the card's save are one group (architecture ruling on #4252). Call it once, at module level,
 * beside the definitions; nothing lists the writes at a point of use, since the group is found
 * from any member. A write is in at most one group, so a second membership is refused here.
 */
export function writesThatWait(first: WaitingWrite, second: WaitingWrite, ...rest: readonly WaitingWrite[]): void {
  const group: ReadonlySet<WaitingWrite> = new Set([first, second, ...rest]);
  for (const write of group) {
    if (groupOf.has(write)) throw new Error(`${write.effects.log.action} already waits with a group of writes; a write is in at most one`);
    groupOf.set(write, group);
  }
}

/**
 * The writes a write waits with, as one value that every member answers alike: the key by which
 * the pieces that share a group share anything else (the one refusal message).
 */
export function waitsWith(write: WaitingWrite): object {
  const group = groupOf.get(write) ?? new Set([write]);
  // A write in no group is a group of one, kept so it answers the same value each time.
  if (!groupOf.has(write)) groupOf.set(write, group);
  return group;
}

/** The runs of a write and of every write it waits with: the one reader of "the runs of this group". */
function runsWaitedOn(write: WaitingWrite) {
  const group = waitsWith(write) as ReadonlySet<unknown>;
  return { predicate: (mutation: Mutation) => group.has(mutation.meta?.['write']) };
}

/**
 * Whether any write of the group is on its way, for the feature hook of a card whose button is
 * not yet a shared piece that waits by itself (the pick screens' Name and submit card).
 */
export function useIsWaitedOn(write: WaitingWrite): boolean {
  const filters = useMemo(() => runsWaitedOn(write), [write]);
  return useMutationState({ filters, select: ({ state }) => state.status === 'pending' }).some(Boolean);
}

/**
 * Which run the group started last, from any place on the page, as a number that only grows; 0
 * before the first. For what must give way when the group's next run starts: a refusal a pick
 * choice or a pick screen's own save shows is taken away by the next run of any write in the
 * group. A refusal shown by a piece that does not read this (a Submit's own) is not.
 */
export function useLatestRunOf(write: WaitingWrite): number {
  const filters = useMemo(() => runsWaitedOn(write), [write]);
  // Oldest first.
  return useMutationState({ filters, select: ({ mutationId }) => mutationId }).at(-1) ?? 0;
}

/**
 * Where a write's group stands, for a shared piece that runs one write among others that wait
 * with it (`Button` given its action; a Submit among its picks): whether any run of the group is
 * on its way, the same asked at the instant of a press that comes before the last one has
 * rendered, and the group's latest run. A write in no group is a group of one. For `shared/ui`
 * only: a screen gives the piece its write and names the group once, with `writesThatWait`.
 */
export function useWaitingGroupOf(write: WaitingWrite): {
  isWaitedOn: boolean;
  isAnyRunning: () => boolean;
  latestRun: number;
  /** The group's latest run at this instant, for a refusal that lands before the run that caused it has rendered. */
  latestRunNow: () => number;
} {
  const queryClient = useQueryClient();
  const filters = useMemo(() => runsWaitedOn(write), [write]);
  const isWaitedOn = useIsWaitedOn(write);
  const latestRun = useLatestRunOf(write);
  return useMemo(() => ({
    isWaitedOn,
    isAnyRunning: () => queryClient.isMutating(filters) > 0,
    latestRun,
    // Oldest first.
    latestRunNow: () => queryClient.getMutationCache().findAll(filters).at(-1)?.mutationId ?? 0,
  }), [filters, isWaitedOn, latestRun, queryClient]);
}

/**
 * The one "Saved" of a group of saves on a press: shown when the last save on a press the group
 * ran, from any place on the page, landed; cleared when the next starts, and never after a
 * refusal. Runs from before the line was put on the page do not count, so a page opened again
 * starts with no "Saved". For the shared piece that draws the group's `SavedLine`.
 */
export function useSavedInPlaceOf<TAnswer, TRequest, TShown>(write: ApiSaveOnPress<TAnswer, TRequest, TShown>): SavedInPlace {
  const queryClient = useQueryClient();
  const filters = useMemo(() => runsWaitedOn(write), [write]);
  const [lastRunBefore] = useState(() => queryClient.getMutationCache().getAll().at(-1)?.mutationId ?? 0);
  // Oldest first.
  const saves = useMutationState({
    filters,
    select: ({ meta, mutationId, state }) => ({
      isCounted: mutationId > lastRunBefore && (meta?.['write'] as { savesOnPress?: boolean } | undefined)?.savesOnPress === true,
      isSaved: state.status === 'success',
    }),
  }).filter((run) => run.isCounted);
  const isShown = saves.at(-1)?.isSaved === true;
  return useMemo(() => ({ isShown }) as SavedInPlace, [isShown]);
}

/** A save on a press that shares its group with others on the page, and knows about their runs. */
export type SharedSaveOnPress<TAnswer, TRequest, TShown = undefined> = WriteAction<TAnswer, TRequest, TShown> & {
  savedInPlace: SavedInPlace;
  /** Another place's run of the group is on its way, so this one waits. */
  isHeld: boolean;
  /** The last run of the group to start was this place's own, so its "Saved" is the one to show. */
  isLatest: boolean;
  /** Whether a press now would run this definition: false for the instant a piece is between two definitions of its group. */
  isFor: (write: ApiSaveOnPress<TAnswer, TRequest, TShown>) => boolean;
  /** Whether any run of the group is on its way at this instant, for a press that comes before the last one has rendered. */
  isAnyRunning: () => boolean;
  /** The run the group started last, at this instant, as `useLatestRunOf` numbers them: for a run that finishes after its place has left the page. */
  latestRunNow: () => number;
};

/**
 * `useWrite` for a shared piece that several of stand on a page, each running a save on a press
 * (the `Switch`, the pick choice): one saves at a time, with no group for a page to forget
 * (architecture rulings on #4254 and #4252). The pieces that wait for each other are those given
 * the same definition, and those whose definitions `writesThatWait` names together.
 *
 * Runs belong together by the identity of the definition object, which is why a definition is
 * made once at module level. One made while rendering would match nothing and hold nothing, so it
 * is refused. A piece may be given another definition of the same group from one render to the
 * next (a row that picks with one operation and unpicks with another); it finishes a run with the
 * definition that started it. For `shared/ui` only: a screen gives the piece its write.
 */
export function useSharedSaveOnPress<TAnswer, TRequest extends WriteRequest, TShown = undefined>(
  write: ApiSaveOnPress<TAnswer, TRequest, TShown>,
): SharedSaveOnPress<TAnswer, TRequest, TShown> {
  const [inUse, setInUse] = useState(write);
  // A piece may move between the definitions of its own group (a row picks with one and unpicks with another), and nowhere else.
  if (inUse !== write && waitsWith(inUse) !== waitsWith(write)) {
    throw new Error(`${write.effects.log.action} is defined while rendering; define the write once, at module level`);
  }

  const queryClient = useQueryClient();
  const runner = useId();
  const own = useWriteAs(inUse, runner);
  // The definition a run started with finishes it: the piece takes up its new one once that run is over.
  if (inUse !== write && !own.isPending) setInUse(write);
  const ofThisGroup = useMemo(() => runsWaitedOn(write), [write]);
  // Oldest first.
  const runs = useMutationState({
    filters: ofThisGroup,
    select: ({ meta, state }) => ({ isOwn: meta?.['runner'] === runner, isRunning: state.status === 'pending' }),
  });
  return {
    ...own,
    isFor: (asked) => asked === inUse,
    isHeld: runs.some((run) => run.isRunning && !run.isOwn),
    isLatest: runs.at(-1)?.isOwn === true,
    isAnyRunning: () => queryClient.isMutating(ofThisGroup) > 0,
    latestRunNow: () => queryClient.getMutationCache().findAll(ofThisGroup).at(-1)?.mutationId ?? 0,
  };
}
