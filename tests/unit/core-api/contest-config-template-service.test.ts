/**
 * Contest templates: the commissioner's list and the root admin's edits, against a stateful
 * template store that filters the way the Prisma adapter does. Tests assert the stored rows.
 */
import type { ContestConfigTemplateRepository } from '@poolmaster/shared/db';
import type { ContestConfigTemplate, ContestTemplateSlot } from '@poolmaster/shared/domain';
import { GamePickBasis, LeaguePhase, MatchFormat, ContestType, PickEmMode, SlotKind, ScoringDefinition, TemplateCoverageMode } from '@poolmaster/shared/domain';
import {
  ContestConfigTemplateCoverageError,
  ContestConfigTemplateNotFoundError,
  ContestConfigTemplateRankedTopNError,
  ContestConfigTemplateRulesMismatchError,
  ContestConfigTemplateScoringMismatchError,
  ContestConfigTemplateService,
  ContestConfigTemplateRulesProblemError,
} from '../../../packages/core-api/src/modules/contest-config-templates/service';
import { PICK_EM_SCORING, SQUARES_SCORING, TEST_SCORING } from '../../support/scoring-fixtures';

/** A slot definition of the PGA TOUR's regular season: a tournament of its own. */
function slot(overrides: Partial<ContestTemplateSlot> & { id: string }): ContestTemplateSlot {
  return {
    key: overrides.id.toUpperCase(), name: null, slotKind: SlotKind.TOURNAMENT, weekNumber: null,
    sportLeagueCompetitionId: 'pga-regular', competitionCode: 'REGULAR', competitionOrderIndex: 1, phase: LeaguePhase.REGULAR, matchFormat: MatchFormat.FIELD,
    ...overrides,
  };
}

function template(overrides: Partial<ContestConfigTemplate>): ContestConfigTemplate {
  return {
    id: 'template',
    sportLeagueId: 'pga-league',
    coverageMode: TemplateCoverageMode.ONE_SLOT,
    tiebreaker: null,
    scoring: TEST_SCORING,
    slots: [slot({ id: 'masters' })],
    contestType: ContestType.TIERED,
    templateKey: 'golf-tiered',
    name: 'Pick 6, count 4',
    description: 'Tiered golf',
    sortOrder: 1,
    isDefault: false,
    active: true,
    rules: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 },
    maxEntriesPerSquad: null,
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
    ...overrides,
  };
}

/**
 * Mirrors PrismaContestConfigTemplateRepository: Create contest's choices are a sport league's own
 * active templates covering any of the asked slot definitions; an update takes the default off the
 * other template of its sport league and contest type, and replaces the slots it is given.
 * `definitions` are the slot definitions each sport league has.
 */
function templateStore(rows: ContestConfigTemplate[], definitions: Record<string, ContestTemplateSlot[]> = {}, clutchCardLeagueIds?: readonly string[], pollRankCounts: Readonly<Record<string, number>> = {}) {
  const store = new Map(rows.map((row) => [row.id, row]));
  /** The templates a contest was made from, by id: a test adds one to say so. */
  const templatesWithContests = new Set<string>();
  // No format filter: every template is ROSTER while that enum has one member.
  const listed = (picks: (row: ContestConfigTemplate) => boolean) => [...store.values()]
    .filter(picks)
    .sort((left, right) => left.sortOrder - right.sortOrder || left.name.localeCompare(right.name));
  const repository: ContestConfigTemplateRepository = {
    findById: async (id) => store.get(id) ?? null,
    hasContests: async (id) => templatesWithContests.has(id),
    findOfferedContestTypes: async () => new Map(),
    findOfLeague: async (sportLeagueId) => listed((row) => row.sportLeagueId === sportLeagueId),
    findActive: async () => listed((row) => row.active),
    findActiveOfLeagues: async (sportLeagueIds) => listed((row) => row.active && sportLeagueIds.includes(row.sportLeagueId)),
    findActiveDefaults: async () => listed((row) => row.active && row.isDefault),
    findActiveDefaultsListing: async (slotDefinitionIds) => listed((row) => row.active && row.isDefault && row.slots.some((covered) => slotDefinitionIds.includes(covered.id))),
    findActiveCoveringSlotDefinitions: async (sportLeagueId, slotDefinitionIds) => listed((row) =>
      row.active && row.sportLeagueId === sportLeagueId && row.slots.some((covered) => slotDefinitionIds.includes(covered.id))),
    edit: async (id, { slotDefinitionIds, ...updates }) => {
      const existing = store.get(id);
      if (!existing) throw new Error(`Record to update not found: template ${id}`);
      if (updates.isDefault === true) {
        for (const other of store.values()) {
          if (other.id !== id && other.sportLeagueId === existing.sportLeagueId && other.contestType === existing.contestType) {
            store.set(other.id, { ...other, isDefault: false });
          }
        }
      }
      const slots = slotDefinitionIds === undefined
        ? existing.slots
        : (definitions[existing.sportLeagueId] ?? []).filter((definition) => slotDefinitionIds.includes(definition.id));
      const updated = { ...existing, ...updates, slots };
      store.set(id, updated);
      return updated;
    },
    findSlotDefinitions: async (sportLeagueId, ids) => (definitions[sportLeagueId] ?? []).filter((definition) => ids.includes(definition.id)),
  };
  return { store, templatesWithContests, service: new ContestConfigTemplateService(repository, {
    findOfferingLeagueIds: async (ids) => new Set(ids.filter((id) => clutchCardLeagueIds === undefined || clutchCardLeagueIds.includes(id))),
  }, { findPollRankCounts: async (ids) => new Map(Object.entries(pollRankCounts).filter(([id]) => ids.includes(id))) }) };
}

