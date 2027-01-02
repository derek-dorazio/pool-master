/**
 * The closed year's record (#3971): what the year close copies of each final contest, so History
 * never reads a contest, an entry, a Season or an event of a year that is over.
 */
import type { YearCloseContest } from '@poolmaster/shared/db';
import { ClosedYearFinishOutcome, ContestResultCount, ContestType, pointsOf, SquadStatus, TemplateCoverageMode } from '@poolmaster/shared/domain';
import { yearCloseRecordOf, type YearCloseInput } from '../../../packages/core-api/src/modules/championship/year-close-record';
import { ALL_CONTESTS_PROFILE, CUP_CONTESTS_PROFILE, STANDARD_PROFILE } from '../../support/points-profiles';
import { expectDefined } from '../../support/expect-defined';
import { withTypeDefinition } from '../../support/contest-type-definitions';

const SETTLED = new Date('2025-04-13T23:00:00.000Z');

function contest(overrides: Partial<YearCloseContest> = {}): YearCloseContest {
  return withTypeDefinition({
    id: 'masters-tiered',
    name: 'Masters Tiered',
    contestType: ContestType.TIERED,
    template: { id: 'tiered', name: 'Tiered Picks', coverageMode: TemplateCoverageMode.ONE_SLOT },
    slotDefinitions: [{ id: 'masters', name: 'Masters', awardsTrophy: true }],
    event: { name: 'Masters Tournament 2025', weekName: null },
    sportLeagueId: 'pga',
    sportLeagueName: 'PGA TOUR',
    season: { id: 'pga-2025', name: '2025' },
    previousSeasonId: 'pga-2024',
    endedAt: SETTLED,
    settledAt: SETTLED,
    entryCount: 3,
    enteredSquadIds: ['ann', 'bo', 'cy'],
    finishes: [
      { squadId: 'ann', place: 1, tiedCount: 1, rankedEntryCount: 3 },
      { squadId: 'bo', place: 2, tiedCount: 2, rankedEntryCount: 3 },
      { squadId: 'cy', place: 2, tiedCount: 2, rankedEntryCount: 3 },
    ],
    ...overrides,
  });
}

const record = (contests: YearCloseContest[], championship = ALL_CONTESTS_PROFILE, cupContestIds: ReadonlySet<string> = new Set()) =>
  yearCloseRecordOf({ profiles: { points: STANDARD_PROFILE, championship }, cupName: 'Office Cup', cupContestIds, squads: [], contests });
const only = (row: YearCloseContest, championship = ALL_CONTESTS_PROFILE, cupContestIds: ReadonlySet<string> = new Set()) =>
  expectDefined(record([row], championship, cupContestIds).contests.at(0));

