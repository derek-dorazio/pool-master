/**
 * SportEvent mapper — an event summary (the event and its counts) → the canonical
 * SportEventDto, and an event's rounds and tiers → theirs. The one place contest-setup
 * readiness and the allowed next statuses are derived for the wire.
 */

import {
  eventPlaysMatches,
  isTestEvent,
  type ReleaseCheck,
  type SportEventContest,
  TierSetKind,
  eventProviderNameOf,
  tieredRosterChoices,
} from '@poolmaster/shared/domain';
import {
  type ReleaseCheckDto,
  type SportEventContestListResponse,
  type SportEventDto,
  type SportEventRoundDto,
  type SportEventTierDto,
  type SportEventSlotTierSettingsResponse,
  type SportEventTiersReplacePreviewResponse,
  type UpdateSportEventRoundsRequest,
} from '@poolmaster/shared/dto/events.dto';
import type { SportEventRoundSchedule } from '@poolmaster/shared/db';
import { mapRoundSlotToDto } from './sport-event-matches.mapper';
import { mapSportLeagueSeasonSlotToDto, slotStatusMovesOf } from './sport-catalog.mapper';
import type { DroppedHandPlacement, SetTier, SlotTierValues } from '../modules/events/sport-event-tier-service';
import type { SportEventView } from '../modules/events/event-standing';
import { toEventReleaseConsequenceDto } from './admin-consequence.mapper';
import type { SportEventRoundView } from '../modules/events/sport-event-round-service';

/**
 * One event read (`getEvent`, an event write's answer): every field of the event, with the root
 * admin's readiness counts where the summary carries them (`adminSummaryOf`).
 */
export function mapSportEventToDto(view: SportEventView): SportEventDto {
  return { ...eventFieldsOf(view), adminCounts: view.adminCounts };
}

/** Every field of an event read but the root admin's readiness counts, which `mapSportEventToDto` adds. */
function eventFieldsOf({
  event,
  sync,
  participantCount,
  tierCount,
  tierSizes,
  tierSetSlot,
  tierSets,
  releaseChecks,
  releaseConsequence,
  nameSetBy,
  factEntries,
  slots,
  readinessStatus,
  contestEligible,
  contestOpenings,
  tiersLocked,
  syncKinds,
  slotStatusMoves,
  changeRefusal,
}: SportEventView): Omit<SportEventDto, 'adminCounts'> {
  return {
    id: event.id,
    providerMappings: sync.providerMappings.map((mapping) => ({ providerCode: mapping.providerCode, providerName: mapping.providerName, externalId: mapping.externalId })),
    providerName: eventProviderNameOf(sync),
    sport: event.sport,
    sportUrlSegment: event.sportUrlSegment,
    name: event.name,
    weekName: event.weekName,
    venue: event.venue ?? null,
    location: event.location ?? null,
    status: event.status,
    startDate: event.startDate.toISOString(),
    endDate: event.endDate?.toISOString() ?? null,
    roundCount: event.roundCount,
    participantCount,
    salaryCap: tierSetSlot?.salaryCap ?? null,
    tierLayout: tierSetSlot?.tierLayout ?? null,
    readinessStatus,
    contestEligible,
    contestOpenings,
    tiersLocked,
    tierSets: tierSets.map(({ slot, setKind, tierCount: count, tierSizes: setTierSizes, tiersLocked: setLocked }) => ({
      seasonSlotId: slot.seasonSlotId,
      setKind,
      // The event's tier-set slot is its first team set's (#2044); a player set is never it.
      isTierSetSlot: setKind === TierSetKind.FIELD && slot.isTierSetSlot,
      tiersLocked: setLocked,
      tierCount: count,
      salaryCap: slot.salaryCap,
      tierLayout: slot.tierLayout,
      tieredRosterChoices: setTierSizes === null ? null : tieredRosterChoices(setTierSizes),
    })),
    slotDefinitionIds: event.slotDefinitions.map((definition) => definition.id),
    sportLeagueSeasonId: event.sportLeagueSeasonId,
    championshipYear: event.championshipYear,
    sportLeagueId: event.sportLeagueId,
    sportLeagueName: event.sportLeagueName,
    participantType: event.participantType,
    scoringFamily: event.scoringFamily,
    playsMatches: eventPlaysMatches(event),
    isTestData: isTestEvent(slots),
    slots: slots.map((slot) => mapSportLeagueSeasonSlotToDto(slot, slotStatusMovesOf(slotStatusMoves, slot.id))),
    autoLifecycleEnabled: event.autoLifecycleEnabled,
    tierCount,
    tieredRosterChoices: tieredRosterChoices(tierSizes),
    lastAutoReleaseCheck: sync.autoReleaseCheck
      ? { checkedAt: sync.autoReleaseCheck.checkedAt.toISOString(), outcome: sync.autoReleaseCheck.outcome, failedChecks: [...sync.autoReleaseCheck.failedChecks] }
      : null,
    releaseChecks: releaseChecks?.map(mapReleaseCheckToDto) ?? null,
    releaseConsequence: releaseConsequence == null ? null : toEventReleaseConsequenceDto(releaseConsequence),
    nameSetBy: nameSetBy ?? null,
    factEntries: factEntries ?? null,
    changeRefusal,
    syncKinds,
    createdAt: event.createdAt.toISOString(),
    updatedAt: event.updatedAt.toISOString(),
  };
}

