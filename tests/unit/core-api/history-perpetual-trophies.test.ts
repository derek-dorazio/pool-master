/**
 * Perpetual trophies (#874, #2024): one per contest setup a league runs again Season after
 * Season, keyed by its template (and, for a one-slot setup, the slot definitions it covers), with
 * a plate per Season naming its winners. An open and a closed year's contests arrive in one shape.
 */
import { ContestType, TemplateCoverageMode, trophyKeyOf, type TrophyKeySource } from '@poolmaster/shared/domain';
import type { HistoryContestTrophy } from '@poolmaster/shared/db';
import { buildPerpetualTrophies } from '../../../packages/core-api/src/modules/history/perpetual-trophies';
import { buildHistoryContest as contest } from '../../support/in-memory-championship';

/** A trophy as `[name, [seasonName, contest ids, winners][]]`. */
function shape(trophies: ReturnType<typeof buildPerpetualTrophies>) {
  return trophies.map((trophy) => [trophy.name, trophy.plates.map((plate) => [plate.seasonName, plate.contests.map((row) => row.id), plate.winnerSquadIds])]);
}

/** A one-slot tiered contest on the Masters slot, which awards a trophy, as its key is read. */
const source = (overrides: Partial<TrophyKeySource> = {}): TrophyKeySource => ({
  templateId: 'masters-tiered',
  coverageMode: TemplateCoverageMode.ONE_SLOT,
  contestType: ContestType.TIERED,
  slotDefinitions: [{ id: 'masters', awardsTrophy: true }],
  ...overrides,
});
const week = { slotDefinitions: [{ id: 'week-1', awardsTrophy: false }] };

/** The trophy a contest is on: the Masters one unless told. */
const trophy = (overrides: Partial<HistoryContestTrophy> = {}): { trophy: HistoryContestTrophy } => ({
  trophy: { key: { templateId: 'masters-tiered', slotDefinitionIds: ['masters'] }, setupName: 'Tiered', soleSlotName: 'Masters', event: null, ...overrides },
});

describe('perpetual trophy key', () => {
  it('keys a one-slot contest by its template and the sorted slot definitions it covers', () => {
    expect(trophyKeyOf(source({ slotDefinitions: [{ id: 'open', awardsTrophy: true }, { id: 'masters', awardsTrophy: true }] })))
      .toEqual({ templateId: 'masters-tiered', slotDefinitionIds: ['masters', 'open'] });
  });

  it('keys a bracket and a season-long pool by their template alone', () => {
    expect(trophyKeyOf(source({ templateId: 'bracket', coverageMode: TemplateCoverageMode.ALL_LISTED, slotDefinitions: [] })))
      .toEqual({ templateId: 'bracket', slotDefinitionIds: [] });
    expect(trophyKeyOf(source({ templateId: 'season', coverageMode: TemplateCoverageMode.FROM_SLOT, ...week })))
      .toEqual({ templateId: 'season', slotDefinitionIds: [] });
  });

  it('gives no trophy to a one-slot contest on a week, or one covering no slot', () => {
    expect(trophyKeyOf(source(week))).toBeNull();
    expect(trophyKeyOf(source({ slotDefinitions: [] }))).toBeNull();
  });

  it('gives a squares contest no trophy, as it names no winner in History', () => {
    expect(trophyKeyOf(source({ contestType: ContestType.SQUARES }))).toBeNull();
  });
});

