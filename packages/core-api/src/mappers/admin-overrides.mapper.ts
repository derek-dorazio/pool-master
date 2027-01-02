/** Root admin override mapper (#3281): an override, its values and its actions' consequences to their DTOs, each value read by its fact's codec. */
import { AdminOverrideFact, adminOverrideSubjectRefOf, AdminOverrideRemoval, AdminOverrideSubject, formatPersonName, ProviderSyncFindingAction, type AdminOverrideConsequence, type AdminOverrideLocation, type AdminOverrideNamedLocation, type AdminOverrideRemovalConsequence, type AdminOverrideStoredValue, type AutomaticResettle, type QueuedResettle } from '@poolmaster/shared/domain';
import type { AdminOverrideActionResponse, AdminOverrideConsequenceDto, AdminOverrideNamedWhereDto, AdminOverrideResponse, AdminOverrideSubjectRowResponse, AdminOverrideTogetherResponse, AdminOverrideValueDto, AdminOverrideWhereDto, EnterableValueDto, GameCancelledEntryConsequenceDto, RoundCalledOffEntryConsequenceDto, SeasonScheduleEntryConsequenceDto, SettledResultEntryConsequenceDto, AutomaticResettleDto, StandingAdminOverridesResponse } from '@poolmaster/shared/dto';
import type { GameCancelledEntryConsequence, RoundCalledOffEntryConsequence, SeasonScheduleEntryConsequence, SettledResultEntryConsequence } from '../modules/admin-overrides/admin-entry-consequence';
import type { AdminOverrideActionResult, AdminOverrideSubjectRowView, AdminOverrideTogetherResult, AdminOverrideView, StandingAdminOverrideRowView } from '../modules/admin-overrides/admin-override-actions';
import type { EnterableValueView } from '../modules/admin-overrides/enterable-value';
import { toContestReachDto } from './admin-consequence.mapper';
import { ADMIN_OVERRIDE_FACT_POLICIES, periodsThatDiffer } from '../modules/admin-overrides/fact-policies';

const KICKOFF = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_KICKOFF];
const PERIOD_SCORES = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_PERIOD_SCORES];
const SIDE_SCORE = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_SIDE_SCORE];

