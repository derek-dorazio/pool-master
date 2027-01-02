/**
 * Sport catalog mapper (#236) — Sport, SportLeague and a ranking upload's preview rows to their
 * canonical DTOs.
 */

import {
  AUTO_RELEASE_DAYS_RANGE,
  SportLeagueIssueType,
  type AdminSlotStatusTarget,
  assertNever,
  getSportDefinition,
  type SlotWindow,
  type SportConfig,
  type SportLeague,
  type SportEventOverview,
  type SportLeagueEventOverview,
  type SportLeagueIssue,
  type SportLeagueIssueTarget,
  type SportLeagueOverview,
  type SportLeagueParticipantOverview,
  type SportLeagueProviderMapping,
  type SportLeagueSeasonDetail,
  type SportLeagueSeasonList,
  type SeasonSlotEventWithCounts,
  type SportLeagueSeasonSlot,
  type SportLeagueConference,
  type SportLeaguePosition,
  type SportLeaguePositionProviderCode,
  type SportLeagueStructure,
  type SportLeagueSetupCheck,
  type SportLeagueSync,
  type SportLeagueSyncs,
  isSeasonPhaseOver,
  slotNeedsDates,
  type SlotWindowRefusal,
} from '@poolmaster/shared/domain';
import type { SportEventPlayerFieldRow } from '@poolmaster/shared/db';
import type { UnfinishedPlayerPickContests } from '../modules/sport-catalog/clutch-card-offering-reader';
import type { ClutchCardsRunningDetails, ProviderSwitchNotReadyDetails } from '@poolmaster/shared/dto/error-details.dto';
import type {
  SportDto,
  SportLeagueDto,
  SportLeagueSettingsDto,
  SportLeagueProviderMappingDto,
  SportLeagueSetupCheckListResponse,
  SportLeagueSyncListResponse,
  SportLeagueIssueDto,
  SportLeagueEventOverviewDto,
  SportEventOverviewDto,
  SportEventPlayerFieldRowDto,
  SportLeagueOverviewDto,
  SportLeagueParticipantOverviewDto,
  SportLeagueSeasonDto,
  SportLeagueSeasonListResponse,
  SportLeagueSeasonSlotDto,
  SportLeagueConferenceDto,
  SportLeagueConferenceProviderCodeDto,
  SportLeaguePositionDto,
  SportLeagueStructureResponse,
  SportLeagueSyncDto,
  SyncableProviderLeagueDto,
  SeasonSlotWindowResponse,
  SeasonSlotStartConsequenceDto,
  WeekPollFillConsequenceDto,
  WeekPollResponse,
  SeasonSlotStartResponse,
  SyncProviderChangeDto,
  SeasonSlotEventDto,
  SeasonScheduleStateResponse,
  SetSeasonScheduleStateResponse,
} from '@poolmaster/shared/dto/sport-catalog.dto';
import { toAdminOverrideNamedWhereDto, toSeasonScheduleEntryDto } from './admin-overrides.mapper';
import type { SeasonSlotStartConsequence, SeasonSlotStartEntry } from '../modules/events/season-slot-start-service';
import type { WeekPollFillConsequence, WeekPollFillEntry } from '../modules/events/week-poll-fill-service';
import type { SeasonScheduleCompleteEntry, SeasonScheduleStateView } from '../modules/sport-catalog/season-schedule-state-service';
import type { SportLeagueSummary, SyncableProviderLeague, SyncProviderChange } from '../modules/sport-catalog/sport-league-service';

export function mapSportToDto(sport: SportConfig): SportDto {
  return {
    id: sport.id,
    sport: sport.sport,
    urlSegment: sport.urlSegment,
    displayOrder: sport.displayOrder,
    createdAt: sport.createdAt.toISOString(),
    updatedAt: sport.updatedAt.toISOString(),
  };
}


/** A sport league's provider mapping as the web reads it: its Provider row id stays on the server. */
function toSportLeagueProviderMappingDto(mapping: SportLeagueProviderMapping): SportLeagueProviderMappingDto {
  const { id, providerLeagueId, providerLeagueCode, providerLeagueName, providerCode, providerName } = mapping;
  return { id, providerLeagueId, providerLeagueCode, providerLeagueName, providerCode, providerName };
}

