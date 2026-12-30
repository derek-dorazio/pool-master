/**
 * #1315 — the contest service's leaderboard reads for a fan-out over many contests, batched.
 *
 * Every leaderboard reads per contest: the contest, its events, its rules, its entries, their
 * picks, its frozen standings and each event's field. Built side by side under `Promise.all`, the
 * boards ask for those in step, so each read here collects the asks made together and answers
 * them from one read of the same port (`BatchedRead`). A cup's projection builds every live
 * contest's board this way: the same leaderboard code, in the same statements for 2 contests as
 * for 20.
 *
 * Every read answers exactly what the port's own read would, but the polls, which answer for every
 * board's weeks together (#4166). Build the deps for one fan-out and let them go with it: they
 * remember nothing between batches.
 */
import { RosterPickPool } from '@poolmaster/shared/db';
import { ContestEntryStatus, contestEntrySlotStatus, type SeasonSlotPoll } from '@poolmaster/shared/domain';
import { BatchedRead, batchedByIds, batchedByKey, withReads } from '../../core/batched-read';
import type { ContestServiceDeps } from './service';

/** The rows of each of `keys` from a read batched by key, key by key. */
async function loadEach<Row>(read: BatchedRead<string, Row[]>, keys: readonly string[]): Promise<Row[]> {
  return (await Promise.all([...new Set(keys)].map((key) => read.load(key)))).flat();
}

/**
 * A batched read of rows by entry and event: one read across every entry and event asked for,
 * each asker given the rows of its own entries in its own events, in the read's order.
 */
function batchedByEntriesAndEvents<Row>(
  readMany: (entryIds: readonly string[], sportEventIds: readonly string[]) => Promise<readonly Row[]>,
  keysOf: (row: Row) => { entryId: string; sportEventId: string },
): BatchedRead<{ entryIds: readonly string[]; sportEventIds: readonly string[] }, Row[]> {
  return new BatchedRead(async (asks) => {
    const rows = await readMany(
      [...new Set(asks.flatMap((ask) => ask.entryIds))],
      [...new Set(asks.flatMap((ask) => ask.sportEventIds))],
    );
    return asks.map((ask) => {
      const entryIds = new Set(ask.entryIds);
      const sportEventIds = new Set(ask.sportEventIds);
      return rows.filter((row) => {
        const { entryId, sportEventId } = keysOf(row);
        return entryIds.has(entryId) && sportEventIds.has(sportEventId);
      });
    });
  });
}

/** As `batchedByEntriesAndEvents`, by entry and Season slot. */
function batchedByEntriesAndSlots<Row>(
  readMany: (entryIds: readonly string[], slotIds: readonly string[]) => Promise<readonly Row[]>,
  keysOf: (row: Row) => { entryId: string; slotId: string },
): BatchedRead<{ entryIds: readonly string[]; slotIds: readonly string[] }, Row[]> {
  return new BatchedRead(async (asks) => {
    const rows = await readMany([...new Set(asks.flatMap((ask) => ask.entryIds))], [...new Set(asks.flatMap((ask) => ask.slotIds))]);
    return asks.map((ask) => {
      const entryIds = new Set(ask.entryIds);
      const slotIds = new Set(ask.slotIds);
      return rows.filter((row) => {
        const { entryId, slotId } = keysOf(row);
        return entryIds.has(entryId) && slotIds.has(slotId);
      });
    });
  });
}