function toValueDto(fact: AdminOverrideFact, overrideId: string, stored: AdminOverrideStoredValue): AdminOverrideValueDto {
  switch (fact) {
    case AdminOverrideFact.GAME_KICKOFF: {
      const kickoff = KICKOFF.fromStored(stored, overrideId);
      return { fact, kickoff: kickoff.at.toISOString(), precision: kickoff.precision };
    }
    case AdminOverrideFact.GAME_PERIOD_SCORES:
      return { fact, periods: PERIOD_SCORES.fromStored(stored, overrideId).map(({ kind, periodNumber, score }) => ({ kind, periodNumber, score })) };
    case AdminOverrideFact.GAME_SIDE_SCORE: {
      const { score, shootoutScore } = SIDE_SCORE.fromStored(stored, overrideId);
      return { fact, score, shootoutScore };
    }
    case AdminOverrideFact.STROKE_PLAY_ROUND:
      return { fact, ...ADMIN_OVERRIDE_FACT_POLICIES[fact].fromStored(stored, overrideId) };
    case AdminOverrideFact.RACE_RESULT:
      return { fact, ...ADMIN_OVERRIDE_FACT_POLICIES[fact].fromStored(stored, overrideId) };
    case AdminOverrideFact.GAME_PLAYER_STAT:
      return { fact, value: ADMIN_OVERRIDE_FACT_POLICIES[fact].fromStored(stored, overrideId) };
    case AdminOverrideFact.FIELD_ROW_RANKING:
      return { fact, ranking: ADMIN_OVERRIDE_FACT_POLICIES[fact].fromStored(stored, overrideId) };
    case AdminOverrideFact.FIELD_ROW_SEED:
      return { fact, seedNumber: ADMIN_OVERRIDE_FACT_POLICIES[fact].fromStored(stored, overrideId) };
    case AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN:
      return { fact, oddsToWin: ADMIN_OVERRIDE_FACT_POLICIES[fact].fromStored(stored, overrideId) };
    case AdminOverrideFact.FIELD_ROW_STATUS:
      return { fact, status: ADMIN_OVERRIDE_FACT_POLICIES[fact].fromStored(stored, overrideId) };
    case AdminOverrideFact.FIELD_ROW_PLACE:
      return { fact, ...ADMIN_OVERRIDE_FACT_POLICIES[fact].fromStored(stored, overrideId) };
    case AdminOverrideFact.SEASON_SCHEDULE_STATE:
      return { fact, scheduleState: ADMIN_OVERRIDE_FACT_POLICIES[fact].fromStored(stored, overrideId) };
    case AdminOverrideFact.SEASON_SLOT_START: {
      const start = ADMIN_OVERRIDE_FACT_POLICIES[fact].fromStored(stored, overrideId);
      return { fact, startsAt: start.at.toISOString(), precision: start.precision };
    }
    case AdminOverrideFact.WEEK_POLL:
      return { fact, ranks: ADMIN_OVERRIDE_FACT_POLICIES[fact].fromStored(stored, overrideId).map(({ participantId, rank }) => ({ participantId, rank })) };
    case AdminOverrideFact.PARTICIPANT_NAME: {
      const { name, firstName, lastName } = ADMIN_OVERRIDE_FACT_POLICIES[fact].fromStored(stored, overrideId);
      return { fact, name, firstName, lastName };
    }
    case AdminOverrideFact.PARTICIPANT_NATIONALITY:
      return { fact, nationality: ADMIN_OVERRIDE_FACT_POLICIES[fact].fromStored(stored, overrideId) };
    case AdminOverrideFact.PARTICIPANT_STATUS:
      return { fact, status: ADMIN_OVERRIDE_FACT_POLICIES[fact].fromStored(stored, overrideId) };
    case AdminOverrideFact.SLOT_VALUATION_TIER:
      return { fact, tierKey: ADMIN_OVERRIDE_FACT_POLICIES[fact].fromStored(stored, overrideId) };
    case AdminOverrideFact.EVENT_NAME:
      return { fact, name: ADMIN_OVERRIDE_FACT_POLICIES[fact].fromStored(stored, overrideId) };
    case AdminOverrideFact.EVENT_VENUE:
      return { fact, venue: ADMIN_OVERRIDE_FACT_POLICIES[fact].fromStored(stored, overrideId) };
    case AdminOverrideFact.EVENT_LOCATION:
      return { fact, location: ADMIN_OVERRIDE_FACT_POLICIES[fact].fromStored(stored, overrideId) };
    case AdminOverrideFact.GAME_STATUS:
      return { fact, status: ADMIN_OVERRIDE_FACT_POLICIES[fact].fromStored(stored, overrideId) };
  }
}

function toNullableValueDto(fact: AdminOverrideFact, overrideId: string, stored: AdminOverrideStoredValue | null): AdminOverrideValueDto | null {
  return stored === null ? null : toValueDto(fact, overrideId, stored);
}

function toAutomaticResettleDto(resettle: AutomaticResettle | null): AutomaticResettleDto | null {
  return resettle === null ? null : { seasonSlotId: resettle.seasonSlotId, resettles: toContestReachDto(resettle.resettles) };
}

/** What a root admin's entry of a result did (#3284): the result member of every entry's one answer. */
export function toSettledResultEntryDto(entry: SettledResultEntryConsequence): SettledResultEntryConsequenceDto {
  return {
    reach: entry.reach,
    automaticResettle: toAutomaticResettleDto(entry.automaticResettle),
    resettleQueued: entry.resettleQueued === null ? null : { seasonSlotId: entry.resettleQueued.seasonSlotId, dueAt: entry.resettleQueued.dueAt.toISOString() },
  };
}

