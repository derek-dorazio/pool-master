/**
 * An event's games, the field playing them and the entries' game picks, kept as rows, beside an
 * `InMemoryContestWorld` — for the prediction contest tests (#716 pick'em, #721 bracket).
 *
 * As the world does, each repository mirrors its Prisma adapter: the picks come back in game
 * order, a save is all or none and stamps the week's status, and the tiebreaker is written to the
 * entry's row for the event in the same change (#717). A defect in the adapter's query itself still needs a real-database test.
 *
 * Scaffolding only: no assertions and no test-specific data here.
 */
import { gameReadersOver, inMemoryMatchReads, type InMemoryMatchReads } from './in-memory-match-reads';
import { unexercised } from './unexercised';
import { movedToSlotsOf } from './moved-to-slots';
import type {
  ContestEntryRoundMatchPredictionRepository,
  ContestEntrySeasonPrediction,
  LockedPredictionWeek,
  SportLeagueParticipantRepository,
  SportEventRoundMatchRepository,
  SportEventParticipantRepository,
} from '@poolmaster/shared/db';
import {
  compareMatchPlaces,
  matchParticipantIds,
  ContestEntryStatus,
  MatchStatus,
  ParticipantStatus,
  PeriodUnit,
  PickOutcome,
  type BackgroundJobRequest,
  type ContestEntryRoundMatchPrediction,
  type SportLeagueParticipant,
  type SportEventRoundMatchResults,
  type SportEventParticipant, SportEventParticipantStatus, SeasonSlotStatus, CONTEST_ENTRY_INITIAL_STATUS } from '@poolmaster/shared/domain';
import { weekRoundSlot, withSlotTiebreakers } from './round-slots';
import { legacyMatch } from './match-sides';
import { expectDefined } from './expect-defined';
import type { LeaderboardFieldReads } from '../../packages/core-api/src/modules/events/event-field-reader';
import { fieldReads } from './field-reads';
import type { InMemoryContestWorld } from './in-memory-contest-world';

const T0 = new Date('2026-09-01T00:00:00.000Z');

export class InMemoryGamePicks {
  readonly matches = new Map<string, SportEventRoundMatchResults>();
  readonly field = new Map<string, SportEventParticipant>();
  readonly participants = new Map<string, SportLeagueParticipant>();
  readonly predictions = new Map<string, ContestEntryRoundMatchPrediction>();
  /** The side number each stored pick was written with (#2046), by prediction id; null for a tie pick. */
  readonly pickedSideNumbers = new Map<string, number | null>();
  /** The background jobs each save wrote with its picks (#1466), as the adapter inserts them in its transaction. */
  readonly writtenJobs: BackgroundJobRequest[] = [];
  private sequence = 0;

  constructor(private readonly world: InMemoryContestWorld) {
    world.gamePredictions = this.predictions;
  }

  /**
   * A team in the event's field. `id` names the field row; by default it is numbered. `participantId`
   * puts a team already in another event's field into this one, as each week's field holds the same
   * teams; by default the team is new.
   */
  addTeam(sportEventId: string, name: string, options: { id?: string; seedNumber?: number; participantId?: string } = {}): SportEventParticipant {
    this.sequence += 1;
    const participant = options.participantId !== undefined ? expectDefined(this.participants.get(options.participantId)) : {
      id: `participant-${this.sequence}`,
      sportLeagueId: 'sport-league-nfl',
      ranking: null,
      name,
      participantType: 'TEAM',
      status: ParticipantStatus.ACTIVE,
      createdAt: T0,
      updatedAt: T0,
    } as SportLeagueParticipant;
    this.participants.set(participant.id, participant);
    const row: SportEventParticipant = {
      id: options.id ?? `field-${this.sequence}`,
      sportEventId,
      participantId: participant.id,
      status: SportEventParticipantStatus.ACTIVE,
      ...(options.seedNumber !== undefined && { seedNumber: options.seedNumber }),
      createdAt: T0,
      updatedAt: T0,
    };
    this.field.set(row.id, row);
    return row;
  }

