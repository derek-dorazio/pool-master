import { skipToken, type QueryKey } from '@tanstack/react-query';

/**
 * Every cached read of one API operation, or only those asked with the path or query values
 * given: `readsOf(listCupsQueryKey, { path: { id: leagueId } })` is the league's cups of every
 * year. What a write lists under `invalidates`. The key function is the generated one, so a
 * renamed or removed operation stops compiling here.
 */
export function readsOf<TOptions extends { path?: object; query?: object }>(
  queryKeyOf: (options: TOptions) => QueryKey,
  asked: { path?: Partial<TOptions['path']>; query?: Partial<TOptions['query']> } = {},
): QueryKey {
  // The generated key holds whatever path and query it is handed, so a part of them makes a key
  // every fuller one matches.
  return queryKeyOf(asked as TOptions);
}

/**
 * Options that must name something (a path or a query value). A read that can be asked with
 * nothing has no waiting state, and its bare key is a real read's key, so it does not compile here.
 */
type NamesSomething<TOptions> = object extends TOptions ? never : unknown;

/**
 * The generated options of a read once everything it asks with is known, and until then the same
 * read waiting: no request and no data. Pass null while an id or a year is still loading.
 */
export function readWhenKnown<TOptions extends object, TRead extends { queryFn?: unknown }>(
  optionsOf: ((options: TOptions) => TRead) & NamesSomething<TOptions>,
  options: TOptions | null,
): TRead {
  return options === null ? { ...optionsOf({} as TOptions), queryFn: skipToken } : optionsOf(options);
}
