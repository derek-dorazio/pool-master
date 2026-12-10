/**
 * A repository's contract suite: one set of cases, run against its Postgres adapter and against
 * the in-memory fake that service tests use in its place (rules/testing-rules.md §2 *In-memory
 * fakes*). A fake that picks or orders rows re-implements the adapter's query, and a service test
 * on it passes on the fake's version, so the same cases, with the same expectations, run on both:
 * when the fake filters differently from the real query, one side fails.
 *
 * A case reaches its target only through the world it is handed: the port under test, and the
 * seeding the target offers (rows written through Prisma for Postgres, the fake's own helpers for
 * the fake). A case never asks which target it is on, so no expectation can differ between them.
 * `scripts/check-fake-contracts.mjs` fails a filtering method of a fake that no case names as
 * `<Port>.<method>`.
 */

/** Builds one target's world for a case: a fresh fake, or a repository over the cleaned database. */
export interface RepositoryContractTargets<World> {
  postgres: () => World | Promise<World>;
  inMemory: () => World | Promise<World>;
}

/**
 * Describes `<port> contract` with every case declared by `cases` run once against each target.
 * The file still sets up and tears down the integration database itself (`setupIntegrationTests`),
 * and cleans its own rows in the Postgres builder or an `afterEach`.
 */
export function describeRepositoryContract<World>(
  port: string,
  targets: RepositoryContractTargets<World>,
  cases: (world: () => World) => void,
): void {
  describe(`${port} contract`, () => {
    for (const [target, build] of [['Postgres', targets.postgres], ['in-memory fake', targets.inMemory]] as const) {
      describe(`against ${target}`, () => {
        let current: World | null = null;
        beforeEach(async () => {
          current = await build();
        });
        afterEach(() => {
          current = null;
        });
        cases(() => {
          if (current === null) throw new Error(`The ${port} contract world is built before each case`);
          return current;
        });
      });
    }
  });
}
