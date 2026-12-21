/** Root admin override mapper (#3281): an override, its values and its actions' consequences to their DTOs, each value read by its fact's codec. */
import { AdminOverrideFact, AdminOverrideSubject, formatPersonName, ProviderSyncFindingAction, type AdminOverrideLocation, type AdminOverrideStoredValue, type EventName } from '@poolmaster/shared/domain';
import type { AdminOverrideActionResponse, AdminOverrideConsequenceDto, AdminOverrideNamedWhereDto, AdminOverrideResponse, AdminOverrideValueDto, AdminOverrideWhereDto, StandingAdminOverridesResponse } from '@poolmaster/shared/dto';
import type { AdminOverrideActionResult, AdminOverrideConsequence, AdminOverrideView, StandingAdminOverrideView } from '../modules/admin-overrides/admin-override-actions';
import { ADMIN_OVERRIDE_FACT_POLICIES, periodsThatDiffer } from '../modules/admin-overrides/fact-policies';

const KICKOFF = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_KICKOFF];
const PERIOD_SCORES = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_PERIOD_SCORES];

function toValueDto(fact: AdminOverrideFact, overrideId: string, stored: AdminOverrideStoredValue): AdminOverrideValueDto {
  switch (fact) {
    case AdminOverrideFact.GAME_KICKOFF: {
      const kickoff = KICKOFF.fromStored(stored, overrideId);
      return { fact, kickoff: kickoff.at.toISOString(), precision: kickoff.precision };
    }
    case AdminOverrideFact.GAME_PERIOD_SCORES:
      return { fact, periods: PERIOD_SCORES.fromStored(stored, overrideId).map(({ kind, periodNumber, score }) => ({ kind, periodNumber, score })) };
    case AdminOverrideFact.FIELD_ROW_RANKING:
      return { fact, ranking: ADMIN_OVERRIDE_FACT_POLICIES[fact].fromStored(stored, overrideId) };
    case AdminOverrideFact.FIELD_ROW_SEED:
      return { fact, seedNumber: ADMIN_OVERRIDE_FACT_POLICIES[fact].fromStored(stored, overrideId) };
    case AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN:
      return { fact, oddsToWin: ADMIN_OVERRIDE_FACT_POLICIES[fact].fromStored(stored, overrideId) };
    case AdminOverrideFact.FIELD_ROW_STATUS:
      return { fact, status: ADMIN_OVERRIDE_FACT_POLICIES[fact].fromStored(stored, overrideId) };
  }
}

function toNullableValueDto(fact: AdminOverrideFact, overrideId: string, stored: AdminOverrideStoredValue | null): AdminOverrideValueDto | null {
  return stored === null ? null : toValueDto(fact, overrideId, stored);
}

function toConsequenceDto(fact: AdminOverrideFact, overrideId: string, consequence: AdminOverrideConsequence): AdminOverrideConsequenceDto {
  switch (consequence.action) {
    case ProviderSyncFindingAction.REMOVE_OVERRIDE:
      return { action: consequence.action, clearsValue: consequence.clearsValue, feedValue: toNullableValueDto(fact, overrideId, consequence.feedValue), resettles: consequence.resettles };
    case ProviderSyncFindingAction.KEEP_OVERRIDE:
      return { action: consequence.action, keptAgainst: toValueDto(fact, overrideId, consequence.keptAgainst) };
    case ProviderSyncFindingAction.PUT_VALUE_BACK:
      return { action: consequence.action, valueBecomes: toValueDto(fact, overrideId, consequence.valueBecomes), replaces: toNullableValueDto(fact, overrideId, consequence.replaces), resettles: consequence.resettles };
    case ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL:
      return { action: consequence.action };
  }
}