  /** A first-round game between two new teams, or between two teams already playing (`teams`, their participant ids). */
  addGame(
    sportEventId: string,
    matchNumber: number,
    kickoff: Date | null,
    status: MatchStatus = MatchStatus.SCHEDULED,
    teams?: { home: string; away: string },
  ): SportEventRoundMatchResults {
    const home = this.addTeam(sportEventId, `Home ${matchNumber}`, { participantId: teams?.home });
    const away = this.addTeam(sportEventId, `Away ${matchNumber}`, { participantId: teams?.away });
    // A football week's game, played in four quarters (#2047), in its event's Season slot (#2016),
    // playing that slot's definition, which a contest's coverage names.
    const seasonSlotId = this.world.seasonSlotIdsOfEvent(sportEventId).at(0);
    const seasonSlot = seasonSlotId === undefined ? undefined : this.world.seasonSlots.get(seasonSlotId);
    const match = legacyMatch({
      id: `game-${matchNumber}`,
      sportEventId,
      roundNumber: 1,
      slot: {
        ...weekRoundSlot(),
        ...(seasonSlotId === undefined || seasonSlot === undefined ? {} : { seasonSlotId, slotDefinitionId: seasonSlot.slotDefinitionId }),
        periods: { unit: PeriodUnit.QUARTER, count: 4 },
      },
      matchNumber,
      homeSportEventParticipantId: home.id,
      awaySportEventParticipantId: away.id,
      scheduledDate: kickoff,
      status,
      createdAt: T0,
      updatedAt: T0,
    });
    // A game with no kickoff yet locks with its week's window, at its event's start (#3078).
    const locksAt = kickoff ?? this.world.sportEvents.get(sportEventId)?.startDate ?? null;
    const locked = { ...match, games: match.games.map((game) => (game.gameNumber === 1 ? { ...game, locksAt } : game)) };
    this.matches.set(locked.id, locked);
    return locked;
  }

  /** Stores games as they are, replacing any with the same id: a bracket, or its results. */
  putMatches(matches: readonly SportEventRoundMatchResults[]): void {
    for (const match of matches) {
      this.matches.set(match.id, match);
      // A game's slot is a Season slot of its event, so a contest added on the event covers it.
      // A slot already there keeps its own start and status.
      const existing = this.world.seasonSlots.get(match.slot.seasonSlotId);
      this.world.seasonSlots.set(match.slot.seasonSlotId, {
        ...existing, sportEventId: match.sportEventId, slotDefinitionId: match.slot.slotDefinitionId, status: existing?.status ?? SeasonSlotStatus.SCHEDULED,
        // A slot with no lock of its own locks at its Games' earliest lock (#3078), none while they have none.
        ...(existing?.locksAt !== undefined || existing?.startsAt !== undefined ? {} : { locksAt: this.earliestLockOf(match.slot.seasonSlotId, match) }),
      });
    }
  }

  /** The earliest Game 1 lock among the slot's stored games and `match`, or null while none has one. */
  private earliestLockOf(seasonSlotId: string, match: SportEventRoundMatchResults): Date | null {
    const locks = [...this.matches.values(), match]
      .filter((each) => each.slot.seasonSlotId === seasonSlotId)
      .flatMap((each) => each.games.flatMap((game) => (game.gameNumber === 1 && game.locksAt !== null ? [game.locksAt.getTime()] : [])));
    return locks.length === 0 ? null : new Date(Math.min(...locks));
  }

  /**
   * Stores a bracket and a field row for every team it names, the row id being the team's id and
   * its seed taken from `seedOf`.
   */
  addBracket(matches: readonly SportEventRoundMatchResults[], seedOf: ReadonlyMap<string, number | null>): void {
    this.putMatches(matches);
    for (const match of matches) {
      for (const team of matchParticipantIds(match)) {
        if (this.field.has(team)) continue;
        this.addTeam(match.sportEventId, `Team ${team}`, { id: team, seedNumber: seedOf.get(team) ?? undefined });
      }
    }
  }

