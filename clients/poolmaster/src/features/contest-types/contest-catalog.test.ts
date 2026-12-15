import { describe, expect, it } from 'vitest';
import type { ContestConfigTemplateDto } from '@/lib/api';
import { RULES_LIMITS, SCORING_BOUNDS } from '@/test/rules-bounds';
import { sportLeagueFixture } from '@/features/root-admin/sport-test-fixtures';
import { everySportContestTypes } from '@/test/sport-play';
import { buildLeagueContestCatalog, buildPublicContestCatalog, contestTypeCount } from './contest-catalog';

const NFL = '80300000-0000-4000-8000-000000000001';
const CFP = '80300000-0000-4000-8000-000000000002';
const LPGA = '80300000-0000-4000-8000-000000000003';
const PGA = '80300000-0000-4000-8000-000000000004';
const XFL = '80300000-0000-4000-8000-000000000005';

function template(templateKey: string, overrides: Partial<ContestConfigTemplateDto>): ContestConfigTemplateDto {
  return {
    id: `id-${templateKey}`,
    sportLeagueId: NFL,
    tiebreaker: null,
    coverageMode: 'ALL_LISTED',
    slots: [],
    contestFormat: 'ROSTER',
    contestType: 'TIERED',
    templateKey,
    name: templateKey,
    description: `${templateKey}.`,
    sortOrder: 1,
    isDefault: false,
    active: true,
    configuration: { contestType: 'TIERED', picksPerTier: 1, countedScores: 4, maxEntriesPerSquad: 1 },
    rulesLimits: RULES_LIMITS,
    fixedEntryLimit: null,
    scoring: { scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings: { unplayedRoundToPar: 8 } },
    scoringBounds: SCORING_BOUNDS,
    byeCountsAsWin: true,
    ...overrides,
  };
}

/** The public catalog with every sport's contest types as the API lists them. */
function publicCatalog(templates: readonly ContestConfigTemplateDto[], sportLeagues: Parameters<typeof buildPublicContestCatalog>[1]) {
  return buildPublicContestCatalog(templates, sportLeagues, everySportContestTypes());
}

/** Each golf tour's own copy of one setup (#1825): the same key and rules, a template id each. */
function golfCopies(templateKey: string, overrides: Partial<ContestConfigTemplateDto>): ContestConfigTemplateDto[] {
  return [PGA, LPGA].map((sportLeagueId) => template(templateKey, { id: `id-${templateKey}-${sportLeagueId}`, sportLeagueId, ...overrides }));
}

/** As the API lists them (#3140): by sport league in the platform's order, each league's defaults first, then by sort order. */
const TEMPLATES = [
  template('nfl-tiered-doubling', { isDefault: true }),
  template('nfl-survivor', { contestType: 'SURVIVOR', isDefault: true, sortOrder: 4 }),
  template('nfl-squares', { contestType: 'SQUARES', contestFormat: 'SQUARES', isDefault: true, sortOrder: 10 }),
  template('nfl-tiered-doubling-upset-bonus', { sortOrder: 2 }),
  template('nfl-playoff-survivor', { contestType: 'SURVIVOR', sortOrder: 11 }),
  template('cfp-tiered-doubling', { sportLeagueId: CFP, isDefault: true }),
  ...golfCopies('golf-tiered-pick-6', { isDefault: true }),
  ...golfCopies('golf-budget-pick-6-best-4', { contestType: 'BUDGET_PICK', isDefault: true, sortOrder: 3 }),
  template('golf-tiered-top-four-tiers', { sportLeagueId: LPGA, sortOrder: 5 }),
];

