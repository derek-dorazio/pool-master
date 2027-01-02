/**
 * Contest templates: the commissioner's list and the root admin's edits, against a stateful
 * template store that filters the way the Prisma adapter does. Tests assert the stored rows.
 */
import type { ContestCatalogEntry, ContestSetupRepository } from '@poolmaster/shared/db';
import type { ContestConfigTemplate, ContestTemplateSlot } from '@poolmaster/shared/domain';
import { CodedError, GamePickBasis, LeaguePhase, MatchFormat, ContestType, PickEmMode, SlotKind, SeriesFormat, ScoringDefinition, Sport, TemplateCoverageMode } from '@poolmaster/shared/domain';
import { ContestConfigTemplateService } from '../../../packages/core-api/src/modules/contest-config-templates/service';
import { PICK_EM_SCORING, SQUARES_SCORING, TEST_SCORING } from '../../support/scoring-fixtures';
import { leaguePollSizesOf } from '../../support/week-polls';
import { contestTypeDefinitions, withTypeDefinition } from '../../support/contest-type-definitions';
import { slotKindDefinitions } from '../../support/slot-kind-definitions';

/** A slot definition of the PGA TOUR's regular season: a tournament of its own. */
function slot(overrides: Partial<ContestTemplateSlot> & { id: string }): ContestTemplateSlot {
  return {
    key: overrides.id.toUpperCase(), name: null, slotKind: SlotKind.TOURNAMENT, weekNumber: null,
    sportLeagueCompetitionId: 'pga-regular', competitionCode: 'REGULAR', competitionOrderIndex: 1, phase: LeaguePhase.REGULAR, matchFormat: MatchFormat.FIELD, seriesFormat: SeriesFormat.SINGLE_GAME, canEndTied: false, periods: null,
    ...overrides,
  };
}

/** The sport each test league belongs to, as the catalog read joins it; any other league is golf. */
const LEAGUE_SPORTS: Readonly<Record<string, Sport>> = { 'nfl-league': Sport.FOOTBALL, 'ncaaf': Sport.FOOTBALL, 'nfl': Sport.FOOTBALL, 'mls-league': Sport.SOCCER };

/** A template as the catalog read gives it: only what a tile shows, with its league and sport. */
function catalogEntryOf(row: ContestConfigTemplate): ContestCatalogEntry {
  const sport = LEAGUE_SPORTS[row.sportLeagueId] ?? Sport.GOLF;
  return {
    id: row.id, templateKey: row.templateKey, name: row.name, description: row.description, contestType: row.contestType, typeDefinition: row.typeDefinition,
    sportLeagueId: row.sportLeagueId, sportLeagueName: row.sportLeagueId.toUpperCase(), sportLeagueUrlSegment: row.sportLeagueId,
    sport, sportUrlSegment: sport.toLowerCase(),
  };
}

function template(overrides: Partial<ContestConfigTemplate>): ContestConfigTemplate {
  return withTypeDefinition({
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
  });
}

