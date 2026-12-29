/**
 * ContestEntryPickService — the single insert path for roster picks: the selection room goes
 * through `changeEntryPick`, and a draw through `recordDraw`. Each takes the locks its write needs,
 * through `ContestEntryPickWriter`, the port only this service is handed (#3004). Its calls run in
 * the request's or job's unit of work, so they commit or roll back together. The pick table's
 * unique index keeps a participant to one pick per entry (#2042).
 */

import { ContestEntryStatus, contestEntryStatusMoveTo } from '@poolmaster/shared/domain';
import { RosterPickPool, type BracketSeatRepository, type ContestEntryPickWriter, type PickedFieldRowFacts } from '@poolmaster/shared/db';
import type { BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { FastifyBaseLogger } from 'fastify';
import type {
  ContestDrawRecordInput,
  EntryChangeResult,
  EntryEventSettleInput,
  EntryPickChangeInput,
  LockedEntryEvent,
} from './types';
import type { RosterPicks } from './roster-picks';
import { forgettingReads, ReadMemoKey } from '../../core/request-read-memo';

export class ContestEntryPickEntryMissingError extends Error {
  constructor(entryId: string) {
    super(`ContestEntry ${entryId} not found; cannot create pick.`);
    this.name = 'ContestEntryPickEntryMissingError';
  }
}

export class ContestEntryPickContestMissingError extends Error {
  constructor(contestId: string) {
    super(`Contest ${contestId} not found; cannot record its draw.`);
    this.name = 'ContestEntryPickContestMissingError';
  }
}

/**
 * A field-row pick for an entry that holds Season-team picks (#2971): its contest covers a whole
 * Season, where a pick is of a Season team, so an entry never holds both kinds. Nothing was written.
 */
class ContestEntryPickKindMixedError extends Error {
  constructor(entryId: string) {
    super(`ContestEntry ${entryId} holds Season-team picks; it takes no pick of a field row.`);
    this.name = 'ContestEntryPickKindMixedError';
  }
}

/** A second draw of a contest already drawn: the contest's one draw row already exists (#601). */
export class ContestDrawAlreadyRunError extends Error {
  constructor(contestId: string) {
    super(`Contest ${contestId} has already been drawn.`);
    this.name = 'ContestDrawAlreadyRunError';
  }
}

/** The contest's entries are no longer the ones the draw dealt to (#601). Nothing was written. */
export class ContestDrawEntriesChangedError extends Error {
  constructor(contestId: string) {
    super(`Contest ${contestId}'s entries changed while it was being drawn.`);
    this.name = 'ContestDrawEntriesChangedError';
  }
}

/** The one insert path for roster picks and draws; never create a pick row directly. */
export class ContestEntryPickService {
  constructor(
    private readonly writer: ContestEntryPickWriter,
    private readonly reads: {
      /** An entry's picks in an event, read under its lock. */
      rosterPicks: Pick<RosterPicks, 'findOfEntryInEvent'>;
      /** The Season team a whole-Season pick is stored as. */
      seasonTeams: Pick<BracketSeatRepository, 'findSeasonTeamIdsOf'>;
    },
    private readonly logger?: FastifyBaseLogger,
  ) {}

  /**
   * Changes one entry's roster picks in one event (#1259): removes a pick, adds one, or both for
   * a swap, then settles the entry's status there, in the caller's unit of work. The entry's row
   * lock is taken first and its picks and status read under it, so `decide` and `settle` see every
   * change that committed before this one, a submit included (#1300), and none can slip in
   * between the decision and the write. The added pick is ordered by when it was made; the pick
   * table's unique index keeps a participant to one pick per entry.
   */
  async changeEntryPick(input: EntryPickChangeInput): Promise<EntryChangeResult> {
    const { entryId, pool, sportEventId, contestSeasonSlotId, at, decide, settle, jobs = [] } = input;
    const locked = await this.readLockedEntry(entryId, { sportEventId, contestSeasonSlotId, pool, field: [] });
    const write = await decide(locked.picks);
    // The lineup the write leaves, built from the locked read rather than read again.
    let picks = locked.picks;
    // An entry's picks are of one kind (#2971): one holding Season teams takes no field row.
    // Refused before the first write.
    if (write?.add && pool === RosterPickPool.EVENT_FIELD && locked.holdsSeasonTeamPicks) throw new ContestEntryPickKindMixedError(entryId);
    if (write?.removePickId) {
      await this.writer.removePick({ pool, pickId: write.removePickId });
      picks = picks.filter((pick) => pick.id !== write.removePickId);
    }
    if (write?.add) {
      // A member's pick has no sequence (#2630): only a draw's deal has an order to keep, and a
      // member's picks are ordered by when they were made.
      const pickedId = await this.pickedIdOf(pool, input.sportLeagueSeasonId, write.add);
      const id = await this.writer.addMemberPick({ pool, entryId, pickedId, lineupSlot: write.add.lineupSlot });
      picks = [...picks, {
        id,
        sportEventParticipantId: write.add.sportEventParticipantId,
        participantId: write.add.participantId,
        lineupSlot: write.add.lineupSlot,
      }];
    }
    const picksChanged = write !== null;
    const settled = await this.settleStatus(locked, settle({ picks, status: locked.status, picksChanged }), at, jobs);

    if (picksChanged) {
      this.logger?.info(
        {
          action: 'contestEntryPick.change.success',
          data: {
            entryId,
            contestId: locked.contestId,
            removedPickId: write.removePickId ?? null,
            addedSportEventParticipantId: write.add?.sportEventParticipantId ?? null,
          },
        },
        'Changed a contest entry pick',
      );
    }
    return { picksChanged, ...settled };
  }

  /**
   * Settles one entry's status in one event under the entry's row lock, writing no pick: a
   * submit (#1300). `settle` judges the lineup as it stands once locked, so a pick change in
   * flight finishes first and its lineup is the one judged.
   */
  async settleEntryEvent(input: EntryEventSettleInput): Promise<EntryChangeResult> {
    const { entryId, pool, sportEventId, contestSeasonSlotId, field, at, settle, jobs = [] } = input;
    const locked = await this.readLockedEntry(entryId, { sportEventId, contestSeasonSlotId, pool, field });
    const settled = await this.settleStatus(locked, settle({ picks: locked.picks, status: locked.status }), at, jobs);
    return { ...settled, picksChanged: false };
  }

  /**
   * Records a random draw (#601) in the caller's unit of work: the draw row, every dealt pick, and
   * every entry submitted. All or nothing, so a contest is never half dealt. The draw row is marked
   * as owing its entries their receipts, which the next receipts sweep sends (#1171).
   *
   * The draw row's unique contest key is the guard against two draws racing: the second
   * insert loses, and nothing of it is written. The entries are re-read under the contest's lock,
   * so an entry added or removed after the deal was worked out stops the write instead of leaving
   * an entry with no picks. Each pick's `lineupSlot` is its round of the deal, and its
   * `pickSequence` its place in the deal across the contest.
   *
   * Answers with the draw's time, the contest's `drawnAt` and every entry's submit time, so the
   * caller can show the dealt room without reading the contest and its entries again (#1196).
   *
   * Under the contest's row lock, which every entry write takes, the draw submits every dealt
   * entry by the entry owner's declared move.
   */
  async recordDraw(input: ContestDrawRecordInput): Promise<{ drawnAt: Date }> {
    const { contestId } = input;
    // The contest's read carries its draw time, so the request's remembered contests are forgotten.
    const drawnAt = await forgettingReads(ReadMemoKey.contest, async () => {
      // Entry writes take the same lock, so the entry set read below cannot change before commit (#644).
      await this.writer.lockContest(contestId);
      const currentEntryIds = await this.writer.findDrawEntryIds(contestId);
      if (currentEntryIds === null) throw new ContestEntryPickContestMissingError(contestId);
      const dealtEntryIds = new Set(input.entries.map((entry) => entry.entryId));
      if (currentEntryIds.length !== dealtEntryIds.size || currentEntryIds.some((id) => !dealtEntryIds.has(id))) {
        throw new ContestDrawEntriesChangedError(contestId);
      }

      const entryCount = input.entries.length;
      const draw = await this.writer.recordDraw({
        contestId,
        seed: input.seed,
        fieldOrder: input.fieldOrder,
        entryOrder: input.entryOrder,
        drawnByUserId: input.drawnByUserId,
        receiptsPendingContestSeasonSlotId: input.receiptsContestSeasonSlotId,
        pool: input.pool,
        picks: input.entries.flatMap((entry, entryIndex) =>
          entry.dealtIds.map((dealtId, round) => ({
            entryId: entry.entryId,
            dealtId,
            lineupSlot: round + 1,
            pickSequence: round * entryCount + entryIndex + 1,
          }))),
      });
      if (draw === 'alreadyDrawn') throw new ContestDrawAlreadyRunError(contestId);

      // A random draw keeps one row per entry (#2016), so that row is the one submitted. Every
      // entry is submitted, so the follow-ups of those moves are written with the draw (#1969).
      await this.writer.moveDealtEntries([...dealtEntryIds], contestEntryStatusMoveTo(ContestEntryStatus.SUBMITTED), draw.drawnAt, input.jobs ?? []);
      return draw.drawnAt;
    });

    this.logger?.info(
      {
        action: 'contestEntryPick.recordDraw.success',
        data: { contestId, entryCount: input.entries.length, fieldSize: input.fieldOrder.length },
      },
      'Recorded a random draw and its dealt picks',
    );
    return { drawnAt };
  }

  /** Locks the entry's row, then reads its contest, its status on its row for the slot and its picks in the event. */
  private async readLockedEntry(
    entryId: string,
    at: { sportEventId: string; contestSeasonSlotId: string; pool: RosterPickPool; field: readonly PickedFieldRowFacts[] },
  ): Promise<LockedEntry> {
    await this.writer.lockEntry(entryId);
    const entry = await this.writer.findEntrySlot(entryId, at.contestSeasonSlotId);
    if (!entry) throw new ContestEntryPickEntryMissingError(entryId);
    return {
      entryId,
      contestSeasonSlotId: at.contestSeasonSlotId,
      contestId: entry.contestId,
      // An entry with no row for the slot stands in the initial status, a draft.
      status: entry.slot?.status ?? ContestEntryStatus.DRAFT,
      submittedAt: entry.slot?.submittedAt ?? null,
      picks: await this.reads.rosterPicks.findOfEntryInEvent(entryId, at.sportEventId, at.pool, at.field),
      holdsSeasonTeamPicks: entry.holdsSeasonTeamPicks,
    };
  }

  /**
   * What the pick is stored as: the chosen field row, or in a whole-Season contest that row's team
   * in the event's own Season (#3075), the key events sync fills from every field. Found, never
   * created. A team with none is a fault no request reaches, since a whole-Season pool is made only
   * while its set values exactly the Season's teams (`seasonPoolOf`), and a field row added after
   * release holds no value.
   */
  private async pickedIdOf(pool: RosterPickPool, sportLeagueSeasonId: string, { sportEventParticipantId, participantId }: { sportEventParticipantId: string; participantId: string }): Promise<string> {
    if (pool === RosterPickPool.EVENT_FIELD) return sportEventParticipantId;
    const seasonTeamId = (await this.reads.seasonTeams.findSeasonTeamIdsOf(sportLeagueSeasonId, [participantId])).get(participantId);
    if (seasonTeamId === undefined) throw new Error(`SportEventParticipant ${sportEventParticipantId}'s team has no Season team row; a whole-Season pick is of a Season team.`);
    return seasonTeamId;
  }

  /**
   * Writes the status `settle` chose, when it differs, with the move's follow-up `jobs` (#1969); a
   * SUBMITTED event is stamped `at`. The write is the status's one writer's (#3160), a declared
   * move guarded by the status it starts from.
   */
  private async settleStatus(
    locked: LockedEntry,
    next: ContestEntryStatus | null,
    at: Date,
    jobs: readonly BackgroundJobRequest[],
  ): Promise<Pick<EntryChangeResult, 'status' | 'submittedAt' | 'statusChanged'>> {
    if (next === null || next === locked.status) {
      return { status: locked.status, submittedAt: locked.submittedAt, statusChanged: false };
    }
    const moved = await this.writer.moveEntryStatus(
      { contestEntryId: locked.entryId, contestId: locked.contestId, contestSeasonSlotId: locked.contestSeasonSlotId },
      contestEntryStatusMoveTo(next),
      at,
      jobs,
    );
    // The entry is locked and `next` differs from the status read behind that lock, so the move wins.
    if (moved === null) throw new Error(`Entry ${locked.entryId} is not in a status its move to ${next} starts from.`);
    return { status: moved.status, submittedAt: moved.submittedAt, statusChanged: true };
  }
}

interface LockedEntry extends LockedEntryEvent {
  entryId: string;
  contestSeasonSlotId: string;
  contestId: string;
  submittedAt: Date | null;
  holdsSeasonTeamPicks: boolean;
}
