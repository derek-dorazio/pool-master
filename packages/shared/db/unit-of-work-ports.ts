/**
 * One unit of work (#3005, `rules/architecture-rules.md` §5 *What shares a transaction*): the writes
 * made inside `run` commit together when it resolves and roll back when it rejects. Repositories
 * join the open unit of work on their own, so services and jobs never pass a transaction around.
 *
 * Write routes and job handlers already run in one. A service or job takes this port only where it
 * must keep an outside call (a provider fetch, an email send) out of its unit of work, commit a
 * long piece of work batch by batch, or undo one step a domain rule refuses while the rest of the
 * unit carries on (`runOrUndo`).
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
   * Runs `work` as one step of the open unit of work so that a throw from it undoes only that step
   * (a savepoint), and the unit carries on once the caller answers the throw: for a step a domain
   * rule may refuse after it began writing, whose refusal the rest of the unit records (a field
   * sync's games, refused, beside the field it keeps). The undone step's after-commit hooks and
   * remembered reads go with it. The caller catches only the typed domain refusal and re-throws
   * everything else; the step waits on no provider or other network call; never two at once in one
   * unit. Throws with no unit open: it undoes a step of one, and a write route or job always has one
   * (`rules/architecture-rules.md` §5 *What shares a transaction*).
   */
  runOrUndo<T>(work: () => Promise<T>): Promise<T>;
}
