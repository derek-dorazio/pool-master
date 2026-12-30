/**
 * The client an adapter holds has no raw statements (#3154, rules/service-rules.md §5 *Prisma and
 * Persistence*): each case below is a call an adapter could try, and the compiler refuses it. The
 * cases are checked when the tests are type-checked (`npm run typecheck:tests`); removing a
 * `@ts-expect-error` line makes that check fail.
 */
import type { Prisma, PrismaClient } from '@prisma/client';
import type { OwnedClient, RepositoryClient, RepositoryTransactionClient } from '../../../packages/core-api/src/core/repository-client';
import type { ContestConfigurationRows, TemplateConfigurationRows } from '../../../packages/core-api/src/adapters/configuration-rows';
import type { ContestClient, TemplateClient } from '../../../packages/core-api/src/composition/model-owners';
import type { AppDatabase } from '../../../packages/core-api/src/core/unit-of-work';

describe('RepositoryClient', () => {
  it('refuses at compile time each raw statement name on an adapter\'s client', () => {
    // @ts-expect-error An adapter reads through the query API or asks the lock code: no $queryRaw.
    const queryRaw: keyof RepositoryClient = '$queryRaw';
    // @ts-expect-error No $executeRaw.
    const executeRaw: keyof RepositoryClient = '$executeRaw';
    // @ts-expect-error No $queryRawUnsafe.
    const queryRawUnsafe: keyof RepositoryClient = '$queryRawUnsafe';
    // @ts-expect-error No $executeRawUnsafe.
    const executeRawUnsafe: keyof RepositoryClient = '$executeRawUnsafe';
    expect([queryRaw, executeRaw, queryRawUnsafe, executeRawUnsafe]).toHaveLength(4);
  });

  it('refuses at compile time $extends on an adapter\'s client, whose extended client would have the raw statements again', () => {
    // @ts-expect-error No $extends: only the holders of the full client extend it.
    const extend: keyof RepositoryClient = '$extends';
    expect(extend).toBe('$extends');
  });

  it('refuses at compile time each raw statement name inside a $transaction callback, where a lock used to be written', () => {
    const attempts = (client: RepositoryClient) => client.$transaction(async (tx) => {
      // @ts-expect-error The callback's transaction client has no $queryRaw either.
      const queryRaw: keyof typeof tx = '$queryRaw';
      // @ts-expect-error Nor $executeRaw.
      const executeRaw: keyof typeof tx = '$executeRaw';
      // @ts-expect-error Nor $queryRawUnsafe.
      const queryRawUnsafe: keyof typeof tx = '$queryRawUnsafe';
      // @ts-expect-error Nor $executeRawUnsafe.
      const executeRawUnsafe: keyof typeof tx = '$executeRawUnsafe';
      await tx.league.count();
      return [queryRaw, executeRaw, queryRawUnsafe, executeRawUnsafe];
    });
    expect(attempts).toHaveLength(1);
  });

  it('refuses at compile time a raw statement name on a transaction client handed to an adapter\'s helper', () => {
    // @ts-expect-error A helper typed by the adapter's transaction client has no $queryRaw.
    const queryRaw: keyof RepositoryTransactionClient = '$queryRaw';
    expect(queryRaw).toBe('$queryRaw');
  });

  it('refuses at compile time a plain Prisma client, which would let a write through outside a unit of work', () => {
    // @ts-expect-error Only the client `unitOfWorkClient` makes is the app's client.
    const unguarded = (plain: PrismaClient): RepositoryClient => plain;
    expect(unguarded).toBeInstanceOf(Function);
  });

  it('refuses at compile time a plain Prisma client as an owner\'s narrowed client too', () => {
    // @ts-expect-error The narrowed client keeps the mark only `unitOfWorkClient` gives.
    const unguarded = (plain: PrismaClient): OwnedClient<'SportEvent'> => plain;
    expect(unguarded).toBeInstanceOf(Function);
  });

  it('refuses at compile time a nested write into another owner\'s table, on the client and in a transaction, and takes a same-owner nested write and a foreign key id', () => {
    type EventsTables = 'SportEvent' | 'SportEventRound' | 'SportEventParticipant';
    const writes = (owned: OwnedClient<EventsTables>) => [
      // @ts-expect-error A nested update of another owner's row (the participant's) is no data of this owner's write.
      owned.sportEventParticipant.update({ where: { id: 'row' }, data: { participant: { update: { name: 'x' } } } }),
      // @ts-expect-error Nor is connecting one: the row names it by id.
      owned.sportEventParticipant.update({ where: { id: 'row' }, data: { participant: { connect: { id: 'participant' } } } }),
      // @ts-expect-error Nor one reached through an owned row's own nested write.
      owned.sportEventRound.update({ where: { id: 'round' }, data: { sportEvent: { update: { sportLeague: { update: { name: 'x' } } } } } }),
      // @ts-expect-error Nor inside a transaction's callback.
      owned.$transaction((tx) => tx.sportEventParticipant.update({ where: { id: 'row' }, data: { participant: { update: { name: 'x' } } } })),
      owned.sportEventParticipant.update({ where: { id: 'row' }, data: { participantId: 'participant' } }),
      owned.sportEventRound.update({ where: { id: 'round' }, data: { sportEvent: { update: { name: 'x' } } } }),
    ];
    const selected = (owned: OwnedClient<EventsTables>) => owned.sportEventRound.update({ where: { id: 'round' }, data: { roundNumber: 2 }, select: { roundNumber: true } });
    const roundNumber = async (owned: OwnedClient<EventsTables>): Promise<number> => (await selected(owned)).roundNumber;
    expect([writes, roundNumber]).toHaveLength(2);
  });

  it('refuses at compile time a template write from contest code, a contest write from template code, and either side\'s own write of the rules and scoring rows they share (#4044)', () => {
    // @ts-expect-error Contest code has no template table.
    const templateTable: keyof ContestClient = 'contestConfigTemplate';
    // @ts-expect-error Nor the shared rules table: its writer (`ContestConfigurationRows`) has it.
    const sharedRules: keyof ContestClient = 'contestRulesConfiguration';
    // @ts-expect-error Template code has no contest configuration table.
    const contestTable: keyof TemplateClient = 'contestConfiguration';
    // @ts-expect-error Nor the shared scoring table: its writer (`TemplateConfigurationRows`) has it.
    const sharedScoring: keyof TemplateClient = 'contestScoringConfiguration';
    const writes = (contest: ContestClient, template: TemplateClient) => [
      // @ts-expect-error Contest code takes no nested write into a contest's template.
      contest.contestConfiguration.update({ where: { id: 'configuration' }, data: { template: { update: { name: 'x' } } } }),
      // @ts-expect-error Template code takes no nested write into a contest made from the template.
      template.contestConfigTemplate.update({ where: { id: 'template' }, data: { configurations: { deleteMany: {} } } }),
      contest.contestConfiguration.update({ where: { id: 'configuration' }, data: { maxEntriesPerSquad: 2 } }),
      template.contestConfigTemplate.update({ where: { id: 'template' }, data: { name: 'x' } }),
    ];
    // The compiler works out each answer: were one side's writer to pass for the other's, `false` would not compile.
    const templateWriterPasses: TemplateConfigurationRows extends ContestConfigurationRows ? true : false = false;
    const contestWriterPasses: ContestConfigurationRows extends TemplateConfigurationRows ? true : false = false;
    expect([templateTable, sharedRules, contestTable, sharedScoring, templateWriterPasses, contestWriterPasses]).toHaveLength(6);
    expect(writes).toBeInstanceOf(Function);
  });

  it('refuses at compile time a misspelt argument and select with include on an owner\'s write, as the full client does', () => {
    const writes = (owned: OwnedClient<'SportEvent' | 'SportEventRound'>) => [
      // @ts-expect-error `were` is no argument of updateMany: the write would change every row.
      owned.sportEvent.updateMany({ were: { id: 'event' }, data: { name: 'x' } }),
      // @ts-expect-error `skipDuplicate` is no argument of createMany (`skipDuplicates` is).
      owned.sportEventRound.createMany({ data: [], skipDuplicate: true }),
      // @ts-expect-error A write answers with a select or an include, never both.
      owned.sportEvent.update({ where: { id: 'event' }, data: {}, select: { id: true }, include: { roundSchedule: true } }),
      owned.sportEventRound.createMany({ data: [], skipDuplicates: true }),
    ];
    expect(writes).toBeInstanceOf(Function);
  });

  it('takes the app\'s full client and a full transaction client with no cast, and keeps each query\'s result type in both $transaction forms', () => {
    const narrowed = (full: AppDatabase): RepositoryClient => full;
    const narrowedTransaction = (full: Prisma.TransactionClient): RepositoryTransactionClient => full;
    const batch = async (client: RepositoryClient): Promise<[number, { id: string } | null]> =>
      client.$transaction([client.league.count(), client.league.findFirst({ select: { id: true } })]);
    const callback = (client: RepositoryClient): Promise<number> => client.$transaction((tx) => tx.league.count());
    expect([narrowed, narrowedTransaction, batch, callback].map((each) => each.length)).toEqual([1, 1, 1, 1]);
  });
});
