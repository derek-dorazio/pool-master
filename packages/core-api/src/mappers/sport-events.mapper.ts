/**
 * SportEvent mapper — an event summary (the event and its counts) → the canonical
 * SportEventDto, and an event's rounds and tiers → theirs. The one place contest-setup
 * readiness and the allowed next statuses are derived for the wire.
 */

import {
  eventPlaysMatches,
  eventSyncKindsOf,
  isTestEvent,
  type ReleaseCheck,
  type SportEventContest,
  isTierSetEditable,
  isSlotSetEditable,
  TierSetKind,
  eventProviderNameOf,
  tieredRosterChoices,
} from '@poolmaster/shared/domain';
import {
  type ReleaseCheckDto,
  type SportEventContestListResponse,
  type SportEventDto,
  type SportEventListItemDto,
  type SportEventRoundDto,
  type SportEventTierDto,
  type SportEventTiersReplacePreviewResponse,
  type UpdateSportEventRoundsRequest,
} from '@poolmaster/shared/dto/events.dto';
import type { SportEventRoundSchedule } from '@poolmaster/shared/db';
import { mapRoundSlotToDto } from './sport-event-matches.mapper';
import { mapSportLeagueSeasonSlotToDto } from './sport-catalog.mapper';
import { eventContestOpenings } from '../modules/contest-management/contest-opening';
import { evaluateEventOperationalState } from '../modules/events/operational-timing';
import type { DroppedHandPlacement, SetTier } from '../modules/events/sport-event-tier-service';
import type { SportEventSummary } from '../modules/events/service';
import { toEventReleaseConsequenceDto } from './admin-consequence.mapper';
import type { SportEventRoundView } from '../modules/events/sport-event-round-service';

/**
 * One event read (`getEvent`, an event write's answer): every field of the event, with the root
 * admin's readiness counts where the summary carries them (`adminSummaryOf`).
 *
 * Don't use for: an event list's item, which carries no counts (`mapSportEventListItemToDto`).
 */
export function mapSportEventToDto(summary: SportEventSummary, now: Date): SportEventDto {
  return { ...mapSportEventListItemToDto(summary, now), adminCounts: summary.adminCounts };
}

/**
 * One event of the event list (`listEvents`, #3974): every field of an event read but the root
 * admin's readiness counts, which no list shows.
 *
 * Don't use for: one event's read, which carries those counts (`mapSportEventToDto`).
 */
export function mapSportEventListItemToDto({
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
  yearClosed,
  slots,
  offeredContestTypes,
}: SportEventSummary, now: Date): SportEventListItemDto {
  const operationalState = evaluateEventOperationalState({
    status: event.status,
    startDate: event.startDate,
    participantCount,
    now,
  });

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
    pricing: tierSetSlot?.pricing ?? null,
    tierLayout: tierSetSlot?.tierLayout ?? null,
    readinessStatus: operationalState.readinessStatus,
    contestEligible: operationalState.contestEligible,
    contestOpenings: eventContestOpenings({ ...event, participantCount, slots }, offeredContestTypes, now),
    // An event covering no slot has no set to edit; a closed championship year takes no tier or price write (#4017).
    tiersLocked: yearClosed === true || tierSetSlot === null || !isTierSetEditable(event, tierSetSlot, now),
    tierSets: tierSets.map(({ slot, setKind, tierCount: count, tierSizes: setTierSizes }) => ({
      seasonSlotId: slot.seasonSlotId,
      setKind,
      // The event's tier-set slot is its first team set's (#2044); a player set is never it.
      isTierSetSlot: setKind === TierSetKind.FIELD && slot.isTierSetSlot,
      tiersLocked: yearClosed === true || !isSlotSetEditable(event, slot, setKind, now),
      tierCount: count,
      pricing: slot.pricing,
      tierLayout: slot.tierLayout,
      tieredRosterChoices: setTierSizes === null ? null : tieredRosterChoices(setTierSizes),
    })),
    slotDefinitionIds: event.slotDefinitions.map((definition) => definition.id),
    sportLeagueSeasonId: event.sportLeagueSeasonId,
    championshipYear: event.championshipYear,
    sportLeagueId: event.sportLeagueId,
    participantType: event.participantType,
    scoringFamily: event.scoringFamily,
    playsMatches: eventPlaysMatches(event),
    isTestData: isTestEvent(slots),
    slots: slots.map((slot) => mapSportLeagueSeasonSlotToDto(slot, { yearClosed })),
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
    // A sync of a closed championship year would write nothing (#4017).
    syncKinds: yearClosed === true ? [] : eventSyncKindsOf(sync, now),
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
