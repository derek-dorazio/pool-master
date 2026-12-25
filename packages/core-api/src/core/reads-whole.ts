import { Prisma } from '@prisma/client';

/**
 * A root admin read that answers with every row of a table on purpose (#2825): a grid the owner
 * decided loads whole and filters in the browser (Derek, 2026-11-18). The decision lives on the
 * route as data, beside its access, and nowhere else: the auth guard writes it into the API
 * document (`x-reads-whole` and a sentence of the description), and the integration index check
 * excuses a whole read of `table` only in statements this route's requests send. A table bounded
 * by design says so on its model instead (`/// Bounded:`), for every read of it.
 */
export interface ReadsWhole {
  /** The table read whole: a model's table, as the schema maps it. */
  readonly table: string;
  /** Why it is read whole, citing the decision, as one sentence that reads on its own in the API document. */
  readonly why: string;
}

/** Every model's table, as the schema maps it: the only tables a route may declare it reads whole. */
const MODEL_TABLES: ReadonlySet<string> = new Set(Prisma.dmmf.datamodel.models.map((model) => model.dbName ?? model.name));

/** The sentence a route that reads a table whole adds to its description, generated from its declaration (#2825). */
export function readsWholeSentence({ table, why }: ReadsWhole): string {
  return `It reads every row of ${table} on purpose: ${why}`;
}

/** What a route that declares a whole read is: its methods, and whether only a root admin may call it. */
export interface ReadsWholeRoute {
  readonly label: string;
  readonly methods: readonly string[];
  readonly rootAdminOnly: boolean;
}

/**
 * Why the app must not start with this declaration, or null when it may (#2825). Only a read a
 * root admin alone may call declares one: a job or a sweep has no route, and a member's read is
 * fixed, so this can never become a list of excused reads. Its table is a model's table, never
 * a free string, and it says why.
 */
export function readsWholeRefusal(readsWhole: ReadsWhole, route: ReadsWholeRoute): string | null {
  if (route.methods.some((method) => method !== 'GET' && method !== 'HEAD')) {
    return `${route.label} declares it reads ${readsWhole.table} whole, but it is not a GET: only a root admin's read may (#2825).`;
  }
  if (!route.rootAdminOnly) {
    return `${route.label} declares it reads ${readsWhole.table} whole, but others than a root admin may call it: fix the read instead (#2825).`;
  }
  if (!MODEL_TABLES.has(readsWhole.table)) {
    return `${route.label} declares it reads ${readsWhole.table} whole, which is no model's table (#2825).`;
  }
  if (readsWhole.why.trim() === '') {
    return `${route.label} declares it reads ${readsWhole.table} whole with no reason: cite the decision (#2825).`;
  }
  return null;
}