describe('yearCloseRecordOf (#3971)', () => {
  it('names the profiles it was scored on and what the league calls its championship, which the close freezes', () => {
    expect(record([], CUP_CONTESTS_PROFILE)).toMatchObject({ platformPointsProfileId: STANDARD_PROFILE.id, platformChampionshipProfileId: CUP_CONTESTS_PROFILE.id, cupName: 'Office Cup' });
  });

  it('gives each placed squad its place and its points under the year\'s points profile, tied squads sharing the places they cover', () => {
    expect(only(contest()).finishes).toEqual([
      { squadId: 'ann', outcome: ClosedYearFinishOutcome.PLACED, place: 1, tiedCount: 1, points: 1000 },
      { squadId: 'bo', outcome: ClosedYearFinishOutcome.PLACED, place: 2, tiedCount: 2, points: 725 },
      { squadId: 'cy', outcome: ClosedYearFinishOutcome.PLACED, place: 2, tiedCount: 2, points: 725 },
    ]);
    expect(only(contest()).rankedEntryCount).toBe(3);
  });

  it('records a squad that entered and was not placed as ENTERED_NOT_PLACED, with no place to misread', () => {
    const row = only(contest({ enteredSquadIds: ['ann', 'bo', 'cy', 'dee'], entryCount: 4 }));

    expect(row.finishes.at(-1)).toEqual({ squadId: 'dee', outcome: ClosedYearFinishOutcome.ENTERED_NOT_PLACED });
    expect(row.entryCount).toBe(4);
  });

  it('counts a contest as the year\'s championship profile counts it: every finish, or only a cup contest', () => {
    expect(only(contest()).championshipCount).toBe(ContestResultCount.COUNTED);
    expect(only(contest(), CUP_CONTESTS_PROFILE)).toMatchObject({ championshipCount: ContestResultCount.NOT_COUNTED, countedInCup: false });
    expect(only(contest(), CUP_CONTESTS_PROFILE, new Set(['masters-tiered']))).toMatchObject({ championshipCount: ContestResultCount.COUNTED, countedInCup: true });
  });

  it('records a contest nobody placed in as no result, with a ranked field of 0', () => {
    expect(only(contest({ finishes: [] }))).toMatchObject({ championshipCount: ContestResultCount.NO_RESULT, rankedEntryCount: 0 });
  });

  it('records a squares contest as not in the championship, with no trophy and every entered squad not placed', () => {
    const row = only(contest({ contestType: ContestType.SQUARES, finishes: [], enteredSquadIds: ['ann', 'bo'] }));

    expect(row).toMatchObject({ championshipCount: ContestResultCount.NOT_IN_CHAMPIONSHIP, trophyTemplateId: null, trophySlotDefinitionIds: [] });
    expect(row.finishes.map((finish) => finish.outcome)).toEqual([ClosedYearFinishOutcome.ENTERED_NOT_PLACED, ClosedYearFinishOutcome.ENTERED_NOT_PLACED]);
  });

  it('keys a one-slot contest\'s trophy by its setup and its slots, and a bracket or season pool by its setup alone', () => {
    expect(only(contest())).toMatchObject({ trophyTemplateId: 'tiered', trophySlotDefinitionIds: ['masters'], soleSlotName: 'Masters' });
    expect(only(contest({
      template: { id: 'bracket', name: 'Playoff Bracket', coverageMode: TemplateCoverageMode.ALL_LISTED },
      slotDefinitions: [{ id: 'wild-card', name: null, awardsTrophy: false }, { id: 'final', name: 'Super Bowl', awardsTrophy: true }],
    }))).toMatchObject({ trophyTemplateId: 'bracket', trophySlotDefinitionIds: [], soleSlotName: null });
  });

  it('gives no trophy to a one-slot contest on a slot that awards none, or to a contest made from no setup', () => {
    expect(only(contest({ slotDefinitions: [{ id: 'week-3', name: null, awardsTrophy: false }] }))).toMatchObject({ trophyTemplateId: null, trophySlotDefinitionIds: [], setupName: 'Tiered Picks' });
    expect(only(contest({ template: null }))).toMatchObject({ trophyTemplateId: null, trophySlotDefinitionIds: [], setupName: null });
  });

  it('copies the one event\'s name as its stored name or its week number, and neither for several events', () => {
    expect(only(contest())).toMatchObject({ eventName: 'Masters Tournament 2025', eventWeekNumber: null });
    expect(only(contest({ event: { name: null, weekName: { league: 'NFL', weekNumber: 3 } } }))).toMatchObject({ eventName: null, eventWeekNumber: 3 });
    expect(only(contest({ event: null }))).toMatchObject({ eventName: null, eventWeekNumber: null });
  });

  it('ranks every active squad on the finishes the year counts, in the order their contests settled: place counts and games played with each, level squads sharing a place in name order, an active squad that never placed last on 0', () => {
    const squads: YearCloseInput['squads'] = [
      { id: 'cy', name: 'Cy', status: SquadStatus.ACTIVE },
      { id: 'bo', name: 'Bo', status: SquadStatus.ACTIVE },
      { id: 'ann', name: 'Ann', status: SquadStatus.ACTIVE },
      { id: 'dee', name: 'Dee', status: SquadStatus.ACTIVE },
    ];
    const first = { place: 1, tiedCount: 1, rankedEntryCount: 3 };
    const shared = { place: 2, tiedCount: 2, rankedEntryCount: 3 };

    expect(yearCloseRecordOf({ profiles: { points: STANDARD_PROFILE, championship: ALL_CONTESTS_PROFILE }, cupName: 'Office Cup', cupContestIds: new Set(), squads, contests: [contest()] }).standings).toEqual([
      { squadId: 'ann', position: 1, displayPosition: '1', points: pointsOf(STANDARD_PROFILE, first), placeCounts: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0], played: 1 },
      { squadId: 'bo', position: 2, displayPosition: 'T2', points: pointsOf(STANDARD_PROFILE, shared), placeCounts: [0, 1, 0, 0, 0, 0, 0, 0, 0, 0], played: 1 },
      { squadId: 'cy', position: 2, displayPosition: 'T2', points: pointsOf(STANDARD_PROFILE, shared), placeCounts: [0, 1, 0, 0, 0, 0, 0, 0, 0, 0], played: 1 },
      { squadId: 'dee', position: 4, displayPosition: '4', points: 0, placeCounts: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], played: 0 },
    ]);
  });

  it('ranks an inactive squad only when it placed in a counted contest, and counts no finish of a contest the year\'s profile leaves out', () => {
    const squads: YearCloseInput['squads'] = [
      { id: 'ann', name: 'Ann', status: SquadStatus.INACTIVE },
      { id: 'gone', name: 'Gone', status: SquadStatus.INACTIVE },
      { id: 'bo', name: 'Bo', status: SquadStatus.ACTIVE },
    ];
    const input = { cupName: 'Office Cup', cupContestIds: new Set<string>(), squads, contests: [contest()] };

    expect(yearCloseRecordOf({ ...input, profiles: { points: STANDARD_PROFILE, championship: ALL_CONTESTS_PROFILE } }).standings.map((row) => row.squadId)).toEqual(['ann', 'bo']);
    // On Cup contests with no cup counting the contest, nobody placed: only the active squad is ranked, on 0.
    expect(yearCloseRecordOf({ ...input, profiles: { points: STANDARD_PROFILE, championship: CUP_CONTESTS_PROFILE } }).standings)
      .toEqual([{ squadId: 'bo', position: 1, displayPosition: '1', points: 0, placeCounts: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], played: 0 }]);
  });
});