describe('ContestConfigTemplateService.listTemplates', () => {
  it('lists Create contest\'s choices: the league\'s active templates covering any of the asked slot definitions, in sort order, each with its coverage and slots', async () => {
    const masters = slot({ id: 'masters' });
    const { service } = templateStore([
      template({ id: 'masters-special', slots: [masters], sortOrder: 2, name: 'Masters special' }),
      template({ id: 'every-tournament', slots: [slot({ id: 'open' }), masters], sortOrder: 1 }),
      template({ id: 'other', slots: [slot({ id: 'open' })], sortOrder: 0 }),
      template({ id: 'retired', slots: [masters], active: false }),
      template({ id: 'other-league', sportLeagueId: 'lpga-league', slots: [masters] }),
    ]);

    const listed = await service.listTemplates({ sportLeagueId: 'pga-league', slotDefinitionIds: ['masters'] });

    expect(listed.map((row) => row.id)).toEqual(['every-tournament', 'masters-special']);
    expect(listed[0]).toMatchObject({ coverageMode: TemplateCoverageMode.ONE_SLOT, slots: [{ id: 'open' }, { id: 'masters' }] });
    expect(listed[0].configuration).toEqual({ contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4, maxEntriesPerSquad: null, scoring: TEST_SCORING });
  });

  it('lists every active template of every league for active=true alone, leaving out a switched-off one', async () => {
    const { service } = templateStore([
      template({ id: 'pga', sortOrder: 1 }),
      template({ id: 'lpga', sportLeagueId: 'lpga-league', sortOrder: 2 }),
      template({ id: 'retired', active: false, sortOrder: 0 }),
    ]);

    const listed = await service.listTemplates({ active: true });

    expect(listed.map((row) => row.id)).toEqual(['pga', 'lpga']);
  });

  it.each([
    ['no filter', {}],
    ['active=false', { active: false }],
    ['a league with active=true', { sportLeagueId: 'pga-league', active: true }],
    ['slot definitions without a league', { slotDefinitionIds: ['masters'] }],
    ['slot definitions with active=true', { sportLeagueId: 'pga-league', slotDefinitionIds: ['masters'], active: true }],
  ])('refuses a query that asks none of the three questions (%s) with CONTEST_CONFIG_TEMPLATE_LIST_QUERY_UNSUPPORTED', async (_name, query) => {
    const { service } = templateStore([template({ id: 'pga' })]);

    await expect(service.listTemplates(query)).rejects.toMatchObject({ code: 'CONTEST_CONFIG_TEMPLATE_LIST_QUERY_UNSUPPORTED' });
  });
});

describe('ContestConfigTemplateService.listTemplates by sport league (#624)', () => {
  it('lists a league\'s own templates, switched-off ones too for its League page, leaves out another league\'s, and echoes each sportLeagueId', async () => {
    const { service } = templateStore([
      template({ id: 'lpga', sportLeagueId: 'lpga-league', sortOrder: 2 }),
      template({ id: 'lpga-retired', sportLeagueId: 'lpga-league', sortOrder: 4, active: false }),
      template({ id: 'pga', sportLeagueId: 'pga-league', sortOrder: 3 }),
    ]);

    const listed = await service.listTemplates({ sportLeagueId: 'lpga-league' });

    expect(listed.map((row) => [row.id, row.sportLeagueId])).toEqual([['lpga', 'lpga-league'], ['lpga-retired', 'lpga-league']]);
  });
});