/** What a root admin's statement of a Season's schedule did (#2644): the Season member of every entry's one answer. */
export function toSeasonScheduleEntryDto(entry: SeasonScheduleEntryConsequence): SeasonScheduleEntryConsequenceDto {
  return { reach: entry.reach, openCupCount: entry.openCupCount, unfinishedSlotCount: entry.unfinishedSlotCount };
}

/** What a root admin's cancellation of a game reached (#3284): the cancelled game's member of every entry's one answer. */
export function toGameCancelledEntryDto(entry: GameCancelledEntryConsequence): GameCancelledEntryConsequenceDto {
  return { reach: entry.reach, pickContestCount: entry.pickContestCount, pickCount: entry.pickCount, squaresContestCount: entry.squaresContestCount };
}

/** What a root admin's call-off of a round reached (#3700): the called-off round's member of every entry's one answer. */
export function toRoundCalledOffEntryDto(entry: RoundCalledOffEntryConsequence): RoundCalledOffEntryConsequenceDto {
  return { reach: entry.reach, gameCount: entry.gameCount, contests: { contests: entry.contests.contests, leagues: entry.contests.leagues } };
}

/** What a removal does, member by member: each carries only what its removal has (#3502). */
function toRemovalDto(fact: AdminOverrideFact, overrideId: string, consequence: AdminOverrideRemovalConsequence): AdminOverrideConsequenceDto {
  const automaticResettle = toAutomaticResettleDto(consequence.automaticResettle);
  switch (consequence.removal) {
    case AdminOverrideRemoval.CLEARS_VALUE:
      return { action: consequence.action, removal: consequence.removal, contestCount: consequence.contestCount, automaticResettle };
    case AdminOverrideRemoval.FEEDS_NEXT_WRITE:
      return { action: consequence.action, removal: consequence.removal, automaticResettle };
    case AdminOverrideRemoval.SYNCS_FEED:
      return { action: consequence.action, removal: consequence.removal, feedValue: toNullableValueDto(fact, overrideId, consequence.feedValue), automaticResettle };
    case AdminOverrideRemoval.WRITES_HELD_FEED_VALUE:
      return { action: consequence.action, removal: consequence.removal, feedValue: toValueDto(fact, overrideId, consequence.feedValue), feedValueAt: consequence.feedValueAt.toISOString(), automaticResettle };
    case AdminOverrideRemoval.WRITES_UNSTATED_VALUE:
      return { action: consequence.action, removal: consequence.removal, valueBecomes: toValueDto(fact, overrideId, consequence.valueBecomes), syncQueued: consequence.syncQueued, automaticResettle };
    case AdminOverrideRemoval.RECALCULATES:
      return { action: consequence.action, removal: consequence.removal, automaticResettle };
  }
}

function toConsequenceDto(fact: AdminOverrideFact, overrideId: string, consequence: AdminOverrideConsequence): AdminOverrideConsequenceDto {
  switch (consequence.action) {
    case ProviderSyncFindingAction.REMOVE_OVERRIDE:
      return toRemovalDto(fact, overrideId, consequence);
    case ProviderSyncFindingAction.KEEP_OVERRIDE:
      return { action: consequence.action, keptAgainst: toValueDto(fact, overrideId, consequence.keptAgainst) };
    case ProviderSyncFindingAction.PUT_VALUE_BACK:
      return { action: consequence.action, valueBecomes: toValueDto(fact, overrideId, consequence.valueBecomes), replaces: toNullableValueDto(fact, overrideId, consequence.replaces), automaticResettle: toAutomaticResettleDto(consequence.automaticResettle) };
    case ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL:
      return { action: consequence.action };
  }
}

export function toAdminOverrideResponse(view: AdminOverrideView): AdminOverrideResponse {
  return { adminOverride: toAdminOverrideDto(view) };
}

