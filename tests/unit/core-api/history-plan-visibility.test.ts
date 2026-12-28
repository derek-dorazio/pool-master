import { PlanFeature } from '@poolmaster/shared/domain';
import { squadHistoryInPlan, squadYearInPlan } from '../../../packages/core-api/src/modules/history/plan-visibility';
import type { SquadChampionshipView } from '../../../packages/core-api/src/modules/championship/championship-views';
import type {
  SquadCupView,
  SquadHistoryView,
  SquadYearView,
} from '../../../packages/core-api/src/modules/history/history-views';

// A squad page on a lower plan (#948): its championship and cup rows are hidden, not deleted,
// and its earlier years are left out without PAST_YEARS.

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

describe('squadHistoryInPlan', () => {
  const history: SquadHistoryView = {
    squad: SQUAD,
    medals: { firsts: 3, seconds: 1, thirds: 0, topTens: 6 },
    trophies: [],
    // The year before still open after the calendar turned, as a 2025 NFL year is until its Super Bowl.
    years: [squadYear(THIS_YEAR), squadYear(THIS_YEAR - 1, false), squadYear(THIS_YEAR - 2)],
    plates: [],
  };

  it('keeps every year with PAST_YEARS', () => {
    const shown = squadHistoryInPlan(history, new Set([PlanFeature.PAST_YEARS, PlanFeature.CHAMPIONSHIP, PlanFeature.CUP_STANDINGS]));

    expect(shown.years.map((year) => year.year)).toEqual([THIS_YEAR, THIS_YEAR - 1, THIS_YEAR - 2]);
  });

  it('leaves out the years that are over without PAST_YEARS, keeping a year still open after the calendar turned, hides each year\'s rows the plan lacks, and keeps the medals', () => {
    const shown = squadHistoryInPlan(history, new Set([PlanFeature.TROPHY_SHELF]));

    expect(shown.years).toEqual([
      { squad: SQUAD, year: THIS_YEAR, isOver: false, championship: null, cups: [] },
      { squad: SQUAD, year: THIS_YEAR - 1, isOver: false, championship: null, cups: [] },
    ]);
    expect(shown.medals).toEqual(history.medals);
  });
});
