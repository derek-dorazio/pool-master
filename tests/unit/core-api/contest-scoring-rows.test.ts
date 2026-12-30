import { GamePickBasis, ScoringDefinition, TiebreakerKind, type ContestScoring } from '@poolmaster/shared/domain';
import { mapScoring, mapTiebreaker, replaceScoring, scoringConfigurationCreate, type ScoringConfigurationRow } from '../../../packages/core-api/src/adapters/contest-scoring-rows';
import { asOwnerClient } from '../../support/prisma-double';

/** A scoring row by `scoringDefinition` with no settings rows, to which a test adds its definition's one. */
function row(scoringDefinition: ScoringDefinition, settings: Partial<ScoringConfigurationRow> = {}): ScoringConfigurationRow {
  return { id: 'scoring-1', scoringDefinition, tiebreaker: null, strokesToPar: null, finishPoints: null, gamePoints: null, ...settings };
}

const GAME_POINTS = { pointsPerWin: 10, roundMultiplier: 2, upsetBonusPerSeed: 1, nonKnockoutPointsPerWin: null, pickBasis: GamePickBasis.STRAIGHT_UP };

describe('contest scoring rows (#2018)', () => {
  it('reads a tiebreaker row as its kind and range, and no row as no tiebreaker', () => {
    expect([mapTiebreaker({ tiebreaker: { kind: TiebreakerKind.GAME_TOTAL_POINTS, min: 0, max: 120 } }), mapTiebreaker({ tiebreaker: null })])
      .toEqual([{ kind: TiebreakerKind.GAME_TOTAL_POINTS, min: 0, max: 120 }, null]);
  });

  it.each<[string, ScoringConfigurationRow, ContestScoring]>([
    ['strokes to par its unplayed round', row(ScoringDefinition.STROKES_TO_PAR_TOTAL, { strokesToPar: { unplayedRoundToPar: 8 } }), { scoringDefinition: ScoringDefinition.STROKES_TO_PAR_TOTAL, settings: { unplayedRoundToPar: 8 } }],
    ['finish points its places in order and its did-not-finish points', row(ScoringDefinition.FINISH_POSITION_POINTS, { finishPoints: { didNotFinishPoints: 0, places: [{ place: 1, points: 25 }, { place: 2, points: 18 }] } }),
      { scoringDefinition: ScoringDefinition.FINISH_POSITION_POINTS, settings: { didNotFinishPoints: 0, places: [{ place: 1, points: 25 }, { place: 2, points: 18 }] } }],
    ['knockout round points without the pick basis a knockout always has', row(ScoringDefinition.KNOCKOUT_ROUND_POINTS, { gamePoints: GAME_POINTS }),
      { scoringDefinition: ScoringDefinition.KNOCKOUT_ROUND_POINTS, settings: { pointsPerWin: 10, roundMultiplier: 2, upsetBonusPerSeed: 1, nonKnockoutPointsPerWin: null } }],
    ['a composite total no settings, its profile weighing each stat', row(ScoringDefinition.COMPOSITE_TOTAL), { scoringDefinition: ScoringDefinition.COMPOSITE_TOTAL, settings: {} }],
    ['a pick\'em\'s correct pick its points and pick basis', row(ScoringDefinition.CORRECT_PICK, { gamePoints: { ...GAME_POINTS, pickBasis: GamePickBasis.AGAINST_THE_SPREAD } }),
      { scoringDefinition: ScoringDefinition.CORRECT_PICK, settings: { pointsPerWin: 10, pickBasis: GamePickBasis.AGAINST_THE_SPREAD } }],
    ['a survivor\'s correct pick no settings', row(ScoringDefinition.CORRECT_PICK), { scoringDefinition: ScoringDefinition.CORRECT_PICK, settings: null }],
    ['squares nothing but its definition', row(ScoringDefinition.SQUARES_PERIOD_WIN), { scoringDefinition: ScoringDefinition.SQUARES_PERIOD_WIN }],
  ])('reads %s', (_name, stored, scoring) => {
    expect(mapScoring(stored)).toEqual(scoring);
  });

  it.each([ScoringDefinition.STROKES_TO_PAR_TOTAL, ScoringDefinition.FINISH_POSITION_POINTS, ScoringDefinition.KNOCKOUT_ROUND_POINTS])(
    'fails loudly on a %s row with no settings row, never reading a guess',
    (scoringDefinition) => {
      expect(() => mapScoring(row(scoringDefinition))).toThrow(`Scoring configuration scoring-1 scores by ${scoringDefinition} but has no settings row`);
    },
  );

  it.each<[string, ContestScoring, Record<string, unknown>]>([
    ['strokes to par its unplayed round', { scoringDefinition: ScoringDefinition.STROKES_TO_PAR_TOTAL, settings: { unplayedRoundToPar: 8 } }, { strokesToPar: { create: { unplayedRoundToPar: 8 } } }],
    ['finish points each place', { scoringDefinition: ScoringDefinition.FINISH_POSITION_POINTS, settings: { didNotFinishPoints: 1, places: [{ place: 1, points: 25 }] } },
      { finishPoints: { create: { didNotFinishPoints: 1, places: { create: [{ place: 1, points: 25 }] } } } }],
    ['knockout points picked straight up, with no points for a win before the knockout rounds unless set', { scoringDefinition: ScoringDefinition.KNOCKOUT_ROUND_POINTS, settings: { pointsPerWin: 10, roundMultiplier: 2, upsetBonusPerSeed: 1 } },
      { gamePoints: { create: { pointsPerWin: 10, roundMultiplier: 2, upsetBonusPerSeed: 1, nonKnockoutPointsPerWin: null, pickBasis: GamePickBasis.STRAIGHT_UP } } }],
    ['knockout points with what a win before the knockout rounds scores', { scoringDefinition: ScoringDefinition.KNOCKOUT_ROUND_POINTS, settings: { pointsPerWin: 2, roundMultiplier: 2, upsetBonusPerSeed: 0, nonKnockoutPointsPerWin: 1 } },
      { gamePoints: { create: { pointsPerWin: 2, roundMultiplier: 2, upsetBonusPerSeed: 0, nonKnockoutPointsPerWin: 1, pickBasis: GamePickBasis.STRAIGHT_UP } } }],
    ['a composite total no settings row', { scoringDefinition: ScoringDefinition.COMPOSITE_TOTAL, settings: {} }, {}],
    ['a pick\'em\'s correct pick with no multiplier and no upset bonus', { scoringDefinition: ScoringDefinition.CORRECT_PICK, settings: { pointsPerWin: 3, pickBasis: GamePickBasis.STRAIGHT_UP } },
      { gamePoints: { create: { pointsPerWin: 3, roundMultiplier: 1, upsetBonusPerSeed: 0, pickBasis: GamePickBasis.STRAIGHT_UP } } }],
    ['a survivor\'s correct pick no settings row', { scoringDefinition: ScoringDefinition.CORRECT_PICK, settings: null }, {}],
    ['squares no settings row', { scoringDefinition: ScoringDefinition.SQUARES_PERIOD_WIN }, {}],
  ])('writes for %s, with no tiebreaker when it has none', (_name, scoring, settings) => {
    expect(scoringConfigurationCreate('CONTEST', scoring, null)).toEqual({ kind: 'CONTEST', scoringDefinition: scoring.scoringDefinition, ...settings });
  });

  it('writes a tiebreaker beside the settings when the scoring has one', () => {
    expect(scoringConfigurationCreate('CONTEST', { scoringDefinition: ScoringDefinition.SQUARES_PERIOD_WIN }, { kind: TiebreakerKind.GAME_TOTAL_POINTS, min: 0, max: 99 }))
      .toEqual({ kind: 'CONTEST', scoringDefinition: ScoringDefinition.SQUARES_PERIOD_WIN, tiebreaker: { create: { kind: TiebreakerKind.GAME_TOTAL_POINTS, min: 0, max: 99 } } });
  });

  it('replaces scoring by deleting every settings row, then writing the definition and its new row, leaving the tiebreaker alone', async () => {
    const calls: string[] = [];
    const table = (name: string) => ({ deleteMany: jest.fn(async () => { calls.push(`delete ${name}`); return { count: 1 }; }) });
    const update = jest.fn(async () => { calls.push('update configuration'); return {}; });
    const tx = asOwnerClient<'contests'>({
      contestScoringStrokesToPar: table('strokesToPar'),
      contestScoringFinishPoints: table('finishPoints'),
      contestScoringGamePoints: table('gamePoints'),
      contestScoringConfiguration: { update },
    });

    await replaceScoring(tx, 'CONTEST', 'scoring-1', { scoringDefinition: ScoringDefinition.STROKES_TO_PAR_TOTAL, settings: { unplayedRoundToPar: 8 } });

    expect(calls).toEqual(['delete strokesToPar', 'delete finishPoints', 'delete gamePoints', 'update configuration']);
    expect(update).toHaveBeenCalledWith({ where: { id_kind: { id: 'scoring-1', kind: 'CONTEST' } }, data: { scoringDefinition: ScoringDefinition.STROKES_TO_PAR_TOTAL, strokesToPar: { create: { unplayedRoundToPar: 8 } } } });
  });
});
