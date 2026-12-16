/**
 * One unit of work (#3005, `rules/architecture-rules.md` §5 *What shares a transaction*): the writes
 * made inside `run` commit together when it resolves and roll back when it rejects. Repositories
 * join the open unit of work on their own, so services and jobs never pass a transaction around.
 *
 * Write routes and job handlers already run in one. A service or job takes this port only where it
 * must keep an outside call (a provider fetch, an email send) out of its unit of work, or commit a
 * long piece of work batch by batch.
 */
export interface UnitOfWork {
  /** Runs `work` as one unit of work, or as part of the open one. */
  run<T>(work: () => Promise<T>): Promise<T>;
  /**
   * Runs `work` as a unit of work of its own that commits now, even inside an open one: for a
   * write others must see at once (a job's lease renewal), whatever the open unit of work does.
   */
  runApart<T>(work: () => Promise<T>): Promise<T>;
  /**
   * Runs `work` as part of the open unit of work so that a throw from it undoes only its own writes
   * (a savepoint), and the unit carries on once the caller answers the throw: for a step a domain
   * rule may refuse after it began writing, whose refusal the rest of the unit records (a field
   * sync's games, refused, beside the field it keeps). With none open, as `run`.
   */
  runOrUndo<T>(work: () => Promise<T>): Promise<T>;
}