/** A ready check for the wire: every value is already plain JSON. */
export function mapReleaseCheckToDto(check: ReleaseCheck): ReleaseCheckDto {
  return { ...check };
}

export function mapSportEventRoundToDto(round: SportEventRoundView): SportEventRoundDto {
  return {
    id: round.id,
    sportEventId: round.sportEventId,
    roundNumber: round.roundNumber,
    slot: mapRoundSlotToDto(round.slot),
    scheduledDate: round.scheduledDate.toISOString(),
    scheduledEndAt: round.scheduledEndAt?.toISOString() ?? null,
    status: round.progress.status,
    resultCount: round.progress.resultCount,
    completedAt: round.progress.completedAt?.toISOString() ?? null,
  };
}

export function mapSportEventContestsToResponse(contests: readonly SportEventContest[]): SportEventContestListResponse {
  return {
    contests: contests.map((contest) => ({
      id: contest.id,
      name: contest.name,
      status: contest.status,
      leagueId: contest.league.id,
      leagueCode: contest.league.leagueCode,
      leagueName: contest.league.name,
      contestTemplateId: contest.contestTemplate?.id ?? null,
      contestTemplateName: contest.contestTemplate?.name ?? null,
      entryCount: contest.entryCount,
      createdAt: contest.createdAt.toISOString(),
    })),
  };
}

export function mapSportEventTierToDto(tier: SetTier): SportEventTierDto {
  return {
    id: tier.id,
    seasonSlotId: tier.seasonSlotId,
    tierKey: tier.tierKey,
    tierNumber: tier.tierNumber,
  };
}

/** A slot's tiers as a root admin sets them, for the form that changes them (#3289). */
export function toSlotTierSettingsResponse({ tierCount, tierSize, lastTier, lastTierMax, changeRefusal }: SlotTierValues): SportEventSlotTierSettingsResponse {
  return { tierCount, tierSize, lastTier, lastTierMax, changeRefusal };
}

/** The hand placements a tier replace would drop, for its confirm (#3287). */
export function toTiersReplacePreviewResponse(dropped: readonly DroppedHandPlacement[]): SportEventTiersReplacePreviewResponse {
  return { droppedHandPlacements: dropped.map(({ sportEventParticipantId, tierKey }) => ({ sportEventParticipantId, tierKey })) };
}

/** A rounds update's body as the round service's schedule: dates parsed, an absent end left as it was. */
export function toRoundSchedules(request: UpdateSportEventRoundsRequest): SportEventRoundSchedule[] {
  return request.rounds.map((round) => ({
    roundNumber: round.roundNumber,
    scheduledDate: new Date(round.scheduledDate),
    ...(round.scheduledEndAt !== undefined && {
      scheduledEndAt: round.scheduledEndAt === null ? null : new Date(round.scheduledEndAt),
    }),
  }));
}
