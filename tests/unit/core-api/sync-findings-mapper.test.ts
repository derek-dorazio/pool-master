/** The sync finding DTO (#1999): dates as ISO strings, the changer by display name, and the actions it offers now. */
import { expect } from '@jest/globals';
import {
  JobStartedAs,
  ProviderSeasonType,
  ProviderSyncFindingAction,
  StartPrecision,
  ProviderSyncFindingKind,
  SeriesFormat,
  ProviderSyncFindingReason,
  ProviderSyncFindingSeverity,
  ProviderSyncFindingStatus,
  Sport,
  providerSyncFindingActions,
  BackgroundJobStatus,
  BackgroundJobKind,
  BackgroundJobType,
  EmailTemplateKey,
  FindingsRowSource,
  JobTrigger,
  type ProviderSyncFinding,
} from '@poolmaster/shared/domain';
import { ProviderSyncFindingDtoSchema, ProviderSyncFindingSlotChoiceListResponseSchema } from '@poolmaster/shared/dto';
import { toFindingsRowDto, toProviderSyncFindingCountsDto, toProviderSyncFindingDto, toProviderSyncFindingSlotChoiceDto } from '../../../packages/core-api/src/mappers/sync-findings.mapper';
import { zFindingsListResponse } from '@poolmaster/contract/sdk/schemas';
import { withKindDefinition } from '../../support/sync-finding-definitions';

/** A finding with its kind's actions, as the service hands a finding no override decides to the mapper. */
const toDto = (each: ProviderSyncFinding) => toProviderSyncFindingDto({ finding: each, actions: providerSyncFindingActions(each), kickoffGame: null, slotStart: null, resettleQueuedAt: null });

const AT = new Date('2027-04-15T12:00:00.000Z');
const GAME_ID = '0b6d6c2e-3f1a-4d8b-9c2e-5a7f1e2d3c4b';
const EVENT_ID = '1c7e7d3f-4a2b-4e9c-8d3f-6b8a2f3e4d5c';
const OVERRIDE_ID = '2d8f8e4a-5b3c-4f0d-9e4a-7c9b3a4f5e6d';

function finding(overrides: Partial<ProviderSyncFinding> = {}): ProviderSyncFinding {
  return withKindDefinition({
    id: '5f0c8a8e-5a0e-4c1e-9d43-2f6f8e3e4b10',
    kind: ProviderSyncFindingKind.UNMAPPED_PARTICIPANT,
    severity: ProviderSyncFindingSeverity.WARNING,
    status: ProviderSyncFindingStatus.OPEN,
    sportLeague: { id: '7b2eac0a-7c2a-4e3a-9f65-4b8a0a5a6d32', name: 'PGA TOUR', sport: Sport.GOLF, sportUrlSegment: 'golf' },
    sportEvent: null, sportLeagueSeason: null, match: null,
    provider: null,
    providerValue: 'golfer-9',
    providerSeasonPlace: null,
    providerValueName: null,
    reason: null,
    reasonCount: null,
    syncKind: null,
    participant: null,
    seasonSlot: null,
    cup: null,
    adminOverride: null,
    competition: null,
    waiveNote: null,
    firstSeenAt: AT,
    lastSeenAt: AT,
    seenCount: 2,
    statusChangedAt: AT,
    statusChangedBy: null,
    ...overrides,
  });
}

