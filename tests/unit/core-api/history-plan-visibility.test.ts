import { PlanFeature } from '@poolmaster/shared/domain';
import { lockedBy, squadYearInPlan, yearLinesLockedBy } from '../../../packages/core-api/src/modules/history/plan-visibility';
import type { SquadChampionshipView } from '../../../packages/core-api/src/modules/championship/championship-views';
import type {
  SquadCupView,
  SquadYearView,
} from '../../../packages/core-api/src/modules/history/history-views';

// A team's history on a lower plan (#948, #4122): its championship and cup rows are hidden, not
// deleted, and a section the plan lacks names the feature.

const THIS_YEAR = 2026;
const SQUAD = { id: 'squad-1', name: 'Big Dawgs' } as SquadYearView['squad'];
const CHAMPIONSHIP_ROW = { cupName: 'Big Dawgs Cup' } as SquadChampionshipView;
const CUP_ROW = { contestsCounted: 2 } as SquadCupView;

function squadYear(year: number, isOver = year < THIS_YEAR): SquadYearView {
  return { squad: SQUAD, year, isOver, championship: CHAMPIONSHIP_ROW, cups: [CUP_ROW] };
}

describe('squadYearInPlan', () => {
  it('keeps the championship and cup rows when the plan has both', () => {
    const view = squadYear(THIS_YEAR);

    expect(squadYearInPlan(view, new Set([PlanFeature.CHAMPIONSHIP, PlanFeature.CUP_STANDINGS]))).toEqual(view);
  });

  it('hides the championship row without CHAMPIONSHIP and the cup rows without CUP_STANDINGS, each on its own', () => {
    expect(squadYearInPlan(squadYear(THIS_YEAR), new Set([PlanFeature.CUP_STANDINGS])))
      .toMatchObject({ championship: null, cups: [CUP_ROW] });
    expect(squadYearInPlan(squadYear(THIS_YEAR), new Set([PlanFeature.CHAMPIONSHIP])))
      .toMatchObject({ championship: CHAMPIONSHIP_ROW, cups: [] });
  });
});

describe('lockedBy', () => {
  it('names the feature the league lacks, and nothing for one it has', () => {
    expect(lockedBy(new Set([PlanFeature.CHAMPIONSHIP]), PlanFeature.TROPHY_SHELF)).toBe(PlanFeature.TROPHY_SHELF);
    expect(lockedBy(new Set([PlanFeature.TROPHY_SHELF]), PlanFeature.TROPHY_SHELF)).toBeNull();
  });
});

describe('yearLinesLockedBy', () => {
  it.each([
    ['past years when the plan lacks them, whatever else it lacks', [], PlanFeature.PAST_YEARS],
    ['the championship when the league has neither it nor cups, as no line would hold a place', [PlanFeature.PAST_YEARS], PlanFeature.CHAMPIONSHIP],
    ['nothing with past years and cups alone', [PlanFeature.PAST_YEARS, PlanFeature.CUP_STANDINGS], null],
    ['nothing with past years and the championship alone', [PlanFeature.PAST_YEARS, PlanFeature.CHAMPIONSHIP], null],
  ])('names %s', (_what, features, expected) => {
    expect(yearLinesLockedBy(new Set(features))).toBe(expected);
  });
});