describe('ContestConfigTemplateService.listTemplates of player picks (#2030)', () => {
  it('lists a Clutch Card template only on a sport league that offers it, and every team-pick template of any league', async () => {
    const clutch = { contestType: ContestType.CLUTCH_CARD, rules: { contestType: ContestType.CLUTCH_CARD, picksPerTier: 1, countedScores: 4 } } as const;
    const { service } = templateStore([
      template({ id: 'nfl-clutch', sportLeagueId: 'nfl-league', sortOrder: 1, ...clutch }),
      template({ id: 'mls-clutch', sportLeagueId: 'mls-league', sortOrder: 2, ...clutch }),
      template({ id: 'mls-tiered', sportLeagueId: 'mls-league', sortOrder: 3 }),
    ], {}, ['nfl-league']);

    const listed = await service.listTemplates({ active: true });

    expect(listed.map((row) => row.id)).toEqual(['nfl-clutch', 'mls-tiered']);
  });
});

describe('ContestConfigTemplateService.updateTemplate', () => {
  it('refuses a squares template sent no entry limit with CONTEST_ENTRY_LIMIT_FIXED, and lists the limit as fixed, since squares takes one entry per team (#2629)', async () => {
    const squares = template({ id: 'sq', contestType: ContestType.SQUARES, rules: { contestType: ContestType.SQUARES, maxSquaresPerEntry: 10 }, maxEntriesPerSquad: 1, scoring: SQUARES_SCORING });
    const { store, service } = templateStore([squares]);

    await expect(service.updateTemplate('sq', { configuration: { contestType: ContestType.SQUARES, maxSquaresPerEntry: 5, maxEntriesPerSquad: null } }))
      .rejects.toMatchObject({ code: 'CONTEST_ENTRY_LIMIT_FIXED' });
    expect(store.get('sq')).toMatchObject({ rules: { maxSquaresPerEntry: 10 }, maxEntriesPerSquad: 1 });
    expect((await service.listTemplates({ active: true })).find((row) => row.id === 'sq')).toMatchObject({ fixedEntryLimit: 1 });
  });

  it('stores the changed fields and leaves the rest alone', async () => {
    const { store, service } = templateStore([template({ id: 't1' })]);

    const dto = await service.updateTemplate('t1', {
      name: 'Pick 8, count 5',
      description: 'Bigger roster',
      sortOrder: 4,
      configuration: { maxEntriesPerSquad: null, contestType: ContestType.TIERED, picksPerTier: 2, countedScores: 5 },
    });

    expect(store.get('t1')).toMatchObject({
      name: 'Pick 8, count 5',
      description: 'Bigger roster',
      sortOrder: 4,
      rules: { contestType: ContestType.TIERED, picksPerTier: 2, countedScores: 5 },
      active: true,
      isDefault: false,
    });
    expect(dto.name).toBe('Pick 8, count 5');
  });

  it('makes a template the default and takes the default off the other template of its sport league and contest type', async () => {
    const { store, service } = templateStore([
      template({ id: 'old-default', isDefault: true }),
      template({ id: 'new-default' }),
    ]);

    await service.updateTemplate('new-default', { isDefault: true });

    expect(store.get('new-default')?.isDefault).toBe(true);
    expect(store.get('old-default')?.isDefault).toBe(false);
  });

  it('keeps another contest type\'s default when a default is set, so every way of picking starts on its own default', async () => {
    const { store, service } = templateStore([
      template({ id: 'tiered-default', contestType: ContestType.TIERED, isDefault: true }),
      template({
        id: 'budget',
        contestType: ContestType.BUDGET_PICK,
        rules: { contestType: ContestType.BUDGET_PICK, rosterSize: 6, countedScores: 4 },
      }),
    ]);

    await service.updateTemplate('budget', { isDefault: true });

    expect(store.get('budget')?.isDefault).toBe(true);
    expect(store.get('tiered-default')?.isDefault).toBe(true);
  });

  it('keeps another sport league\'s default when a default is set for one league, so each series keeps its own preset', async () => {
    const { store, service } = templateStore([
      template({ id: 'indycar-tiered', sportLeagueId: 'indycar', isDefault: true }),
      template({ id: 'nascar-tiered', sportLeagueId: 'nascar', isDefault: true }),
      template({ id: 'nascar-tiered-big', sportLeagueId: 'nascar' }),
    ]);

    await service.updateTemplate('nascar-tiered-big', { isDefault: true });

    expect(store.get('nascar-tiered-big')?.isDefault).toBe(true);
    expect(store.get('nascar-tiered')?.isDefault).toBe(false);
    expect(store.get('indycar-tiered')?.isDefault).toBe(true);
  });

  it('keeps the LPGA Tour\'s default when PGA TOUR\'s copy of the same setup family takes a new default, so one league\'s change leaves the other\'s and another contest type\'s alone', async () => {
    const { store, service } = templateStore([
      template({ id: 'pga-pick-6', templateKey: 'golf-tiered-pick-6', sportLeagueId: 'pga-league', isDefault: true }),
      template({ id: 'pga-pick-12', templateKey: 'golf-tiered-pick-12', sportLeagueId: 'pga-league' }),
      template({ id: 'lpga-pick-6', templateKey: 'golf-tiered-pick-6', sportLeagueId: 'lpga-league', isDefault: true }),
      template({ id: 'nascar-tiered', sportLeagueId: 'nascar', isDefault: true }),
      template({ id: 'pga-budget', sportLeagueId: 'pga-league', contestType: ContestType.BUDGET_PICK, isDefault: true }),
    ]);

    await service.updateTemplate('pga-pick-12', { isDefault: true });

    expect(store.get('pga-pick-12')?.isDefault).toBe(true);
    expect(store.get('pga-pick-6')?.isDefault).toBe(false);
    expect(store.get('lpga-pick-6')?.isDefault).toBe(true);
    expect(store.get('nascar-tiered')?.isDefault).toBe(true);
    expect(store.get('pga-budget')?.isDefault).toBe(true);
  });

  it('takes the default off a template that is deactivated, even when the request also asks for default', async () => {
    const { store, service } = templateStore([template({ id: 't1', isDefault: true })]);

    await service.updateTemplate('t1', { active: false, isDefault: true });

    expect(store.get('t1')).toMatchObject({ active: false, isDefault: false });
  });

  it('refuses to make an inactive template the default, since commissioners never see it', async () => {
    const { store, service } = templateStore([
      template({ id: 'live-default', isDefault: true }),
      template({ id: 'retired', active: false }),
    ]);

    await service.updateTemplate('retired', { isDefault: true });

    expect(store.get('retired')?.isDefault).toBe(false);
    expect(store.get('live-default')?.isDefault).toBe(true);
  });

  it('answers ContestConfigTemplateNotFoundError for an unknown template', async () => {
    const { service } = templateStore([]);

    await expect(service.updateTemplate('missing', { name: 'x' }))
      .rejects.toBeInstanceOf(ContestConfigTemplateNotFoundError);
  });

  it('refuses rules of another contest type with ContestConfigTemplateRulesMismatchError, naming both, and stores nothing', async () => {
    const { store, service } = templateStore([template({ id: 't1' })]);
    const budgetRules: ContestConfigTemplate['rules'] = { contestType: ContestType.BUDGET_PICK, rosterSize: 6, countedScores: 4 };

    const failure = service.updateTemplate('t1', { configuration: { ...budgetRules, maxEntriesPerSquad: null } });

    await expect(failure).rejects.toBeInstanceOf(ContestConfigTemplateRulesMismatchError);
    await expect(failure).rejects.toThrow('This template is TIERED, so its configuration must be TIERED rules, not BUDGET_PICK.');
    expect(store.get('t1')?.rules).toEqual(template({}).rules);
  });

  describe('the slots it covers (#2010)', () => {
    const regular = (id: string, overrides: Partial<ContestTemplateSlot> = {}) => slot({ id, ...overrides });
    const week = (id: string, weekNumber: number) => slot({ id, slotKind: SlotKind.WEEK, weekNumber, matchFormat: MatchFormat.HEAD_TO_HEAD, sportLeagueCompetitionId: 'nfl-regular' });
    const playoff = (id: string, slotKind: SlotKind) => slot({ id, slotKind, phase: LeaguePhase.POSTSEASON, matchFormat: MatchFormat.HEAD_TO_HEAD, sportLeagueCompetitionId: 'nfl-post', competitionCode: 'POSTSEASON' });
    const nfl = [week('week-1', 1), week('week-2', 2), playoff('wild-card', SlotKind.ROUND_OF_16), playoff('final', SlotKind.FINAL)];

    it('replaces the slots a template covers and its coverage mode with the ones the edit lists', async () => {
      const { store, service } = templateStore([template({ id: 'pickem', sportLeagueId: 'nfl', slots: [nfl[0]] })], { nfl });

      const dto = await service.updateTemplate('pickem', { coverageMode: TemplateCoverageMode.FROM_SLOT, slotDefinitionIds: ['week-1', 'week-2'] });

      expect(store.get('pickem')).toMatchObject({ coverageMode: TemplateCoverageMode.FROM_SLOT, slots: [{ id: 'week-1' }, { id: 'week-2' }] });
      expect(dto.slots.map((covered) => covered.id)).toEqual(['week-1', 'week-2']);
    });

    it('refuses a slot definition of another sport league with CONTEST_CONFIG_TEMPLATE_UNKNOWN_SLOT and stores nothing', async () => {
      const { store, service } = templateStore([template({ id: 't1' })], { 'pga-league': [regular('masters')], nfl });

      const failure = service.updateTemplate('t1', { slotDefinitionIds: ['masters', 'week-1'] });

      await expect(failure).rejects.toBeInstanceOf(ContestConfigTemplateCoverageError);
      await expect(failure).rejects.toMatchObject({ code: 'CONTEST_CONFIG_TEMPLATE_UNKNOWN_SLOT' });
      expect(store.get('t1')?.slots.map((covered) => covered.id)).toEqual(['masters']);
    });

    it('refuses ALL_LISTED over two tournaments with CONTEST_CONFIG_TEMPLATE_ALL_LISTED_SPANS_EVENTS, since each tournament is an event of its own', async () => {
      const definitions = { 'pga-league': [regular('masters'), regular('open')] };
      const { store, service } = templateStore([template({ id: 't1' })], definitions);

      const failure = service.updateTemplate('t1', { coverageMode: TemplateCoverageMode.ALL_LISTED, slotDefinitionIds: ['masters', 'open'] });

      await expect(failure).rejects.toMatchObject({ code: 'CONTEST_CONFIG_TEMPLATE_ALL_LISTED_SPANS_EVENTS' });
      expect(store.get('t1')?.coverageMode).toBe(TemplateCoverageMode.ONE_SLOT);
    });

    it('refuses switching a ONE_SLOT template listing two competitions to ALL_LISTED or FROM_SLOT with CONTEST_CONFIG_TEMPLATE_SPANS_COMPETITIONS, checking the slots it keeps, and stores nothing', async () => {
      const { store, service } = templateStore([template({ id: 'nfl-squares', sportLeagueId: 'nfl', slots: [nfl[1], nfl[3]] })], { nfl });

      await expect(service.updateTemplate('nfl-squares', { coverageMode: TemplateCoverageMode.ALL_LISTED }))
        .rejects.toMatchObject({ code: 'CONTEST_CONFIG_TEMPLATE_SPANS_COMPETITIONS' });
      await expect(service.updateTemplate('nfl-squares', { coverageMode: TemplateCoverageMode.FROM_SLOT }))
        .rejects.toMatchObject({ code: 'CONTEST_CONFIG_TEMPLATE_SPANS_COMPETITIONS' });
      expect(store.get('nfl-squares')?.coverageMode).toBe(TemplateCoverageMode.ONE_SLOT);
    });

    it('refuses a FROM_SLOT edit listing a regular-season week and a playoff round with CONTEST_CONFIG_TEMPLATE_SPANS_COMPETITIONS, and accepts one over the weeks alone', async () => {
      const { store, service } = templateStore([template({ id: 'survivor', sportLeagueId: 'nfl', coverageMode: TemplateCoverageMode.FROM_SLOT, slots: [nfl[0]] })], { nfl });

      await expect(service.updateTemplate('survivor', { slotDefinitionIds: ['week-2', 'wild-card'] }))
        .rejects.toMatchObject({ code: 'CONTEST_CONFIG_TEMPLATE_SPANS_COMPETITIONS' });
      await service.updateTemplate('survivor', { slotDefinitionIds: ['week-1', 'week-2'] });
      expect(store.get('survivor')?.slots.map((covered) => covered.id)).toEqual(['week-1', 'week-2']);
    });

    it('accepts a ONE_SLOT template listing a week and a playoff round, as each of its contests covers one slot', async () => {
      const { store, service } = templateStore([template({ id: 'nfl-squares', sportLeagueId: 'nfl', slots: [nfl[0]] })], { nfl });

      await service.updateTemplate('nfl-squares', { slotDefinitionIds: ['week-1', 'final'] });

      expect(store.get('nfl-squares')?.slots.map((covered) => covered.id)).toEqual(['week-1', 'final']);
    });

    it('accepts SEASON over a week and the playoff rounds for a random draw, as a whole-Season contest crosses competitions', async () => {
      const { store, service } = templateStore([template({ id: 'draw', sportLeagueId: 'nfl', contestType: ContestType.RANDOM_DRAW, slots: [nfl[2]] })], { nfl });

      await service.updateTemplate('draw', { coverageMode: TemplateCoverageMode.SEASON, slotDefinitionIds: ['week-1', 'week-2', 'wild-card', 'final'] });

      expect(store.get('draw')).toMatchObject({ coverageMode: TemplateCoverageMode.SEASON, slots: [{ id: 'week-1' }, { id: 'week-2' }, { id: 'wild-card' }, { id: 'final' }] });
    });

    it('refuses SEASON on a template whose contest type does not take it with CONTEST_CONFIG_TEMPLATE_SEASON_NOT_ALLOWED, and stores nothing', async () => {
      const squares = template({ id: 'sq', sportLeagueId: 'nfl', contestType: ContestType.SQUARES, rules: { contestType: ContestType.SQUARES, maxSquaresPerEntry: 10 }, maxEntriesPerSquad: 1, scoring: SQUARES_SCORING, slots: [nfl[2]] });
      const { store, service } = templateStore([squares], { nfl });

      const failure = service.updateTemplate('sq', { coverageMode: TemplateCoverageMode.SEASON });

      await expect(failure).rejects.toBeInstanceOf(ContestConfigTemplateCoverageError);
      await expect(failure).rejects.toMatchObject({ code: 'CONTEST_CONFIG_TEMPLATE_SEASON_NOT_ALLOWED' });
      expect(store.get('sq')?.coverageMode).toBe(TemplateCoverageMode.ONE_SLOT);
    });

    it('refuses a coverage mode change once a contest was made from the template with CONTEST_CONFIG_TEMPLATE_COVERAGE_MODE_IN_USE, as the contest reads its mode from it, and stores nothing', async () => {
      const { store, templatesWithContests, service } = templateStore([template({ id: 'playoffs', sportLeagueId: 'nfl', slots: [nfl[2]] })], { nfl });
      templatesWithContests.add('playoffs');

      const failure = service.updateTemplate('playoffs', { coverageMode: TemplateCoverageMode.ALL_LISTED, name: 'Renamed' });

      await expect(failure).rejects.toMatchObject({ code: 'CONTEST_CONFIG_TEMPLATE_COVERAGE_MODE_IN_USE' });
      expect(store.get('playoffs')).toMatchObject({ coverageMode: TemplateCoverageMode.ONE_SLOT, name: 'Pick 6, count 4' });
    });

    it('still takes any other change, and the same mode sent again, on a template a contest was made from', async () => {
      const { store, templatesWithContests, service } = templateStore([template({ id: 'playoffs', sportLeagueId: 'nfl', slots: [nfl[2]] })], { nfl });
      templatesWithContests.add('playoffs');

      await service.updateTemplate('playoffs', { coverageMode: TemplateCoverageMode.ONE_SLOT, name: 'Renamed', slotDefinitionIds: ['wild-card', 'final'] });

      expect(store.get('playoffs')).toMatchObject({ name: 'Renamed', slots: [{ id: 'wild-card' }, { id: 'final' }] });
    });

    it('accepts ALL_LISTED over one competition\'s knockout rounds, the slots one event plays', async () => {
      const { store, service } = templateStore([template({ id: 'playoffs', sportLeagueId: 'nfl', slots: [nfl[2]] })], { nfl });

      await service.updateTemplate('playoffs', { coverageMode: TemplateCoverageMode.ALL_LISTED, slotDefinitionIds: ['wild-card', 'final'] });

      expect(store.get('playoffs')).toMatchObject({ coverageMode: TemplateCoverageMode.ALL_LISTED, slots: [{ id: 'wild-card' }, { id: 'final' }] });
    });

    it('refuses a bracket listing a regular-season week with CONTEST_CONFIG_TEMPLATE_BRACKET_OUTSIDE_KNOCKOUT, where a side need not advance', async () => {
      const bracket = template({
        id: 'bracket', sportLeagueId: 'nfl', contestType: ContestType.BRACKET, coverageMode: TemplateCoverageMode.ALL_LISTED, slots: [nfl[2], nfl[3]],
        rules: { contestType: ContestType.BRACKET },
      });
      const { store, service } = templateStore([bracket], { nfl });

      await expect(service.updateTemplate('bracket', { coverageMode: TemplateCoverageMode.ONE_SLOT, slotDefinitionIds: ['week-2', 'wild-card'] }))
        .rejects.toMatchObject({ code: 'CONTEST_CONFIG_TEMPLATE_BRACKET_OUTSIDE_KNOCKOUT' });
      expect(store.get('bracket')?.slots.map((covered) => covered.id)).toEqual(['wild-card', 'final']);
    });

    describe('scoring settings (#2018)', () => {
      const rules = { contestType: ContestType.RANDOM_DRAW, picksPerEntry: 1, countedScores: 1 } as const;
      const draw = () => template({
        id: 'draw', sportLeagueId: 'nfl', contestType: ContestType.RANDOM_DRAW, coverageMode: TemplateCoverageMode.ALL_LISTED, slots: [nfl[2], nfl[3]],
        rules: rules,
        scoring: { scoringDefinition: ScoringDefinition.KNOCKOUT_ROUND_POINTS, settings: { pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 0 } },
      });

      it('stores new settings of the template\'s own definition on its scoring, keeping them out of its rules', async () => {
        const { store, service } = templateStore([draw()], { nfl });
        const scoring = { scoringDefinition: ScoringDefinition.KNOCKOUT_ROUND_POINTS, settings: { pointsPerWin: 3, roundMultiplier: 1, upsetBonusPerSeed: 2 } };

        await service.updateTemplate('draw', { configuration: { ...rules, maxEntriesPerSquad: null, scoring } });

        expect(store.get('draw')).toMatchObject({ rules: rules, scoring });
      });

      it('keeps the template\'s points for a win before the knockout rounds when an edit sends settings without them, and takes them where sent, null included', async () => {
        const stored = { scoringDefinition: ScoringDefinition.KNOCKOUT_ROUND_POINTS, settings: { pointsPerWin: 2, roundMultiplier: 2, upsetBonusPerSeed: 0, nonKnockoutPointsPerWin: 1 } };
        const { store, service } = templateStore([{ ...draw(), scoring: stored }], { nfl });
        const sent = (nonKnockoutPointsPerWin?: number | null) => ({ ...rules, maxEntriesPerSquad: null, scoring: {
          scoringDefinition: ScoringDefinition.KNOCKOUT_ROUND_POINTS,
          settings: { pointsPerWin: 3, roundMultiplier: 1, upsetBonusPerSeed: 0, ...(nonKnockoutPointsPerWin === undefined ? {} : { nonKnockoutPointsPerWin }) },
        } });

        await service.updateTemplate('draw', { configuration: sent() });
        expect(store.get('draw')?.scoring).toEqual({ scoringDefinition: ScoringDefinition.KNOCKOUT_ROUND_POINTS, settings: { pointsPerWin: 3, roundMultiplier: 1, upsetBonusPerSeed: 0, nonKnockoutPointsPerWin: 1 } });

        await service.updateTemplate('draw', { configuration: sent(null) });
        expect(store.get('draw')?.scoring).toMatchObject({ settings: { nonKnockoutPointsPerWin: null } });
      });

      it('refuses settings of another definition with the scoring mismatch error (422 CONTEST_CONFIG_TEMPLATE_SCORING_MISMATCH), and keeps the stored ones', async () => {
        const { store, service } = templateStore([draw()], { nfl });
        const finish = { scoringDefinition: ScoringDefinition.FINISH_POSITION_POINTS, settings: { places: [{ place: 1, points: 5 }], didNotFinishPoints: 0 } };

        await expect(service.updateTemplate('draw', { configuration: { ...rules, maxEntriesPerSquad: null, scoring: finish } }))
          .rejects.toBeInstanceOf(ContestConfigTemplateScoringMismatchError);
        expect(store.get('draw')?.scoring).toEqual(draw().scoring);
      });

      it('refuses rules that count more scores than the draw deals each entry with 422 CONTEST_DRAW_FIELD_OUT_OF_RANGE, as a contest would be, and stores nothing', async () => {
        const { store, service } = templateStore([draw()], { nfl });

        const failure = service.updateTemplate('draw', { configuration: { ...rules, maxEntriesPerSquad: null, countedScores: 2 } });

        await expect(failure).rejects.toBeInstanceOf(ContestConfigTemplateRulesProblemError);
        await expect(failure).rejects.toMatchObject({ code: 'CONTEST_DRAW_FIELD_OUT_OF_RANGE' });
        expect(store.get('draw')?.rules).toEqual(draw().rules);
      });

      it('keeps the template\'s scoring when a rules change sends none', async () => {
        const { store, service } = templateStore([draw()], { nfl });

        await service.updateTemplate('draw', { configuration: { ...rules, maxEntriesPerSquad: null, countedScores: 1 } });

        expect(store.get('draw')?.scoring).toEqual(draw().scoring);
      });

      it('refuses pick\'em settings on a survivor template, whose correct picks take no settings (422 CONTEST_CONFIG_TEMPLATE_SCORING_MISMATCH), and keeps its scoring settings-free', async () => {
        const survivorRules = { contestType: ContestType.SURVIVOR, lives: 1, reuseTeamsOnceAllUsed: true } as const;
        const survivor = () => template({
          id: 'survivor', sportLeagueId: 'nfl', contestType: ContestType.SURVIVOR, coverageMode: TemplateCoverageMode.ALL_LISTED, slots: [nfl[2], nfl[3]],
          rules: survivorRules,
          scoring: { scoringDefinition: ScoringDefinition.CORRECT_PICK, settings: null },
        });
        const { store, service } = templateStore([survivor()], { nfl });
        const pickEmSettings = { scoringDefinition: ScoringDefinition.CORRECT_PICK, settings: { pointsPerWin: 1, pickBasis: GamePickBasis.STRAIGHT_UP } };

        await expect(service.updateTemplate('survivor', { configuration: { ...survivorRules, maxEntriesPerSquad: null, scoring: pickEmSettings } }))
          .rejects.toBeInstanceOf(ContestConfigTemplateScoringMismatchError);
        expect(store.get('survivor')?.scoring).toEqual(survivor().scoring);
      });
    });
  });
});

