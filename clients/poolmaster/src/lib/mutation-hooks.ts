import {
  useMutation as useTanStackMutation,
  useQueryClient,
  type InvalidateQueryFilters,
  type MutationFunctionContext,
  type QueryClient,
  type QueryKey,
  type UseMutationOptions,
  type UseMutationResult,
} from '@tanstack/react-query';
import { useLayoutEffect, useMemo, useRef } from 'react';

type MutationInvalidates<TData, TVariables, TContext> =
  | readonly QueryKey[]
  | ((
    data: TData,
    variables: TVariables,
    context: TContext | undefined,
  ) => readonly QueryKey[] | Promise<readonly QueryKey[]>);

type UseInvalidatingMutationOptions<TData, TError, TVariables, TContext> =
  UseMutationOptions<TData, TError, TVariables, TContext> & {
    invalidates: MutationInvalidates<TData, TVariables, TContext>;
  };

async function resolveInvalidates<TData, TVariables, TContext>(
  invalidates: MutationInvalidates<TData, TVariables, TContext>,
  data: TData,
  variables: TVariables,
  context: TContext | undefined,
): Promise<readonly QueryKey[]> {
  if (typeof invalidates === 'function') {
    return invalidates(data, variables, context);
  }

  return invalidates;
}

/**
 * Marks the reads under `queryKeys` stale after a write, so each reads again now (on screen) or
 * when its page mounts. A read already in flight is cancelled first: it may have reached the
 * server before the write, and invalidating alone lets its answer land as fresh, so a page that
 * mounts meanwhile joins that read instead of starting its own and the saved row never shows.
 * `refetchType: 'none'` only marks them stale, for a page that already shows what the write changed.
 */
export async function refreshAfterWrite(
  queryClient: QueryClient,
  queryKeys: readonly QueryKey[],
  options: Pick<InvalidateQueryFilters, 'refetchType'> = {},
): Promise<void> {
  await Promise.all(
    queryKeys.map(async (queryKey) => {
      await queryClient.cancelQueries({ queryKey });
      await queryClient.invalidateQueries({ queryKey, ...options });
    }),
  );
}

/** The options TanStack takes as they are: all but `invalidates` and the functions read through the ref. */
function withoutRuns<TData, TError, TVariables, TContext>({
  invalidates: _invalidates, mutationFn: _mutationFn, onMutate: _onMutate, onSuccess: _onSuccess, onError: _onError, onSettled: _onSettled, ...rest
}: UseInvalidatingMutationOptions<TData, TError, TVariables, TContext>): UseMutationOptions<TData, TError, TVariables, TContext> {
  return rest;
}

/**
 * TanStack Query's `useMutation` (5.108) hands a render's options to its observer in a passive
 * effect (`useEffect`), so a press landing after a commit and before that commit's passive effects
 * runs the previous render's `mutationFn` and callbacks (#3533, #3613). A commit from a press has
 * its passive effects flushed at once, but one from arriving data does not. This wrapper keeps the
 * latest committed options in a ref written in a layout effect, which runs inside the commit before
 * any press can land, and hands TanStack stable functions that read it. Delete the ref once
 * TanStack applies options in the commit itself, or once every mutation takes its request in its
 * variables from generated mutation options (#3274), so no function closes over a render.
 */
export function useInvalidatingMutation<
  TData = unknown,
  TError = Error,
  TVariables = void,
  TContext = unknown,
>(
  options: UseInvalidatingMutationOptions<TData, TError, TVariables, TContext>,
): UseMutationResult<TData, TError, TVariables, TContext> {
  const queryClient = useQueryClient();
  const latest = useRef(options);
  useLayoutEffect(() => {
    latest.current = options;
  });

  const { mutationFn, onMutate, onError, onSettled } = options;
  const runs = useMemo(() => ({
    mutationFn: (variables: TVariables, context: MutationFunctionContext): Promise<TData> => {
      const current = latest.current.mutationFn;
      if (current === undefined) return Promise.reject(new Error('useInvalidatingMutation needs a mutationFn'));
      return current(variables, context);
    },
    onMutate: (variables: TVariables, context: MutationFunctionContext): TContext | Promise<TContext> => {
      const current = latest.current.onMutate;
      // Only handed to TanStack while the render has one; a later commit that drops it answers no
      // context, as TanStack itself does for a mutation with none.
      return current === undefined ? (undefined as TContext) : current(variables, context);
    },
    onError: (...args: Parameters<NonNullable<typeof onError>>) => latest.current.onError?.(...args),
    onSettled: (...args: Parameters<NonNullable<typeof onSettled>>) => latest.current.onSettled?.(...args),
    onSuccess: async (...args: Parameters<NonNullable<UseMutationOptions<TData, TError, TVariables, TContext>['onSuccess']>>) => {
      const { onSuccess, invalidates } = latest.current;
      await onSuccess?.(...args);
      const [data, variables, context] = args;
      const queryKeys = await resolveInvalidates(invalidates, data, variables, context);

      if (queryKeys.length === 0) {
        return;
      }

      await refreshAfterWrite(queryClient, queryKeys);
    },
  }), [queryClient]);

  return useTanStackMutation<TData, TError, TVariables, TContext>({
    ...withoutRuns(options),
    onSuccess: runs.onSuccess,
    ...(mutationFn === undefined ? {} : { mutationFn: runs.mutationFn }),
    ...(onMutate === undefined ? {} : { onMutate: runs.onMutate }),
    ...(onError === undefined ? {} : { onError: runs.onError }),
    ...(onSettled === undefined ? {} : { onSettled: runs.onSettled }),
  });
}