  matchRepo(): Pick<SportEventRoundMatchRepository, 'findByGameId' | 'findBySportEvent' | 'findBySportEvents' | 'findMovedToSlots'> & InMemoryMatchReads {
    // Read as the stored rows are once each slot's rule has run (#2048).
    const findBySportEvents = async (sportEventIds: readonly string[]) => withSlotTiebreakers([...this.matches.values()]
      .filter((match) => sportEventIds.includes(match.sportEventId))
      .sort((left, right) => left.sportEventId.localeCompare(right.sportEventId) || compareMatchPlaces(left, right)));
    return {
      findByGameId: async (gameId) => [...this.matches.values()].find((match) => match.games.some((game) => game.id === gameId)) ?? null,
      ...inMemoryMatchReads(async () => findBySportEvents([...new Set([...this.matches.values()].map((match) => match.sportEventId))])),
      findBySportEvent: async (sportEventId) => findBySportEvents([sportEventId]),
      findBySportEvents,
      findMovedToSlots: async (ids) => movedToSlotsOf([...this.matches.values()], ids),
    };
  }

  /** The readers ContestService, the pick sheet, settlement and the reminders ask about these games, over `matchRepo`. */
  gameReaders() {
    return gameReadersOver(this.matchRepo());
  }

  fieldRepo(): Pick<SportEventParticipantRepository, 'findByIds' | 'findBySportEvent' | 'countDistinctParticipants'> {
    return {
      findByIds: async (ids) => ids.flatMap((id) => this.field.get(id) ?? []),
      findBySportEvent: async (sportEventId) =>
        [...this.field.values()].filter((row) => row.sportEventId === sportEventId),
      countDistinctParticipants: async (sportEventIds) => new Set([...this.field.values()]
        .filter((row) => sportEventIds.includes(row.sportEventId))
        .map((row) => row.participantId)).size,
    };
  }

  /**
   * The event's field as the field service publishes it: only the rows, their teams and their
   * seeds matter here. Nothing is kept, so the shared read is the current one too.
   */
  fieldService(): LeaderboardFieldReads {
    const field = async (sportEventId: string) => [...this.field.values()]
      .filter((row) => row.sportEventId === sportEventId)
      .map((row) => ({
        entry: row,
        participant: expectDefined(this.participants.get(row.participantId)),
        valuation: null,
        handValues: { tierOverrideId: null, priceOverrideId: null },
        standing: null,
        rounds: [],
        fieldResults: [],
        affiliatedWithSportLeague: true, holdsSeat: null,
      }));
    return fieldReads(field);
  }

  participantRepo(): Pick<SportLeagueParticipantRepository, 'findByIds'> {
    return { findByIds: async (ids) => ids.flatMap((id) => this.participants.get(id) ?? []) };
  }

  private inEvent(row: ContestEntryRoundMatchPrediction, sportEventId: string): boolean {
    return this.matches.get(row.sportEventRoundMatchId)?.sportEventId === sportEventId;
  }

  /** The pick's game's round and number: picks read in game order, round first, as the Prisma adapter orders them. */
  private matchOf(row: ContestEntryRoundMatchPrediction): SportEventRoundMatchResults {
    return expectDefined(this.matches.get(row.sportEventRoundMatchId));
  }