/**
 * Mirrors PrismaContestSetupRepository: Create contest's choices are a sport league's own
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
  const repository: ContestSetupRepository = {
    countSetupsOfSportLeague: () => { throw new Error('Only a league\'s delete counts its templates'); },
    countSetups: () => { throw new Error('Only an event\'s release counts the setups it could have a contest from'); },
    findPlayerPickLeagueIdsOf: () => { throw new Error('The template service asks nothing about the sync\'s leagues'); },
    findSlotDefinitionIdsOfTieredSetups: () => { throw new Error('Only a league\'s tier profile change asks where its tiered setups play'); },
    findSlotDefinitionIdsOfSetups: () => { throw new Error('The template service asks nothing about the sync\'s slots'); },
    findSetupById: async (id) => store.get(id) ?? null,
    findSetupsByIds: async (ids) => [...store.values()].filter((row) => ids.includes(row.id)),
    setupHasContests: async (id) => templatesWithContests.has(id),
    findContestTypesOfSetups: async () => new Map(),
    hasSetupPickingPlayers: async () => false,
    findPlayerPickLeagueIds: async () => new Set(),
    findSetupsOfSportLeague: async (sportLeagueId) => listed((row) => row.sportLeagueId === sportLeagueId),
    findSetupCatalogEntries: async () => listed((row) => row.active).map(catalogEntryOf),
    findActiveSetupsOfLeagues: async (sportLeagueIds) => listed((row) => row.active && sportLeagueIds.includes(row.sportLeagueId)),
    findDefaultSetupsListing: async (slotDefinitionIds) => listed((row) => row.active && row.isDefault && row.slots.some((covered) => slotDefinitionIds.includes(covered.id))),
    findSetupChoicesCovering: async (sportLeagueId, slotDefinitionIds) => listed((row) =>
      row.active && row.sportLeagueId === sportLeagueId && row.slots.some((covered) => slotDefinitionIds.includes(covered.id))),
    editSetup: async (id, { slotDefinitionIds, ...updates }) => {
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
  };
  return { store, templatesWithContests, service: new ContestConfigTemplateService(repository, {
    findOfSportLeague: async (sportLeagueId, ids) => (definitions[sportLeagueId] ?? []).filter((definition) => ids.includes(definition.id)),
  }, {
    findOfferingLeagueIds: async (ids) => new Set(ids.filter((id) => clutchCardLeagueIds === undefined || clutchCardLeagueIds.includes(id))),
  }, leaguePollSizesOf(pollRankCounts), contestTypeDefinitions, slotKindDefinitions) };
}

describe('ContestConfigTemplateService.listChoices', () => {
  it('lists Create contest\'s choices: the league\'s active templates covering any of the asked slot definitions, in sort order, each with its coverage and rules and without its slots', async () => {
    const masters = slot({ id: 'masters' });
    const { service } = templateStore([
      template({ id: 'masters-special', slots: [masters], sortOrder: 2, name: 'Masters special' }),
      template({ id: 'every-tournament', slots: [slot({ id: 'open' }), masters], sortOrder: 1 }),
      template({ id: 'other', slots: [slot({ id: 'open' })], sortOrder: 0 }),
      template({ id: 'retired', slots: [masters], active: false }),
      template({ id: 'other-league', sportLeagueId: 'lpga-league', slots: [masters] }),
    ]);

    const listed = await service.listChoices('pga-league', ['masters']);

    expect(listed.map((row) => row.id)).toEqual(['every-tournament', 'masters-special']);
    expect(listed[0]).toMatchObject({ coverageMode: TemplateCoverageMode.ONE_SLOT });
    expect(listed.every((row) => !('slots' in row))).toBe(true);
    expect(listed[0].configuration).toEqual({ contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4, maxEntriesPerSquad: null, scoring: TEST_SCORING });
  });
});

describe('ContestConfigTemplateService.listSportLeagueTemplates (#624)', () => {
  it('lists a league\'s own templates, switched-off ones too for its League page, leaves out another league\'s, and echoes each sportLeagueId', async () => {
    const { service } = templateStore([
      template({ id: 'lpga', sportLeagueId: 'lpga-league', sortOrder: 2 }),
      template({ id: 'lpga-retired', sportLeagueId: 'lpga-league', sortOrder: 4, active: false }),
      template({ id: 'pga', sportLeagueId: 'pga-league', sortOrder: 3 }),
    ]);

    const listed = await service.listSportLeagueTemplates('lpga-league');

    expect(listed.map((row) => [row.id, row.sportLeagueId])).toEqual([['lpga', 'lpga-league'], ['lpga-retired', 'lpga-league']]);
  });
});

describe('ContestConfigTemplateService.contestTypeCatalog (#3977)', () => {
  it('leaves out a retired setup and a Clutch Card setup of a league that does not offer it, keeping every team-pick setup of any league (#2030)', async () => {
    const clutch = { contestType: ContestType.CLUTCH_CARD, rules: { contestType: ContestType.CLUTCH_CARD, picksPerTier: 1, countedScores: 4 } } as const;
    const { service } = templateStore([
      template({ id: 'nfl-clutch', sportLeagueId: 'nfl-league', sortOrder: 1, ...clutch }),
      template({ id: 'mls-clutch', sportLeagueId: 'mls-league', sortOrder: 2, ...clutch }),
      template({ id: 'mls-tiered', sportLeagueId: 'mls-league', sortOrder: 3 }),
      template({ id: 'mls-retired', sportLeagueId: 'mls-league', sortOrder: 4, contestType: ContestType.PICK_EM, active: false }),
    ], {}, ['nfl-league']);

    const catalog = await service.contestTypeCatalog();

    expect(catalog.sports.flatMap((sport) => sport.leagues.flatMap((league) => league.tiles.map((tile) => tile.featured.id)))).toEqual(['nfl-clutch', 'mls-tiered']);
  });
});

describe('ContestConfigTemplateService.contestTypeCatalog grouping (#3977)', () => {
  /** The catalog of these setups, stored in the order given. */
  const contestTypeCatalogOf = (rows: readonly ContestConfigTemplate[]) =>
    templateStore(rows.map((row, index) => ({ ...row, sortOrder: index + 1 }))).service.contestTypeCatalog();
  const entry = (id: string, sportLeagueId: string, contestType: ContestType) => template({ id, sportLeagueId, contestType });

  it('groups each sport once in the entries\' order, then its leagues, each format one tile led by the league\'s first setup with the rest as its variations', async () => {
    const catalog = await contestTypeCatalogOf([
      entry('pga-tiered', 'pga-league', ContestType.TIERED),
      entry('pga-tiered-big', 'pga-league', ContestType.TIERED),
      entry('nfl-pick-em', 'nfl-league', ContestType.PICK_EM),
      entry('lpga-tiered', 'lpga-league', ContestType.TIERED),
    ]);

    expect(catalog.sports.map((sport) => [sport.sport, sport.leagues.map((league) => league.sportLeagueId)]))
      .toEqual([[Sport.GOLF, ['pga-league', 'lpga-league']], [Sport.FOOTBALL, ['nfl-league']]]);
    expect(catalog.sports[0].leagues[0].tiles).toEqual([{
      contestType: ContestType.TIERED,
      featured: { id: 'pga-tiered', templateKey: 'golf-tiered', name: 'Pick 6, count 4', description: 'Tiered golf', sportLeagueId: 'pga-league' },
      variations: [{ id: 'pga-tiered-big', templateKey: 'golf-tiered', name: 'Pick 6, count 4', description: 'Tiered golf', sportLeagueId: 'pga-league' }],
    }]);
  });

  it('gives a sport one tile per format, led by the first league to offer it, with no variations', async () => {
    const catalog = await contestTypeCatalogOf([
      entry('pga-tiered', 'pga-league', ContestType.TIERED),
      entry('pga-tiered-big', 'pga-league', ContestType.TIERED),
      entry('lpga-tiered', 'lpga-league', ContestType.TIERED),
      entry('lpga-survivor', 'lpga-league', ContestType.SURVIVOR),
    ]);

    expect(catalog.sports[0].tiles.map((tile) => [tile.contestType, tile.featured.id, tile.variations.length]))
      .toEqual([[ContestType.TIERED, 'pga-tiered', 0], [ContestType.SURVIVOR, 'lpga-survivor', 0]]);
  });

  it('counts beside each sport exactly the tiles it lists: its own formats once each, and every tile under its leagues', async () => {
    const { sports } = await contestTypeCatalogOf([
      entry('pga-tiered', 'pga-league', ContestType.TIERED),
      entry('pga-tiered-big', 'pga-league', ContestType.TIERED),
      entry('lpga-tiered', 'lpga-league', ContestType.TIERED),
      entry('lpga-survivor', 'lpga-league', ContestType.SURVIVOR),
      entry('nfl-pick-em', 'nfl-league', ContestType.PICK_EM),
    ]);

    expect(sports.map((sport) => [sport.sport, sport.tileCount, sport.leagueTileCount])).toEqual([[Sport.GOLF, 2, 3], [Sport.FOOTBALL, 1, 1]]);
    for (const sport of sports) {
      expect([sport.tileCount, sport.leagueTileCount]).toEqual([sport.tiles.length, sport.leagues.flatMap((league) => league.tiles).length]);
    }
  });

  it('lists each contest type some sport offers once, in the contest types\' own order, led by the first sport\'s setup and naming only the leagues that offer it', async () => {
    const { waysToPlay } = await contestTypeCatalogOf([
      entry('pga-tiered', 'pga-league', ContestType.TIERED),
      entry('lpga-survivor', 'lpga-league', ContestType.SURVIVOR),
      entry('nfl-tiered', 'nfl-league', ContestType.TIERED),
      entry('nfl-pick-em', 'nfl-league', ContestType.PICK_EM),
      entry('ncaaf-pick-em', 'ncaaf', ContestType.PICK_EM),
    ]);

    const ownOrder = contestTypeDefinitions.allDefinitions().map(({ code }) => code).filter((code) => waysToPlay.some((way) => way.contestType === code));
    expect(waysToPlay.map((way) => way.contestType)).toEqual(ownOrder);
    const shown = new Map(waysToPlay.map((way) => [way.contestType, [way.featured.id, way.sports.map((sport) => [sport.sport, sport.leagueNames])]]));
    expect([...shown].sort(([left], [right]) => left.localeCompare(right))).toEqual([
      [ContestType.PICK_EM, ['nfl-pick-em', [[Sport.FOOTBALL, ['NFL-LEAGUE', 'NCAAF']]]]],
      [ContestType.SURVIVOR, ['lpga-survivor', [[Sport.GOLF, ['LPGA-LEAGUE']]]]],
      [ContestType.TIERED, ['pga-tiered', [[Sport.GOLF, ['PGA-LEAGUE']], [Sport.FOOTBALL, ['NFL-LEAGUE']]]]],
    ]);
  });

  it('sends no setup\'s slots or rules: a tile setup carries only its id, key, name, description and sport league', async () => {
    const { sports: [sport] } = await contestTypeCatalogOf([entry('pga-tiered', 'pga-league', ContestType.TIERED)]);

    expect(Object.keys(sport.leagues[0].tiles[0].featured).sort()).toEqual(['description', 'id', 'name', 'sportLeagueId', 'templateKey']);
  });
});