export function mapSportLeagueToDto(sportLeague: SportLeagueSummary): SportLeagueDto {
  return {
    id: sportLeague.id,
    sportId: sportLeague.sportId,
    sport: sportLeague.sport,
    sportUrlSegment: sportLeague.sportUrlSegment,
    sportDisplayOrder: sportLeague.sportDisplayOrder,
    sportName: getSportDefinition(sportLeague.sport).name,
    contestTypes: [...sportLeague.contestTypes],
    name: sportLeague.name,
    urlSegment: sportLeague.urlSegment,
    currentSeasonId: sportLeague.currentSeasonId,
    timeZone: sportLeague.timeZone,
    isActive: sportLeague.isActive,
    syncProviders: sportLeague.syncProviders.map(({ syncKind, mapping }) => ({ syncKind, mapping: toSportLeagueProviderMappingDto(mapping) })),
    autoReleaseDaysBeforeStart: sportLeague.autoReleaseDaysBeforeStart,
    autoReleaseDaysRange: { ...AUTO_RELEASE_DAYS_RANGE },
    platformTierProfileId: sportLeague.platformTierProfileId,
    pricingProfile: sportLeague.pricingProfile,
    platformScoringProfileId: sportLeague.platformScoringProfileId,
    platformRatingProfileId: sportLeague.platformRatingProfileId,
    platformLockProfileId: sportLeague.platformLockProfileId,
    playerPlatformTierProfileId: sportLeague.playerPlatformTierProfileId,
    noun: sportLeague.noun,
    participantType: sportLeague.participantType,
    scoringFamily: sportLeague.scoringFamily,
    displayOrder: sportLeague.displayOrder,
    participantCount: sportLeague.participantCount,
    sportEventCount: sportLeague.sportEventCount,
    createdAt: sportLeague.createdAt.toISOString(),
    updatedAt: sportLeague.updatedAt.toISOString(),
  };
}

/** A sport league's settings, as its settings dialog reads and saves them (#4022). */
export function toSportLeagueSettingsDto(sportLeague: SportLeague): SportLeagueSettingsDto {
  return {
    id: sportLeague.id,
    name: sportLeague.name,
    isActive: sportLeague.isActive,
    autoReleaseDaysBeforeStart: sportLeague.autoReleaseDaysBeforeStart,
    autoReleaseDaysRange: { ...AUTO_RELEASE_DAYS_RANGE },
    platformTierProfileId: sportLeague.platformTierProfileId,
    pricingProfile: sportLeague.pricingProfile,
    platformScoringProfileId: sportLeague.platformScoringProfileId,
    platformRatingProfileId: sportLeague.platformRatingProfileId,
  };
}

/** One sport league's row on the root admin's Sports page (#1847). */
export function mapSportLeagueOverviewToDto(overview: SportLeagueOverview): SportLeagueOverviewDto {
  return {
    id: overview.id,
    sport: overview.sport,
    sportUrlSegment: overview.sportUrlSegment,
    sportDisplayOrder: overview.sportDisplayOrder,
    name: overview.name,
    providerCode: overview.providerCode,
    providerName: overview.providerName,
    syncProviders: overview.syncProviders.map((each) => ({ kind: each.kind, providerCode: each.providerCode, providerName: each.providerName })),
    hasOneSyncProvider: overview.hasOneSyncProvider,
    isActive: overview.isActive,
    syncHealth: overview.syncHealth,
    issues: overview.issues.map(mapSportLeagueIssueToDto),
    issueCount: overview.issueCount,
    season: overview.season === null ? null : { start: overview.season.start.toISOString(), end: overview.season.end.toISOString() },
    nextEventStartsAt: overview.nextEventStartsAt?.toISOString() ?? null,
    nextEventStartsAtPrecision: overview.nextEventStartsAtPrecision,
    eventCount: overview.eventCount,
  };
}

