/**
 * SettledSlotCorrections — the one step every result writer takes before it stores a result that
 * changes a Season slot's play (18.B): a slot that is COMPLETED has settled its contests on the
 * results as they stood, so a change now leaves those standings behind. The new result is still
 * stored (the feed is the source of truth, domain-model-concepts §4 *Not in the model*); a RESULT_CHANGED_AFTER_SETTLEMENT
 * finding on the slot is raised, and its raise re-settles the slot by itself half an hour later
 * and tells the root admins (#3060). A slot still being
 * played settles with the change on its own, so nothing is raised for it, unless the change is to
 * a Game a COMPLETED squares contest was played on (#2019): that contest settled with its Game, not
 * its slot, so a Saturday Wild Card game corrected while its round plays on to Monday is raised too.
 *
 * Writers call it before their write, outside its transaction (findings are written by their own
 * service): a raise that fails stops the write, so the sync's retry writes and raises again, and a
 * write that fails after the raise leaves a finding whose Re-settle changes nothing. The automatic
 * Re-settle is due half an hour after the raise, by when the write has landed.
 */
import type { FastifyBaseLogger } from 'fastify';
import type { ContestRepository, SlotStatusRepository, SlotStatusState } from '@poolmaster/shared/db';
import { ContestStatus, ProviderSyncFindingKind, ProviderSyncFindingSeverity, SeasonSlotStatus } from '@poolmaster/shared/domain';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';

export interface SettledSlotCorrectionsDeps {
  /** The changed Season slots and their status: one read per call. */
  slots: Pick<SlotStatusRepository, 'findSlots'>;
  /** The COMPLETED squares contests on the changed Games: one read per call that names Games. */
  contests: Pick<ContestRepository, 'findSquaresOnGames'>;
  /** Where a change in a COMPLETED slot is raised for a root admin. */
  findings: Pick<ProviderSyncFindingService, 'raise'>;
  logger?: FastifyBaseLogger;
}

/** A Game whose result is about to change, and the Season slot it is played in. */
export interface ChangedGame {
  id: string;
  seasonSlotId: string;
}

/** A change about to be written to an event's results: the slots it changes the play of, and the Games it changes. */
export interface ResultChange {
  sportEventId: string;
  seasonSlotIds: readonly string[];
  changedGames: readonly ChangedGame[];
}

/**
 * A change's settled slots as a root admin's entry read them, under the event's lock before its
 * write (`AdminEntryConsequences.beforeWrite`, #3731): the writer the entry calls raises by them
 * rather than reading the event's slots a second time in the same unit. It answers for the change
 * it was asked of, the same slots and Games, and for no other.
 */
export interface SettledSlotsAsked {
  readonly sportEventId: string;
  readonly seasonSlotIds: readonly string[];
  readonly gameIds: readonly string[];
  /** Of the slots asked, the ones the change leaves settled contests behind in (`settledSlotsOf`). */
  readonly settled: readonly SlotStatusState[];
}

/**
 * The slots each change leaves settled contests behind in, in the order of the changes, by the one
 * rule (`SettledSlotCorrections.settledOf`): many changes, across events, in two reads at most (the
 * changed Games' COMPLETED squares contests, and the slots changed), none when nothing is named.
 * Its reads are the repositories', so it answers for readers built before the findings service:
 * the Findings page's offered actions (#3349).
 */
export async function settledSlotsOf(deps: Pick<SettledSlotCorrectionsDeps, 'slots' | 'contests'>, changes: readonly ResultChange[]): Promise<SlotStatusState[][]> {
  const gameIds = [...new Set(changes.flatMap((change) => change.changedGames.map((game) => game.id)))];
  if (gameIds.length === 0 && changes.every((change) => change.seasonSlotIds.length === 0)) return changes.map(() => []);
  const squaresSettled = gameIds.length === 0 ? [] : await deps.contests.findSquaresOnGames(gameIds, [ContestStatus.COMPLETED]);
  const settledGameIds = new Set(squaresSettled.flatMap((contest) => contest.squaresGame === undefined ? [] : [contest.squaresGame.sportEventRoundMatchGameId]));
  const asked = changes.map((change) => ({
    sportEventId: change.sportEventId,
    changed: new Set(change.seasonSlotIds),
    squaresSlotIds: new Set(change.changedGames.filter((game) => settledGameIds.has(game.id)).map((game) => game.seasonSlotId)),
  }));
  const named = asked.flatMap(({ sportEventId, changed, squaresSlotIds }) => [...new Set([...changed, ...squaresSlotIds])].map((seasonSlotId) => ({ sportEventId, seasonSlotId })));
  if (named.length === 0) return changes.map(() => []);
  // Each slot once, however many of the changes name it.
  const slots = await deps.slots.findSlots([...new Map(named.map((slot) => [slot.seasonSlotId, slot])).values()]);
  return asked.map(({ sportEventId, changed, squaresSlotIds }) => slots.filter((slot) => slot.sportEventId === sportEventId
    && ((changed.has(slot.seasonSlotId) && slot.status === SeasonSlotStatus.COMPLETED) || squaresSlotIds.has(slot.seasonSlotId))));
}

