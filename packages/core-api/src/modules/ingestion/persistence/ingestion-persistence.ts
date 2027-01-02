/**
 * IngestionPersistence — what a provider's feed writes: its participants and an event's field.
 *
 * Called by ingestion callbacks to upsert sport events, participants,
 * and event fields received from data providers.
 */

import { participantNamesChangedOf } from '../../participants/participant-names-changed';
import type { Clock } from '../../../core/clock';
import { randomUUID } from 'node:crypto';
import type { AdminOverrideRepository, BracketSeatRepository, FedFieldRow, FedFieldValues, FedParticipantChange, FedParticipantMapping, FieldSyncTarget, SportLeagueParticipantProviderMappingRepository, SportLeagueParticipantRepository, ProviderSettingsRepository, SportEventParticipantRepository, SportEventRepository, SportLeagueSeasonRepository } from '@poolmaster/shared/db';
import type { FastifyBaseLogger } from 'fastify';
import {
  CompetitionFieldSource,
  ParticipantStatus,
  type ProviderCode,
  type ProviderRowRef,
  ParticipantType,
  type SportEventStatus,
  areEventSeedsLocked,
  type MatchFormat,
  SportEventParticipantStatus,
  SPORT_EVENT_PARTICIPANT_UNSTATED_STATUS,
  ProviderSyncFindingKind,
  SyncWriteDisposition,
  SyncWriteSubject,
  type StandingAdminOverride,
  isEventReleased, FIELD_ROW_FACTS } from '@poolmaster/shared/domain';
import { EventResults, type EventResultsDeps } from '../../events/event-derivations';
import type {
  SportEventDetail,
  ProviderParticipant,
} from '../core/provider-interface';
import type { SyncWriteDetailRow, SyncWriteDiagnostics, WrittenSyncRow } from '../core/sync-write-diagnostics';
import { emptySyncWriteDiagnostics, summarizeSyncWriteRows } from '../core/sync-write-diagnostics';
import { combineJobsForWrite, type JobsForWrite } from '../../background-jobs/background-job-queue';
import { DomainEventType, type DomainEvents } from '../../domain-events';
import type { ProviderSyncFindingService } from '../findings/provider-sync-finding-service';
import { seasonTeamIdsOfGames, writeSeasonTeams, type SeasonTeamPorts, type SeasonTeamWrite } from './season-teams';
import { writePlayerFieldRows, type PlayerFieldRowPorts } from './player-field-rows';
import { FieldRowOverrides, type FedFieldRowValues } from './field-row-overrides';
import type { AdminOverrideFlagRaise } from '../../admin-overrides/decide-auto-write';
import { standingOverridesToWrite } from '../../admin-overrides/scope-locks';
import { ParticipantOverrides, participantFactsToWrite, type FedParticipantFacts } from '../../participants/participant-fact-overrides';
import type { SportLeagueSyncReads } from '../../sport-catalog/sport-league-sync-reader';

/** What a provider's feed is written through (#3004). */
export interface IngestionPersistencePorts extends PlayerFieldRowPorts {
  bracketSeats: SeasonTeamPorts['bracketSeats'] & Pick<BracketSeatRepository, 'hasSeasonTeams' | 'findSeasonTeamIdsOf'>;
  providerDefinitionMappings: SeasonTeamPorts['providerDefinitionMappings'];
  participants: Pick<SportLeagueParticipantRepository, 'refreshFedParticipants' | 'addFedParticipants' | 'findByIds'>;
  participantProviderMappings: Pick<SportLeagueParticipantProviderMappingRepository, 'findFedMappings'>;
  providerSettings: Pick<ProviderSettingsRepository, 'findIdsByCodes'>;
  sportLeagueSyncs: Pick<SportLeagueSyncReads, 'findOurKeysProviderIds'>;
  /** The event's sync target, and its row, taken before a field sync's first write (#3113). */
  sportEvents: Pick<SportEventRepository, 'findFieldSyncTarget' | 'lockForWrite'> & EventResultsDeps['sportEvents'];
  sportEventParticipants: PlayerFieldRowPorts['sportEventParticipants'] & Pick<SportEventParticipantRepository, 'findTeamRows' | 'findTeamRowsWithFeedIds' | 'findRowsOfParticipants' | 'writeFedField'>;
  adminOverrides: Pick<AdminOverrideRepository, 'standingOverridesToWrite'>;
  sportLeagueSeasons: Pick<SportLeagueSeasonRepository, 'findLeagueOfSeason'>;
}

interface PersistenceDiagnosticsResult<T> {
  count: number;
  value: T;
  writeDiagnostics: SyncWriteDiagnostics;
}