export function mapSportLeagueIssueToDto(issue: SportLeagueIssue): SportLeagueIssueDto {
  const item = (entry: { occurredAt: Date; target: SportLeagueIssueTarget }) => ({
    occurredAt: entry.occurredAt.toISOString(),
    target: { type: entry.target.type, id: entry.target.id },
  });
  switch (issue.type) {
    case SportLeagueIssueType.FINDINGS:
      return { type: issue.type, count: issue.count, items: issue.items.map((entry) => ({ severity: entry.severity, count: entry.count })) };
    case SportLeagueIssueType.SYNC:
      return { type: issue.type, count: issue.count, items: issue.items.map((entry) => ({ ...item(entry), label: entry.label, syncKind: entry.syncKind })) };
    case SportLeagueIssueType.RELEASE:
      return { type: issue.type, count: issue.count, items: issue.items.map((entry) => ({ ...item(entry), name: entry.name, weekName: entry.weekName, failedChecks: entry.failedChecks })) };
    default:
      return assertNever(issue);
  }
}

/** A provider league a sport league may sync from (#2064). */
export function mapSyncableProviderLeagueToDto(league: SyncableProviderLeague): SyncableProviderLeagueDto {
  return { providerLeagueId: league.providerLeagueId, providerLeagueName: league.providerLeagueName, providerName: league.providerName, remapTarget: league.remapTarget };
}

/** A league's setup checks (#3303), as the API judged them. */
export function mapSportLeagueSetupChecksToResponse(checks: readonly SportLeagueSetupCheck[]): SportLeagueSetupCheckListResponse {
  return {
    checks: checks.map(({ key, state, action, actionTargetId, findingId, failingCount }) => ({ key, state, action, actionTargetId, findingId, failingCount })),
  };
}

export function mapSportLeagueSyncsToResponse({ provider, offersIdentityMappings, syncs }: SportLeagueSyncs): SportLeagueSyncListResponse {
  return {
    provider: provider === null
      ? null
      : {
        providerId: provider.providerId,
        providerLeagueId: provider.providerLeagueId,
        name: provider.name,
        loadExpectations: provider.loadExpectations.map(({ syncKind, expectedGapMinutes }) => ({ syncKind, expectedGapMinutes })),
        offersIdentityMappings,
      },
    syncs: syncs.map(mapSportLeagueSyncToDto),
  };
}

function mapSportLeagueSyncToDto(sync: SportLeagueSync): SportLeagueSyncDto {
  return {
    kind: sync.kind,
    health: sync.health,
    mode: sync.mode,
    offReason: sync.offReason,
    providerName: sync.providerName,
    action: sync.action,
    expectedGapMinutes: sync.expectedGapMinutes,
    documentDownloads: [...sync.documentDownloads],
    lastRun: sync.lastRun === null
      ? null
      : {
        id: sync.lastRun.id,
        status: sync.lastRun.status,
        createdAt: sync.lastRun.createdAt.toISOString(),
        startedAt: sync.lastRun.startedAt?.toISOString() ?? null,
        outcomeCode: sync.lastRun.outcomeCode,
        errorMessage: sync.lastRun.errorMessage,
        changedCount: sync.lastRun.changedCount,
      },
  };
}

export function mapSportEventPlayerFieldRowToDto(row: SportEventPlayerFieldRow): SportEventPlayerFieldRowDto {
  return {
    sportEventParticipantId: row.sportEventParticipantId,
    participantId: row.participantId,
    name: row.name,
    status: row.status,
    teamSportEventParticipantId: row.teamSportEventParticipantId,
    teamName: row.teamName,
    positionCode: row.positionCode,
    tierNumber: row.tierNumber,
  };
}


export function mapSportEventOverviewToDto(overview: SportEventOverview): SportEventOverviewDto {
  return {
    syncHealth: overview.syncHealth,
    syncs: overview.syncs.map(mapSportLeagueSyncToDto),
    issues: overview.issues.map(mapSportLeagueIssueToDto),
    releaseMode: overview.releaseMode,
    releaseAt: overview.releaseAt?.toISOString() ?? null,
    releaseAtKind: overview.releaseAtKind,
    tierOrderBasis: overview.tierOrderBasis,
    tierOrderCoversField: overview.tierOrderCoversField,
    tierOrderSources: overview.tierOrderSources,
    fieldFeed: overview.fieldFeed.map((row) => ({
      sportEventParticipantId: row.sportEventParticipantId,
      feedId: row.feedId,
      lastInFeedAt: row.lastInFeedAt?.toISOString() ?? null,
    })),
    eventPagePath: overview.eventPagePath,
  };
}

