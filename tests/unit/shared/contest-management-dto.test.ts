import { expect } from '@jest/globals';
import {
  ContestConfigTemplateDtoSchema,
  ContestConfigurationDtoSchema,
  ContestConfigurationRequestSchema,
  ContestManagementResponseSchema,
  CONTEST_CONFIGURATION_REQUIRED,
  CreateContestRequestSchema,
  ListContestConfigTemplatesQuerySchema,
} from '../../../packages/shared/dto';
import { contestScoringBounds } from '@poolmaster/shared/domain';
import { buildContestManagementDetailDto } from '../../factories';

describe('contest-management dto schemas', () => {
  it('accepts a create carrying a configuration and no template', () => {
    const parsed = CreateContestRequestSchema.parse({
      name: 'Masters Pick 6',
      sportEventIds: ['11111111-1111-4111-8111-111111111111'],
      contestType: 'TIERED',
      configuration: {
        maxEntriesPerSquad: 3,
        contestType: 'TIERED',
        picksPerTier: 1,
        countedScores: 4,
      },
    });

    expect(parsed.configuration).toMatchObject({ contestType: 'TIERED', picksPerTier: 1 });
    expect(parsed.templateId).toBeUndefined();
  });

  it('refuses pick\'em rules that name no mode, and rules whose mode is not STRAIGHT_UP or CONFIDENCE', () => {
    expect(ContestConfigurationRequestSchema.safeParse({ contestType: 'PICK_EM' }).success).toBe(false);
    expect(ContestConfigurationRequestSchema.safeParse({ contestType: 'PICK_EM', mode: 'SPREAD' }).success).toBe(false);
  });

  it('accepts survivor rules of 1 or 2 lives, or none named, and refuses 0, 3 or a fraction', () => {
    const lives = (value: unknown) => ContestConfigurationRequestSchema.safeParse({ contestType: 'SURVIVOR', lives: value, maxEntriesPerSquad: null }).success;
    expect(lives(1)).toBe(true);
    expect(lives(2)).toBe(true);
    expect(lives(undefined)).toBe(true);
    expect(lives(0)).toBe(false);
    expect(lives(3)).toBe(false);
    expect(lives(1.5)).toBe(false);
  });

  it('accepts a PREDICTION create with confidence pick\'em rules and its correct-pick scoring, keeping the mode and the pick basis', () => {
    const scoring = { scoringDefinition: 'CORRECT_PICK', settings: { pointsPerWin: 2, pickBasis: 'AGAINST_THE_SPREAD' } } as const;
    const parsed = CreateContestRequestSchema.parse({
      name: 'Week 1 confidence',
      sportEventIds: ['11111111-1111-4111-8111-111111111111'],
      contestType: 'PICK_EM',
      configuration: { contestType: 'PICK_EM', mode: 'CONFIDENCE', maxEntriesPerSquad: null, scoring },
    });

    expect(parsed.configuration).toEqual({ contestType: 'PICK_EM', mode: 'CONFIDENCE', maxEntriesPerSquad: null, scoring });
  });

  it('keeps no spread flag in pick\'em rules: whether a pool is against the spread is its scoring\'s pick basis', () => {
    expect(CreateContestRequestSchema.parse({
      name: 'Week 1 confidence',
      sportEventIds: ['11111111-1111-4111-8111-111111111111'],
      contestType: 'PICK_EM',
      configuration: { contestType: 'PICK_EM', mode: 'CONFIDENCE', maxEntriesPerSquad: null, againstTheSpread: true },
    }).configuration).toEqual({ contestType: 'PICK_EM', mode: 'CONFIDENCE', maxEntriesPerSquad: null });
  });

  it.each([
    ['no correct-pick settings', { scoringDefinition: 'CORRECT_PICK', settings: null }],
    ['a correct pick scoring nothing', { scoringDefinition: 'CORRECT_PICK', settings: { pointsPerWin: 0, pickBasis: 'STRAIGHT_UP' } }],
    ['an unknown pick basis', { scoringDefinition: 'CORRECT_PICK', settings: { pointsPerWin: 1, pickBasis: 'MONEYLINE' } }],
  ])('refuses pick\'em scoring with %s', (_label, scoring) => {
    expect(CreateContestRequestSchema.safeParse({
      name: 'Week 1 confidence',
      sportEventIds: ['11111111-1111-4111-8111-111111111111'],
      contestType: 'PICK_EM',
      configuration: { contestType: 'PICK_EM', mode: 'CONFIDENCE', scoring },
    }).success).toBe(false);
  });

  it('accepts a create naming a template and no configuration', () => {
    const parsed = CreateContestRequestSchema.parse({
      name: 'Masters Template Contest',
      sportEventIds: ['11111111-1111-4111-8111-111111111111'],
      contestType: 'TIERED',
      templateId: '11111111-1111-4111-8111-111111111111',
    });

    expect(parsed.templateId).toBe('11111111-1111-4111-8111-111111111111');
  });

  // #245 — the one structural rule JSON Schema cannot carry: at least one of the two.
  it('refuses a create naming neither a template nor a configuration, with the documented code', () => {
    const result = CreateContestRequestSchema.safeParse({
      name: 'Empty',
      sportEventIds: ['11111111-1111-4111-8111-111111111111'],
      contestType: 'TIERED',
    });

    expect(result.success).toBe(false);
    expect(result.error?.issues).toEqual([
      expect.objectContaining({
        code: 'custom',
        params: expect.objectContaining({ code: CONTEST_CONFIGURATION_REQUIRED }),
      }),
    ]);
  });

  it('refuses a create whose contest type is not one of the enum\'s values', () => {
    expect(
      CreateContestRequestSchema.safeParse({
        name: 'Last man standing',
        sportEventIds: ['11111111-1111-4111-8111-111111111111'],
        contestType: 'LAST_MAN_STANDING',
        templateId: '11111111-1111-4111-8111-111111111111',
      }).success,
    ).toBe(false);
  });

  it('accepts budget rules of a roster size and counted scores, dropping a salary cap the commissioner may not set', () => {
    const parsed = ContestConfigurationRequestSchema.parse({
      contestType: 'BUDGET_PICK',
      rosterSize: 6,
      countedScores: 4,
      maxEntriesPerSquad: null,
      salaryCap: 1_000_000,
    });

    expect(parsed).toEqual({ contestType: 'BUDGET_PICK', rosterSize: 6, countedScores: 4, maxEntriesPerSquad: null });
  });

  it('refuses a budget roster above twelve golfers', () => {
    expect(ContestConfigurationRequestSchema.safeParse({ contestType: 'BUDGET_PICK', rosterSize: 13, countedScores: 4 }).success)
      .toBe(false);
  });

  it('accepts template list query params and template dto payloads', () => {
    const query = ListContestConfigTemplatesQuerySchema.parse({
      sportLeagueId: '22222222-2222-4222-8222-222222222222',
      slotDefinitionIds: ['33333333-3333-4333-8333-333333333333'],
    });
    expect(query.slotDefinitionIds).toEqual(['33333333-3333-4333-8333-333333333333']);
    expect(query.sportLeagueId).toBe('22222222-2222-4222-8222-222222222222');

    const template = ContestConfigTemplateDtoSchema.parse({
      id: '11111111-1111-4111-8111-111111111111',
      sportLeagueId: '22222222-2222-4222-8222-222222222222',
      coverageMode: 'ONE_SLOT',
      slots: [{
        id: '33333333-3333-4333-8333-333333333333', key: 'MASTERS', name: 'Masters', slotKind: 'TOURNAMENT', weekNumber: null,
        sportLeagueCompetitionId: '44444444-4444-4444-8444-444444444444', competitionCode: 'REGULAR', competitionOrderIndex: 1, phase: 'REGULAR', matchFormat: 'FIELD',
      }],
      contestFormat: 'ROSTER',
      contestType: 'TIERED',
      templateKey: 'golf-tiered-pick-6',
      name: 'Select one from each tier, 4 count',
      description: 'Default golf tiered template',
      sortOrder: 1,
      isDefault: true,
      active: true,
      rulesLimits: { rosterSizeMax: 10, picksPerEntryMax: 5, maxSquaresPerEntryMax: 10, livesMax: 2, rankedTopNMax: null },
      fixedEntryLimit: null,
      scoringBounds: contestScoringBounds(),
      byeCountsAsWin: true,
      configuration: {
        maxEntriesPerSquad: 1,
        contestType: 'TIERED',
        scoring: { scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings: { unplayedRoundToPar: 8 } },
        picksPerTier: 1,
        countedScores: 4,
        tierSource: 'ODDS',
        tierGeneration: {
          defaultTierSize: 10,
        },
        tiers: [
          {
            tierKey: 'A',
            pickCount: 1,
            startPosition: 1,
            endPosition: 10,
          },
        ],
        cutRule: {
          type: 'FIXED_SCORE',
          fixedScore: 80,
        },
        playoffHandling: 'EXCLUDE_PLAYOFF_HOLES',
        displayScoring: 'TO_PAR',
      },
      tiebreaker: { kind: 'WINNING_SCORE_TO_PAR', min: -30, max: 10 },
    });

    expect(template.name).toContain('Select one');
    expect(template.tiebreaker).toEqual({ kind: 'WINNING_SCORE_TO_PAR', min: -30, max: 10 });
    // Every template is one sport league's: one with no league is not a template the API answers.
    expect(ContestConfigTemplateDtoSchema.safeParse({ ...template, sportLeagueId: null }).success).toBe(false);
  });

  it('answers a survivor\'s rules with its lives and team reuse always there, while a request may leave either out', () => {
    const survivor = { contestType: 'SURVIVOR', maxEntriesPerSquad: 1 };
    const stored = { id: 'configuration-1', contestId: 'contest-1', ...survivor, scoring: { scoringDefinition: 'CORRECT_PICK' } };

    expect(ContestConfigurationDtoSchema.safeParse({ ...stored, lives: 2, reuseTeamsOnceAllUsed: false }).success).toBe(true);
    expect(ContestConfigurationDtoSchema.safeParse({ ...stored, lives: 2 }).success).toBe(false);
    expect(ContestConfigurationDtoSchema.safeParse({ ...stored, reuseTeamsOnceAllUsed: false }).success).toBe(false);
    expect(ContestConfigurationRequestSchema.safeParse(survivor).success).toBe(true);
  });

  it('answers a pick\'em\'s rules with its ranked top N always there (null for every game), while a request may leave it out', () => {
    const pickEm = { contestType: 'PICK_EM', mode: 'STRAIGHT_UP', maxEntriesPerSquad: 1 };
    const stored = { id: 'configuration-1', contestId: 'contest-1', ...pickEm, scoring: { scoringDefinition: 'CORRECT_PICK', settings: { pointsPerWin: 1, pickBasis: 'STRAIGHT_UP' } } };

    expect(ContestConfigurationDtoSchema.safeParse({ ...stored, rankedTopN: null }).success).toBe(true);
    expect(ContestConfigurationDtoSchema.safeParse({ ...stored, rankedTopN: 25 }).success).toBe(true);
    expect(ContestConfigurationDtoSchema.safeParse(stored).success).toBe(false);
    expect(ContestConfigurationRequestSchema.safeParse(pickEm).success).toBe(true);
  });

  it('answers each contest type\'s configuration with the scoring of its own kind only, so a pairing the model forbids does not parse (#3379)', () => {
    const stored = { id: 'configuration-1', contestId: 'contest-1', maxEntriesPerSquad: 1 };
    const golf = { scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings: { unplayedRoundToPar: 8 } };
    const knockout = { scoringDefinition: 'KNOCKOUT_ROUND_POINTS', settings: { pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 0 } };
    const correctPick = { scoringDefinition: 'CORRECT_PICK', settings: { pointsPerWin: 1, pickBasis: 'STRAIGHT_UP' } };
    const tiered = { ...stored, contestType: 'TIERED', picksPerTier: 1, countedScores: 4 };
    const bracket = { ...stored, contestType: 'BRACKET' };
    const pickEm = { ...stored, contestType: 'PICK_EM', mode: 'STRAIGHT_UP', rankedTopN: null };
    const survivor = { ...stored, contestType: 'SURVIVOR', lives: 1, reuseTeamsOnceAllUsed: true };
    const squares = { ...stored, contestType: 'SQUARES', maxSquaresPerEntry: 10 };

    // Each type with its own kind of scoring.
    expect(ContestConfigurationDtoSchema.safeParse({ ...tiered, scoring: golf }).success).toBe(true);
    expect(ContestConfigurationDtoSchema.safeParse({ ...tiered, scoring: knockout }).success).toBe(true);
    expect(ContestConfigurationDtoSchema.safeParse({ ...bracket, scoring: knockout }).success).toBe(true);
    expect(ContestConfigurationDtoSchema.safeParse({ ...pickEm, scoring: correctPick }).success).toBe(true);
    expect(ContestConfigurationDtoSchema.safeParse({ ...survivor, scoring: { scoringDefinition: 'CORRECT_PICK' } }).success).toBe(true);
    expect(ContestConfigurationDtoSchema.safeParse({ ...squares, scoring: { scoringDefinition: 'SQUARES_PERIOD_WIN' } }).success).toBe(true);

    // Never another type's, and never none.
    expect(ContestConfigurationDtoSchema.safeParse({ ...bracket, scoring: golf }).success).toBe(false);
    expect(ContestConfigurationDtoSchema.safeParse({ ...tiered, scoring: correctPick }).success).toBe(false);
    expect(ContestConfigurationDtoSchema.safeParse({ ...pickEm, scoring: { scoringDefinition: 'CORRECT_PICK' } }).success).toBe(false);
    expect(ContestConfigurationDtoSchema.safeParse({ ...pickEm, scoring: knockout }).success).toBe(false);
    expect(ContestConfigurationDtoSchema.safeParse({ ...squares, scoring: correctPick }).success).toBe(false);
    expect(ContestConfigurationDtoSchema.safeParse(tiered).success).toBe(false);
  });

  // pool-master-41t — the commissioner management detail echoes the linked
  // event's effective tiers read-only (plans/124 §4.6/§5.3).
  it('accepts a management detail response carrying each event\'s read-only effectiveTiers echo', () => {
    const parsed = ContestManagementResponseSchema.parse({
      contest: {
        id: 'contest-1',
        leagueId: 'league-1',
        name: 'Masters Pick 6',
        status: 'OPEN',
        salaryCap: null,
        openBlockedBy: null,
        squadsYetToEnter: [{ squadId: "11111111-1111-4111-8111-111111111111", name: "Absent Ants", hasUnsubmittedEntry: false }],
        canEditRules: false,
        canChangeCoverage: false,
        canChangeBoxLimit: false,
        picksByTier: true,
        tierCount: 1,
        rosterSize: 1,
        byeCountsAsWin: true,
        rulesLimits: { rosterSizeMax: 10, picksPerEntryMax: 5, maxSquaresPerEntryMax: 10, livesMax: 2, rankedTopNMax: null },
        fixedEntryLimit: null,
        cupWeight: 'NORMAL',
        tiebreaker: null,
        scoringBounds: contestScoringBounds(),
        configuration: {
          id: 'config-1',
          contestId: 'contest-1',
          maxEntriesPerSquad: 1,
          contestType: 'TIERED',
          picksPerTier: 1,
          countedScores: 4,
          scoring: { scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings: { unplayedRoundToPar: 8 } },
        },
        sportEvents: [{
          sportEventId: '11111111-1111-4111-8111-111111111111',
          effectiveTiers: [
          {
            tierKey: 'tier-1',
            tierNumber: 1,
            assignments: [
              {
                sportEventParticipantId: 'sep-1',
                participantId: 'golfer-1',
                tierOrderIndex: 1,
                price: null,
              },
            ],
          },
        ],
          tieredRosterChoices: [{ picksPerTier: 1, rosterSize: 1, countedScoresDefault: 1 }],
        }],
        createdAt: '2026-04-07T12:00:00.000Z',
        updatedAt: '2026-04-07T12:00:00.000Z',
      },
    });

    expect(parsed.contest.sportEvents[0]?.effectiveTiers).toHaveLength(1);
    expect(parsed.contest.sportEvents[0]?.effectiveTiers[0]?.assignments[0]?.participantId).toBe('golfer-1');
  });

  it('requires the contest\'s tier count and roster size, so the web words a tiered contest from the API\'s numbers', () => {
    const contest = buildContestManagementDetailDto();
    const withoutTierCount: Partial<typeof contest> = { ...contest };
    delete withoutTierCount.tierCount;
    const withoutRosterSize: Partial<typeof contest> = { ...contest };
    delete withoutRosterSize.rosterSize;

    expect(ContestManagementResponseSchema.safeParse({ contest }).success).toBe(true);
    expect(ContestManagementResponseSchema.safeParse({ contest: withoutTierCount }).success).toBe(false);
    expect(ContestManagementResponseSchema.safeParse({ contest: withoutRosterSize }).success).toBe(false);
  });

  it('requires whether a bye counts as a win, so the web words a knockout contest\'s byes as the API decides', () => {
    const contest = buildContestManagementDetailDto();
    const withoutBye: Partial<typeof contest> = { ...contest };
    delete withoutBye.byeCountsAsWin;

    expect(ContestManagementResponseSchema.safeParse({ contest: withoutBye }).success).toBe(false);
  });

  it('rejects a management detail response whose event carries no effectiveTiers', () => {
    expect(() =>
      ContestManagementResponseSchema.parse({
        contest: {
          id: 'contest-1',
          leagueId: 'league-1',
          sportEvents: [{ sportEventId: '11111111-1111-4111-8111-111111111111' }],
          name: 'Masters Pick 6',
          status: 'OPEN',
          configuration: {
            id: 'config-1',
            contestId: 'contest-1',
            maxEntriesPerSquad: 1,
            contestType: 'TIERED',
            picksPerTier: 1,
            countedScores: 4,
          },
          createdAt: '2026-04-07T12:00:00.000Z',
          updatedAt: '2026-04-07T12:00:00.000Z',
        },
      }),
    ).toThrow();
  });
});