export function toAdminOverrideResponse({ override, value, consequences }: AdminOverrideView): AdminOverrideResponse {
  const differing = override.fact === AdminOverrideFact.GAME_PERIOD_SCORES && value !== null && override.heldFeedValue !== null
    ? periodsThatDiffer(PERIOD_SCORES.fromStored(value, override.id), PERIOD_SCORES.fromStored(override.heldFeedValue, override.id))
    : [];
  return {
    adminOverride: {
      id: override.id,
      fact: override.fact,
      kind: override.kind,
      status: override.status,
      where: toAdminOverrideWhereDto(override.where),
      note: override.note,
      enteredBy: override.enteredBy === null ? null : { id: override.enteredBy.id, displayName: formatPersonName(override.enteredBy) },
      enteredAt: override.enteredAt.toISOString(),
      value: toNullableValueDto(override.fact, override.id, value),
      heldFeedValue: toNullableValueDto(override.fact, override.id, override.heldFeedValue),
      heldFeedValueAt: override.heldFeedValueAt?.toISOString() ?? null,
      periodsDifferingFromFeed: differing,
      keptAgainstFeedValue: toNullableValueDto(override.fact, override.id, override.keptAgainstFeedValue),
      closeReason: override.closeReason,
      closedValue: toNullableValueDto(override.fact, override.id, override.closedValue),
      actions: consequences.map((consequence) => toConsequenceDto(override.fact, override.id, consequence)),
    },
  };
}

export function toStandingAdminOverridesResponse(standing: readonly StandingAdminOverrideView[]): StandingAdminOverridesResponse {
  return {
    standingOverrides: standing.map(({ override, value }) => ({
      id: override.id,
      fact: override.fact,
      kind: override.kind,
      status: override.status,
      sportLeague: override.sportLeague,
      where: toAdminOverrideNamedWhereDto(override.where, override.sportEventName),
      note: override.note,
      enteredBy: override.enteredBy === null ? null : { id: override.enteredBy.id, displayName: formatPersonName(override.enteredBy) },
      enteredAt: override.enteredAt.toISOString(),
      value: toNullableValueDto(override.fact, override.id, value),
      heldFeedValue: toNullableValueDto(override.fact, override.id, override.heldFeedValue),
      heldFeedValueAt: override.heldFeedValueAt?.toISOString() ?? null,
      keptAgainstFeedValue: toNullableValueDto(override.fact, override.id, override.keptAgainstFeedValue),
      lastSyncRunId: override.lastSyncRunId,
      openFindingId: override.openFindingId,
    })),
  };
}

export function toAdminOverrideActionResponse(result: AdminOverrideActionResult): AdminOverrideActionResponse {
  return { adminOverrideId: result.adminOverrideId, sportEventId: result.sportEventId, consequence: toConsequenceDto(result.fact, result.adminOverrideId, result.consequence) };
}

/** Where an override's value is, its event named by id. */
function toAdminOverrideWhereDto(where: AdminOverrideLocation): AdminOverrideWhereDto {
  switch (where.subject) {
    case AdminOverrideSubject.GAME: return { subject: where.subject, sportEventId: where.sportEventId, gameId: where.gameId };
    case AdminOverrideSubject.GAME_SIDE: return { subject: where.subject, sportEventId: where.sportEventId, gameId: where.gameId, sideNumber: where.sideNumber };
    case AdminOverrideSubject.FIELD_ROW: return { subject: where.subject, sportEventId: where.sportEventId, sportEventParticipantId: where.sportEventParticipantId };
  }
}

/** Where an override's value is, its event named by id and shown name: what a list of overrides links out by. */
export function toAdminOverrideNamedWhereDto(where: AdminOverrideLocation, eventName: EventName): AdminOverrideNamedWhereDto {
  const sportEvent = { id: where.sportEventId, name: eventName.name, weekName: eventName.weekName };
  switch (where.subject) {
    case AdminOverrideSubject.GAME: return { subject: where.subject, sportEvent, gameId: where.gameId };
    case AdminOverrideSubject.GAME_SIDE: return { subject: where.subject, sportEvent, gameId: where.gameId, sideNumber: where.sideNumber };
    case AdminOverrideSubject.FIELD_ROW: return { subject: where.subject, sportEvent, sportEventParticipantId: where.sportEventParticipantId };
  }
}