export function mapSportLeagueEventOverviewToDto(event: SportLeagueEventOverview): SportLeagueEventOverviewDto {
  return {
    id: event.id,
    name: event.name,
    weekName: event.weekName,
    sportLeagueSeasonId: event.sportLeagueSeasonId,
    startDate: event.startDate.toISOString(),
    endDate: event.endDate?.toISOString() ?? null,
    status: event.status,
    releaseMode: event.releaseMode,
    releaseAt: event.releaseAt?.toISOString() ?? null,
    releaseAtKind: event.releaseAtKind,
    lastReleaseCheck: event.lastReleaseCheck === null
      ? null
      : { checkedAt: event.lastReleaseCheck.checkedAt.toISOString(), outcome: event.lastReleaseCheck.outcome, failedChecks: event.lastReleaseCheck.failedChecks },
    fieldSize: event.fieldSize,
    issues: event.issues.map(mapSportLeagueIssueToDto),
    lastSyncedAt: event.lastSyncedAt?.toISOString() ?? null,
  };
}

export function mapSportLeagueParticipantOverviewToDto(participant: SportLeagueParticipantOverview): SportLeagueParticipantOverviewDto {
  return {
    id: participant.id,
    name: participant.name,
    participantType: participant.participantType,
    shortName: participant.shortName,
    nationality: participant.nationality,
    abbreviation: participant.abbreviation,
    ranking: participant.ranking,
    feedId: participant.feedId,
    lastInFeedAt: participant.lastInFeedAt?.toISOString() ?? null,
    addedBy: participant.addedBy,
    correctionTakesNote: participant.correctionTakesNote,
    createdAt: participant.createdAt.toISOString(),
    roster: participant.roster === null ? null : {
      teamId: participant.roster.teamId,
      teamName: participant.roster.teamName,
      positionCode: participant.roster.positionCode,
      lastSeenAt: participant.roster.lastSeenAt.toISOString(),
      rating: participant.roster.rating,
      ratingAsOf: participant.roster.ratingAsOf === null ? null : { ...participant.roster.ratingAsOf },
    },
  };
}

export function mapSportLeaguePositionToDto(position: SportLeaguePosition): SportLeaguePositionDto {
  return {
    id: position.id,
    code: position.code,
    displayOrder: position.displayOrder,
    isFieldEligible: position.isFieldEligible,
    providerCodes: position.providerCodes.map(mapProviderCodeToDto),
  };
}

/** One provider's code for a position, conference or division, with its provider league. */
function mapProviderCodeToDto(providerCode: SportLeaguePositionProviderCode): SportLeagueConferenceProviderCodeDto {
  return {
    providerCode: providerCode.providerCode,
    provider: providerCode.provider,
    providerLeagueCode: providerCode.providerLeagueCode,
    providerLeagueName: providerCode.providerLeagueName,
  };
}

/** A sport league's conference with its divisions (#2052): every field as it is, in the reader's order. */
export function mapSportLeagueConferenceToDto(conference: SportLeagueConference): SportLeagueConferenceDto {
  return {
    id: conference.id,
    code: conference.code,
    name: conference.name,
    description: conference.description,
    displayOrder: conference.displayOrder,
    providerCodes: conference.providerCodes.map(mapProviderCodeToDto),
    divisions: conference.divisions.map((division) => ({
      id: division.id,
      code: division.code,
      name: division.name,
      description: division.description,
      displayOrder: division.displayOrder,
      providerCodes: division.providerCodes.map(mapProviderCodeToDto),
    })),
  };
}