export class IngestionPersistence {
  /**
   * `domainEvents`: what follows a field sync, written with the field (#1946):
   * the public event pages cleared, since a loaded field is what turns an offer from NOT_YET to
   * OPEN (#1181, #3884), the event's games and then its tiers and prices
   * (#1952), and, when a row changed, the event's contests' stored leaderboards computed again
   * (#1435, #1466).
   */
  constructor(
    private readonly ports: IngestionPersistencePorts,
    private readonly domainEvents: Pick<DomainEvents, 'collect'> & EventResultsDeps['domainEvents'],
    private readonly now: Clock,
    private readonly logger?: FastifyBaseLogger,
    /**
     * A released rest-of-phase event's teams with no game left in its slots are a finding (#2223),
     * and so is a team's conference or division code the league has no row for (#2052).
     */
    private readonly findings?: Pick<ProviderSyncFindingService, 'checkEventParticipantsOfProvider' | 'raiseOfProvider' | 'resolveValuesWithoutEventOfProvider' | 'raiseOverrideFlags' | 'resolveOfClosedOverrides'>,
  ) {
    this.eventResults = new EventResults({ domainEvents, sportEvents: ports.sportEvents });
  }

  /** A changed field's new results version, with what follows it (#3113): the derivations' results step. */
  private readonly eventResults: EventResults;

  /**
   * The Season's team list from the league's own teams (#2182, 10h.2c.3, #2336), with no event
   * needed: each team is written as the league's participant through its feed id, then given its
   * Season row, with its conference and division where the league has conferences, as an event's
   * field sync does; a team's existing row stands. A bracket's seats are set from this list, so it
   * exists before any playoff event does. Codes the league has no row for raise the same findings as
   * there. Nothing for a league whose participants are not teams. Only a team in `playing`, the
   * teams the Season's games name (`seasonTeamIdsOfGames`, #2907), gets a row; every listed team is
   * still written as the league's participant.
   */
  async persistSeasonTeams(
    teams: readonly ProviderParticipant[],
    scope: { sportLeagueSeasonId: string; providerCode: ProviderCode; providerRowId: string; playing: ReadonlySet<string> },
  ): Promise<SyncWriteDiagnostics> {
    if (teams.length === 0) return emptySyncWriteDiagnostics();
    const season = await this.ports.sportLeagueSeasons.findLeagueOfSeason(scope.sportLeagueSeasonId);
    if (season === null || season.participantType !== ParticipantType.TEAM) return emptySyncWriteDiagnostics();
    const sportLeague = { id: season.sportLeagueId, participantType: season.participantType };
    const { participantIdByKey, rows: participantRows } = await this.persistParticipants(teams, sportLeague, scope.providerCode);
    const written = await writeSeasonTeams(this.ports, {
      sportLeagueId: sportLeague.id,
      sportLeagueSeasonId: scope.sportLeagueSeasonId,
      providerCode: scope.providerCode,
      playing: scope.playing,
      teams: teams.flatMap((participant) => {
        const participantId = participantIdByKey.get(providerKey(participant));
        return participantId === undefined ? [] : [{ participantId, participant }];
      }),
    });
    await this.settleSeasonTeamFindings({ id: scope.providerRowId, code: scope.providerCode }, sportLeague.id, written);
    return summarizeSyncWriteRows([...participantRows, ...written.rows]);
  }

  /** Whether the Season has any team row yet (#2907): until it has, the events sync reads its regular season for them. */
  async hasSeasonTeams(sportLeagueSeasonId: string): Promise<boolean> {
    return this.ports.bracketSeats.hasSeasonTeams(sportLeagueSeasonId);
  }

  /**
   * Raises the codes a Season team write could not place, and settles the open CONFERENCE_UNMAPPED
   * and DIVISION_UNMAPPED findings about codes it did place: a code placed now is mapped (#2621).
   */
  private async settleSeasonTeamFindings(provider: ProviderRowRef, sportLeagueId: string, written: SeasonTeamWrite): Promise<void> {
    if (written.findings.length > 0) await this.findings?.raiseOfProvider(provider, written.findings);
    const placed = [
      { kind: ProviderSyncFindingKind.CONFERENCE_UNMAPPED, codes: written.placedCodes.conference },
      { kind: ProviderSyncFindingKind.DIVISION_UNMAPPED, codes: written.placedCodes.division },
    ];
    for (const { kind, codes } of placed) {
      if (codes.length > 0) await this.findings?.resolveValuesWithoutEventOfProvider(provider, { kind, sportLeagueId, providerValues: codes });
    }
  }