/** One row a root admin reads and acts on together (#3284 slices 7+8): each value as its override's own read has it. */
export function toAdminOverrideSubjectRowResponse(row: AdminOverrideSubjectRowView): AdminOverrideSubjectRowResponse {
  return {
    subject: row.subject.subject,
    subjectId: row.subject.subjectId,
    where: toAdminOverrideWhereDto(row.where),
    values: row.values.map((view) => ({ ...toAdminOverrideDto(view), openFindingId: view.openFindingId })),
    together: row.together.map(({ action, adminOverrideIds }) => ({ action, adminOverrideIds })),
  };
}

export function toAdminOverrideTogetherResponse(result: AdminOverrideTogetherResult): AdminOverrideTogetherResponse {
  return {
    results: result.results.map(toAdminOverrideActionResponse),
    resettlesQueued: result.resettlesQueued.map(toQueuedResettleDto),
  };
}

function toAdminOverrideDto({ override, value, consequences, yearClosed }: AdminOverrideView): AdminOverrideResponse['adminOverride'] {
  const differing = override.fact === AdminOverrideFact.GAME_PERIOD_SCORES && value !== null && override.heldFeedValue !== null
    ? periodsThatDiffer(PERIOD_SCORES.fromStored(value, override.id), PERIOD_SCORES.fromStored(override.heldFeedValue, override.id))
    : [];
  return {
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
    yearClosed,
  };
}

