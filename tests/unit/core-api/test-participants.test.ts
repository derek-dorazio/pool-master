import type { ContestConfigTemplateListResponse, SelectionStateResponse } from '@poolmaster/contract/sdk';
import { ContestFormat, ContestType, ParticipantType, ScoringFamily, Sport, TemplateCoverageMode, SportEventParticipantStatus } from '@poolmaster/shared/domain';
import { formatLoadReport, LoadAction, LoadMode, LoadSubject } from '../../../packages/core-api/scripts/seed-golf/load-report';
import { SportDataContent, type SportDataFile } from '../../../packages/core-api/scripts/seed-golf/sport-data-file';
import { chooseContestTemplate, choosePicks, openWaitsForField, refuseUnlessTestTarget, testLeagueCode, testLeagueName } from '../../../packages/core-api/scripts/seed-golf/test-participants-data';

type Template = ContestConfigTemplateListResponse['templates'][number];
type Group = NonNullable<SelectionStateResponse['selectionGroups']>[number];

function row(id: string, price: number, extra: Partial<Group['participants'][number]> = {}): Group['participants'][number] {
  return { sportEventParticipantId: id, participantId: `p-${id}`, participantName: id, status: SportEventParticipantStatus.ACTIVE, seedNumber: null, isAvailable: true, price, ...extra };
}

function state(contestType: SelectionStateResponse['contestType'], groups: Group[], lineupSummary: SelectionStateResponse['lineupSummary'] = null): SelectionStateResponse {
  return {
    contestId: 'c', contestName: 'Contest', sportEventId: 'e', acceptsPicks: true, contestType, drawnAt: null, drawOpen: false, rosterSize: 0, status: 'PENDING', myEntryId: null, askedEntryHidden: false,
    entries: [], pickHistories: [], selectionGroups: groups, isComplete: false, lineupSummary, tiebreakerValue: null, tiebreaker: null,
  };
}

function group(groupNumber: number, picksFromGroup: number, participants: Group['participants']): Group {
  return { groupId: `g${groupNumber}`, groupName: `Tier ${groupNumber}`, groupNumber, picksFromGroup, selectedParticipantIds: [], participants };
}

describe('test participants: picking a lineup', () => {
  it('fills each tier with its missing picks, skipping unavailable rows and the ones already picked', () => {
    const tiered = state(ContestType.TIERED, [
      group(1, 2, [row('a', 0, { isSelected: true }), row('b', 0, { isAvailable: false }), row('c', 0), row('d', 0)]),
      group(2, 1, [row('e', 0), row('f', 0)]),
    ]);

    expect(choosePicks(tiered, 0)).toEqual(['c', 'e']);
  });

  it('gives each player a different lineup by starting each tier at a different row', () => {
    const tiered = state(ContestType.TIERED, [group(1, 1, [row('a', 0), row('b', 0), row('c', 0)])]);

    expect([0, 1, 2, 3].map((index) => choosePicks(tiered, index))).toEqual([['a'], ['b'], ['c'], ['a']]);
  });

  it('fills a budget lineup from a varied window of the cheapest, and falls back to the cheapest when the window costs more than is left', () => {
    const field = group(1, 2, [row('w', 400), row('x', 100), row('y', 200), row('z', 300), row('v', 500), row('u', 600)]);
    const summary = (remaining: number) => ({ contestType: ContestType.BUDGET_PICK, salaryCap: 1000, spent: 1000 - remaining, remaining, isOverBudget: false, openSlots: 2, cheapestFill: 300 });

    expect(choosePicks(state(ContestType.BUDGET_PICK, [field], summary(1000)), 1)).toEqual(['z', 'w']);
    expect(choosePicks(state(ContestType.BUDGET_PICK, [field], summary(500)), 1)).toEqual(['x', 'y']);
  });

  it('picks nothing for a complete budget lineup', () => {
    const summary = { contestType: ContestType.BUDGET_PICK, salaryCap: 1000, spent: 300, remaining: 700, isOverBudget: false, openSlots: 0, cheapestFill: 0 };

    expect(choosePicks(state(ContestType.BUDGET_PICK, [group(1, 2, [row('x', 100)])], summary), 0)).toEqual([]);
  });
});