describe('toProviderSyncFindingDto', () => {
  it('sends a start finding\'s kickoff game with its kickoff as an ISO string, its precision and the entered kickoff\'s override, matching the published schema', () => {
    const dto = toProviderSyncFindingDto({
      finding: finding({ kind: ProviderSyncFindingKind.START_TIME_MISSING }),
      actions: [ProviderSyncFindingAction.ENTER_KICKOFF],
      kickoffGame: { id: GAME_ID, sportEventId: EVENT_ID, kickoff: AT, kickoffPrecision: StartPrecision.DATE, kickoffOverrideId: OVERRIDE_ID },
      slotStart: null, resettleQueuedAt: null,
    });

    expect(ProviderSyncFindingDtoSchema.parse(dto)).toEqual(dto);
    expect(dto.kickoffGame).toEqual({ id: GAME_ID, sportEventId: EVENT_ID, kickoff: '2027-04-15T12:00:00.000Z', kickoffPrecision: StartPrecision.DATE, kickoffOverrideId: OVERRIDE_ID });
  });

  it('sends when a Re-settle finding\'s waiting Re-settle is due as an ISO string, matching the published schema (#3088)', () => {
    const dto = toProviderSyncFindingDto({
      finding: finding({ kind: ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT }),
      actions: [ProviderSyncFindingAction.RESETTLE],
      kickoffGame: null,
      slotStart: null,
      resettleQueuedAt: AT,
    });

    expect(ProviderSyncFindingDtoSchema.parse(dto)).toEqual(dto);
    expect(dto.resettleQueuedAt).toBe('2027-04-15T12:00:00.000Z');
  });

  it('sends a kickoff game with no kickoff yet as a null kickoff', () => {
    const dto = toProviderSyncFindingDto({
      finding: finding({ kind: ProviderSyncFindingKind.START_TIME_MISSING }),
      actions: [ProviderSyncFindingAction.ENTER_KICKOFF],
      kickoffGame: { id: GAME_ID, sportEventId: EVENT_ID, kickoff: null, kickoffPrecision: null, kickoffOverrideId: null },
      slotStart: null, resettleQueuedAt: null,
    });

    expect(dto.kickoffGame).toEqual({ id: GAME_ID, sportEventId: EVENT_ID, kickoff: null, kickoffPrecision: null, kickoffOverrideId: null });
  });

  it('sends a start finding\'s Season slot with its start as an ISO string and its precision, and with a null start where the feed sent none (#3498)', () => {
    const slot = (start: { at: Date; precision: typeof StartPrecision.DATE } | null) => toProviderSyncFindingDto({ finding: finding(), actions: [], kickoffGame: null, slotStart: { seasonSlotId: 'slot-1', start, startOverrideId: null }, resettleQueuedAt: null }).slotStart;

    expect([slot({ at: AT, precision: StartPrecision.DATE }), slot(null)]).toEqual([
      { seasonSlotId: 'slot-1', startsAt: '2027-04-15T12:00:00.000Z', startsAtPrecision: StartPrecision.DATE, startOverrideId: null },
      { seasonSlotId: 'slot-1', startsAt: null, startsAtPrecision: null, startOverrideId: null },
    ]);
  });

  it('sends the actions the service gives, as given, deciding none itself', () => {
    const dto = toProviderSyncFindingDto({ finding: finding(), actions: [], kickoffGame: null, slotStart: null, resettleQueuedAt: null });

    expect(dto.actions).toEqual([]);
  });

  it('sends an OPEN finding the sync raised with its map action first, matching the published schema', () => {
    const dto = toDto(finding());

    expect(ProviderSyncFindingDtoSchema.parse(dto)).toEqual(dto);
    expect(dto).toMatchObject({
      sportEvent: null, provider: null, statusChangedBy: null, firstSeenAt: '2027-04-15T12:00:00.000Z',
      actions: ['MAP_PARTICIPANT', 'RESOLVE', 'WAIVE'],
    });
  });

  it('marks an OPEN error or warning as needing an action, and an OPEN information-only, a resolved or a waived one as not', () => {
    const needsAction = (overrides: Partial<ProviderSyncFinding>) => toDto(finding(overrides)).needsAction;

    expect([
      needsAction({ severity: ProviderSyncFindingSeverity.ERROR }),
      needsAction({ severity: ProviderSyncFindingSeverity.WARNING }),
      needsAction({ severity: ProviderSyncFindingSeverity.INFO }),
      needsAction({ severity: ProviderSyncFindingSeverity.ERROR, status: ProviderSyncFindingStatus.RESOLVED }),
      needsAction({ severity: ProviderSyncFindingSeverity.WARNING, status: ProviderSyncFindingStatus.WAIVED, waiveNote: 'Never scores' }),
    ]).toEqual([true, true, false, false, false]);
  });

  it('sends a waived finding\'s event, Provider and note, names the admin who waived it, and offers only reopen', () => {
    const dto = toDto(finding({
      status: ProviderSyncFindingStatus.WAIVED,
      waiveNote: 'An amateur',
      sportEvent: { id: '8c3fbd1b-8d3b-4f4b-8a76-5c9b1b6b7e43', name: 'The Masters', weekName: null },
      provider: { id: '6f1e9a52-3b7d-4c1a-9e2f-0d5b8a7c4e11', name: 'BALLDONTLIE', namesOurKeys: false },
      statusChangedBy: { id: '9d4fce2c-9e4c-4a5c-9b87-6dac2c7c8f54', firstName: 'Ada', lastName: 'Admin', username: 'ada', email: 'ada@example.test' },
    }));

    expect(ProviderSyncFindingDtoSchema.parse(dto)).toEqual(dto);
    expect(dto).toMatchObject({
      sportEvent: { name: 'The Masters' },
      provider: { name: 'BALLDONTLIE' },
      waiveNote: 'An amateur',
      statusChangedBy: { id: '9d4fce2c-9e4c-4a5c-9b87-6dac2c7c8f54', displayName: 'Ada Admin' },
      actions: ['REOPEN'],
    });
  });

  it('sends why a finding was raised as its reason code and count, apart from the feed\'s own name', () => {
    const dto = toDto(finding({ kind: ProviderSyncFindingKind.REMAP_GAME_UNMATCHED, providerValueName: null, reason: ProviderSyncFindingReason.GAME_AMBIGUOUS_ON_DAY, reasonCount: 2 }));

    expect(ProviderSyncFindingDtoSchema.parse(dto)).toEqual(dto);
    expect(dto).toMatchObject({ providerValueName: null, reason: ProviderSyncFindingReason.GAME_AMBIGUOUS_ON_DAY, reasonCount: 2 });
  });

  it('sends a series finding\'s match with its place in the bracket its length and how it is won, and its decided Games as the count, matching the published schema (#3656)', () => {
    const match = { id: '3c4d5e6f-7a8b-4c9d-8e0f-2a3b4c5d6e7f', roundNumber: 2, matchNumber: 1, seriesGames: 7, seriesFormat: SeriesFormat.BEST_OF };
    const dto = toDto(finding({ kind: ProviderSyncFindingKind.SERIES_GAMES_DO_NOT_FIT, providerValue: null, match, reasonCount: 8 }));

    expect(ProviderSyncFindingDtoSchema.parse(dto)).toEqual(dto);
    expect(dto).toMatchObject({ match, reasonCount: 8, providerValue: null });
  });

  it('sends a finding\'s own team and Season slot by id and name, with the slot\'s kind and week', () => {
    const team = { id: '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d', name: 'Kansas City Chiefs' };
    const slot = { id: '2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e', name: 'Week 5', slotKind: 'WEEK', weekNumber: 5 };
    const dto = toDto(finding({ participant: team, seasonSlot: slot as ProviderSyncFinding['seasonSlot'] }));

    expect(ProviderSyncFindingDtoSchema.parse(dto)).toEqual(dto);
    expect(dto).toMatchObject({ participant: team, seasonSlot: slot });
  });
  it('sends a box score player-not-in-Game finding with the team the feed\'s line gave, and with no team where that team is not mapped', () => {
    const team = { id: '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d', name: 'Baltimore Ravens' };
    const named = toDto(finding({ kind: ProviderSyncFindingKind.BOX_SCORE_PLAYER_NOT_IN_GAME, providerValue: '33', participant: team }));
    const unnamed = toDto(finding({ kind: ProviderSyncFindingKind.BOX_SCORE_PLAYER_NOT_IN_GAME, providerValue: '33', participant: null }));

    expect(ProviderSyncFindingDtoSchema.parse(named)).toEqual(named);
    expect(named).toMatchObject({ providerValue: '33', participant: team });
    expect(unnamed.participant).toBeNull();
  });
  it('sends an unmapped season place finding with its typed season type and place, and no vendor value', () => {
    const dto = toDto(finding({
      kind: ProviderSyncFindingKind.SLOT_VALUE_UNMAPPED, providerValue: null, providerSeasonPlace: { seasonType: ProviderSeasonType.POSTSEASON, place: 5 },
    }));

    expect(ProviderSyncFindingDtoSchema.parse(dto)).toEqual(dto);
    expect(dto).toMatchObject({ providerValue: null, providerSeasonPlace: { seasonType: 'POSTSEASON', place: 5 } });
  });
});