/** A sport league's structure (#2002): every field as it is, in the order the service gave it. */
export function mapSportLeagueStructureToDto(structure: SportLeagueStructure): SportLeagueStructureResponse {
  return {
    phases: structure.phases.map((phase) => ({
      id: phase.id,
      phase: phase.phase,
      isSynced: phase.isSynced,
      competitions: phase.competitions.map((competition) => ({
        id: competition.id,
        code: competition.code,
        orderIndex: competition.orderIndex,
        conferenceId: competition.conferenceId,
        eventGrouping: competition.eventGrouping,
        fieldSource: competition.fieldSource,
        slots: competition.slots.map((slot) => ({
          id: slot.id,
          key: slot.key,
          slotKind: slot.slotKind,
          weekNumber: slot.weekNumber,
          name: slot.name,
          awardsTrophy: slot.awardsTrophy,
          squaresEligible: slot.squaresEligible,
          isNeutralSite: slot.isNeutralSite,
          seriesFormat: slot.seriesFormat,
          seriesGames: slot.seriesGames,
          pairing: slot.pairing,
          matchFormat: slot.matchFormat,
          canEndTied: slot.canEndTied,
          periodUnit: slot.periodUnit,
          periodCount: slot.periodCount,
          providerMappings: slot.providerMappings.map((mapping) => ({
            id: mapping.id,
            providerId: mapping.providerId,
            providerName: mapping.providerName,
            providerLeagueCode: mapping.providerLeagueCode,
            providerLeagueName: mapping.providerLeagueName,
            matchType: mapping.matchType,
            providerValue: mapping.providerValue,
            providerSeasonPlace: mapping.providerSeasonPlace,
          })),
        })),
      })),
    })),
  };
}

/**
 * One Season with its provider ids, phases, competitions and slots (#2003, #2153), in the order the
 * domain gave them; each slot's covering event and findings count from the Season list's `counts` (#3409).
 */
function mapSportLeagueSeasonToDto(season: SportLeagueSeasonDetail, counts: Pick<SportLeagueSeasonList, 'events' | 'openFindingsBySlot' | 'slotStatusMoves' | 'windowRefusals'>): SportLeagueSeasonDto {
  const phases = season.phases.map((phase) => {
    const competitions = phase.competitions.map((competition) => {
      const slots = competition.slots.map((read) => {
        // A covering event gone since the Seasons were read leaves the slot free (the service logs it).
        const event = coveringEvent(counts.events, read.sportEventId);
        const slot = { ...read, sportEventId: event?.id ?? null };
        return {
        ...mapSportLeagueSeasonSlotToDto(slot, slotStatusMovesOf(counts.slotStatusMoves, slot.id)),
        sportEventId: slot.sportEventId,
        placedByWindow: slot.placedByWindow,
        placedByConfirmedGames: slot.placedByConfirmedGames,
        windowRefusal: windowRefusalOf(counts.windowRefusals, slot.id),
        // The one rule (#1924), for the Seasons the sync reads.
        needsDates: season.readBySync && slotNeedsDates(slot),
        bracketSeatCount: slot.bracketSeatCount,
        event: event === null ? null : toSeasonSlotEventDto(event),
        openFindingCount: counts.openFindingsBySlot.get(slot.id) ?? 0,
        };
      });
      return {
        id: competition.id,
        sportLeagueCompetitionId: competition.sportLeagueCompetitionId,
        code: competition.code,
        orderIndex: competition.orderIndex,
        status: competition.status,
        championParticipantId: competition.championParticipantId,
        championName: competition.championName,
        slots,
        slotsNeedingDates: slots.filter((slot) => slot.needsDates).length,
      };
    });
    return { id: phase.id, phase: phase.phase, isSynced: phase.isSynced, status: phase.status, isOver: isSeasonPhaseOver(phase.status), competitions };
  });
  return {
    id: season.id,
    name: season.name,
    championshipYear: season.championshipYear,
    startsAt: season.startsAt.toISOString(),
    endsAt: season.endsAt.toISOString(),
    isCurrent: season.isCurrent,
    providerMappings: season.providerMappings.map((mapping) => ({
      id: mapping.id,
      providerId: mapping.providerId,
      providerName: mapping.providerName,
      providerLeagueId: mapping.providerLeagueId,
      providerLeagueCode: mapping.providerLeagueCode,
      providerSeasonId: mapping.providerSeasonId,
    })),
    phases,
    slotsNeedingDates: phases.flatMap((phase) => phase.competitions).reduce((total, competition) => total + competition.slotsNeedingDates, 0),
    scheduleState: season.scheduleState,
  };
}