describe('test participants: where and under what name', () => {
  it('refuses staging and prod and takes QA and the local environments', () => {
    for (const environment of ['qa', 'development', 'test', 'ci']) expect(() => refuseUnlessTestTarget(environment, 'Loading test participants')).not.toThrow();
    expect(() => refuseUnlessTestTarget('staging', 'Loading every test data file')).toThrow('Loading every test data file is for QA only, and this site is staging.');
    expect(() => refuseUnlessTestTarget('prod', 'Loading test participants')).toThrow('this site is prod');
  });

  it('gives each sport league its own stable league code, even when their names start alike', () => {
    const men = testLeagueCode(Sport.RUNNING, 'World Marathon Majors (men)');
    const women = testLeagueCode(Sport.RUNNING, 'World Marathon Majors (women)');

    expect(men).toMatch(/^[A-Z0-9]{3,16}$/);
    expect(men).not.toBe(women);
    expect(testLeagueCode(Sport.RUNNING, 'World Marathon Majors (men)')).toBe(men);
  });

  it('keeps two sports\' leagues of the same name in separate test pools', () => {
    expect(testLeagueCode(Sport.HOCKEY, 'Division I')).not.toBe(testLeagueCode(Sport.BASKETBALL, 'Division I'));
    expect(testLeagueName(Sport.HOCKEY, 'Division I')).toBe('Division I Hockey test pool');
    expect(testLeagueName(Sport.BASKETBALL, 'Division I')).toBe('Division I Basketball test pool');
  });

  it('shows test participant rows in the report only on a run that loads them', () => {
    const file: SportDataFile = {
      scope: { sport: Sport.HORSE_RACING, season: 2026, sportLeagues: ['US Thoroughbred'], participantType: ParticipantType.INDIVIDUAL, scoringFamily: ScoringFamily.FINISH_POSITION, contents: [SportDataContent.SCHEDULE] },
      testData: true,
      provenance: { gatheredAt: '2026-10-01', gatheredBy: 'test', sources: [{ name: 'Source', url: 'https://example.com' }] },
      sportLeagues: [],
      schemaVersion: 1,
    };

    expect(formatLoadReport(file, LoadMode.APPLY, [])).not.toContain('| Entry |');
    const report = formatLoadReport(file, LoadMode.APPLY, [
      { sportLeague: 'US Thoroughbred', subject: LoadSubject.ENTRY, action: LoadAction.ADD, name: 'Kentucky Derby picks: Avery Adams', detail: 'entered, picked and submitted' },
    ]);
    expect(report).toContain('| Entry | 1 | 0 | 0 | 0 |');
    expect(report).not.toContain('| Contest |');
  });
});

describe('test participants: which template a test contest is built from', () => {
  const NFL = '00000000-0000-4000-8000-000000000001';

  function template(templateKey: string, fields: Partial<Template>): Template {
    return {
      id: `tpl-${templateKey}`, sportLeagueId: NFL, coverageMode: TemplateCoverageMode.ALL_LISTED, slots: [],
      contestFormat: ContestFormat.ROSTER, contestType: ContestType.TIERED, templateKey, name: templateKey, description: templateKey,
      sortOrder: 1, isDefault: false, active: true,
      configuration: { contestType: ContestType.TIERED, picksPerTier: 1, maxEntriesPerSquad: 1 },
      ...fields,
    } as Template;
  }

  // The NFL's templates as the API lists them for an event (#2010): those covering one of its
  // slots. A week is offered pick'em, survivor and squares; the playoffs, the roster ones too.
  const weekTemplates = [
    template('nfl-pick-em-straight-up', { coverageMode: TemplateCoverageMode.ONE_SLOT, contestFormat: ContestFormat.PREDICTION, contestType: ContestType.PICK_EM, isDefault: true }),
    template('nfl-survivor', { coverageMode: TemplateCoverageMode.FROM_SLOT, contestFormat: ContestFormat.PREDICTION, contestType: ContestType.SURVIVOR, sortOrder: 4, isDefault: true }),
    template('nfl-squares', { coverageMode: TemplateCoverageMode.ONE_SLOT, contestFormat: ContestFormat.SQUARES, contestType: ContestType.SQUARES, sortOrder: 10, isDefault: true }),
  ];
  const playoffTemplates = [
    template('nfl-tiered-pick-3', { sortOrder: 1 }),
    template('nfl-budget-pick-3', { contestType: ContestType.BUDGET_PICK, sortOrder: 2, isDefault: true }),
    template('nfl-random-draw-doubling', { contestType: ContestType.RANDOM_DRAW, sortOrder: 3, isDefault: true }),
    template('nfl-squares', { coverageMode: TemplateCoverageMode.ONE_SLOT, contestFormat: ContestFormat.SQUARES, contestType: ContestType.SQUARES, sortOrder: 10, isDefault: true }),
  ];

  it('builds no test contest on an NFL week, whose offered templates hold no roster one, rather than borrowing a playoff template', () => {
    expect(chooseContestTemplate(weekTemplates)).toBeNull();
  });

  it('builds a playoff test contest from the offered default roster template, never a draw', () => {
    expect(chooseContestTemplate(playoffTemplates)?.templateKey).toBe('nfl-budget-pick-3');
  });

  it('builds from the first roster template in sort order when none offered is a default', () => {
    const offered = [template('second', { sortOrder: 2 }), template('first', { sortOrder: 1 })];

    expect(chooseContestTemplate(offered)?.templateKey).toBe('first');
  });
});

describe('test participants: opening a contest whose field is not decided', () => {
  it('leaves a contest in Set up for a later run when its open is refused because the games before its first round have not decided every team', () => {
    expect(openWaitsForField({ error: { code: 'CONTEST_FIELD_NOT_DECIDED' } })).toBe(true);
  });

  it('treats every other refusal to open as a failure of the run', () => {
    expect(openWaitsForField({ error: { code: 'CONTEST_NOT_DRAFT' } })).toBe(false);
    expect(openWaitsForField(undefined)).toBe(false);
  });
});
