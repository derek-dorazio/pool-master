import { getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { recordStatements } from '../statement-log';
import { RULES_CONFIGURATION_INCLUDE } from '../../../packages/core-api/src/adapters/contest-rules-rows';

// Prisma's relationJoins preview makes `join` the default for every read; the clients the app and
// its tests build keep loading each relation with its own statement, and a read joins only when it
// asks to (#2544).

beforeAll(() => setupIntegrationTests());
afterAll(() => teardownIntegrationTests());

const templateWithRules = { include: { rulesConfiguration: { include: RULES_CONFIGURATION_INCLUDE } } } as const;
const selects = (statements: ReadonlyArray<{ sql: string }>) => statements.filter(({ sql }) => /^\s*SELECT\b/i.test(sql)).length;

describe('separateRelationLoads', () => {
  it('loads a template\'s rules and each rules shape\'s settings with a statement each by default, and as one joined statement when the read asks to join', async () => {
    const separate = await recordStatements(() => getPrisma().contestConfigTemplate.findFirstOrThrow(templateWithRules));
    const joined = await recordStatements(() => getPrisma().contestConfigTemplate.findFirstOrThrow({ ...templateWithRules, relationLoadStrategy: 'join' }));

    // The template, its rules configuration and the six settings tables (one per rules shape).
    expect(selects(separate.statements)).toBe(8);
    expect(selects(joined.statements)).toBe(1);
    expect(joined.result).toEqual(separate.result);
  });
});
