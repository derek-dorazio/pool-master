/** Sync finding mapper (#1999): the domain finding to its DTO, with the actions the service says it offers now (#3349). */
import { FindingsRowSource, providerSyncFindingNeedsAction, formatPersonName } from '@poolmaster/shared/domain';
import type { ProviderSyncFindingView } from '../modules/ingestion/findings/provider-sync-finding-service';
import type { FindingsNeedingAction, FindingsRow } from '../modules/ingestion/findings/findings-service';
import type { SlotNamePatternChoice } from '@poolmaster/shared/db';
import type { FindingsRowDto, ProviderSyncFindingCountsResponse, ProviderSyncFindingDto, ProviderSyncFindingSlotChoiceDto } from '@poolmaster/shared/dto';
import { toActivityJobDto } from './activity.mapper';

export function toProviderSyncFindingDto({ finding, actions, kickoffGame, slotStart, resettleQueuedAt }: ProviderSyncFindingView): ProviderSyncFindingDto {
  return {
    id: finding.id,
    kind: finding.kind,
    severity: finding.severity,
    status: finding.status,
    sportLeague: { id: finding.sportLeague.id, name: finding.sportLeague.name, sport: finding.sportLeague.sport, sportUrlSegment: finding.sportLeague.sportUrlSegment },
    sportEvent: finding.sportEvent === null ? null : { id: finding.sportEvent.id, name: finding.sportEvent.name, weekName: finding.sportEvent.weekName },
    provider: finding.provider === null ? null : { id: finding.provider.id, name: finding.provider.name },
    providerValue: finding.providerValue,
    providerValueName: finding.providerValueName,
    reason: finding.reason,
    reasonCount: finding.reasonCount,
    providerSeasonPlace: finding.providerSeasonPlace,
    syncKind: finding.syncKind,
    participant: finding.participant === null ? null : { id: finding.participant.id, name: finding.participant.name },
    seasonSlot: finding.seasonSlot === null ? null : { id: finding.seasonSlot.id, name: finding.seasonSlot.name, slotKind: finding.seasonSlot.slotKind, weekNumber: finding.seasonSlot.weekNumber },
    cup: finding.cup === null ? null : { id: finding.cup.id, leagueName: finding.cup.leagueName, championshipYear: finding.cup.championshipYear, nameKind: finding.cup.nameKind, properName: finding.cup.properName },
    adminOverride: finding.adminOverride === null ? null : { id: finding.adminOverride.id, fact: finding.adminOverride.fact },
    competition: finding.competition === null ? null : { id: finding.competition.id, code: finding.competition.code, name: finding.competition.name },
    sportLeagueSeason: finding.sportLeagueSeason === null ? null : { id: finding.sportLeagueSeason.id, name: finding.sportLeagueSeason.name },
    match: finding.match === null ? null : { id: finding.match.id, roundNumber: finding.match.roundNumber, matchNumber: finding.match.matchNumber, seriesGames: finding.match.seriesGames, seriesFormat: finding.match.seriesFormat },
    waiveNote: finding.waiveNote,
    firstSeenAt: finding.firstSeenAt.toISOString(),
    lastSeenAt: finding.lastSeenAt.toISOString(),
    seenCount: finding.seenCount,
    statusChangedAt: finding.statusChangedAt.toISOString(),
    statusChangedBy: finding.statusChangedBy === null
      ? null
      : { id: finding.statusChangedBy.id, displayName: formatPersonName(finding.statusChangedBy) },
    needsAction: providerSyncFindingNeedsAction(finding),
    actions: [...actions],
    resettleQueuedAt: resettleQueuedAt?.toISOString() ?? null,
    kickoffGame: kickoffGame === null
      ? null
      : { id: kickoffGame.id, sportEventId: kickoffGame.sportEventId, kickoff: kickoffGame.kickoff?.toISOString() ?? null, kickoffPrecision: kickoffGame.kickoffPrecision, kickoffOverrideId: kickoffGame.kickoffOverrideId },
    slotStart: slotStart === null
      ? null
      : { seasonSlotId: slotStart.seasonSlotId, startsAt: slotStart.start?.at.toISOString() ?? null, startsAtPrecision: slotStart.start?.precision ?? null, startOverrideId: slotStart.startOverrideId },
  };
}

/** A slot "link to existing" offers (#2011), as the slot choices route sends it. */
export function toProviderSyncFindingSlotChoiceDto(choice: SlotNamePatternChoice): ProviderSyncFindingSlotChoiceDto {
  return {
    slotDefinitionId: choice.slotDefinitionId,
    key: choice.key,
    slotKind: choice.slotKind,
    weekNumber: choice.weekNumber,
    name: choice.name,
    patterns: [...choice.patterns],
  };
}

/** The findings needing action (#3308, #3303): the total for the Findings menu, and each sport league's share for its Issues number. */
export function toProviderSyncFindingCountsDto(counts: FindingsNeedingAction): ProviderSyncFindingCountsResponse {
  return {
    needsAction: counts.total,
    sportLeagues: counts.sportLeagues.map((league) => ({ sportLeagueId: league.sportLeagueId, count: league.count })),
    withoutSportLeague: counts.withoutSportLeague,
  };
}

/** One Findings row (#3309): a sync finding with its actions, a failed job as its Activity row, or a kind of email we failed to send. */
export function toFindingsRowDto(row: FindingsRow): FindingsRowDto {
  return {
    rowId: row.rowId,
    source: row.source,
    status: row.status,
    sportLeague: row.sportLeague === null ? null : { id: row.sportLeague.id, name: row.sportLeague.name },
    sportEvent: row.sportEvent === null ? null : { id: row.sportEvent.id, name: row.sportEvent.name, weekName: row.sportEvent.weekName },
    severity: row.severity,
    needsAction: row.needsAction,
    at: row.at.toISOString(),
    finding: row.source === FindingsRowSource.SYNC_FINDING ? toProviderSyncFindingDto(row.finding) : null,
    failedJob: row.source === FindingsRowSource.FAILED_JOB ? toActivityJobDto(row.failedJob) : null,
    failedEmail: row.source === FindingsRowSource.FAILED_EMAIL
      ? { templateKey: row.failedEmail.templateKey, failedCount: row.failedEmail.failedCount, newestError: row.failedEmail.newestError }
      : null,
    overrideRow: row.source === FindingsRowSource.ADMIN_OVERRIDE_ROW
      ? { subject: row.overrideRow.subject.subject, subjectId: row.overrideRow.subject.subjectId, findings: row.overrideRow.findings.map(toProviderSyncFindingDto) }
      : null,
  };
}
