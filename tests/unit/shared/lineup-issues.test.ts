/** What stops a roster lineup being submitted, and which reason the pick page gives (#4364). */
import {
  firstLineupIssue,
  LineupIssueKind,
  PicksSubmitRefusal,
  rosterSubmitRefusal,
  type LineupIssue,
} from '@poolmaster/shared/domain';

const ROSTER_SHORT: LineupIssue = { kind: LineupIssueKind.ROSTER_SHORT, pickCount: 1, rosterSize: 2 };
const TIER_SHORT: LineupIssue = { kind: LineupIssueKind.TIER_SHORT, tierNames: ['Tier 2'] };
const OVER_BUDGET: LineupIssue = { kind: LineupIssueKind.OVER_BUDGET, spent: 140, salaryCap: 100 };

describe('firstLineupIssue', () => {
  it('names a short tier ahead of a short roster, and either ahead of the budget, whatever order they come in', () => {
    expect(firstLineupIssue([OVER_BUDGET, ROSTER_SHORT, TIER_SHORT])).toBe(TIER_SHORT);
    expect(firstLineupIssue([OVER_BUDGET, ROSTER_SHORT])).toBe(ROSTER_SHORT);
    expect(firstLineupIssue([OVER_BUDGET])).toBe(OVER_BUDGET);
    expect(firstLineupIssue([])).toBeNull();
  });
});

describe('rosterSubmitRefusal', () => {
  it.each([
    { given: 'picks that take no changes, though submitted and short', entry: { takesChanges: false, submitted: true, issues: [ROSTER_SHORT] }, refusal: PicksSubmitRefusal.PICKS_CLOSED },
    { given: 'a submitted entry', entry: { takesChanges: true, submitted: true, issues: [] }, refusal: PicksSubmitRefusal.ALREADY_SUBMITTED },
    { given: 'a short tier', entry: { takesChanges: true, submitted: false, issues: [TIER_SHORT] }, refusal: PicksSubmitRefusal.PICKS_INCOMPLETE },
    { given: 'a roster both short and over budget', entry: { takesChanges: true, submitted: false, issues: [OVER_BUDGET, ROSTER_SHORT] }, refusal: PicksSubmitRefusal.PICKS_INCOMPLETE },
    { given: 'a full roster over budget', entry: { takesChanges: true, submitted: false, issues: [OVER_BUDGET] }, refusal: PicksSubmitRefusal.OVER_BUDGET },
    { given: 'a full draft lineup within its budget', entry: { takesChanges: true, submitted: false, issues: [] }, refusal: null },
  ])('answers $refusal for $given', ({ entry, refusal }) => {
    expect(rosterSubmitRefusal(entry)).toBe(refusal);
  });
});