/** A sport league's Seasons, with those that have slots needing dates named apart (#4402), both latest first as the domain gave them. */
export function mapSportLeagueSeasonListToDto(list: SportLeagueSeasonList): SportLeagueSeasonListResponse {
  const seasons = list.seasons.map((season) => mapSportLeagueSeasonToDto(season, list));
  return {
    seasons,
    seasonsNeedingDates: seasons
      .filter((season) => season.slotsNeedingDates > 0)
      .map(({ id, name, slotsNeedingDates }) => ({ sportLeagueSeasonId: id, name, slotsNeedingDates })),
  };
}

/** Whether a Season's schedule is complete, as a root admin reads it (#2644). */
export function mapSeasonScheduleStateToDto(view: SeasonScheduleStateView): SeasonScheduleStateResponse {
  return { scheduleState: view.scheduleState, adminOverrideId: view.adminOverrideId, completeConsequence: view.completeConsequence === null ? null : { ...view.completeConsequence } };
}

/** A root admin's statement that a Season's schedule is complete, as it was written (#2644). */
export function mapSeasonScheduleCompleteEntryToDto(entry: SeasonScheduleCompleteEntry): SetSeasonScheduleStateResponse {
  return { scheduleState: entry.scheduleState, adminOverrideId: entry.adminOverrideId, entry: toSeasonScheduleEntryDto(entry.entry) };
}

/** Why the window of one of the listed slots cannot be set, as the read decided it. Every slot listed has an entry, so a missing one is a fault. */
function windowRefusalOf(windowRefusals: SportLeagueSeasonList['windowRefusals'], slotId: string): SlotWindowRefusal | null {
  const refusal = windowRefusals.get(slotId);
  if (refusal === undefined) throw new Error(`No window refusal was decided for season slot ${slotId}.`);
  return refusal;
}

/** The status moves a read decided for one of its slots. Every slot it answers has an entry, so a missing one is a fault. */
export function slotStatusMovesOf(
  slotStatusMoves: ReadonlyMap<string, readonly AdminSlotStatusTarget[]>,
  slotId: string,
): readonly AdminSlotStatusTarget[] {
  const moves = slotStatusMoves.get(slotId);
  if (!moves) throw new Error(`No status moves were decided for season slot ${slotId}.`);
  return moves;
}

/**
 * One Season slot for the wire: the Structure tab's, an event's Slots tab's and a test slot create's.
 * `allowedStatusMoves` are the status moves the read offers on the slot, decided before the mapper
 * and copied as given. A slot no event plays is offered its own by `listSeasonSlotStatusMoves`.
 */
export function mapSportLeagueSeasonSlotToDto(slot: SportLeagueSeasonSlot, allowedStatusMoves: readonly AdminSlotStatusTarget[]): SportLeagueSeasonSlotDto {
  return {
    id: slot.id,
    slotDefinitionId: slot.slotDefinitionId,
    key: slot.key,
    slotKind: slot.slotKind,
    weekNumber: slot.weekNumber,
    name: slot.name,
    startsAt: slot.startsAt?.toISOString() ?? null,
    endsAt: slot.endsAt?.toISOString() ?? null,
    status: slot.status,
    statusSetAt: slot.statusSetAt?.toISOString() ?? null,
    allowedStatusMoves: [...allowedStatusMoves],
    seriesFormat: slot.seriesFormat,
    seriesGames: slot.seriesGames,
    pairing: slot.pairing,
    isTestData: slot.isTestData,
    label: slot.label,
    window: slot.window === null ? null : toSlotWindowDto(slot.window),
  };
}

/** A Season slot's date window (#2012) as every read and the window write (#2149) answer it. */
function toSlotWindowDto(window: SlotWindow): SeasonSlotWindowResponse['window'] {
  return { startsAt: window.startsAt.toISOString(), endsAt: window.endsAt.toISOString(), status: window.status };
}

/** A Season slot's window after a root admin set it (#2149). */
/** What entering a Season slot's start does (#3498), for its confirm and its answer. */
export function toSeasonSlotStartConsequenceDto(consequence: SeasonSlotStartConsequence): SeasonSlotStartConsequenceDto {
  return { contestCount: consequence.contestCount, locksAt: consequence.locksAt?.toISOString() ?? null, locksAtOnce: consequence.locksAtOnce };
}

