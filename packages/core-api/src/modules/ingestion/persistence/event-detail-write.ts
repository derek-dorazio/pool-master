/**
 * A field sync's one unit of work (#3061): the event's field from the provider's detail, then the
 * games the detail lists for it. Both commit together or not at all, so a sync never leaves a field
 * without the games that came with it, and the games written are always the latest sync's.
 */

import type { ScopeLocks, UnitOfWork } from '@poolmaster/shared/db';
import type { ProviderGameSlateService } from '../../events/provider-game-slate';
import { AdminOverrideLockScope, ProviderSyncFindingKind, SyncWriteDisposition, SyncWriteSubject } from '@poolmaster/shared/domain';
import type { EventDetailPersisted, EventFeedScope } from '../core/event-feed-sync';
import type { SportEventDetail } from '../core/provider-interface';
import type { ChampionshipYearFrozenRead } from '../../championship/year-open';
import type { IngestionPersistence } from './ingestion-persistence';
import { mergeSyncWriteDiagnostics, summarizeSyncWriteRows } from '../core/sync-write-diagnostics';

export interface EventDetailWriteDeps {
  /** The field sync's unit of work: the field and its games are one. */
  unitOfWork: Pick<UnitOfWork, 'run'>;
  /** The event's lock, this unit's first step: its field writer takes the same one again, at no cost. */
  scopeLocks: Pick<ScopeLocks, 'lock'>;
  /** Whether the event's championship year takes no change any more (#4017), read under that lock. */
  years: ChampionshipYearFrozenRead;
  persistence: Pick<IngestionPersistence, 'persistEventDetailWithDiagnostics'>;
  providerGames: Pick<ProviderGameSlateService, 'syncGames'>;
}

export class EventDetailWrite {
  constructor(private readonly deps: EventDetailWriteDeps) {}

  /**
   * Writes the event's field, then syncs the games the detail lists for it (domain-model-concepts §1
   * *The sync owns events*, #1728), in one unit of work. A slate a domain rule refuses is the
   * event's GAMES_NOT_SYNCED finding, written with the field (`ProviderGameSlateService.syncGames`);
   * any other failure throws, so neither is written and the sync's run fails, for the next sync to
   * write both. The run's change rows are the field's and the games'; a refused slate is also a
   * GAMES_NOT_SYNCED warning on the run, with the refusal's typed code (and its message as audit text), so the run says why
   * (#3433). The field's tiers and prices follow in the VALUE_SYNCED_FIELD job written with it.
   *
   * An event whose championship year is closing or settled has neither written (#4017): the run's rows are the
   * participants and games the provider sent, each YEAR_CLOSED.
   */
  async write(detail: SportEventDetail, scope: EventFeedScope): Promise<EventDetailPersisted & { value: { eventsPersisted: number; participantsPersisted: number; sportEventParticipantsPersisted: number } }> {
    return this.deps.unitOfWork.run(async () => {
      await this.deps.scopeLocks.lock({ kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId: scope.sportEventId });
      if (await this.deps.years.isFrozen({ sportEventId: scope.sportEventId })) return unwrittenOfClosedYear(detail);
      const { games, ...persisted } = await this.deps.persistence.persistEventDetailWithDiagnostics(detail, scope);
      if (games === undefined) return persisted;
      const slate = await this.deps.providerGames.syncGames({ sportEventId: scope.sportEventId, providerCode: detail.providerCode, providerRowId: scope.providerRowId, externalId: detail.externalId, games });
      // The run's rows are the field's and its games' (#3283).
      return {
        ...persisted,
        writeDiagnostics: mergeSyncWriteDiagnostics([persisted.writeDiagnostics, slate.writeDiagnostics]),
        ...(slate.outcome === 'REFUSED' && {
          warnings: [{ code: ProviderSyncFindingKind.GAMES_NOT_SYNCED, reasonCode: slate.code, message: slate.message }],
        }),
      };
    });
  }
}

/** What a closed championship year's field sync answers (#4017): nothing written, a row for each participant and game the provider sent. */
function unwrittenOfClosedYear(detail: SportEventDetail) {
  const left = { disposition: SyncWriteDisposition.YEAR_CLOSED, providerCode: detail.providerCode };
  return {
    value: { eventsPersisted: 0, participantsPersisted: 0, sportEventParticipantsPersisted: 0 },
    writeDiagnostics: summarizeSyncWriteRows([
      ...detail.participants.map((participant) => ({ ...left, entityType: SyncWriteSubject.SPORT_EVENT_PARTICIPANT, externalId: participant.externalId, name: participant.name })),
      ...(detail.games ?? []).flatMap((match) => match.games.map((game) => ({ ...left, entityType: SyncWriteSubject.SPORT_EVENT_ROUND_MATCH_GAME, externalId: game.providerGameId }))),
    ]),
  };
}
