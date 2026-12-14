/**
 * IngestionPersistence — persists ingested data to the database via Prisma.
 *
 * Called by ingestion callbacks to upsert sport events, participants,
 * and event fields received from data providers.
 */

import type { Clock } from '../../../core/clock';
import { randomUUID } from 'node:crypto';
import { PrismaCompetitionFieldSource, type PrismaSlotProviderMatchType, type Prisma, type PrismaClient } from '@prisma/client';
import { CONFIRMED_GAMES_MATCH_TYPES, placesByConfirmedGames } from '../../../adapters/slot-placement';
import type { FastifyBaseLogger } from 'fastify';
import {
  ParticipantStatus,
  type ProviderCode,
  ParticipantType,
  SportEventStatus,
  eventPlaysMatches,
  type MatchFormat,
  providerSourceIdOf,
  providerCodeOfSourceId,
  requireProviderCodeOfSourceId,
  SportEventParticipantStatus,
  ProviderSyncFindingKind,
} from '@poolmaster/shared/domain';
import type {
  SportEventDetail,
  ProviderParticipant,
} from '../core/provider-interface';
import type { SyncWriteDetailRow, SyncWriteDiagnostics } from '../core/sync-write-diagnostics';
import { summarizeSyncWriteRows } from '../core/sync-write-diagnostics';
import type { EventFieldCache } from '../../events/event-field-cache';
import type { CdnInvalidator } from '../../../core/cdn-invalidator';
import type { JobsForWrite } from '../../background-jobs/background-job-queue';
import { backgroundJobsInsert, insertBackgroundJobs } from '../../../adapters/prisma-background-job-repository';
import { createParticipants, updateParticipant } from '../../../adapters/prisma-participant-repository';
import { createFieldRowsAndReturn, updateFieldRow, updateFieldRowsWhere } from '../../../adapters/sport-event-participant-status';
import { DomainEventType, type DomainEvents } from '../../domain-events';
import { PublicReadPath } from '../../../core/public-cache';
import type { ProviderSyncFindingService } from '../findings/provider-sync-finding-service';
import { seasonTeamIdsOfGames, writeSeasonTeams, type SeasonTeamWrite } from './season-teams';
import { writePlayerFieldRows } from './player-field-rows';
import { FIELD_ROWS, forgettingFieldRows } from '../../../adapters/field-rows';

interface PersistenceDiagnosticsResult<T> {
  count: number;
  value: T;
  writeDiagnostics: SyncWriteDiagnostics;
}

