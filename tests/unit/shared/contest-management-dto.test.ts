import { expect } from '@jest/globals';
import {
  ContestConfigTemplateDtoSchema,
  ContestConfigurationRequestSchema,
  ContestManagementResponseSchema,
  CONTEST_CONFIGURATION_REQUIRED,
  CreateContestRequestSchema,
  ListContestConfigTemplatesQuerySchema,
} from '../../../packages/shared/dto';

describe('contest-management dto schemas', () => {
  it('accepts a create carrying a configuration and no template', () => {
    const parsed = CreateContestRequestSchema.parse({
      name: 'Masters Pick 6',
      sportEventIds: ['11111111-1111-4111-8111-111111111111'],
      contestFormat: 'ROSTER',
      selectionType: 'TIERED',
      configuration: {
        maxEntriesPerSquad: 3,
        selectionType: 'TIERED',
        picksPerTier: 1,
        countedScores: 4,
      },
    });

    expect(parsed.configuration).toMatchObject({ selectionType: 'TIERED', picksPerTier: 1 });
    expect(parsed.templateId).toBeUndefined();
  });

  it('refuses pick\'em rules that name no mode, and rules whose mode is not STRAIGHT_UP or CONFIDENCE', () => {
    expect(ContestConfigurationRequestSchema.safeParse({ selectionType: 'PICK_EM' }).success).toBe(false);
    expect(ContestConfigurationRequestSchema.safeParse({ selectionType: 'PICK_EM', mode: 'SPREAD' }).success).toBe(false);
  });

  it('accepts survivor rules of 1 or 2 lives, or none named, and refuses 0, 3 or a fraction', () => {
    const lives = (value: unknown) => ContestConfigurationRequestSchema.safeParse({ selectionType: 'SURVIVOR', lives: value }).success;
    expect(lives(1)).toBe(true);
    expect(lives(2)).toBe(true);
    expect(lives(undefined)).toBe(true);
    expect(lives(0)).toBe(false);
    expect(lives(3)).toBe(false);
    expect(lives(1.5)).toBe(false);
  });

  it('accepts a PREDICTION create with confidence pick\'em rules, keeping the mode and the spread option', () => {
    const parsed = CreateContestRequestSchema.parse({
      name: 'Week 1 confidence',
      sportEventIds: ['11111111-1111-4111-8111-111111111111'],
      contestFormat: 'PREDICTION',
      selectionType: 'PICK_EM',
      configuration: { selectionType: 'PICK_EM', mode: 'CONFIDENCE', againstTheSpread: true },
    });

    expect(parsed.configuration).toEqual({ selectionType: 'PICK_EM', mode: 'CONFIDENCE', againstTheSpread: true });
  });

  it('refuses pick\'em rules that do not say whether the pool scores against the spread', () => {
    expect(CreateContestRequestSchema.safeParse({
      name: 'Week 1 confidence',
      sportEventIds: ['11111111-1111-4111-8111-111111111111'],
      contestFormat: 'PREDICTION',
      selectionType: 'PICK_EM',
      configuration: { selectionType: 'PICK_EM', mode: 'CONFIDENCE' },
    }).success).toBe(false);
  });

  it('accepts a create naming a template and no configuration', () => {
    const parsed = CreateContestRequestSchema.parse({
      name: 'Masters Template Contest',
      sportEventIds: ['11111111-1111-4111-8111-111111111111'],
      contestFormat: 'ROSTER',
      selectionType: 'TIERED',
      templateId: '11111111-1111-4111-8111-111111111111',
    });

    expect(parsed.templateId).toBe('11111111-1111-4111-8111-111111111111');
  });

  // #245 — the one structural rule JSON Schema cannot carry: at least one of the two.
  it('refuses a create naming neither a template nor a configuration, with the documented code', () => {
    const result = CreateContestRequestSchema.safeParse({
      name: 'Empty',
      sportEventIds: ['11111111-1111-4111-8111-111111111111'],
      contestFormat: 'ROSTER',
      selectionType: 'TIERED',
    });

    expect(result.success).toBe(false);
    expect(result.error?.issues).toEqual([
      expect.objectContaining({
        code: 'custom',
        params: expect.objectContaining({ code: CONTEST_CONFIGURATION_REQUIRED }),
      }),
    ]);
  });

  it('refuses a create whose selection type is not one of the enum\'s values', () => {
    expect(
      CreateContestRequestSchema.safeParse({
        name: 'Last man standing',
        sportEventIds: ['11111111-1111-4111-8111-111111111111'],
        contestFormat: 'PREDICTION',
        selectionType: 'LAST_MAN_STANDING',
        templateId: '11111111-1111-4111-8111-111111111111',
      }).success,
    ).toBe(false);
  });

  it('refuses a create whose contest format is not ROSTER or PREDICTION', () => {
    expect(
      CreateContestRequestSchema.safeParse({
        name: 'Bracket',
        sportEventIds: ['11111111-1111-4111-8111-111111111111'],
        contestFormat: 'BRACKET',
        selectionType: 'TIERED',
        templateId: '11111111-1111-4111-8111-111111111111',
      }).success,
    ).toBe(false);
  });

  it('accepts budget rules of a roster size and counted scores, dropping a salary cap the commissioner may not set', () => {
    const parsed = ContestConfigurationRequestSchema.parse({
      selectionType: 'BUDGET_PICK',
      rosterSize: 6,
      countedScores: 4,
      salaryCap: 1_000_000,
    });

    expect(parsed).toEqual({ selectionType: 'BUDGET_PICK', rosterSize: 6, countedScores: 4 });
  });

  it('refuses a budget roster above twelve golfers', () => {
    expect(ContestConfigurationRequestSchema.safeParse({ selectionType: 'BUDGET_PICK', rosterSize: 13, countedScores: 4 }).success)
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
      selectionType: 'TIERED',
      templateKey: 'golf-tiered-pick-6',
      name: 'Select one from each tier, 4 count',
      description: 'Default golf tiered template',
      sortOrder: 1,
      isDefault: true,
      active: true,
      schemaVersion: 1,
      rulesLimits: { rosterSizeMax: 10, picksPerEntryMax: 5, maxSquaresPerEntryMax: 10, livesMax: 2, livesDefault: 1 },
      configuration: {
        maxEntriesPerSquad: 1,
        selectionType: 'TIERED',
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
        tiebreaker: {
          type: 'PREDICT_WINNING_SCORE',
        },
      },
    });

    expect(template.name).toContain('Select one');
    // Every template is one sport league's: one with no league is not a template the API answers.
    expect(ContestConfigTemplateDtoSchema.safeParse({ ...template, sportLeagueId: null }).success).toBe(false);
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
        rulesLimits: { rosterSizeMax: 10, picksPerEntryMax: 5, maxSquaresPerEntryMax: 10, livesMax: 2, livesDefault: 1 },
        cupWeight: 'NORMAL',
        configuration: {
          id: 'config-1',
          contestId: 'contest-1',
          maxEntriesPerSquad: 1,
          selectionType: 'TIERED',
          picksPerTier: 1,
          countedScores: 4,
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
            selectionType: 'TIERED',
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