describe('perpetual trophies', () => {
  it('names a plate per Season newest first, with every 1st place squad on a tie', () => {
    const trophies = buildPerpetualTrophies([
      contest('masters-2024', 2024, [['eagles', 1], ['birdies', 1]]),
      contest('masters-2025', 2025, [['bogeys', 1], ['eagles', 2]]),
    ]);

    expect(shape(trophies)).toEqual([
      ['Masters Tiered', [['2025', ['masters-2025'], ['bogeys']], ['2024', ['masters-2024'], ['eagles', 'birdies']]]],
    ]);
  });

  it('shows a trophy from its first Season', () => {
    expect(shape(buildPerpetualTrophies([contest('masters-2025', 2025)]))).toEqual([['Masters Tiered', [['2025', ['masters-2025'], []]]]]);
  });

  it('keeps two majors on the same template as two trophies', () => {
    const trophies = buildPerpetualTrophies([
      contest('masters', 2025),
      contest('memorial', 2025, [], trophy({ key: { templateId: 'masters-tiered', slotDefinitionIds: ['memorial'] }, soleSlotName: 'Memorial' })),
    ]);

    expect(trophies.map((row) => [row.name, row.slotDefinitionIds])).toEqual([
      ['Masters Tiered', ['masters']],
      ['Memorial Tiered', ['memorial']],
    ]);
  });

  it('puts two runs of a setup in one Season on one plate, the one completed last first, with both winners', () => {
    const trophies = buildPerpetualTrophies([
      contest('early', 2025, [['eagles', 1]], { completedAt: new Date('2025-04-10T00:00:00.000Z') }),
      contest('late', 2025, [['birdies', 1], ['eagles', 1]], { completedAt: new Date('2025-04-20T00:00:00.000Z') }),
    ]);

    expect(shape(trophies)).toEqual([['Masters Tiered', [['2025', ['late', 'early'], ['birdies', 'eagles']]]]]);
  });

  it('puts a closed year\'s contest that no longer exists on the same trophy as the open year\'s, by the key its close saved', () => {
    const trophies = buildPerpetualTrophies([
      contest('saved-row', 2025, [['eagles', 1]], { contestId: null }),
      contest('masters-2026', 2026, [['birdies', 1]]),
    ]);

    expect(shape(trophies)).toEqual([['Masters Tiered', [['2026', ['masters-2026'], ['birdies']], ['2025', ['saved-row'], ['eagles']]]]]);
  });

  it('names a bracket by its event, a week event\'s by its week, and a season-long pool by its sports league', () => {
    const trophies = buildPerpetualTrophies([
      contest('bracket', 2025, [], { sportLeagueName: 'NFL', ...trophy({ key: { templateId: 'bracket', slotDefinitionIds: [] }, setupName: 'Bracket', soleSlotName: null, event: { name: 'NFL Playoffs', weekName: null } }) }),
      contest('season', 2025, [], { sportLeagueName: 'NFL', ...trophy({ key: { templateId: 'season', slotDefinitionIds: [] }, setupName: 'Survivor', soleSlotName: null }) }),
      contest('week', 2025, [], { sportLeagueName: 'NFL', ...trophy({ key: { templateId: 'week', slotDefinitionIds: [] }, setupName: 'Pick\'em', soleSlotName: null, event: { name: null, weekName: { league: 'NFL', weekNumber: 5 } } }) }),
    ]);

    expect(trophies.map((row) => row.name)).toEqual(['NFL Playoffs Bracket', 'NFL Survivor', 'NFL Week 5 Pick\'em']);
  });

  it('names two setups on the same slot by their own setup names, so they never share a name', () => {
    const trophies = buildPerpetualTrophies([
      contest('best-four', 2025, [], trophy({ key: { templateId: 'best-four', slotDefinitionIds: ['masters'] }, setupName: 'Tiered: best 4 count' })),
      contest('top-ten', 2025, [], trophy({ key: { templateId: 'top-ten', slotDefinitionIds: ['masters'] }, setupName: 'Tiered: top 10' })),
    ]);

    expect(trophies.map((row) => row.name)).toEqual(['Masters Tiered: best 4 count', 'Masters Tiered: top 10']);
  });

  it('leaves out a contest that earns no trophy', () => {
    expect(buildPerpetualTrophies([contest('week', 2025, [['eagles', 1]], { trophy: null })])).toEqual([]);
  });

  it('carries the Season before each plate from the model, so a skipped Season is not assumed', () => {
    const trophies = buildPerpetualTrophies([
      contest('masters-2021', 2021, [], { previousSeasonId: 'season-2019' }),
      contest('masters-2019', 2019),
    ]);

    expect(trophies[0]?.plates.map((plate) => [plate.seasonId, plate.previousSeasonId])).toEqual([
      ['season-2021', 'season-2019'],
      ['season-2019', 'season-2018'],
    ]);
  });
});