describe('toProviderSyncFindingSlotChoiceDto', () => {
  it('answers a slot a tournament name can be linked to with its key, kind, week, name and a copy of its patterns', () => {
    const patterns = ['the memorial tournament'];
    const dto = toProviderSyncFindingSlotChoiceDto({ slotDefinitionId: '5b1f4c0e-3d7a-4f8e-9a52-1c3e8f2d6a10', key: 'MEMORIAL', slotKind: 'TOURNAMENT', weekNumber: null, name: 'Memorial Tournament', patterns });
    patterns.push('jack\'s invitational');

    expect(ProviderSyncFindingSlotChoiceListResponseSchema.parse({ slots: [dto] }).slots).toEqual([{
      slotDefinitionId: '5b1f4c0e-3d7a-4f8e-9a52-1c3e8f2d6a10', key: 'MEMORIAL', slotKind: 'TOURNAMENT', weekNumber: null, name: 'Memorial Tournament', patterns: ['the memorial tournament'],
    }]);
  });
});

describe('toFindingsRowDto (#3309)', () => {
  const JOB_ID = '00000000-0000-4000-8000-000000000031';

  it('maps a sync finding row with its finding and no failed job, and a failed job row with its Activity row and no finding, both passing the contract schema', () => {
    const syncRow = toFindingsRowDto({ rowId: finding().id, status: ProviderSyncFindingStatus.OPEN, sportLeague: finding().sportLeague, sportEvent: null, source: FindingsRowSource.SYNC_FINDING, severity: ProviderSyncFindingSeverity.WARNING, needsAction: true, at: AT, finding: { finding: finding(), actions: providerSyncFindingActions(finding()), kickoffGame: null, slotStart: null, resettleQueuedAt: null } });
    const jobRow = toFindingsRowDto({
      rowId: JOB_ID, status: ProviderSyncFindingStatus.OPEN, sportLeague: null, sportEvent: { id: EVENT_ID, name: 'Week 3', weekName: null }, source: FindingsRowSource.FAILED_JOB, severity: ProviderSyncFindingSeverity.ERROR, needsAction: true, at: AT,
      failedJob: {
        job: { id: JOB_ID, type: BackgroundJobType.RECHECK_REMINDERS, payload: { of: 'ALL_CONTESTS' }, status: BackgroundJobStatus.FAILED, runAt: AT, attempts: 4, itemErrorCount: 0, trigger: JobTrigger.SYSTEM, startedAs: JobStartedAs.FOLLOW_UP, createdAt: AT, completedAt: AT, lastError: 'connection lost' },
        kind: BackgroundJobKind.EMAIL,
        syncRunIds: [], sportLeague: null, sportEvent: null, waitingUntil: null, canRetry: true, canClose: true,
      },
    });

    expect([syncRow.source, syncRow.finding?.id, syncRow.failedJob, syncRow.at]).toEqual([FindingsRowSource.SYNC_FINDING, finding().id, null, AT.toISOString()]);
    expect([jobRow.source, jobRow.finding, jobRow.failedJob?.id, jobRow.failedJob?.canClose, jobRow.severity]).toEqual([FindingsRowSource.FAILED_JOB, null, JOB_ID, true, ProviderSyncFindingSeverity.ERROR]);
    expect([syncRow.rowId, syncRow.sportLeague, syncRow.sportEvent]).toEqual([finding().id, { id: finding().sportLeague.id, name: 'PGA TOUR' }, null]);
    expect([jobRow.rowId, jobRow.status, jobRow.sportLeague, jobRow.sportEvent]).toEqual([JOB_ID, ProviderSyncFindingStatus.OPEN, null, { id: EVENT_ID, name: 'Week 3', weekName: null }]);
    expect(zFindingsListResponse.safeParse({ rows: [syncRow, jobRow] }).success).toBe(true);
  });

  it('maps a failed email row with its kind, how many failed and the newest error, and no finding or failed job, passing the contract schema (#4595)', () => {
    const row = toFindingsRowDto({
      rowId: EmailTemplateKey.CONTEST_RESULTS, status: ProviderSyncFindingStatus.OPEN, sportLeague: null, sportEvent: null,
      source: FindingsRowSource.FAILED_EMAIL, severity: ProviderSyncFindingSeverity.ERROR, needsAction: true, at: AT,
      failedEmail: { templateKey: EmailTemplateKey.CONTEST_RESULTS, failedCount: 200, newestQueuedAt: AT, newestError: 'Access denied' },
    });

    expect(row).toEqual({
      rowId: EmailTemplateKey.CONTEST_RESULTS, status: ProviderSyncFindingStatus.OPEN, sportLeague: null, sportEvent: null,
      source: FindingsRowSource.FAILED_EMAIL, severity: ProviderSyncFindingSeverity.ERROR, needsAction: true, at: AT.toISOString(),
      finding: null, failedJob: null, overrideRow: null,
      failedEmail: { templateKey: EmailTemplateKey.CONTEST_RESULTS, failedCount: 200, newestError: 'Access denied' },
    });
    expect(zFindingsListResponse.safeParse({ rows: [row] }).success).toBe(true);
  });

  it('maps the counts needing action with the total, each league\'s share and the failed jobs about no league', () => {
    expect(toProviderSyncFindingCountsDto({ total: 3, sportLeagues: [{ sportLeagueId: 'league-1', count: 2 }], withoutSportLeague: 1 })).toEqual({
      needsAction: 3, sportLeagues: [{ sportLeagueId: 'league-1', count: 2 }], withoutSportLeague: 1,
    });
  });
});