describe('the contest types catalog', () => {
  /** As the API lists them (#3140): by sport, then each league's place among its sport's. */
  const LEAGUES = [
    sportLeagueFixture({ id: NFL, sport: 'FOOTBALL', name: 'NFL', displayOrder: 10 }),
    sportLeagueFixture({ id: CFP, sport: 'FOOTBALL', name: 'NCAA Men\'s Football', displayOrder: 20 }),
    sportLeagueFixture({ id: PGA, sport: 'GOLF', name: 'PGA TOUR', displayOrder: 10 }),
    sportLeagueFixture({ id: LPGA, sport: 'GOLF', name: 'LPGA Tour', displayOrder: 20 }),
  ];

  it('gives each sport one section per active sport league, in the order the API lists them, and no section for every event', () => {
    const catalog = buildLeagueContestCatalog(TEMPLATES, [
      ...LEAGUES,
      sportLeagueFixture({ id: XFL, sport: 'FOOTBALL', name: 'XFL', isActive: false, displayOrder: 30 }),
    ]);

    expect(catalog.map(({ sport, groups }) => [sport, groups.map(({ name }) => name)])).toEqual([
      ['FOOTBALL', ['NFL', 'NCAA Men\'s Football']],
      ['GOLF', ['PGA TOUR', 'LPGA Tour']],
    ]);
  });

  it('lists in a league\'s section only its own templates, its default leading each format with the rest as variations', () => {
    const catalog = buildLeagueContestCatalog([
      ...TEMPLATES,
      template('golf-tiered-pick-12', { sportLeagueId: PGA, sortOrder: 2 }),
    ], LEAGUES);
    const golf = catalog.find(({ sport }) => sport === 'GOLF')?.groups;

    expect(golf?.map(({ name, tiles }) => [name, tiles.map(({ featured, variations }) => [featured.templateKey, variations.map(({ templateKey }) => templateKey)])])).toEqual([
      ['PGA TOUR', [
        ['golf-tiered-pick-6', ['golf-tiered-pick-12']],
        ['golf-budget-pick-6-best-4', []],
      ]],
      ['LPGA Tour', [
        ['golf-tiered-pick-6', ['golf-tiered-top-four-tiers']],
        ['golf-budget-pick-6-best-4', []],
      ]],
    ]);
  });

  it('gives a league with only formats every league of its sport plays a section of its own', () => {
    const catalog = buildLeagueContestCatalog([
      template('horse-racing-tiered', { sportLeagueId: 'us-thoroughbred', isDefault: true }),
      template('horse-racing-budget', { sportLeagueId: 'us-thoroughbred', contestType: 'BUDGET_PICK', isDefault: true }),
    ], [sportLeagueFixture({ id: 'us-thoroughbred', sport: 'HORSE_RACING', name: 'US Thoroughbred', displayOrder: 10 })]);

    expect(catalog.map(({ sport, groups }) => [sport, groups.map(({ name, urlSegment, tiles }) => [name, urlSegment, tiles.length])])).toEqual([
      ['HORSE_RACING', [['US Thoroughbred', 'us-thoroughbred', 2]]],
    ]);
  });

  it('gives a league one tile per format, whatever slots its templates cover, in its sport\'s format order, each led by its default with the other templates of that format as variations', () => {
    const catalog = buildLeagueContestCatalog(TEMPLATES, LEAGUES);
    const nfl = catalog.find(({ sport }) => sport === 'FOOTBALL')?.groups.find(({ name }) => name === 'NFL');

    expect(nfl?.tiles.map(({ featured, variations }) => [featured.templateKey, variations.map(({ templateKey }) => templateKey)])).toEqual([
      ['nfl-tiered-doubling', ['nfl-tiered-doubling-upset-bonus']],
      ['nfl-survivor', ['nfl-playoff-survivor']],
      ['nfl-squares', []],
    ]);
  });

  it('keys each tile by its league, so the same setup copied to two leagues is two tiles', () => {
    const golf = buildLeagueContestCatalog(TEMPLATES, LEAGUES).find(({ sport }) => sport === 'GOLF')?.groups ?? [];
    const keys = golf.flatMap(({ tiles }) => tiles.map(({ key }) => key));

    expect(new Set(keys).size).toBe(keys.length);
  });

  it('counts the contest types it lists for a sport, every league\'s tiles together', () => {
    const catalog = buildLeagueContestCatalog(TEMPLATES, LEAGUES);

    expect(catalog.map(({ sport, groups }) => [sport, contestTypeCount(groups)])).toEqual([['FOOTBALL', 4], ['GOLF', 4]]);
  });

  it('gives the public page one tile per format for each sport, in the API\'s order of sports and of the sport\'s formats, led by the first league\'s default, with no variations', () => {
    const catalog = publicCatalog(TEMPLATES, LEAGUES);

    expect(catalog.map(({ sport, groups }) => [sport, groups.map(({ featured, variations }) => [featured.templateKey, variations.length])])).toEqual([
      ['FOOTBALL', [['nfl-tiered-doubling', 0], ['nfl-survivor', 0], ['nfl-squares', 0]]],
      ['GOLF', [['golf-tiered-pick-6', 0], ['golf-budget-pick-6-best-4', 0]]],
    ]);
  });

  it('keeps the order the API lists the public page\'s sports in, the major team sports first and cycling and running last, never re-sorting them', () => {
    const sports = ['FOOTBALL', 'BASKETBALL', 'BASEBALL', 'GOLF', 'CYCLING', 'RUNNING'] as const;
    const catalog = publicCatalog(
      sports.map((sport) => template(`${sport}-tiered`, { sportLeagueId: `${sport}-league` })),
      sports.map((sport) => sportLeagueFixture({ id: `${sport}-league`, sport, name: `${sport} league` })),
    );

    expect(catalog.map(({ sport }) => sport)).toEqual(['FOOTBALL', 'BASKETBALL', 'BASEBALL', 'GOLF', 'CYCLING', 'RUNNING']);
  });

  it('keeps the order the API lists a sport\'s leagues in on the public page, the NFL before the College Football Playoff, never re-sorting them by name', () => {
    const everyFootballLeague = [XFL, 'arena'].map((sportLeagueId) => template('football-pickem', { id: `pickem-${sportLeagueId}`, sportLeagueId, contestType: 'PICK_EM' }));
    const catalog = publicCatalog([...TEMPLATES, ...everyFootballLeague], [
      sportLeagueFixture({ id: NFL, sport: 'FOOTBALL', name: 'NFL', displayOrder: 10 }),
      sportLeagueFixture({ id: CFP, sport: 'FOOTBALL', name: 'NCAA Men\'s Football', displayOrder: 20 }),
      sportLeagueFixture({ id: 'arena', sport: 'FOOTBALL', name: 'Arena League', displayOrder: null }),
      sportLeagueFixture({ id: XFL, sport: 'FOOTBALL', name: 'XFL', displayOrder: null }),
    ]);

    expect(catalog.find(({ sport }) => sport === 'FOOTBALL')?.leagues.map(({ name }) => name))
      .toEqual(['NFL', 'NCAA Men\'s Football', 'Arena League', 'XFL']);
  });

  it('gives the public page each sport\'s active leagues, each under its own name, with the formats its own templates offer, led by its defaults', () => {
    const catalog = publicCatalog(TEMPLATES, [
      sportLeagueFixture({ id: NFL, sport: 'FOOTBALL', name: 'NFL' }),
      sportLeagueFixture({ id: CFP, sport: 'FOOTBALL', name: 'NCAA Men\'s Football', urlSegment: 'ncaamf' }),
      sportLeagueFixture({ id: XFL, sport: 'FOOTBALL', name: 'XFL', isActive: false }),
      sportLeagueFixture({ id: PGA, sport: 'GOLF', name: 'PGA TOUR' }),
      sportLeagueFixture({ id: LPGA, sport: 'GOLF', name: 'LPGA Tour' }),
    ]);

    expect(catalog.map(({ sport, leagues }) => [sport, leagues.map(({ name, urlSegment, groups }) => [name, urlSegment, groups.map(({ featured }) => featured.templateKey)])])).toEqual([
      ['FOOTBALL', [
        ['NFL', 'nfl', ['nfl-tiered-doubling', 'nfl-survivor', 'nfl-squares']],
        ['NCAA Men\'s Football', 'ncaamf', ['cfp-tiered-doubling']],
      ]],
      ['GOLF', [
        ['PGA TOUR', 'pga-tour', ['golf-tiered-pick-6', 'golf-budget-pick-6-best-4']],
        ['LPGA Tour', 'lpga-tour', ['golf-tiered-pick-6', 'golf-budget-pick-6-best-4']],
      ]],
    ]);
  });

  it('leaves out of the public page a sport whose every league is switched off, so no empty sport chip shows', () => {
    const cycling = template('cycling-tiered', { sportLeagueId: 'uci' });
    const catalog = publicCatalog([...TEMPLATES, cycling], [
      ...LEAGUES,
      sportLeagueFixture({ id: 'uci', sport: 'CYCLING', name: 'UCI WorldTour', isActive: false }),
    ]);

    expect(catalog.map(({ sport }) => sport)).toEqual(['FOOTBALL', 'GOLF']);
  });

  it('builds a sport\'s format tiles on the public page from its active leagues\' setups, never a switched-off league\'s', () => {
    const catalog = publicCatalog([
      template('f1-budget', { sportLeagueId: 'f1', contestType: 'BUDGET_PICK', isDefault: true }),
      template('nascar-tiered', { sportLeagueId: 'nascar', isDefault: true }),
    ], [
      sportLeagueFixture({ id: 'f1', sport: 'AUTO_RACING', name: 'Formula 1' }),
      sportLeagueFixture({ id: 'nascar', sport: 'AUTO_RACING', name: 'NASCAR Cup Series', isActive: false }),
    ]);

    expect(catalog.map(({ sport, groups }) => [sport, groups.map(({ featured }) => featured.templateKey)])).toEqual([['AUTO_RACING', ['f1-budget']]]);
  });

  it('orders a sport\'s public tiles by the API\'s list for the sport, a format only its second league offers included', () => {
    const catalog = buildPublicContestCatalog([
      template('nfl-tiered', { sportLeagueId: NFL, isDefault: true }),
      template('cfp-bracket', { sportLeagueId: CFP, contestType: 'BRACKET', isDefault: true }),
      template('nfl-survivor', { sportLeagueId: NFL, contestType: 'SURVIVOR', isDefault: true }),
    ], [
      sportLeagueFixture({ id: NFL, sport: 'FOOTBALL', name: 'NFL', displayOrder: 10, contestTypes: ['TIERED', 'SURVIVOR'] }),
      sportLeagueFixture({ id: CFP, sport: 'FOOTBALL', name: 'NCAA Men\'s Football', displayOrder: 20, contestTypes: ['BRACKET'] }),
    ], [{ sport: 'FOOTBALL', contestTypes: ['TIERED', 'SURVIVOR', 'BRACKET'], isOffered: true }]);

    expect(catalog.map(({ sport, groups }) => [sport, groups.map(({ contestType }) => contestType)]))
      .toEqual([['FOOTBALL', ['TIERED', 'SURVIVOR', 'BRACKET']]]);
  });

  it('leaves out of the public page a sport league that offers no format', () => {
    const catalog = publicCatalog(TEMPLATES, [...LEAGUES, sportLeagueFixture({ id: XFL, sport: 'FOOTBALL', name: 'XFL' })]);

    expect(catalog.find(({ sport }) => sport === 'FOOTBALL')?.leagues.map(({ name }) => name)).toEqual(['NFL', 'NCAA Men\'s Football']);
  });

  it('keeps the order the API lists sports in and links each league by its stored URL segment', () => {
    // Golf first, as a platform that places golf first would list it.
    const leagues = [
      sportLeagueFixture({ id: PGA, sport: 'GOLF', name: 'PGA TOUR', sportDisplayOrder: 1, urlSegment: 'pga' }),
      sportLeagueFixture({ id: NFL, sport: 'FOOTBALL', name: 'NFL', sportDisplayOrder: 7 }),
    ];

    expect(buildLeagueContestCatalog(TEMPLATES, leagues).map(({ sport, urlSegment }) => [sport, urlSegment]))
      .toEqual([['GOLF', 'golf'], ['FOOTBALL', 'football']]);
    expect(publicCatalog(TEMPLATES, leagues).map(({ sport, leagues: sportLeagues }) => [sport, sportLeagues.map(({ urlSegment }) => urlSegment)]))
      .toEqual([['GOLF', ['pga']], ['FOOTBALL', ['nfl']]]);
  });
});