  /**
   * Upserts the event's participants by external ID through the provider mapping table, within
   * the event's sport league, and returns each one's internal id by provider identity (#1183,
   * #1853). A participant belongs to one sport league, so the same feed player in two leagues (an
   * LCS and a World Series) is two participants, each mapped in its own league. The mappings are
   * read in one query; a mapped participant is updated only when a value changed, all in one
   * transaction. A feed id the league has no participant mapped to is a new participant of the
   * league: it is created with its mapping, and never linked to a participant by its name
   * (#1850), all in one transaction. A test data file's participant the sync should share carries
   * the provider's feed id, mapped as the file loads.
   */
  private async persistParticipants(
    participants: readonly ProviderParticipant[],
    league: LeagueOfEvent,
    providerCode: ProviderCode,
  ): Promise<{ count: number; participantIdByKey: Map<string, string>; rows: SyncWriteDetailRow[] }> {
    this.logger?.debug({
      count: participants.length,
      sportLeagueId: league.id,
      participants: participants.slice(0, 10).map((participant) => ({
        providerCode: participant.providerCode,
        externalId: participant.externalId,
        sport: participant.sport,
        name: participant.name,
        status: participant.status,
      })),
    }, 'Persisting participants from ingestion');

    // A provider naming the same participant twice is taken at its last word, as it was when
    // each was written in turn.
    const latestByKey = new Map(participants.map((participant) => [providerKey(participant), participant]));
    // Each mapping is keyed to its Provider row (#2040), read once here by the code of the adapter that named the participant.
    const providerIds = await this.ports.providerSettings.findIdsByCodes([...new Set(participants.map((participant) => participant.providerCode))]);
    const mappings = await this.findMappings([...latestByKey.values()], league, providerIds);
    const mappingByKey = new Map(mappings.map((mapping) => [providerKey(mapping), mapping]));
    const participantIdByKey = new Map(mappings.map((mapping) => [providerKey(mapping), mapping.participantId]));

    // The mapped participants' rows locked, then their standing overrides and their own facts read
    // under the lock (#3285): a root admin's correction of one is decided against, never written over.
    const { standing, current } = await participantFactsToWrite(this.ports, [...new Set(mappings.map((mapping) => mapping.participantId))]);
    const overrides = new ParticipantOverrides(standing, providerCode);
    const changed: Array<{ participantId: string; values: FedParticipantChange }> = [];
    const unmapped: ProviderParticipant[] = [];
    for (const [key, participant] of latestByKey) {
      const mapping = mappingByKey.get(key);
      if (!mapping) {
        unmapped.push(participant);
        continue;
      }
      // A participant deleted since its mapping was read is not written.
      const held = current.get(mapping.participantId);
      if (held === undefined) continue;
      const fed = participantValues(participant);
      const values: FedParticipantChange = {
        ...overrides.valuesOf(held, fedParticipantFactsOf(fed), participant.externalId),
        ...((held.abbreviation ?? null) !== fed.abbreviation && { abbreviation: fed.abbreviation }),
      };
      if (Object.keys(values).length > 0) changed.push({ participantId: mapping.participantId, values });
    }
    const changedCount = changed.length;
    // Every mapped participant the feed listed was seen now (#1865), written with the changed values.
    const seenAt = this.now();
    if (mappings.length > 0) {
      // The participants whose new values change a name a board shows move those boards (#3910).
      const namesChanged = participantNamesChangedOf(changed);
      const followUps = namesChanged === null ? null : await this.domainEvents.collect(namesChanged);
      await this.ports.participants.refreshFedParticipants({
        changed,
        seenMappingIds: mappings.map((mapping) => mapping.id),
        seenAt,
        enterableFacts: { source: { kind: 'FEED', providerCode }, at: seenAt, overrideEffects: overrides.effects },
        jobs: followUps?.jobs ?? [],
      });
      followUps?.queued();
      // What the values did to the overrides they met (#3285): flagged, or their findings resolved.
      await this.findings?.raiseOverrideFlags({ sportLeagueId: league.id, sportEventId: null, flags: overrides.flags });
      await this.findings?.resolveOfClosedOverrides(overrides.closedOverrideIds());
    }

    if (unmapped.length > 0) {
      // Each participant's id is chosen here, so its mapping names it without leaning on the
      // order the insert returns rows in (rules/domain-model-conventions-rules.md §17).
      const withIds = unmapped.map((participant) => ({ participant, participantId: randomUUID(), providerRowId: requireProviderId(providerIds, participant.providerCode) }));
      // The new mappings' follow-ups (#2069), one event per Provider, written with them.
      const externalIdsByProvider = new Map<ProviderCode, string[]>();
      for (const { participant } of withIds) {
        externalIdsByProvider.set(participant.providerCode, [...(externalIdsByProvider.get(participant.providerCode) ?? []), participant.externalId]);
      }
      const followUps = await Promise.all([...externalIdsByProvider].map(([code, externalIds]) => this.domainEvents.collect({
        type: DomainEventType.PARTICIPANT_PROVIDER_MAPPED,
        sportLeagueId: league.id,
        provider: { id: requireProviderId(providerIds, code), code },
        externalIds,
      })));
      await this.ports.participants.addFedParticipants({
        sportLeague: league,
        participants: withIds.map(({ participant, participantId, providerRowId }) => ({ participantId, providerRowId, externalId: participant.externalId, values: participantValues(participant) })),
        ourKeysProviderIds: await this.ports.sportLeagueSyncs.findOurKeysProviderIds(league.id),
        seenAt,
      }, followUps.flatMap((followUp) => followUp.jobs));
      for (const followUp of followUps) followUp.queued();
      for (const { participant, participantId } of withIds) participantIdByKey.set(providerKey(participant), participantId);
    }

    this.logger?.info({ count: latestByKey.size, sportLeagueId: league.id, updated: changedCount, created: unmapped.length }, 'Persisted participants from ingestion');
    return { count: latestByKey.size, participantIdByKey, rows: overrides.rows };
  }