describe('ContestConfigTemplateService ranked pick\'em top N (#2165)', () => {
  const pickEm = (sportLeagueId: string) => template({
    id: `${sportLeagueId}-pick-em`, sportLeagueId, contestType: ContestType.PICK_EM, rules: { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null }, scoring: PICK_EM_SCORING,
  });
  const ranked = (rankedTopN: number) => ({ contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN, maxEntriesPerSquad: null } as const);

  it('lists each template with its own league\'s top N bound: the poll size where the league has a poll, none where it has not', async () => {
    const { service } = templateStore([pickEm('ncaaf'), pickEm('nfl')], {}, undefined, { ncaaf: 25 });

    const listed = await service.listTemplates({ active: true });

    expect(listed.map((row) => [row.sportLeagueId, row.rulesLimits.rankedTopNMax])).toEqual([['ncaaf', 25], ['nfl', null]]);
  });

  it('stores a top N within the league\'s poll size', async () => {
    const { store, service } = templateStore([pickEm('ncaaf')], {}, undefined, { ncaaf: 25 });

    await service.updateTemplate('ncaaf-pick-em', { configuration: ranked(25) });

    expect(store.get('ncaaf-pick-em')?.rules).toEqual({ contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: 25 });
  });

  it('refuses a top N on a league with no poll, or above its poll size, with 422 PICK_EM_RANKED_TOP_N_UNAVAILABLE, and stores nothing', async () => {
    const { store, service } = templateStore([pickEm('ncaaf'), pickEm('nfl')], {}, undefined, { ncaaf: 25 });

    await expect(service.updateTemplate('nfl-pick-em', { configuration: ranked(10) })).rejects.toBeInstanceOf(ContestConfigTemplateRankedTopNError);
    await expect(service.updateTemplate('ncaaf-pick-em', { configuration: ranked(26) })).rejects.toMatchObject({ code: 'PICK_EM_RANKED_TOP_N_UNAVAILABLE' });
    expect(store.get('nfl-pick-em')?.rules).toEqual(pickEm('nfl').rules);
    expect(store.get('ncaaf-pick-em')?.rules).toEqual(pickEm('ncaaf').rules);
  });
});