export class IngestionPersistence {
  /**
   * `fieldCache`: the event fields this container read lately, an event's forgotten once its field
   * is written (#1163). `cdn`: clears the public event pages once a field is written, since a
   * loaded field is what turns an offer from NOT_YET to OPEN (#1181). `domainEvents`: what follows
   * a field sync, written with the field (#1946): the event's games and then its tiers and prices
   * (#1952), and, when a row changed, the event's contests' stored leaderboards computed again
   * (#1435, #1466).
   */
  constructor(
    private readonly prisma: PrismaClient,
    private readonly domainEvents: Pick<DomainEvents, 'collect'>,
    private readonly now: Clock,
    private readonly logger?: FastifyBaseLogger,
    private readonly fieldCache?: Pick<EventFieldCache, 'forget'>,
    private readonly cdn?: CdnInvalidator,
    /**
     * A released rest-of-phase event's teams with no game left in its slots are a finding (#2223),
     * and so is a team's conference or division code the league has no row for (#2052).
     */
    private readonly findings?: Pick<ProviderSyncFindingService, 'checkEventParticipantsOfSource' | 'raiseOfSource' | 'resolveValuesWithoutEventOfSource'>,
  ) {}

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
    scope: { sportLeagueSeasonId: string; providerId: string; playing: ReadonlySet<string> },
  ): Promise<{ created: number }> {
    if (teams.length === 0) return { created: 0 };
    const season = await this.prisma.sportLeagueSeason.findUnique({
      where: { id: scope.sportLeagueSeasonId },
      select: { sportLeague: { select: { id: true, participantType: true } } },
    });
    if (season === null || season.sportLeague.participantType !== ParticipantType.TEAM) return { created: 0 };
    const { sportLeague } = season;
    const { participantIdByKey } = await this.persistParticipants(teams, { id: sportLeague.id, participantType: sportLeague.participantType });
    const written = await writeSeasonTeams(this.prisma, {
      sportLeagueId: sportLeague.id,
      sportLeagueSeasonId: scope.sportLeagueSeasonId,
      providerSourceId: scope.providerId,
      playing: scope.playing,
      teams: teams.flatMap((participant) => {
        const participantId = participantIdByKey.get(providerKey(participant));
        return participantId === undefined ? [] : [{ participantId, participant }];
      }),
    });
    await this.settleSeasonTeamFindings(scope.providerId, sportLeague.id, written);
    return { created: written.created };
  }

  /** Whether the Season has any team row yet (#2907): until it has, the events sync reads its regular season for them. */
  async hasSeasonTeams(sportLeagueSeasonId: string): Promise<boolean> {
    return (await this.prisma.sportLeagueSeasonTeam.findFirst({ where: { sportLeagueSeasonId }, select: { id: true } })) !== null;
  }

  /**
   * Raises the codes a Season team write could not place, and settles the open CONFERENCE_UNMAPPED
   * and DIVISION_UNMAPPED findings about codes it did place: a code placed now is mapped (#2621).
   */
  private async settleSeasonTeamFindings(providerId: string, sportLeagueId: string, written: SeasonTeamWrite): Promise<void> {
    if (written.findings.length > 0) await this.findings?.raiseOfSource(providerId, written.findings);
    const placed = [
      { kind: ProviderSyncFindingKind.CONFERENCE_UNMAPPED, codes: written.placedCodes.conference },
      { kind: ProviderSyncFindingKind.DIVISION_UNMAPPED, codes: written.placedCodes.division },
    ];
    for (const { kind, codes } of placed) {
      if (codes.length > 0) await this.findings?.resolveValuesWithoutEventOfSource(providerId, { kind, sportLeagueId, providerValues: codes });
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
  ): Promise<{ count: number; participantIdByKey: Map<string, string> }> {
    this.logger?.debug({
      count: participants.length,
      sportLeagueId: league.id,
      participants: participants.slice(0, 10).map((participant) => ({
        providerId: participant.providerId,
        externalId: participant.externalId,
        sport: participant.sport,
        name: participant.name,
        status: participant.status,
      })),
    }, 'Persisting participants from ingestion');

    // A provider naming the same participant twice is taken at its last word, as it was when
    // each was written in turn.
    const latestByKey = new Map(participants.map((participant) => [providerKey(participant), participant]));
    const mappings = await this.findMappings([...latestByKey.values()], league);
    const mappingByKey = new Map(mappings.map((mapping) => [providerKey(mapping), mapping]));
    const participantIdByKey = new Map(mappings.map((mapping) => [providerKey(mapping), mapping.participantId]));

    const updates: Prisma.PrismaPromise<unknown>[] = [];
    const unmapped: ProviderParticipant[] = [];
    for (const [key, participant] of latestByKey) {
      const mapping = mappingByKey.get(key);
      if (!mapping) {
        unmapped.push(participant);
        continue;
      }
      const values = participantValues(participant);
      if (!participantValuesEqual(mapping.participant, values)) {
        // The changed participants of one provider feed, each row its own value (waits on #2835).
        updates.push(updateParticipant(this.prisma, mapping.participantId, values));
      }
    }
    const changedCount = updates.length;
    // Every mapped participant the feed listed was seen now (#1865), in one statement for the
    // whole field, written with the changed values.
    const seenAt = this.now();
    if (mappings.length > 0) {
      updates.push(this.prisma.participantProviderMapping.updateMany({
        where: { id: { in: mappings.map((mapping) => mapping.id) } },
        data: { lastSeenAt: seenAt },
      }));
    }
    if (updates.length > 0) {
      await this.prisma.$transaction(updates);
    }

    if (unmapped.length > 0) {
      // Each new participant's mapping is keyed to its Provider row (#2040), read once here.
      const providerIds = new Map((await this.prisma.provider.findMany({
        where: { code: { in: [...new Set(unmapped.map((participant) => requireProviderCodeOfSourceId(participant.providerId)))] } },
        select: { id: true, code: true },
      })).map((provider) => [provider.code, provider.id]));
      // Each participant's id is chosen here, so its mapping names it without leaning on the
      // order the insert returns rows in (rules/domain-model-conventions-rules.md §17).
      const withIds = unmapped.map((participant) => ({ participant, participantId: randomUUID(), providerRowId: requireProviderId(providerIds, participant.providerId) }));
      // The new mappings' follow-ups (#2069), one event per Provider, written with them.
      const externalIdsByProvider = new Map<string, string[]>();
      for (const { participant, providerRowId } of withIds) {
        externalIdsByProvider.set(providerRowId, [...(externalIdsByProvider.get(providerRowId) ?? []), participant.externalId]);
      }
      const followUps = await Promise.all([...externalIdsByProvider].map(([providerRowId, externalIds]) => this.domainEvents.collect({
        type: DomainEventType.PARTICIPANT_PROVIDER_MAPPED,
        sportLeagueId: league.id,
        providerId: providerRowId,
        externalIds,
      })));
      const created = await this.prisma.$transaction(async (tx) => {
        await createParticipants(tx, withIds.map(({ participant, participantId }) => ({
          id: participantId,
          sportLeagueId: league.id,
          participantType: league.participantType,
          ...participantValues(participant),
        })));
        await tx.participantProviderMapping.createMany({
          data: withIds.map(({ participant, participantId, providerRowId }) => ({
            participantId,
            sportLeagueId: league.id,
            participantType: league.participantType,
            providerId: providerRowId,
            externalId: participant.externalId,
            lastSeenAt: seenAt,
          })),
        });
        await insertBackgroundJobs(tx, followUps.flatMap((followUp) => followUp.jobs));
        return withIds.map(({ participant, participantId }) => ({
          providerId: participant.providerId,
          externalId: participant.externalId,
          participantId,
        }));
      });
      for (const followUp of followUps) followUp.queued();
      for (const mapping of created) participantIdByKey.set(providerKey(mapping), mapping.participantId);
    }

    this.logger?.info({ count: latestByKey.size, sportLeagueId: league.id, updated: changedCount, created: unmapped.length }, 'Persisted participants from ingestion');
    return { count: latestByKey.size, participantIdByKey };
  }



  /**
   * The sport league's provider mappings of these participants, of the league's participant type,
   * with their participant, in one query. Each mapping is keyed to its Provider row (#2040), read here by the code of the adapter
   * that named the participant, and comes back under that adapter's id, as the feed names it.
   */
  private async findMappings(participants: readonly ProviderParticipant[], league: LeagueOfEvent) {
    const externalIdsByCode = new Map<ProviderCode, string[]>();
    for (const participant of participants) {
      const code = requireProviderCodeOfSourceId(participant.providerId);
      externalIdsByCode.set(code, [...(externalIdsByCode.get(code) ?? []), participant.externalId]);
    }
    if (externalIdsByCode.size === 0) return [];
    const rows = await this.prisma.participantProviderMapping.findMany({
      // The league's own competitors only: a team league's rostered players (#2025) carry feed ids too.
      where: {
        sportLeagueId: league.id,
        participantType: league.participantType,
        OR: [...externalIdsByCode].map(([code, externalIds]) => ({ provider: { code }, externalId: { in: externalIds } })),
      },
      include: { participant: true, provider: { select: { code: true } } },
    });
    return rows.map(({ provider, ...mapping }) => ({ ...mapping, providerId: providerSourceIdOf(provider.code) }));
  }

  async persistEventDetailWithDiagnostics(detail: SportEventDetail, scope: { sportEventId: string }): Promise<PersistenceDiagnosticsResult<{
    eventsPersisted: number;
    participantsPersisted: number;
    sportEventParticipantsPersisted: number;
  }>> {
    this.logger?.debug({
      providerId: detail.providerId,
      externalId: detail.externalId,
      sport: detail.sport,
      name: detail.name,
      participantCount: detail.participants.length,
    }, 'Persisting event detail from ingestion');
    // The event the sync is about (#2182), never every event the provider's id reaches (one per
    // competition its games reach, #2154: each has a sync of its own), with its league through its Season.
    const providerCode = providerCodeOfSourceId(detail.providerId);
    if (providerCode === undefined) {
      this.logger?.warn({ providerId: detail.providerId, sportEventId: scope.sportEventId }, 'Event detail is from no known provider, so its field is not written');
    }
    const persistedEvent = providerCode === undefined ? null : await this.prisma.sportEvent.findUnique({
      where: { id: scope.sportEventId },
      include: {
        sportLeagueSeason: { select: { sportLeague: { select: { id: true, participantType: true, scoringFamily: true, sport: { select: { sport: true } } } } } },
        // Each slot's match format (#2008), whether this provider's games reach it as the rest of its
        // phase (#2154), and the games a root admin confirmed in it (#2349).
        slots: {
          select: { seasonSlot: { select: {
            definition: { select: {
              matchFormat: true,
              // Where its competition's field comes from (10h.2d): a seats-fed one takes no feed team.
              competition: { select: { fieldSource: true } },
              providerMappings: {
                where: {
                  matchType: { in: [...CONFIRMED_GAMES_MATCH_TYPES] },
                  sportLeagueProviderMapping: { providerLeague: { provider: { code: providerCode } } },
                },
                select: { matchType: true },
                take: 1,
              },
            } },
            placedGames: {
              where: { sportLeagueProviderMapping: { providerLeague: { provider: { code: providerCode } } } },
              select: { externalId: true },
            },
          } } },
        },
      },
    });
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
    const { sportLeague } = persistedEvent.sportLeagueSeason;
    const { count: participantsPersisted, participantIdByKey } = await this.persistParticipants(detail.participants, {
      id: sportLeague.id,
      participantType: sportLeague.participantType,
    });
    // Each team's row in the event's Season, from the same team payload (#2052, #2336), for the teams
    // its games name (#2907): a field can list a team no game of it names (the edition's whole teams
    // list, a team on a bye). A league of individuals has no Season teams.
    if (sportLeague.participantType === ParticipantType.TEAM) {
      const seasonTeams = await writeSeasonTeams(this.prisma, {
        sportLeagueId: sportLeague.id,
        sportLeagueSeasonId: persistedEvent.sportLeagueSeasonId,
        providerSourceId: detail.providerId,
        // A game listed before its teams are known (#3252) names no team.
        playing: seasonTeamIdsOfGames((detail.games ?? []).flatMap((game) => (game.teams === null ? [] : [{ teams: [game.teams.homeExternalId, game.teams.awayExternalId] }]))),
        teams: detail.participants.flatMap((participant) => {
          const participantId = participantIdByKey.get(providerKey(participant));
          return participantId === undefined ? [] : [{ participantId, participant }];
        }),
      });
      await this.settleSeasonTeamFindings(detail.providerId, sportLeague.id, seasonTeams);
    }
    const seedsLocked = seedsLockedOn(persistedEvent);
    // What follows the field (#1952): the provider's games, then the tiers and prices, in a job
    // written with the field, so a task that stops after the write still has them run.
    const feed = feedOfEvent(detail, persistedEvent.slots);
    const followUps = await this.domainEvents.collect({
      type: DomainEventType.SPORT_EVENT_FIELD_SYNCED,
      sportEvent: { id: persistedEvent.id, status: persistedEvent.status },
      providerId: detail.providerId,
      externalId: detail.externalId,
      ...(feed.games !== undefined && { games: feed.games }),
    });

    // A draft's field is its placed games' teams alone (#2221): a team whose game left its slots
    // is withdrawn. A released event keeps its rows, since a contest may hold them, and each
    // such team is a finding (#2223).
    const unlisted = !feed.fromPlacedGames ? UnlistedTeams.KEEP
      : persistedEvent.status === SportEventStatus.DRAFT ? UnlistedTeams.WITHDRAW : UnlistedTeams.REPORT;
    let sportEventParticipantsPersisted: number;
    try {
      const written = await this.persistEventField(
        { ...detail, participants: feed.participants },
        persistedEvent.id,
        { seedsLocked, fieldFromFeed: feed.fieldFromFeed, unlisted },
        participantIdByKey,
        detailRows,
        followUps,
      );
      sportEventParticipantsPersisted = written.count;
      // A draft's players follow its teams (#2025); a released event keeps its rows, as for teams.
      if (persistedEvent.status === SportEventStatus.DRAFT) {
        await writePlayerFieldRows(this.prisma, {
          sportEventId: persistedEvent.id,
          sportLeagueId: sportLeague.id,
          sportLeagueSeasonId: persistedEvent.sportLeagueSeasonId,
        }, this.domainEvents);
      }
      if (unlisted === UnlistedTeams.REPORT) {
        await this.findings?.checkEventParticipantsOfSource({
          kind: ProviderSyncFindingKind.FIELD_TEAM_WITHOUT_GAME,
          sportLeagueId: sportLeague.id,
          sportEventId: persistedEvent.id,
          providerSourceId: detail.providerId,
          found: written.unlistedTeams,
        });
      }
    } finally {
      this.fieldCache?.forget(persistedEvent.id);
      this.cdn?.invalidate([PublicReadPath.EVENT_PAGES]);
    }
    followUps.queued();

    this.logger?.info({
      providerId: detail.providerId,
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
    };
  }

  /**
   * Writes the provider's field onto the event's rows, one row per mapped participant, and
   * returns how many (#1183). When the feed's teams are not the field (`fieldFromFeed` false: an
   * event placed by date window, #1715), it only refreshes the rows already on the event. The rows are read in one query; an unchanged row is not
   * written, and the new and changed ones are written in one transaction, with the field sync's
   * follow-up jobs. A field with no row to write still writes those jobs, on their own: the
   * provider's games may have changed when its field did not.
   * A field row's status is the feed's, whatever it was: a row the feed no longer lists is
   * WITHDRAWN and a listed one takes the feed's status (`SPORT_EVENT_PARTICIPANT_STATUS_MOVES` is
   * any to any).
   */
  private async persistEventField(
    detail: FieldFeed,
    sportEventId: string,
    { seedsLocked, fieldFromFeed, unlisted: unlistedTeams = UnlistedTeams.KEEP }: { seedsLocked: boolean; fieldFromFeed: boolean; unlisted?: UnlistedTeams },
    participantIdByKey: ReadonlyMap<string, string>,
    detailRows: SyncWriteDetailRow[],
    followUps: JobsForWrite,
  ): Promise<{ count: number; unlistedTeams: Array<{ externalId: string; name: string }> }> {
    const mapped = new Map<string, ProviderParticipant>();
    for (const participant of detail.participants) {
      const participantId = participantIdByKey.get(providerKey(participant));
      if (participantId) mapped.set(participantId, participant);
    }
    // A field that withdraws or reports the teams the feed no longer lists reads the whole field in
    // the same one read; one that reports them reads each team's name and feed id with it.
    const rows: FieldRow[] = unlistedTeams === UnlistedTeams.REPORT
      ? await this.prisma.sportEventParticipant.findMany({
        // The team rows: a player row (#2025) is the player sync's, never a team the feed left out.
        where: { sportEventId, ...FIELD_ROWS },
        include: { participant: { select: {
          name: true,
          providerMappings: { where: { provider: { code: requireProviderCodeOfSourceId(detail.providerId) } }, select: { externalId: true }, take: 1 },
        } } },
      })
      : unlistedTeams === UnlistedTeams.WITHDRAW
        ? await this.prisma.sportEventParticipant.findMany({ where: { sportEventId, ...FIELD_ROWS } })
        : mapped.size === 0 ? [] : await this.prisma.sportEventParticipant.findMany({ where: { sportEventId, participantId: { in: [...mapped.keys()] } } });
    const existingByParticipantId = new Map(rows.filter((row) => mapped.has(row.participantId)).map((row) => [row.participantId, row]));
    const unlistedRows = rows.filter((row) => !mapped.has(row.participantId) && row.status !== SportEventParticipantStatus.WITHDRAWN);
    const unlisted = unlistedTeams === UnlistedTeams.WITHDRAW ? unlistedRows.map((row) => row.id) : [];
    const reported = unlistedTeams === UnlistedTeams.REPORT
      ? unlistedRows.flatMap(({ participant }) => {
        const mapping = participant?.providerMappings.at(0);
        // A team with no feed id at this provider (test data, or a team mapped since removed) has
        // no feed id to name the finding by, so it is left out rather than raised nameless.
        return participant === undefined || mapping === undefined ? [] : [{ externalId: mapping.externalId, name: participant.name }];
      })
      : [];

    const onField = fieldFromFeed ? [...mapped] : [...mapped].filter(([participantId]) => existingByParticipantId.has(participantId));
    const plans = onField.map(([participantId, participant]) => {
      const existing = existingByParticipantId.get(participantId);
      // The feed's seed, for a bracket with no seats (the NCAA tournament's, until #2350); a feed
      // that sends none leaves the row's seed as it is, as ranking below. A seated event's seeds
      // are its seats' (#2182, 10h.2c.5): its rows hold none, so none is kept.
      const seedNumber = seedsLocked && existing
        ? existing.seedNumber
        : participant.seed ?? existing?.seedNumber ?? null;
      // #384 — the field's own ranking wins. When the field gives none, the rank already on
      // the row stays rather than being blanked.
      const ranking = participant.ranking ?? existing?.ranking ?? null;
      // A status is written only when the feed states one (#2356): omitted, the row keeps the one
      // it has (a root admin's Withdrawn included), and a new row starts on the column's ACTIVE.
      // A draft whose field is its placed games' teams is the exception: there being listed is the
      // stated fact (the team plays one of its games), as being unlisted is the one it withdraws
      // on, so a listed team is ACTIVE and a team whose game comes back returns.
      const status = participant.status ?? (unlistedTeams === UnlistedTeams.WITHDRAW ? SportEventParticipantStatus.ACTIVE : undefined);
      const values = {
        ...(status === undefined ? {} : { status }),
        ranking,
        // Odds are written only when the feed states them for this event (#2619); a feed that
        // sends none leaves the row's, a root admin's field edit included, as ranking above.
        oddsToWin: readEventScopedOddsToWin(participant, detail.externalId) ?? decimalToNumber(existing?.oddsToWin ?? null),
        seedNumber,
      };
      const before = existing ? normalizeSportEventParticipantRow(existing) : undefined;
      const after = normalizeSportEventParticipantInput({ ...values, status: values.status ?? existing?.status });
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

    const toCreate = plans.filter((plan) => !plan.existing);
    const toUpdate = plans.filter((plan) => plan.existing && plan.disposition !== 'UNCHANGED');
    let createdIdByParticipantId = new Map<string, string>();
    if (toCreate.length > 0 || toUpdate.length > 0 || unlisted.length > 0) {
      // The field changed, so what follows it (the boards' rebuild, #1466) is written with it.
      const rebuild = await this.domainEvents.collect({ type: DomainEventType.SPORT_EVENT_RESULTS_CHANGED, sportEventId });
      const [created] = await forgettingFieldRows(() => this.prisma.$transaction([
        createFieldRowsAndReturn(
          this.prisma,
          toCreate.map((plan) => ({ sportEventId, participantId: plan.participantId, ...plan.data })),
          { id: true, participantId: true },
        ),
        // The changed rows of one event's field, each row its own value (waits on #2835).
        ...toUpdate.map((plan) => updateFieldRow(this.prisma, (plan.existing as { id: string }).id, plan.data)),
        ...(unlisted.length === 0 ? [] : [updateFieldRowsWhere(this.prisma, { id: { in: unlisted } }, { status: SportEventParticipantStatus.WITHDRAWN })]),
        ...(rebuild.jobs.length > 0 || followUps.jobs.length > 0 ? [backgroundJobsInsert(this.prisma, [...rebuild.jobs, ...followUps.jobs])] : []),
      ]));
      rebuild.queued();
      createdIdByParticipantId = new Map(created.map((row) => [row.participantId, row.id]));
    } else {
      await insertBackgroundJobs(this.prisma, followUps.jobs);
    }

    for (const plan of plans) {
      detailRows.push({
        id: `sport-event-participant:${detail.providerId}:${detail.externalId}:${plan.participant.externalId}`,
        entityType: 'SportEventParticipant',
        disposition: plan.disposition,
        providerId: plan.participant.providerId,
        externalId: detail.externalId,
        participantExternalId: plan.participant.externalId,
        internalId: plan.existing?.id ?? createdIdByParticipantId.get(plan.participantId),
        name: plan.participant.name,
        ...(plan.before ? { before: plan.before } : {}),
        after: plan.after,
      });
    }
    return { count: plans.length, unlistedTeams: reported };
  }
}

/**
 * What a field of its placed games' teams does with a team on the event none of whose games is
 * placed in its slots any more (#2221, #2223): a field that is not one keeps every row; a draft
 * withdraws it; a released event keeps it and reports it.
 */
const UnlistedTeams = { KEEP: 'KEEP', WITHDRAW: 'WITHDRAW', REPORT: 'REPORT' } as const;
type UnlistedTeams = (typeof UnlistedTeams)[keyof typeof UnlistedTeams];

/** A row of an event's field, with its team's name and feed id when the whole field is read. */
type FieldRow = Prisma.SportEventParticipantGetPayload<object> & {
  participant?: { name: string; providerMappings: ReadonlyArray<{ externalId: string }> };
};

/** What a field write reads of a provider's event detail: whose field it is, and its participants. */
type FieldFeed = Pick<SportEventDetail, 'providerId' | 'externalId' | 'participants'>;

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
function feedOfEvent(
  detail: Pick<SportEventDetail, 'participants' | 'games'>,
  slots: ReadonlyArray<{ seasonSlot: {
    definition: { competition: { fieldSource: PrismaCompetitionFieldSource }; providerMappings: ReadonlyArray<{ matchType: PrismaSlotProviderMatchType }> };
    placedGames: ReadonlyArray<{ externalId: string }>;
  } }>,
): { participants: SportEventDetail['participants']; games: SportEventDetail['games']; fieldFromFeed: boolean; fromPlacedGames: boolean } {
  // A seats-fed field is its seats' (10h.2d); its games are the feed's, and the slate reads only those
  // its seated teams play after their seats were set (#3175).
  if (slots.some(({ seasonSlot }) => seasonSlot.definition.competition.fieldSource === PrismaCompetitionFieldSource.SEATS)) {
    return { participants: detail.participants, games: detail.games, fieldFromFeed: false, fromPlacedGames: false };
  }
  const restOfPhase = slots.some(({ seasonSlot }) => seasonSlot.definition.providerMappings.some((mapping) => placesByConfirmedGames(mapping.matchType)));
  if (!restOfPhase) return { participants: detail.participants, games: detail.games, fieldFromFeed: true, fromPlacedGames: false };
  const placed = new Set(slots.flatMap(({ seasonSlot }) => seasonSlot.placedGames.map((game) => game.externalId)));
  const games = (detail.games ?? []).filter((game) => game.games.some((each) => placed.has(each.providerGameId)));
  // A confirmed game listed before its teams are known (#3252) stays for its kickoff, and adds no team.
  const teams = new Set(games.flatMap((game) => (game.teams === null ? [] : [game.teams.homeExternalId, game.teams.awayExternalId])));
  return { participants: detail.participants.filter((participant) => teams.has(participant.externalId)), games, fieldFromFeed: true, fromPlacedGames: true };
}

/** Whether an event's seeds are locked: a released bracket's are (#698), since the upset bonus reads them as they stood at release. */
function seedsLockedOn(event: {
  status: SportEventStatus;
  slots: ReadonlyArray<{ seasonSlot: { definition: { matchFormat: MatchFormat } } }>;
}): boolean {
  return eventPlaysMatches({ slotDefinitions: event.slots.map(({ seasonSlot }) => seasonSlot.definition) }) && event.status !== SportEventStatus.DRAFT;
}

/** The sport league an event's participants belong to (#1853), and the kind of participant it holds. */
interface LeagueOfEvent {
  id: string;
  participantType: ParticipantType;
}

/** The Provider row id of the adapter whose feed carries `sourceId`, from the rows read by code. */
function requireProviderId(idsByCode: ReadonlyMap<ProviderCode, string>, sourceId: string): string {
  const id = idsByCode.get(requireProviderCodeOfSourceId(sourceId));
  if (id === undefined) throw new Error(`Provider ${sourceId} has no Provider row, so its participants cannot be mapped.`);
  return id;
}

/** A participant's provider identity. */
function providerKey(identity: { providerId: string; externalId: string }): string {
  return `${identity.providerId}:${identity.externalId}`;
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

type ParticipantValues = ReturnType<typeof participantValues>;

function participantValuesEqual(stored: { [K in keyof ParticipantValues]: unknown }, values: ParticipantValues): boolean {
  return (Object.keys(values) as Array<keyof ParticipantValues>).every((key) => stored[key] === values[key]);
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
): SyncWriteDetailRow['disposition'] {
  if (!before) {
    return 'CREATED';
  }

  return stableJson(before) === stableJson(after) ? 'UNCHANGED' : 'UPDATED';
}

function normalizeSportEventParticipantInput(input: {
  status: SportEventParticipantStatus | undefined;
  ranking: number | null;
  oddsToWin: number | null;
  seedNumber: number | null;
}): Record<string, unknown> {
  return {
    status: input.status,
    ranking: input.ranking,
    oddsToWin: input.oddsToWin,
    seedNumber: input.seedNumber,
  };
}

function normalizeSportEventParticipantRow(row: {
  status: SportEventParticipantStatus;
  ranking: number | null;
  oddsToWin: Prisma.Decimal | number | null;
  seedNumber: number | null;
}): Record<string, unknown> {
  return {
    status: row.status,
    ranking: row.ranking,
    oddsToWin: decimalToNumber(row.oddsToWin),
    seedNumber: row.seedNumber,
  };
}

function decimalToNumber(value: Prisma.Decimal | number | null): number | null {
  if (value === null) {
    return null;
  }

  return typeof value === 'number' ? value : value.toNumber();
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