/** `deps` with every per-contest leaderboard read batched across the contests read together. */
export function batchedLeaderboardDeps(deps: ContestServiceDeps): ContestServiceDeps {
  const contests = batchedByIds((ids) => deps.contests.findWithDrawByIds(ids), (contest) => contest.id);
  // Each board type scores by its own part of the configuration, so each part is its own batch.
  const scoringSetups = batchedByIds(async (contestIds) => [...await deps.configurations.findScoringSetupByContests(contestIds)], ([contestId]) => contestId);
  const rosterScoring = batchedByIds(async (contestIds) => [...await deps.configurations.findRosterScoringByContests(contestIds)], ([contestId]) => contestId);
  const bracketScoring = batchedByIds(async (contestIds) => [...await deps.configurations.findBracketScoringByContests(contestIds)], ([contestId]) => contestId);
  const rules = batchedByIds(async (contestIds) => [...await deps.configurations.findRulesByContests(contestIds)], ([contestId]) => contestId);
  const slotStandings = batchedByKey((contestIds) => deps.slotStandings.findByContests(contestIds), (standing) => standing.contestId);
  const settledGameSlots = batchedByKey((contestIds) => deps.slotStandings.findSettledGameSlots(contestIds), (slot) => slot.contestId);
  const settledSurvivorWeeks = batchedByKey((entryIds) => deps.slotStandings.findSettledSurvivorWeeks(entryIds), (week) => week.contestEntryId);
  const entries = batchedByKey((contestIds) => deps.entriesWithSquads.findOnRosterBoards(contestIds), (entry) => entry.contestId);
  const submittedEntries = batchedByKey((contestIds) => deps.entriesWithSquads.findSubmittedByContestsWithSquad(contestIds), (entry) => entry.contestId);
  // A contest's picks are of its one pool, so each pool's contests are a batch of their own.
  const picksOf = (pool: RosterPickPool) => batchedByEntriesAndEvents((entryIds, sportEventIds) => deps.picks.findByEntriesAndEvents(entryIds, sportEventIds, pool), (pick) => pick);
  const picks = { [RosterPickPool.EVENT_FIELD]: picksOf(RosterPickPool.EVENT_FIELD), [RosterPickPool.SEASON_TEAMS]: picksOf(RosterPickPool.SEASON_TEAMS) };
  const sportEvents = batchedByIds((ids) => deps.sportEvents.findContestEvents(ids), (event) => event.id);
  const fieldRounds = batchedByKey((sportEventIds) => deps.fieldGames.findFieldRounds(sportEventIds), (round) => round.sportEventId);
  const predictions = batchedByEntriesAndEvents(
    (entryIds, sportEventIds) => deps.gamePicks.findByEntriesAndEvents(entryIds, sportEventIds),
    (prediction) => ({ entryId: prediction.contestEntryId, sportEventId: prediction.sportEventId }),
  );
  const slotPicks = batchedByEntriesAndSlots(
    (entryIds, seasonSlotIds) => deps.gamePicks.findInSeasonSlots(entryIds, seasonSlotIds),
    (prediction) => ({ entryId: prediction.contestEntryId, slotId: prediction.seasonSlotId }),
  );
  // For ranked pick'em boards worked out together, a cup's projection (`livePositionsOfMany`): one read of
  // every board's weeks. A poll names its Season slot, which each board finds its own by.
  const polls = new BatchedRead<readonly string[], SeasonSlotPoll[]>(async (asks) => {
    const read = await deps.polls.findForEvents([...new Set(asks.flat())]);
    return asks.map(() => read);
  });
  const tierCounts = new BatchedRead((asks: Parameters<ContestServiceDeps['tiers']['countTiersOfSets']>[0]) => deps.tiers.countTiersOfSets(asks));
  const participants = batchedByIds((ids) => deps.participants.findByIds(ids), (participant) => participant.id);
  const fieldRows = batchedByIds((ids) => deps.fieldRows.findByIds(ids), (row) => row.id);
  return {
    ...deps,
    contests: withReads(deps.contests, { findWithDrawById: async (id) => (await contests.load([id])).at(0) ?? null }),
    configurations: withReads(deps.configurations, {
      findScoringSetupByContest: async (contestId) => (await scoringSetups.load([contestId])).at(0)?.[1] ?? null,
      findRosterScoringByContest: async (contestId) => (await rosterScoring.load([contestId])).at(0)?.[1] ?? null,
      findBracketScoringByContest: async (contestId) => (await bracketScoring.load([contestId])).at(0)?.[1] ?? null,
      // A survivor board works its season out by the rules alone.
      findRulesByContest: async (contestId) => (await rules.load([contestId])).at(0)?.[1] ?? null,
    }),
    slotStandings: withReads(deps.slotStandings, {
      findByContest: (contestId) => slotStandings.load(contestId),
      findSettledGameSlots: (contestIds) => loadEach(settledGameSlots, contestIds),
      findSettledSurvivorWeeks: (entryIds) => loadEach(settledSurvivorWeeks, entryIds),
    }),
    entriesWithSquads: withReads(deps.entriesWithSquads, {
      findOnRosterBoard: (contestId) => entries.load(contestId),
      findSubmittedWithSquad: (contestId) => submittedEntries.load(contestId),
      findSubmittedForSlot: async (contestId, contestSeasonSlotId) =>
        (await submittedEntries.load(contestId)).filter((entry) => contestEntrySlotStatus(entry, contestSeasonSlotId) === ContestEntryStatus.SUBMITTED),
    }),
    picks: withReads(deps.picks, { findByEntriesAndEvents: (entryIds, sportEventIds, pool) => picks[pool].load({ entryIds, sportEventIds }) }),
    sportEvents: withReads(deps.sportEvents, { findContestEvents: (ids) => sportEvents.load(ids) }),
    fieldGames: {
      // By event, as the port's read orders them.
      findFieldRounds: (sportEventIds) => loadEach(fieldRounds, [...sportEventIds].sort()),
    },
    predictions: withReads(deps.predictions, {
      findByEntriesAndEvent: (entryIds, sportEventId) => predictions.load({ entryIds, sportEventIds: [sportEventId] }),
    }),
    gamePicks: {
      findByEntriesAndEvents: (entryIds, sportEventIds) => predictions.load({ entryIds, sportEventIds }),
      findInSeasonSlots: (entryIds, slotIds) => slotPicks.load({ entryIds, slotIds }),
    },
    polls: { findForEvents: (sportEventIds) => polls.load(sportEventIds) },
    tiers: withReads(deps.tiers, { countTiersOfSet: async (sportEventId, choice) => (choice === null ? 0 : tierCounts.load({ sportEventId, choice })) }),
    participants: { findByIds: (ids) => participants.load(ids) },
    fieldRows: { findByIds: (ids) => fieldRows.load(ids) },
    eventField: deps.eventField.batchedForLeaderboards(),
    eventGames: withReads(deps.eventGames, deps.eventGames.batchedForLeaderboards()),
    gameResults: withReads(deps.gameResults, deps.gameResults.batchedForLeaderboards()),
  };
}
