/**
 * A status's declared moves as types (#3160). A lifecycle status has one transition table,
 * `as const satisfies StatusMoves<Status>`: each status keyed to the statuses it may move to. The
 * types here turn that table into the only argument its repository's `moveStatus` method takes,
 * so a move the table does not declare fails to compile, and a new status value with no row in
 * its table fails to compile too.
 */

/** A transition table: every status of `Status`, keyed to the statuses it may move to. */
export type StatusMoves<Status extends string> = Record<Status, readonly Status[]>;

/** Every status of the table whose row lists `To`: the statuses a move into `To` may start from. */
export type FromsInto<Table extends StatusMoves<string>, To extends keyof Table> = {
  [From in keyof Table]: To extends Table[From][number] ? From : never;
}[keyof Table];

/** One declared move into `To`: from any of the statuses whose row lists it, or a part of them. */
export interface StatusMove<Table extends StatusMoves<string>, To extends keyof Table> {
  to: To;
  from: readonly FromsInto<Table, To>[];
}

/** Any declared move of the table. A status nothing moves into (the initial one, often) has none. */
export type AnyStatusMove<Table extends StatusMoves<string>> = {
  [To in keyof Table]: [FromsInto<Table, To>] extends [never] ? never : StatusMove<Table, To>;
}[keyof Table];

/** The statuses whose row lists `to`, read from the table: the one computation of "may move into". */
export function fromsInto<const Table extends StatusMoves<string>, To extends keyof Table & string>(
  table: Table,
  to: To,
): readonly FromsInto<Table, To>[] {
  const froms: FromsInto<Table, To>[] = [];
  for (const from of Object.keys(table) as (keyof Table)[]) {
    // The row lists `to`, which is what `FromsInto` says of a status in the type.
    if (table[from]?.includes(to) === true) froms.push(from as FromsInto<Table, To>);
  }
  return froms;
}

/** Whether the table declares a move from `from` into `to`. */
export function isDeclaredStatusMove<Status extends string>(table: StatusMoves<Status>, from: Status, to: Status): boolean {
  return table[from].includes(to);
}

/** The move into `to` from every status the table declares it from. */
export function statusMoveTo<const Table extends StatusMoves<string>, To extends keyof Table & string>(
  table: Table,
  to: To,
): StatusMove<Table, To> {
  return { to, from: fromsInto(table, to) };
}

/**
 * The declared move from `from` into `to`, or null when the table declares none: how a caller that
 * holds both statuses only at run time (a status read from a row, a status a rule worked out)
 * builds the one argument `moveStatus` takes. A status moving to itself is no move, so it is null.
 */
export function declaredStatusMove<const Table extends StatusMoves<string>>(
  table: Table,
  from: keyof Table & string,
  to: keyof Table & string,
): AnyStatusMove<Table> | null {
  if (!isDeclaredStatusMove(table as StatusMoves<string>, from, to)) return null;
  // The table's row for `from` lists `to`, which is what `FromsInto` says of `from` in the type.
  const move: StatusMove<Table, typeof to> = { to, from: [from as FromsInto<Table, typeof to>] };
  return move as AnyStatusMove<Table>;
}