describe('ContestConfigTemplateService.updateTemplate', () => {
  it('refuses a squares template sent no entry limit with CONTEST_ENTRY_LIMIT_FIXED, and lists the limit as fixed, since squares takes one entry per team (#2629)', async () => {
    const squares = template({ id: 'sq', contestType: ContestType.SQUARES, rules: { contestType: ContestType.SQUARES, maxSquaresPerEntry: 10 }, maxEntriesPerSquad: 1, scoring: SQUARES_SCORING });
    const { store, service } = templateStore([squares]);

    await expect(service.updateTemplate('sq', { configuration: { contestType: ContestType.SQUARES, maxSquaresPerEntry: 5, maxEntriesPerSquad: null } }))
      .rejects.toMatchObject({ code: 'CONTEST_ENTRY_LIMIT_FIXED' });
    expect(store.get('sq')).toMatchObject({ rules: { maxSquaresPerEntry: 10 }, maxEntriesPerSquad: 1 });
    expect((await service.listSportLeagueTemplates('pga-league')).find((row) => row.id === 'sq')).toMatchObject({ fixedEntryLimit: 1 });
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

  it('answers CONTEST_CONFIG_TEMPLATE_NOT_FOUND for an unknown template', async () => {
    const { service } = templateStore([]);

    await expect(service.updateTemplate('missing', { name: 'x' }))
      .rejects.toMatchObject({ code: 'CONTEST_CONFIG_TEMPLATE_NOT_FOUND' });
  });

  it('refuses rules of another contest type with CONTEST_CONFIG_TEMPLATE_RULES_MISMATCH, naming both, and stores nothing', async () => {
    const { store, service } = templateStore([template({ id: 't1' })]);
    const budgetRules: ContestConfigTemplate['rules'] = { contestType: ContestType.BUDGET_PICK, rosterSize: 6, countedScores: 4 };

    const failure = service.updateTemplate('t1', { configuration: { ...budgetRules, maxEntriesPerSquad: null } });

    await expect(failure).rejects.toMatchObject({ code: 'CONTEST_CONFIG_TEMPLATE_RULES_MISMATCH' });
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

      await expect(failure).rejects.toBeInstanceOf(CodedError);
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

      await expect(failure).rejects.toBeInstanceOf(CodedError);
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
          .rejects.toMatchObject({ code: 'CONTEST_CONFIG_TEMPLATE_SCORING_MISMATCH' });
        expect(store.get('draw')?.scoring).toEqual(draw().scoring);
      });

      it('refuses rules that count more scores than the draw deals each entry with 422 CONTEST_DRAW_FIELD_OUT_OF_RANGE, as a contest would be, and stores nothing', async () => {
        const { store, service } = templateStore([draw()], { nfl });

        const failure = service.updateTemplate('draw', { configuration: { ...rules, maxEntriesPerSquad: null, countedScores: 2 } });

        await expect(failure).rejects.toBeInstanceOf(CodedError);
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
          .rejects.toMatchObject({ code: 'CONTEST_CONFIG_TEMPLATE_SCORING_MISMATCH' });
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

    const listed = [...await service.listSportLeagueTemplates('ncaaf'), ...await service.listSportLeagueTemplates('nfl')];

    expect(listed.map((row) => [row.sportLeagueId, row.rulesLimits.rankedTopNMax])).toEqual([['ncaaf', 25], ['nfl', null]]);
  });

  it('stores a top N within the league\'s poll size', async () => {
    const { store, service } = templateStore([pickEm('ncaaf')], {}, undefined, { ncaaf: 25 });

    await service.updateTemplate('ncaaf-pick-em', { configuration: ranked(25) });

    expect(store.get('ncaaf-pick-em')?.rules).toEqual({ contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: 25 });
  });

  it('refuses a top N on a league with no poll, or above its poll size, with 422 PICK_EM_RANKED_TOP_N_UNAVAILABLE, and stores nothing', async () => {
    const { store, service } = templateStore([pickEm('ncaaf'), pickEm('nfl')], {}, undefined, { ncaaf: 25 });

    await expect(service.updateTemplate('nfl-pick-em', { configuration: ranked(10) })).rejects.toMatchObject({ code: 'PICK_EM_RANKED_TOP_N_UNAVAILABLE' });
    await expect(service.updateTemplate('ncaaf-pick-em', { configuration: ranked(26) })).rejects.toMatchObject({ code: 'PICK_EM_RANKED_TOP_N_UNAVAILABLE' });
    expect(store.get('nfl-pick-em')?.rules).toEqual(pickEm('nfl').rules);
    expect(store.get('ncaaf-pick-em')?.rules).toEqual(pickEm('ncaaf').rules);
  });
});
