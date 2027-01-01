/**
 * The contest tiebreaker migration (#2018, #368), in real Postgres: every template points at a
 * scoring configuration of its own, and the seeded templates carry today's tiebreakers by contest
 * type and their league's scoring family, never by name. The database refuses a range whose
 * lowest guess is above its highest, and a contest configuration keeps the tiebreaker it was
 * created with. No mocks.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { ContestType, ScoringFamily, TiebreakerKind, tiebreakerKindIsRead } from '@poolmaster/shared/domain';
import { integrationAdapters, asWriteRoute, cleanupTestData, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { contestOnEvents, contestTemplateId, writeFixtureConfiguration } from '../../support/contest-rows';
import { newScoringConfigurationId } from '../../support/scoring-configuration';
import { TEST_SCORING } from '../../support/scoring-fixtures';
import { testRules } from '../../support/rules-configuration';
import { typeDefinitionOf } from '../../support/contest-type-definitions';
import { scoringFamilyDefinitions } from '../../support/scoring-family-definitions';

beforeAll(async () => {
  await setupIntegrationTests();
  await cleanupTestData();
});
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

describe('the contest tiebreaker migration', () => {
  it('gives every seeded template a scoring configuration of its own', async () => {
    const templates = await getPrisma().contestConfigTemplate.findMany({ select: { scoringConfigurationId: true } });

    expect(templates.length).toBeGreaterThan(0);
    expect(new Set(templates.map((template) => template.scoringConfigurationId)).size).toBe(templates.length);
  });

  it('seeds the game total, 0 to 999, on every pick\'em and bracket template, the winning score to par, -40 to 10, on every other stroke-play template, and no tiebreaker elsewhere', async () => {
    const templates = await getPrisma().contestConfigTemplate.findMany({
      select: {
        contestType: true,
        sportLeague: { select: { scoringFamily: true } },
        scoringConfiguration: { select: { tiebreaker: { select: { kind: true, min: true, max: true } } } },
      },
    });

    const expected = (contestType: string, scoringFamily: string) => {
      if (contestType === ContestType.PICK_EM || contestType === ContestType.BRACKET) {
        return { kind: TiebreakerKind.GAME_TOTAL_POINTS, min: 0, max: 999 };
      }
      return scoringFamily === ScoringFamily.STROKE_PLAY ? { kind: TiebreakerKind.WINNING_SCORE_TO_PAR, min: -40, max: 10 } : null;
    };
    const mismatched = templates.filter((template) =>
      JSON.stringify(template.scoringConfiguration.tiebreaker) !== JSON.stringify(expected(template.contestType, template.sportLeague.scoringFamily)));

    expect(templates.some((template) => template.scoringConfiguration.tiebreaker?.kind === TiebreakerKind.GAME_TOTAL_POINTS)).toBe(true);
    expect(templates.some((template) => template.scoringConfiguration.tiebreaker?.kind === TiebreakerKind.WINNING_SCORE_TO_PAR)).toBe(true);
    expect(mismatched).toEqual([]);
    // Every seeded kind is one its contests' ranking reads, so creating a contest never refuses it.
    expect(templates.filter((template) => template.scoringConfiguration.tiebreaker !== null
      && !tiebreakerKindIsRead(template.scoringConfiguration.tiebreaker.kind, typeDefinitionOf(template.contestType), scoringFamilyDefinitions.definitionOf(template.sportLeague.scoringFamily)))).toEqual([]);
  });

  it('refuses a tiebreaker whose lowest guess is above its highest', async () => {
    const configurationId = await newScoringConfigurationId(getPrisma());

    await expect(getPrisma().contestScoringTiebreaker.create({
      data: { configurationId, kind: TiebreakerKind.GAME_TOTAL_POINTS, min: 10, max: 9 },
    })).rejects.toThrow();
  });

  it('stores a contest configuration with the tiebreaker it is created with, on a scoring configuration of its own, and reads it back', async () => {
    const prisma = getPrisma();
    const suffix = randomUUID().slice(0, 8);
    const league = await prisma.league.create({ data: { cupName: 'Test Cup', leagueCode: `TB${suffix.toUpperCase()}`, name: `Tiebreaker ${suffix}`, iconKey: 'TROPHY' } });
    const contest = await prisma.contest.create({
      data: { leagueId: league.id, ...(await contestOnEvents(prisma, [])), name: `Tiebreaker ${suffix}`, status: 'DRAFT', contestType: ContestType.PICK_EM },
    });
    const repository = integrationAdapters().contestConfigurations;
    const tiebreaker = { kind: TiebreakerKind.GAME_TOTAL_POINTS, min: 0, max: 999 };

    const created = await asWriteRoute(async () => writeFixtureConfiguration(getAppPrisma(), { contestId: contest.id, templateId: await contestTemplateId(prisma, contest.id), rules: testRules(ContestType.PICK_EM), scoring: TEST_SCORING }, tiebreaker));

    expect(created.tiebreaker).toEqual(tiebreaker);
    await expect(repository.findTiebreakerByContest(contest.id)).resolves.toEqual(tiebreaker);
  });
});