  /**
   * The sport league's provider mappings of these participants, of the league's participant type,
   * in one query, each under the code of the adapter that named the participant. A code with no
   * Provider row has no mapping.
   */
  private async findMappings(
    participants: readonly ProviderParticipant[],
    league: LeagueOfEvent,
    providerIds: ReadonlyMap<ProviderCode, string>,
  ): Promise<Array<FedParticipantMapping & { providerCode: ProviderCode }>> {
    const externalIdsByProviderId = new Map<string, string[]>();
    for (const participant of participants) {
      const providerId = providerIds.get(participant.providerCode);
      if (providerId !== undefined) externalIdsByProviderId.set(providerId, [...(externalIdsByProviderId.get(providerId) ?? []), participant.externalId]);
    }
    const rows = await this.ports.participantProviderMappings.findFedMappings(league, externalIdsByProviderId);
    const codesByProviderId = new Map([...providerIds].map(([providerCode, providerId]) => [providerId, providerCode]));
    return rows.flatMap((mapping) => {
      const providerCode = codesByProviderId.get(mapping.providerId);
      return providerCode === undefined ? [] : [{ ...mapping, providerCode }];
    });
  }

  /**
   * Writes an event's field from the provider's detail. Answers, beside what it wrote, the games of
   * the event the detail lists, when it lists any: the event's own, not every game the provider's
   * event reaches (`feedOfEvent`), which the caller syncs in the same unit of work (#3061).
   */
  async persistEventDetailWithDiagnostics(detail: SportEventDetail, scope: { sportEventId: string; providerRowId: string }): Promise<PersistenceDiagnosticsResult<{
    eventsPersisted: number;
    participantsPersisted: number;
    sportEventParticipantsPersisted: number;
  }> & { games?: SportEventDetail['games'] }> {
    this.logger?.debug({
      providerCode: detail.providerCode,
      externalId: detail.externalId,
      sport: detail.sport,
      name: detail.name,
      participantCount: detail.participants.length,
    }, 'Persisting event detail from ingestion');
    // The event's row before the sync's first write: a changed field ends by moving the event's
    // results version, and the event sits above its participants and field rows in the lock order (#3113).
    await this.ports.sportEvents.lockForWrite([scope.sportEventId]);
    // The event the sync is about (#2182), never every event the provider's id reaches (one per
    // competition its games reach, #2154: each has a sync of its own), with its league through its Season.
    // The standing overrides of the event's field rows, read first, under the event's lock in the
    // field sync's unit of work (#3501): no root admin's entry or action comes between this read,
    // the rows read below, and the write. Read once for the whole write (#3286).
    const standing = await standingOverridesToWrite(this.ports.adminOverrides, FIELD_ROW_FACTS, { sportEventId: scope.sportEventId });
    const persistedEvent = await this.ports.sportEvents.findFieldSyncTarget(scope.sportEventId, detail.providerCode);
    const detailRows: SyncWriteDetailRow[] = [];

    if (persistedEvent === null) {
      // The event the job is about is gone, so there is no field to write and no sport league for
      // its participants to belong to.
      return {
        count: 0,
        value: { eventsPersisted: 0, participantsPersisted: 0, sportEventParticipantsPersisted: 0 },
        writeDiagnostics: summarizeSyncWriteRows(detailRows),
      };
    }

    // The one event the sync is about (#2338): it is found by our id, never by the provider's.
    const eventsPersisted = 1;
    const { sportLeague } = persistedEvent;
    const { count: participantsPersisted, participantIdByKey, rows: participantRows } = await this.persistParticipants(detail.participants, sportLeague, detail.providerCode);
    detailRows.push(...participantRows);
    // Each team's row in the event's Season, from the same team payload (#2052, #2336), for the teams
    // its games name (#2907): a field can list a team no game of it names (the edition's whole teams
    // list, a team on a bye). A league of individuals has no Season teams.
    if (sportLeague.participantType === ParticipantType.TEAM) {
      const seasonTeams = await writeSeasonTeams(this.ports, {
        sportLeagueId: sportLeague.id,
        sportLeagueSeasonId: persistedEvent.sportLeagueSeasonId,
        providerCode: detail.providerCode,
        // A game listed before its teams are known (#3252) names no team.
        playing: seasonTeamIdsOfGames((detail.games ?? []).flatMap((game) => (game.teams === null ? [] : [{ teams: [game.teams.homeExternalId, game.teams.awayExternalId] }]))),
        teams: detail.participants.flatMap((participant) => {
          const participantId = participantIdByKey.get(providerKey(participant));
          return participantId === undefined ? [] : [{ participantId, participant }];
        }),
      });
      await this.settleSeasonTeamFindings({ id: scope.providerRowId, code: detail.providerCode }, sportLeague.id, seasonTeams);
      detailRows.push(...seasonTeams.rows);
    }
    const seedsLocked = seedsLockedOn(persistedEvent);
    // What follows the field (#1952): its tiers and prices, in a job written with the field, so a
    // task that stops after the write still has them run. Its games are the caller's to write, in
    // the same unit of work (`EventDetailWrite`, #3061).
    const feed = feedOfEvent(detail, persistedEvent.slots);
    const followUps = await this.domainEvents.collect({
      type: DomainEventType.SPORT_EVENT_FIELD_SYNCED,
      sportEvent: { id: persistedEvent.id, status: persistedEvent.status },
      provider: { id: scope.providerRowId, code: detail.providerCode },
    });

    // A draft's field is its placed games' teams alone (#2221): a team whose game left its slots
    // is withdrawn. A released event keeps its rows, since a contest may hold them, and each
    // such team is a finding (#2223). A list with a game that could not be read drops no team (#4602):
    // the missing one may be playing in it.
    const unlisted = !feed.fromPlacedGames || detail.unreadGames.length > 0 ? UnlistedTeams.KEEP
      : isEventReleased(persistedEvent) ? UnlistedTeams.REPORT : UnlistedTeams.WITHDRAW;
    const written = await this.persistEventField(
      { ...detail, participants: feed.participants },
      persistedEvent.id,
      { seedsLocked, fieldFromFeed: feed.fieldFromFeed, unlisted },
      participantIdByKey,
      detailRows,
      followUps,
      standing,
    );
    const sportEventParticipantsPersisted = written.count;
    // What the field's values did to the overrides they met (#3286): flagged, or their findings resolved.
    await this.findings?.raiseOverrideFlags({ sportLeagueId: sportLeague.id, sportEventId: persistedEvent.id, flags: written.overrideFlags });
    await this.findings?.resolveOfClosedOverrides(written.closedOverrideIds);
    // A draft's players follow its teams (#2025); a released event keeps its rows, as for teams.
    if (!isEventReleased(persistedEvent)) {
      await writePlayerFieldRows(this.ports, {
        sportEventId: persistedEvent.id,
        sportLeagueId: sportLeague.id,
        sportLeagueSeasonId: persistedEvent.sportLeagueSeasonId,
      }, this.domainEvents);
    }
    if (unlisted === UnlistedTeams.REPORT) {
      await this.findings?.checkEventParticipantsOfProvider({
        kind: ProviderSyncFindingKind.FIELD_TEAM_WITHOUT_GAME,
        sportLeagueId: sportLeague.id,
        sportEventId: persistedEvent.id,
        provider: { id: scope.providerRowId, code: detail.providerCode },
        found: written.unlistedTeams,
      });
    }
    followUps.queued();

    this.logger?.info({
      providerCode: detail.providerCode,
      externalId: detail.externalId,
      sport: detail.sport,
      eventsPersisted,
      participantsPersisted,
      sportEventParticipantsPersisted,
    }, 'Persisted event detail from ingestion');

    const value = {
      eventsPersisted,
      participantsPersisted,
      sportEventParticipantsPersisted,
    };
    return {
      count: sportEventParticipantsPersisted,
      value,
      writeDiagnostics: summarizeSyncWriteRows(detailRows),
      ...(feed.games !== undefined && { games: feed.games }),
    };
  }