/** A Season slot's start as a root admin entered it (#3498). */
export function toSeasonSlotStartResponse(entry: SeasonSlotStartEntry): SeasonSlotStartResponse {
  return { seasonSlotId: entry.seasonSlotId, startsAt: entry.start.at.toISOString(), adminOverrideId: entry.adminOverrideId, consequence: toSeasonSlotStartConsequenceDto(entry.consequence) };
}

/** What entering a week's poll does (#3898), for its form, its confirm and its answer. */
export function toWeekPollFillConsequenceDto(consequence: WeekPollFillConsequence): WeekPollFillConsequenceDto {
  return { pollRankCount: consequence.pollRankCount, contestCount: consequence.contestCount };
}

/** A week's poll as a root admin entered it (#3898). */
export function toWeekPollResponse(entry: WeekPollFillEntry): WeekPollResponse {
  return {
    seasonSlotId: entry.seasonSlotId,
    ranks: entry.ranks.map(({ participantId, rank }) => ({ participantId, rank })),
    adminOverrideId: entry.adminOverrideId,
    consequence: toWeekPollFillConsequenceDto(entry.consequence),
  };
}

export function toSeasonSlotWindowResponse(seasonSlotId: string, window: SlotWindow): SeasonSlotWindowResponse {
  return { seasonSlotId, window: toSlotWindowDto(window) };
}

/**
 * The Clutch Cards a change would strand (#3557), as a sync change's preview answers them and as
 * each refusal of a change that would strand one carries them in its details: one function for both.
 */
export function toStrandedClutchCards(stranded: UnfinishedPlayerPickContests): ClutchCardsRunningDetails {
  return {
    strandedClutchCards: stranded.contests.map(({ id, name, sportLeagueId, sportLeagueName }) => ({ contestId: id, name, sportLeagueId, sportLeagueName })),
    strandedClutchCardTotal: stranded.total,
  };
}

/** A sync change's refusal (409 PROVIDER_SWITCH_NOT_READY, #3557): what its preview says holds it back. */
export function toProviderSwitchNotReadyDetails(change: Pick<SyncProviderChange, 'state' | 'blockers' | 'strandedClutchCards'>): ProviderSwitchNotReadyDetails {
  return { state: change.state, blockers: [...change.blockers], ...toStrandedClutchCards(change.strandedClutchCards) };
}

/** What a change of a sport league's sync providers will do (#3288), field by field. */
export function mapSyncProviderChangeToDto(change: SyncProviderChange): SyncProviderChangeDto {
  return {
    state: change.state,
    syncKinds: [...change.syncKinds],
    switching: [...change.switching],
    covered: [...change.covered],
    uncovered: [...change.uncovered],
    blockers: [...change.blockers],
    openErrorFindings: change.openErrorFindings,
    strandedRankedContests: change.strandedRankedContests.map(({ id, name, rankedTopN }) => ({ contestId: id, name, rankedTopN })),
    ...toStrandedClutchCards(change.strandedClutchCards),
    remapOffered: change.remapOffered,
    overrides: change.overrides.map(({ adminOverrideId, fact, named, outcome, newProviderValue }) => ({
      adminOverrideId, fact, where: toAdminOverrideNamedWhereDto(named), outcome, newProviderValue,
    })),
  };
}

/** The covering event the Season list read for `sportEventId`; null for a free slot, and for one whose event was deleted between the list's reads. */
function coveringEvent(events: SportLeagueSeasonList['events'], sportEventId: string | null): SeasonSlotEventWithCounts | null {
  return sportEventId === null ? null : events.get(sportEventId) ?? null;
}


function toSeasonSlotEventDto(event: SeasonSlotEventWithCounts): SeasonSlotEventDto {
  return {
    id: event.id,
    name: event.name.name,
    weekName: event.name.weekName,
    status: event.status,
    autoReleaseOutcome: event.autoReleaseOutcome,
    contestCount: event.contestCount,
    openFindingCount: event.openFindingCount,
  };
}