export class SettledSlotCorrections {
  constructor(private readonly deps: SettledSlotCorrectionsDeps) {}

  /**
   * The slots a change to these results leaves settled contests behind in: each of `seasonSlotIds`
   * that is COMPLETED, and the slot of each of `changedGames` that a COMPLETED squares contest was
   * played on, whatever the slot's status. The one rule `raiseIfSettled` raises by, and what a
   * root admin is told before a change by hand (#3281). Reads nothing when nothing is named.
   */
  async settledOf(sportEventId: string, seasonSlotIds: Iterable<string>, changedGames: readonly ChangedGame[], asked?: SettledSlotsAsked): Promise<SlotStatusState[]> {
    const slotIds = [...seasonSlotIds];
    // Asked already under the event's lock, by the entry that calls this write (#3731): no second read.
    if (asked !== undefined && asked.sportEventId === sportEventId
      && sameIds(slotIds, asked.seasonSlotIds) && sameIds(changedGames.map((game) => game.id), asked.gameIds)) {
      return [...asked.settled];
    }
    // One change asked, so its one answer is the whole of it.
    return (await settledSlotsOf(this.deps, [{ sportEventId, seasonSlotIds: slotIds, changedGames }])).flat();
  }

  /**
   * `raiseIfSettled` for many changes at once (#3800): a feed batch's finals, asked by one read of
   * the changed Games' contests and one of the changed slots (`settledSlotsOf`), raised together,
   * each slot once. Reads nothing when nothing is named.
   */
  async raiseEachIfSettled(changes: readonly ResultChange[]): Promise<void> {
    const byChange = await settledSlotsOf(this.deps, changes);
    const settled = new Map<string, { sportEventId: string; slot: SlotStatusState }>();
    changes.forEach((change, index) => {
      for (const slot of byChange[index] ?? []) settled.set(`${change.sportEventId}:${slot.seasonSlotId}`, { sportEventId: change.sportEventId, slot });
    });
    await this.raise([...settled.values()]);
  }

  /**
   * Raises RESULT_CHANGED_AFTER_SETTLEMENT for each of `seasonSlotIds` that is COMPLETED, given
   * results of the event about to change in those slots, and for the slot of each of
   * `changedGames` that a COMPLETED squares contest was played on, whatever the slot's status.
   * Reads nothing when nothing is named: the event's slots once, and the Games' contests once;
   * nothing when `asked` already answers for every slot and Game named (#3731).
   */
  async raiseIfSettled(sportEventId: string, seasonSlotIds: Iterable<string>, changedGames: readonly ChangedGame[] = [], asked?: SettledSlotsAsked): Promise<void> {
    const settled = await this.settledOf(sportEventId, seasonSlotIds, changedGames, asked);
    await this.raise(settled.map((slot) => ({ sportEventId, slot })));
  }

  /** RESULT_CHANGED_AFTER_SETTLEMENT for each settled slot of an event's changed results, for a root admin. */
  private async raise(settled: readonly { sportEventId: string; slot: SlotStatusState }[]): Promise<void> {
    if (settled.length === 0) return;
    this.deps.logger?.warn(
      { action: 'results.changedAfterSettlement', sportEventId: settled[0]?.sportEventId, seasonSlotIds: settled.map(({ slot }) => slot.seasonSlotId) },
      'A result changed after its slot completed; raised a finding for a root admin',
    );
    await this.deps.findings.raise(settled.map(({ sportEventId, slot }) => ({
      kind: ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: slot.sportLeagueId,
      sportEventId,
      providerId: null,
      providerValue: null,
      providerValueName: null,
      seasonSlotId: slot.seasonSlotId,
    })));
  }
}

/** Whether two lists name the same ids, in any order. */
function sameIds(left: readonly string[], right: readonly string[]): boolean {
  const named = new Set(right);
  return new Set(left).size === named.size && left.every((id) => named.has(id));
}