  /**
   * Writes the provider's field onto the event's rows, one row per mapped participant, and
   * returns how many (#1183). When the feed's teams are not the field (`fieldFromFeed` false: an
   * event placed by date window, #1715), it only refreshes the rows already on the event. The rows are read in one query; an unchanged row is not
   * written, and the new and changed ones are written together in the caller's unit of work, with the field sync's
   * follow-up jobs. A field with no row to write still writes those jobs, on their own: the
   * provider's games may have changed when its field did not.
   */
  private async persistEventField(
    detail: FieldFeed,
    sportEventId: string,
    { seedsLocked, fieldFromFeed, unlisted: unlistedTeams = UnlistedTeams.KEEP }: { seedsLocked: boolean; fieldFromFeed: boolean; unlisted?: UnlistedTeams },
    participantIdByKey: ReadonlyMap<string, string>,
    detailRows: SyncWriteDetailRow[],
    followUps: JobsForWrite,
    standing: readonly StandingAdminOverride[],
  ): Promise<{ count: number; unlistedTeams: Array<{ externalId: string; name: string }>; overrideFlags: readonly AdminOverrideFlagRaise[]; closedOverrideIds: readonly string[] }> {
    const mapped = new Map<string, ProviderParticipant>();
    for (const participant of detail.participants) {
      const participantId = participantIdByKey.get(providerKey(participant));
      if (participantId) mapped.set(participantId, participant);
    }
    // A field that withdraws or reports the teams the feed no longer lists reads the whole field in
    // the same one read; one that reports them reads each team's name and feed id with it.
    const rows: FedFieldRow[] = unlistedTeams === UnlistedTeams.REPORT
      ? await this.ports.sportEventParticipants.findTeamRowsWithFeedIds(sportEventId, detail.providerCode)
      : unlistedTeams === UnlistedTeams.WITHDRAW
        ? await this.ports.sportEventParticipants.findTeamRows(sportEventId)
        : await this.ports.sportEventParticipants.findRowsOfParticipants(sportEventId, [...mapped.keys()]);
    const existingByParticipantId = new Map(rows.filter((row) => mapped.has(row.participantId)).map((row) => [row.participantId, row]));
    const unlistedRows = rows.filter((row) => !mapped.has(row.participantId) && row.status !== SportEventParticipantStatus.WITHDRAWN);
    const unlistedToWithdraw = unlistedTeams === UnlistedTeams.WITHDRAW ? unlistedRows : [];
    const reported = unlistedTeams === UnlistedTeams.REPORT
      ? unlistedRows.flatMap(({ team }) => (
        // A team with no feed id at this provider (test data, or a team mapped since removed) has
        // no feed id to name the finding by, so it is left out rather than raised nameless.
        team === undefined || team.externalId === null ? [] : [{ externalId: team.externalId, name: team.name }]
      ))
      : [];

    const overrides = new FieldRowOverrides(standing, detail);
    const onField = fieldFromFeed ? [...mapped] : [...mapped].filter(([participantId]) => existingByParticipantId.has(participantId));
    const plans = onField.map(([participantId, participant]) => {
      const existing = existingByParticipantId.get(participantId);
      const fed: FedFieldRowValues = {
        // The feed's seed, for a bracket with no seats (the NCAA tournament's, until #2350). A seated
        // event's seeds are its seats' (#2182, 10h.2c.5) and a released bracket's are locked: the
        // feed's seed is not taken on a row the event already has.
        seedNumber: seedsLocked && existing ? null : participant.seed ?? null,
        ranking: participant.ranking ?? null,
        // Odds are the feed's only when it states them for this event (#2619).
        oddsToWin: readEventScopedOddsToWin(participant, detail.externalId),
        // A status is the feed's only when it states one (#2356); a new row starts on the column's
        // ACTIVE. A draft whose field is its placed games' teams is the exception: there being listed
        // is the stated fact (the team plays one of its games), as being unlisted is the one it
        // withdraws on, so a listed team is ACTIVE and a team whose game comes back returns.
        status: participant.status ?? (unlistedTeams === UnlistedTeams.WITHDRAW ? SportEventParticipantStatus.ACTIVE : null),
      };
      // A new row takes what the feed states; an existing one, what its standing overrides let through.
      const values = existing ? overrides.valuesOf(existing, fed) : statedValuesOf(fed);
      const before = existing ? normalizeSportEventParticipantRow(existing) : undefined;
      // The row as the write leaves it: what it held (a new row's column defaults), with what was written.
      const after = normalizeSportEventParticipantRow({ ...(existing ?? NEW_FIELD_ROW), ...values });
      return {
        participantId,
        participant,
        existing,
        data: values,
        before,
        after,
        disposition: resolveDisposition(before, after),
      };
    });

    // A draft's unlisted team is withdrawn, unless a root admin's status correction holds it (#3286).
    const withdrawn = unlistedToWithdraw.filter((row) => overrides.writesStatus(row, SportEventParticipantStatus.WITHDRAWN));
    const unlisted = withdrawn.map((row) => row.id);
    const toCreate = plans.filter((plan) => !plan.existing);
    const toUpdate = plans.filter((plan) => plan.existing && plan.disposition !== 'UNCHANGED');
    const enterableFacts = { source: { kind: 'FEED', providerCode: detail.providerCode }, at: this.now(), overrideEffects: overrides.effects } as const;
    let createdIdByParticipantId: ReadonlyMap<string, string>;
    if (toCreate.length > 0 || toUpdate.length > 0 || unlisted.length > 0) {
      // A changed field is one an event page's offer reads (#3884), said with the write it rides in.
      const changed = await this.domainEvents.collect({ type: DomainEventType.SPORT_EVENT_FIELD_CHANGED, sportEventId });
      createdIdByParticipantId = await this.ports.sportEventParticipants.writeFedField({
        sportEventId,
        enterableFacts,
        created: toCreate.map((plan) => ({ participantId: plan.participantId, values: plan.data })),
        updated: toUpdate.map((plan) => ({ id: (plan.existing as FedFieldRow).id, values: plan.data })),
        withdrawn: unlisted,
      }, combineJobsForWrite(followUps, changed).jobs);
      changed.queued();
      // The field changed, so the event's boards read a new version of its results (#1466, #3113).
      await this.eventResults.record([], [{ type: DomainEventType.SPORT_EVENT_RESULTS_CHANGED, sportEventId }]);
    } else {
      createdIdByParticipantId = await this.ports.sportEventParticipants.writeFedField({ sportEventId, enterableFacts, created: [], updated: [], withdrawn: [] }, followUps.jobs);
    }

    for (const plan of plans) {
      detailRows.push({
        entityType: SyncWriteSubject.SPORT_EVENT_PARTICIPANT,
        disposition: plan.disposition,
        providerCode: plan.participant.providerCode,
        externalId: detail.externalId,
        participantExternalId: plan.participant.externalId,
        internalId: plan.existing?.id ?? createdIdByParticipantId.get(plan.participantId),
        name: plan.participant.name,
        ...(plan.before ? { before: plan.before } : {}),
        after: plan.after,
      });
    }
    // A team the draft's games no longer place is withdrawn (#2221): the change row of the write above.
    for (const row of withdrawn) {
      detailRows.push({
        entityType: SyncWriteSubject.SPORT_EVENT_PARTICIPANT,
        disposition: SyncWriteDisposition.WITHDRAWN,
        providerCode: detail.providerCode,
        externalId: detail.externalId,
        internalId: row.id,
        before: { status: row.status },
        after: { status: SportEventParticipantStatus.WITHDRAWN },
      });
    }
    detailRows.push(...overrides.rows);
    return { count: plans.length, unlistedTeams: reported, overrideFlags: overrides.flags, closedOverrideIds: overrides.closedOverrideIds() };
  }
}