  /** Mirrors the adapter: all or none, unique per entry and game, confidence at least 1, the week's status and tiebreaker written with the picks. */
  predictionRepo(): ContestEntryRoundMatchPredictionRepository {
    const key = (entryId: string, matchId: string) => `${entryId}:${matchId}`;
    // As the adapter orders them: by entry, then by round and game number, whatever the game's event.
    const predictionsOn = (contestEntryIds: readonly string[], counts: (match: SportEventRoundMatchResults) => boolean) => [...this.predictions.values()]
      .filter((row) => contestEntryIds.includes(row.contestEntryId) && counts(this.matchOf(row)))
      .sort((left, right) => compareIds(left.contestEntryId, right.contestEntryId) || compareMatchPlaces(this.matchOf(left), this.matchOf(right)))
      .map((row): ContestEntrySeasonPrediction => {
        const { sportEventId, slot: { seasonSlotId } } = this.matchOf(row);
        // Mirrors the adapter: a seat pick names no field row, so no participant (10h.2f.2).
        return { ...row, sportEventId, seasonSlotId, participantId: row.sportEventParticipantId === null ? null : expectDefined(this.field.get(row.sportEventParticipantId)).participantId };
      });
    const seasonPredictions = (contestEntryIds: readonly string[], sportEventIds: readonly string[]) => predictionsOn(contestEntryIds, (match) => sportEventIds.includes(match.sportEventId));
    return {
      findByEntryAndEvent: async (contestEntryId, sportEventId) => [...this.predictions.values()]
        .filter((row) => row.contestEntryId === contestEntryId && this.inEvent(row, sportEventId))
        .sort((left, right) => compareMatchPlaces(this.matchOf(left), this.matchOf(right))),
      findByEntriesAndEvent: async (contestEntryIds, sportEventId) => [...this.predictions.values()]
        .filter((row) => contestEntryIds.includes(row.contestEntryId) && this.inEvent(row, sportEventId))
        .sort((left, right) => compareIds(left.contestEntryId, right.contestEntryId)
          || compareMatchPlaces(this.matchOf(left), this.matchOf(right))),
      findByEntriesAndEvents: async (contestEntryIds, sportEventIds) => seasonPredictions(contestEntryIds, sportEventIds),
      findInSeasonSlots: async (contestEntryIds, seasonSlotIds) => predictionsOn(contestEntryIds, (match) => seasonSlotIds.includes(match.slot.seasonSlotId)),
      // Mirrors the adapter: the picks saved as wrong of every entry of the contests, whatever the week.
      findMissedInSettledSlots: async (contestIds) => {
        const contestOf = new Map([...this.world.entries.values()].filter((entry) => contestIds.includes(entry.contestId)).map((entry) => [entry.id, entry.contestId]));
        return predictionsOn([...contestOf.keys()], () => true).flatMap(({ settled, participantId, contestEntryId, seasonSlotId }) => (
          settled?.result !== PickOutcome.BUSTED || participantId === null ? [] : [{ contestId: expectDefined(contestOf.get(contestEntryId)), contestEntryId, seasonSlotId, participantId }]));
      },
      hasAnyOnMatch: unexercised('ContestEntryRoundMatchPredictionRepository.hasAnyOnMatch'),
      // Mirrors the adapter: every pick of the contest's entries on the games is written, one not named cleared.
      saveSettled: async ({ contestId, sportEventRoundMatchIds, picks }) => {
        const settledOf = new Map(picks.map((pick) => [pick.predictionId, pick.settled]));
        for (const [rowKey, row] of this.predictions) {
          if (!sportEventRoundMatchIds.includes(row.sportEventRoundMatchId) || this.world.entries.get(row.contestEntryId)?.contestId !== contestId) continue;
          this.predictions.set(rowKey, { ...row, settled: settledOf.get(row.id) ?? null });
        }
      },
      // Mirrors the adapter: the contests of the given types with a standing pick on the games.
      findContestsToVoid: async (sportEventRoundMatchIds, contestTypes) => [...new Set([...this.predictions.values()].flatMap((row) => {
        const contestId = this.world.entries.get(row.contestEntryId)?.contestId;
        const contestType = contestId === undefined ? undefined : this.world.contests.get(contestId)?.contestType;
        if (row.void !== null || !sportEventRoundMatchIds.includes(row.sportEventRoundMatchId) || contestId === undefined || contestType === undefined || !contestTypes.some((type) => type === contestType)) return [];
        return [contestId];
      }))].sort(),
      // Mirrors the adapter: standing picks only, of entries in the given contests.
      voidOnMatches: async (voids, contestIds, at, jobsFor) => {
        const voided = [...this.predictions.entries()].flatMap(([rowKey, row]) => {
          const reason = voids.find((each) => each.sportEventRoundMatchId === row.sportEventRoundMatchId)?.reason;
          const contestId = this.world.entries.get(row.contestEntryId)?.contestId;
          if (reason === undefined || row.void !== null || contestId === undefined || !contestIds.includes(contestId)) return [];
          this.predictions.set(rowKey, { ...row, void: { at, reason } });
          return [{ contestId, contestEntryId: row.contestEntryId, sportEventRoundMatchId: row.sportEventRoundMatchId }];
        });
        if (voided.length > 0) this.writtenJobs.push(...jobsFor([...new Set(voided.map((pick) => pick.contestId))]));
        return voided;
      },
      // Mirrors the adapter: the contest's voided picks only, whenever voided.
      findVoidedOnMatches: async (sportEventRoundMatchIds, contestId) => [...this.predictions.values()].flatMap((row) => {
        if (row.void === null || !sportEventRoundMatchIds.includes(row.sportEventRoundMatchId) || this.world.entries.get(row.contestEntryId)?.contestId !== contestId) return [];
        return [{ contestId, contestEntryId: row.contestEntryId, sportEventRoundMatchId: row.sportEventRoundMatchId }];
      }),
      save: async ({ contestEntryId, sportEventId, contestSeasonSlotId, seasonSportEventIds, at: when, decide }) => {
        // Mirrors the adapter: the season, when asked for, is read once under the lock (#1326).
        const season = seasonSportEventIds === undefined ? null : {
          slots: [...expectDefined(this.world.entries.get(contestEntryId)).slots],
          predictions: seasonPredictions([contestEntryId], [sportEventId, ...seasonSportEventIds]),
        };
        const week = (): LockedPredictionWeek => ({
          predictions: [...this.predictions.values()]
            .filter((row) => row.contestEntryId === contestEntryId && this.inEvent(row, sportEventId))
            .sort((left, right) => compareMatchPlaces(this.matchOf(left), this.matchOf(right))),
          slot: expectDefined(this.world.entries.get(contestEntryId)).slots.find((slot) => slot.contestSeasonSlotId === contestSeasonSlotId) ?? null,
          season,
        });
        const change = decide(week());
        if (change === null) return { written: null, week: week() };
        const { saves, clearedMatchIds, slotStatus, tiebreakerValue, jobs = [] } = change;
        if (saves.some((save) => save.confidence !== null && save.confidence < 1)) {
          throw new Error('violates check constraint contest_entry_round_match_predictions_confidence_check');
        }
        for (const matchId of clearedMatchIds) this.predictions.delete(key(contestEntryId, matchId));
        for (const { sideNumber, ...save } of saves) {
          const existing = this.predictions.get(key(contestEntryId, save.sportEventRoundMatchId));
          const id = existing?.id ?? `prediction-${contestEntryId}-${save.sportEventRoundMatchId}`;
          this.pickedSideNumbers.set(id, sideNumber);
          this.predictions.set(key(contestEntryId, save.sportEventRoundMatchId), {
            id,
            contestEntryId,
            ...save,
            pickedAt: when,
            void: null,
            settled: existing?.settled ?? null,
            createdAt: existing?.createdAt ?? when,
            updatedAt: when,
          });
        }
        if (slotStatus !== null) {
          // As the adapter's one writer does: the move is guarded by the status it starts from.
          const current = this.world.entries.get(contestEntryId)?.slots.find((row) => row.contestSeasonSlotId === contestSeasonSlotId)?.status ?? CONTEST_ENTRY_INITIAL_STATUS;
          if (!(slotStatus.from as readonly string[]).includes(current)) throw new Error(`Entry ${contestEntryId} is not in a status its move to ${slotStatus.to} starts from.`);
          this.world.setEntrySlotStatus(contestEntryId, contestSeasonSlotId, slotStatus.to, when);
        }
        if (tiebreakerValue !== undefined) {
          // On the entry's row for the slot, created as a draft when it has none.
          const entry = expectDefined(this.world.entries.get(contestEntryId));
          const row = entry.slots.find((slot) => slot.contestSeasonSlotId === contestSeasonSlotId) ?? { contestSeasonSlotId, status: ContestEntryStatus.DRAFT };
          this.world.entries.set(contestEntryId, {
            ...entry,
            slots: [
              ...entry.slots.filter((slot) => slot.contestSeasonSlotId !== contestSeasonSlotId),
              { ...row, tiebreakerValue: tiebreakerValue ?? undefined },
            ],
          });
        }
        this.writtenJobs.push(...jobs);
        return { written: change, week: week() };
      },
    };
  }
}

/** Postgres orders uuids bytewise, which for lower-case hex text is plain character order. */
function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