export function toStandingAdminOverridesResponse(rows: readonly StandingAdminOverrideRowView[]): StandingAdminOverridesResponse {
  return {
    rows: rows.map(({ subject, overrides }) => ({
      subject: subject.subject,
      subjectId: subject.subjectId,
      standingOverrides: overrides.map(({ override, value }) => ({
        id: override.id,
        fact: override.fact,
        kind: override.kind,
        status: override.status,
        sportLeague: override.sportLeague,
        where: toAdminOverrideNamedWhereDto(override.named),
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
    })),
  };
}

/**
 * One value a root admin may enter with its source (#3284). A value no override stands on is read by
 * its fact's codec too, named by its fact where a broken one would name its override.
 */
export function toEnterableValueDto({ fact, value, source, adminOverride, entryRefusal }: EnterableValueView): EnterableValueDto {
  return {
    fact,
    value: toNullableValueDto(fact, adminOverride?.id ?? fact, value),
    source,
    entryRefusal,
    adminOverride: adminOverride === null ? null : {
      id: adminOverride.id,
      ...adminOverrideSubjectRefOf(adminOverride),
      kind: adminOverride.kind,
      note: adminOverride.note,
      enteredBy: adminOverride.enteredBy === null ? null : { id: adminOverride.enteredBy.id, displayName: formatPersonName(adminOverride.enteredBy) },
      enteredAt: adminOverride.enteredAt.toISOString(),
      heldFeedValue: toNullableValueDto(fact, adminOverride.id, adminOverride.heldFeedValue),
      heldFeedValueAt: adminOverride.heldFeedValueAt?.toISOString() ?? null,
    },
  };
}

export function toAdminOverrideActionResponse(result: AdminOverrideActionResult): AdminOverrideActionResponse {
  return {
    adminOverrideId: result.adminOverrideId,
    where: toAdminOverrideWhereDto(result.where),
    consequence: toConsequenceDto(result.fact, result.adminOverrideId, result.consequence),
    resettleQueued: result.resettleQueued === null ? null : toQueuedResettleDto(result.resettleQueued),
  };
}

function toQueuedResettleDto(queued: QueuedResettle): { seasonSlotId: string; dueAt: string } {
  return { seasonSlotId: queued.seasonSlotId, dueAt: queued.dueAt.toISOString() };
}

/** Where an override's value is, its event or Season named by id. */
function toAdminOverrideWhereDto(where: AdminOverrideLocation): AdminOverrideWhereDto {
  switch (where.subject) {
    case AdminOverrideSubject.GAME: return { subject: where.subject, sportEventId: where.sportEventId, gameId: where.gameId };
    case AdminOverrideSubject.GAME_SIDE: return { subject: where.subject, sportEventId: where.sportEventId, gameId: where.gameId, sideNumber: where.sideNumber };
    case AdminOverrideSubject.GAME_PLAYER_STAT: return { subject: where.subject, sportEventId: where.sportEventId, gameId: where.gameId, participantId: where.participantId, stat: where.stat };
    case AdminOverrideSubject.FIELD_ROW: return { subject: where.subject, sportEventId: where.sportEventId, sportEventParticipantId: where.sportEventParticipantId };
    case AdminOverrideSubject.SEASON: return { subject: where.subject, sportLeagueId: where.sportLeagueId, sportLeagueSeasonId: where.sportLeagueSeasonId };
    case AdminOverrideSubject.SEASON_SLOT: return { subject: where.subject, sportLeagueId: where.sportLeagueId, sportLeagueSeasonId: where.sportLeagueSeasonId, seasonSlotId: where.seasonSlotId };
    case AdminOverrideSubject.PARTICIPANT: return { subject: where.subject, sportLeagueId: where.sportLeagueId, participantId: where.participantId };
    case AdminOverrideSubject.SLOT_VALUATION: return { subject: where.subject, sportEventId: where.sportEventId, sportEventParticipantId: where.sportEventParticipantId, seasonSlotId: where.seasonSlotId };
    case AdminOverrideSubject.EVENT: return { subject: where.subject, sportEventId: where.sportEventId };
  }
}

/** Where an override's value is, its event or Season named by id and shown name: what a list of overrides links out by. */
export function toAdminOverrideNamedWhereDto(named: AdminOverrideNamedLocation): AdminOverrideNamedWhereDto {
  switch (named.subject) {
    case AdminOverrideSubject.GAME: return { subject: named.subject, sportEvent: sportEventOf(named), gameId: named.gameId };
    case AdminOverrideSubject.GAME_SIDE: return { subject: named.subject, sportEvent: sportEventOf(named), gameId: named.gameId, sideNumber: named.sideNumber };
    case AdminOverrideSubject.GAME_PLAYER_STAT: return { subject: named.subject, sportEvent: sportEventOf(named), gameId: named.gameId, participantId: named.participantId, stat: named.stat };
    case AdminOverrideSubject.FIELD_ROW: return { subject: named.subject, sportEvent: sportEventOf(named), sportEventParticipantId: named.sportEventParticipantId };
    case AdminOverrideSubject.SLOT_VALUATION: return { subject: named.subject, sportEvent: sportEventOf(named), sportEventParticipantId: named.sportEventParticipantId, seasonSlotId: named.seasonSlotId };
    case AdminOverrideSubject.SEASON: return { subject: named.subject, sportLeagueSeason: { id: named.sportLeagueSeasonId, name: named.sportLeagueSeasonName } };
    case AdminOverrideSubject.SEASON_SLOT: return {
      subject: named.subject,
      sportLeagueSeason: { id: named.sportLeagueSeasonId, name: named.sportLeagueSeasonName },
      seasonSlot: { id: named.seasonSlotId, name: named.seasonSlot.name, slotKind: named.seasonSlot.slotKind, weekNumber: named.seasonSlot.weekNumber },
    };
    case AdminOverrideSubject.PARTICIPANT: return { subject: named.subject, sportLeagueId: named.sportLeagueId, participant: { id: named.participantId, name: named.participantName } };
    case AdminOverrideSubject.EVENT: return { subject: named.subject, sportEvent: sportEventOf(named) };
  }
}

/** An event an override is in, by id and shown name. */
function sportEventOf(named: Extract<AdminOverrideNamedLocation, { sportEventId: string }>) {
  return { id: named.sportEventId, name: named.sportEventName.name, weekName: named.sportEventName.weekName };
}