/** A new field row's columns before any value is written: the unstated status, and nothing else stated. */
const NEW_FIELD_ROW = { status: SPORT_EVENT_PARTICIPANT_UNSTATED_STATUS, ranking: null, oddsToWin: null, seedNumber: null } as const;

/** A new row's values: what the feed states. */
function statedValuesOf(fed: FedFieldRowValues): FedFieldValues {
  return {
    ...(fed.status === null ? {} : { status: fed.status }),
    ...(fed.ranking === null ? {} : { ranking: fed.ranking }),
    ...(fed.oddsToWin === null ? {} : { oddsToWin: fed.oddsToWin }),
    ...(fed.seedNumber === null ? {} : { seedNumber: fed.seedNumber }),
  };
}

/**
 * What a field of its placed games' teams does with a team on the event none of whose games is
 * placed in its slots any more (#2221, #2223): a field that is not one keeps every row; a draft
 * withdraws it; a released event keeps it and reports it.
 */
const UnlistedTeams = { KEEP: 'KEEP', WITHDRAW: 'WITHDRAW', REPORT: 'REPORT' } as const;
type UnlistedTeams = (typeof UnlistedTeams)[keyof typeof UnlistedTeams];

/** What a field write reads of a provider's event detail: whose field it is, and its participants. */
type FieldFeed = Pick<SportEventDetail, 'providerCode' | 'externalId' | 'participants'>;

/**
 * What one event of a provider event takes from its feed (#1715, #2154):
 * - an event of a competition whose field comes from its seats (the CFP, 10h.2d) takes no team: its
 *   field is its seated teams, which the feed only refreshes, and it takes no game yet, so its games
 *   sync builds the bracket from the seats (and sets the field to them while it is a draft);
 * - an event of a competition whose field is its feed takes the whole feed, whether its slots are
 *   placed by place, code or window (a tournament's group matchdays, #2241): a window that holds
 *   other schools' games too is only ever a seats-fielded competition's, which the first case takes;
 * - an event playing a rest-of-phase slot (a season's bowls, its title games) takes the games a
 *   root admin confirmed in its slots (#2349), and its field is those games' teams.
 */
export function feedOfEvent(
  detail: Pick<SportEventDetail, 'participants' | 'games'>,
  slots: FieldSyncTarget['slots'],
): { participants: SportEventDetail['participants']; games: SportEventDetail['games']; fieldFromFeed: boolean; fromPlacedGames: boolean } {
  // A seats-fed field is its seats' (10h.2d); its games are the feed's, and the slate reads only those
  // its seated teams play after their seats were set (#3175).
  if (slots.some((slot) => slot.fieldSource === CompetitionFieldSource.SEATS)) {
    return { participants: detail.participants, games: detail.games, fieldFromFeed: false, fromPlacedGames: false };
  }
  const restOfPhase = slots.some((slot) => slot.placesByConfirmedGames);
  if (!restOfPhase) return { participants: detail.participants, games: detail.games, fieldFromFeed: true, fromPlacedGames: false };
  const placed = new Set(slots.flatMap((slot) => slot.placedGameIds));
  const games = (detail.games ?? []).filter((game) => game.games.some((each) => placed.has(each.providerGameId)));
  // A confirmed game listed before its teams are known (#3252) stays for its kickoff, and adds no team.
  const teams = new Set(games.flatMap((game) => (game.teams === null ? [] : [game.teams.homeExternalId, game.teams.awayExternalId])));
  return { participants: detail.participants.filter((participant) => teams.has(participant.externalId)), games, fieldFromFeed: true, fromPlacedGames: true };
}

/** Whether an event's seeds are locked, by the one rule (`areEventSeedsLocked`). */
function seedsLockedOn(event: { status: SportEventStatus; slots: ReadonlyArray<{ matchFormat: MatchFormat }> }): boolean {
  return areEventSeedsLocked({ status: event.status, slotDefinitions: event.slots.map(({ matchFormat }) => ({ matchFormat })) });
}

/** The sport league an event's participants belong to (#1853), and the kind of participant it holds. */
interface LeagueOfEvent {
  id: string;
  participantType: ParticipantType;
}

/** The Provider row id of the provider `providerCode`, from the rows read by code. */
function requireProviderId(idsByCode: ReadonlyMap<ProviderCode, string>, providerCode: ProviderCode): string {
  const id = idsByCode.get(providerCode);
  if (id === undefined) throw new Error(`Provider ${providerCode} has no Provider row, so its participants cannot be mapped.`);
  return id;
}

/** A participant's provider identity. */
function providerKey(identity: { providerCode: ProviderCode; externalId: string }): string {
  return `${identity.providerCode}:${identity.externalId}`;
}

/** The participant columns a provider's participant sets. */
function participantValues(participant: ProviderParticipant) {
  return {
    name: participant.name,
    firstName: participant.firstName ?? null,
    lastName: participant.lastName ?? null,
    nationality: participant.nationality ?? null,
    abbreviation: participant.abbreviation ?? null,
    // Only a feed that states a status sets it (#2356); otherwise the stored one stays.
    ...(participant.status === undefined ? {} : { status: participant.status === SportEventParticipantStatus.ACTIVE ? ParticipantStatus.ACTIVE : ParticipantStatus.INACTIVE }),
  };
}

/** The participant's own facts the feed states (#3285): its name as one value, its nationality and its status where it states them. */
function fedParticipantFactsOf(values: ReturnType<typeof participantValues>): FedParticipantFacts {
  return {
    name: { name: values.name, firstName: values.firstName, lastName: values.lastName },
    nationality: values.nationality,
    status: values.status ?? null,
  };
}

function readEventScopedOddsToWin(
  participant: ProviderParticipant,
  eventExternalId: string,
): number | null {
  return participant.odds?.eventExternalId === eventExternalId ? participant.odds.toWin : null;
}

function resolveDisposition(
  before: Record<string, unknown> | undefined,
  after: Record<string, unknown>,
): WrittenSyncRow['disposition'] {
  if (!before) {
    return 'CREATED';
  }

  return stableJson(before) === stableJson(after) ? 'UNCHANGED' : 'UPDATED';
}

function normalizeSportEventParticipantRow(row: Pick<FedFieldRow, 'status' | 'ranking' | 'oddsToWin' | 'seedNumber'>): Record<string, unknown> {
  return {
    status: row.status,
    ranking: row.ranking,
    oddsToWin: row.oddsToWin,
    seedNumber: row.seedNumber,
  };
}

function stableJson(value: unknown): string {
  return JSON.stringify(sortJson(value));
}

function sortJson(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortJson);
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, child]) => [key, sortJson(child)]),
    );
  }
  return value;
}

