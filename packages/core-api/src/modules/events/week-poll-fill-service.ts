/**
 * WeekPollFillService — a root admin's poll for a week whose feed sent none (#3898;
 * rules/domain-model-conventions-rules.md §17 *A fed value and an admin's override*): the
 * POLL_MISSING finding's way out, for any league whose feed sends a weekly poll
 * (`ProviderLeague.pollRankCount`). The fill is the week's stored poll, written by the one poll
 * writer with an AdminOverride WEEK_POLL on the week's Season slot in the same unit of work; the
 * week's tiebreaker games follow in the same write (`EventDerivations`, POLL_WRITTEN), and its
 * POLL_MISSING finding resolves.
 *
 * A week's poll is written once, whoever writes it (the #3898 verdict): a week already holding one
 * is refused, and the feed's poll that comes later is decided against the fill
 * (`heldOnceFilled` on its policy row, `WeekPollSync`): one that agrees closes the fill, one that
 * differs is held out and flagged, never written. Remove clears it only while no ranked contest
 * on the week has locked or been entered (the fact's `removalsEndedOf`).
 *
 * The fact's lock is its Season's row (its policy's `lockScope`): the events sync writes a Season's
 * polls together, so the entry waits for it, or it for the entry.
 */
import type { FastifyBaseLogger } from 'fastify';
import type { AdminOverrideRepository, ContestRepository, SeasonSlotStartFacts, SlotPlayReader, SportLeagueParticipantRepository, SportLeagueSeasonRepository, WeekPollReader, WeekPollWriter, ScopeLocks, SportEventRepository } from '@poolmaster/shared/db';
import {
  AdminOverrideFact,
  AdminOverrideLockScope,
  ProviderSyncFindingKind,
  SeasonSlotStatus,
  type AdminOverrideSeasonSlotLocation,
  type FactSource,
} from '@poolmaster/shared/domain';
import type { Clock } from '../../core/clock';
import { decideAdminEntry, type AdminOverrideEntries } from '../admin-overrides/admin-entry';
import { AdminOverrideError } from '../admin-overrides/admin-override-actions';
import { ADMIN_OVERRIDE_FACT_POLICIES, weekPollInOrder, type WeekPollRank } from '../admin-overrides/fact-policies';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import type { LeaguePollSizes } from '../sport-catalog/league-poll-sizes';
import { SportEventError } from './errors';
import { EventWrite, type EventDerivations } from './event-derivations';
import { requireYearOpen, type ChampionshipYearFrozenRead } from '../championship/year-open';

const WEEK_POLL = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.WEEK_POLL];

type AdminSource = Extract<FactSource, { kind: 'ADMIN' }>;

/** What entering a week's poll does (consequence first, #3300): what the confirm words. */
export interface WeekPollFillConsequence {
  /** The contests run on the week's event, whose ranked games and tiebreaker the poll chooses; 0 while no event plays the week. */
  contestCount: number;
  /** How many teams the league's poll ranks: the ranks the poll is entered with run 1 to this. */
  pollRankCount: number;
}

/** A root admin's poll of a week, as it was written. */
export interface WeekPollFillEntry {
  seasonSlotId: string;
  ranks: readonly WeekPollRank[];
  adminOverrideId: string;
  consequence: WeekPollFillConsequence;
}

/** A week a poll is entered for, with the event that plays it; null while none does. */
type PollWeek = Pick<SeasonSlotStartFacts, 'seasonSlotId' | 'sportLeagueId' | 'sportLeagueSeasonId' | 'status'> & { sportEventId: string | null };

export interface WeekPollFillServiceDeps {
  /** Whether the row's championship year takes no change any more (#4017): nothing is offered then. */
  years: ChampionshipYearFrozenRead;
  /** The week itself: its league, its Season and where it stands. */
  seasons: Pick<SportLeagueSeasonRepository, 'findSlotStartFacts'>;
  /** The event that plays the week, whose tiebreaker games and contests the poll chooses. */
  slotPlays: Pick<SlotPlayReader, 'findEventIdOnSlot'>;
  /** How many teams the week's league's poll ranks: what a fill must rank. */
  pollSizes: Pick<LeaguePollSizes, 'ofSeason'>;
  polls: Pick<WeekPollReader, 'findWeekPolls'>;
  writer: Pick<WeekPollWriter, 'writeWeekPolls' | 'clearWeekPoll'>;
  /** The contests owner's answers about the ranked pick'ems on a week (#3975): their locks, and whether one has locked or been entered. */
  rankedContests: Pick<ContestRepository, 'lockRankedContestsOfWeek' | 'findRankedWeeksPastRemoval'>;
  participants: Pick<SportLeagueParticipantRepository, 'findIdsInLeague'>;
  sportEvents: Pick<SportEventRepository, 'countContests'>;
  overrides: Pick<AdminOverrideRepository, 'standingOverride'>;
  entries: Pick<AdminOverrideEntries, 'lockFor' | 'record'>;
  /** The week's sport event's lock, taken before its ranked contests' when a removed fill clears the poll (#3908). */
  scopeLocks: Pick<ScopeLocks, 'lockEach'>;
  findings: Pick<ProviderSyncFindingService, 'resolveOfSeasonSlot'>;
  /** The week's tiebreaker games, derived again in the write's unit of work (#3111), once its poll is stored or cleared. */
  derivations: Pick<EventDerivations, 'afterWrite'>;
  now: Clock;
  logger?: FastifyBaseLogger;
}

/** A refusal of a poll's own shape, before anything is read: a team twice, or a rank outside the poll. */
function weekPollShapeRefusal(ranks: readonly WeekPollRank[], pollRankCount: number): SportEventError | null {
  const teams = new Set(ranks.map((rank) => rank.participantId));
  if (teams.size !== ranks.length) return new SportEventError('The poll ranks a team twice.', 'WEEK_POLL_TEAM_TWICE', 400);
  if (ranks.some((rank) => rank.rank < 1 || rank.rank > pollRankCount)) {
    return new SportEventError(`The poll ranks teams 1 to ${pollRankCount}.`, 'WEEK_POLL_RANK_OUT_OF_RANGE', 400);
  }
  // Teams the poll ties share a rank, so a whole poll ranks at least as many teams as it has ranks.
  if (ranks.length < pollRankCount) return new SportEventError(`The poll ranks ${pollRankCount} teams; ${ranks.length} were given.`, 'WEEK_POLL_INCOMPLETE', 400);
  // A tie skips the ranks its teams take up, as a published poll ranks them (1, 2, 2, 4): each team's
  // rank is one more than the teams ranked ahead of it, unless it shares the rank of the team before it.
  let before: number | null = null;
  for (const [index, { rank }] of weekPollInOrder(ranks).entries()) {
    if (rank !== before && rank !== index + 1) {
      return new SportEventError(`The poll's rank ${rank} follows ${index} teams, so it should be ${index + 1} or a tie.`, 'WEEK_POLL_INCOMPLETE', 400);
    }
    before = rank;
  }
  return null;
}

export class WeekPollFillService {
  constructor(private readonly deps: WeekPollFillServiceDeps) {}

  /**
   * What entering a poll for the week would do, for the form and its confirm: how many teams the
   * poll ranks, and how many contests run on the week's event. Refused as an entry would be, for
   * every reason but the poll's own ranks. Saves nothing. 404 SEASON_SLOT_NOT_FOUND; 422
   * WEEK_POLL_NOT_SENT; 409 WEEK_POLL_NOT_SCHEDULED, WEEK_POLL_STORED, and CHAMPIONSHIP_YEAR_CLOSED
   * once the week's championship year is closing or settled (#4017).
   */
  async preview(seasonSlotId: string): Promise<WeekPollFillConsequence> {
    await requireYearOpen(this.deps.years, { seasonSlotId });
    const { week, pollRankCount } = await this.weekOf(seasonSlotId);
    return this.consequenceOf(week, pollRankCount);
  }

  /**
   * Stores `ranks` as the week's poll, the admin's fill with their note: the poll and its override
   * in one unit of work, the Season's lock taken first; the week's POLL_MISSING resolves and its
   * tiebreaker games follow. 404 SEASON_SLOT_NOT_FOUND; 422 WEEK_POLL_NOT_SENT when the league's
   * feed sends no weekly poll; 409 WEEK_POLL_NOT_SCHEDULED once the week is under way, finished or
   * cancelled; 409 WEEK_POLL_STORED when the week holds a poll; 400 WEEK_POLL_TEAM_TWICE,
   * WEEK_POLL_RANK_OUT_OF_RANGE, WEEK_POLL_INCOMPLETE; 422 WEEK_POLL_TEAM_NOT_IN_LEAGUE.
   */
  async enter(seasonSlotId: string, ranks: readonly WeekPollRank[], source: AdminSource): Promise<WeekPollFillEntry> {
    const located = await this.require(seasonSlotId);
    // The Season's lock first, before the poll is read (#3501): the events sync's write of the Season's polls waits for the entry, or the entry for it.
    const lock = await this.deps.entries.lockFor([AdminOverrideFact.WEEK_POLL], { sportLeagueSeasonId: located.sportLeagueSeasonId });
    // Read again under the lock: what the entry decides on is what the writers before it left.
    const { week, pollRankCount, entered } = await this.entryOf(seasonSlotId, ranks);
    const consequence = await this.consequenceOf(week, pollRankCount);
    const at = this.deps.now();
    const standing = await this.deps.overrides.standingOverride({ fact: AdminOverrideFact.WEEK_POLL, subjectId: seasonSlotId });
    const decision = decideAdminEntry(WEEK_POLL, standing, null, entered, null);
    if (decision.refused !== null) throw new SportEventError(`Season slot ${seasonSlotId} already holds a poll.`, 'WEEK_POLL_STORED', 409);
    await this.writePoll(week, entered, at);
    const override = await this.deps.entries.record(lock, { fact: AdminOverrideFact.WEEK_POLL, subjectId: seasonSlotId }, decision, source, at);
    await this.deps.findings.resolveOfSeasonSlot({ kind: ProviderSyncFindingKind.POLL_MISSING, seasonSlotId });
    this.deps.logger?.info(
      { action: 'events.weekPollFill.enter', seasonSlotId, adminOverrideId: override.id, userId: source.userId, teams: entered.length, ...consequence },
      'A root admin entered a week\'s poll; the feed\'s poll is held against it',
    );
    return { seasonSlotId, ranks: entered, adminOverrideId: override.id, consequence };
  }

  /**
   * Writes the week's poll in a root admin's name, null clearing it: what an override's actions
   * write it with. A removed fill clears it, leaving the week waiting for its feed's poll again,
   * and the week's tiebreaker games follow. The override is the caller's, as is its Season's lock.
   * 409 ADMIN_OVERRIDE_ACTION_NOT_OFFERED when, under the week's ranked contests' locks, one of
   * them has locked or holds an entry: the removal was offered before an entry came (#3908).
   */
  async writeByAdmin(where: AdminOverrideSeasonSlotLocation, value: readonly WeekPollRank[] | null): Promise<void> {
    const sportEventId = await this.deps.slotPlays.findEventIdOnSlot(where.seasonSlotId);
    const stored = (await this.deps.polls.findWeekPolls([where.seasonSlotId])).get(where.seasonSlotId) ?? null;
    if (value === null) {
      if (stored === null) return;
      // A new entry holds its contest's lock until it commits, so the clear waits for any entry
      // made meanwhile and reads the week again under these locks: one that came ends the removal,
      // and one that comes later finds the week waiting for its poll (#3908). The week's event is
      // locked first: it comes before a contest in the lock order (`architecture-rules.md` §5), and
      // the tiebreaker derivation after the clear asks for it again, already held. A ranked
      // contest made on the week after the read of its contests is not locked here; that window
      // is accepted, since once the clear commits the week waits for its poll and every pick and
      // submit on it is refused (PREDICTION_SLATE_NOT_SET), so no entry is judged on a removed poll.
      if (sportEventId !== null) await this.deps.scopeLocks.lockEach(AdminOverrideLockScope.SPORT_EVENT, [sportEventId]);
      await this.deps.rankedContests.lockRankedContestsOfWeek(where);
      if ((await this.deps.rankedContests.findRankedWeeksPastRemoval([where], this.deps.now())).has(where.seasonSlotId)) {
        throw new AdminOverrideError(`A ranked contest on week ${where.seasonSlotId} has locked or holds an entry, so its poll fill can no longer be removed.`, 'ADMIN_OVERRIDE_ACTION_NOT_OFFERED', 409);
      }
      await this.deps.writer.clearWeekPoll(where.seasonSlotId);
      if (sportEventId !== null) await this.deps.derivations.afterWrite([sportEventId], [EventWrite.POLL_WRITTEN]);
      return;
    }
    if (stored !== null && WEEK_POLL.equal(value, stored)) return;
    if (stored !== null) await this.deps.writer.clearWeekPoll(where.seasonSlotId);
    await this.writePoll({ seasonSlotId: where.seasonSlotId, sportEventId }, value, this.deps.now());
  }

  /** The week's poll, and the tiebreaker games it chooses in its event. */
  private async writePoll({ seasonSlotId, sportEventId }: Pick<PollWeek, 'seasonSlotId' | 'sportEventId'>, ranks: readonly WeekPollRank[], at: Date): Promise<void> {
    await this.deps.writer.writeWeekPolls([{ seasonSlotId, ranks }], { at, effects: [] });
    if (sportEventId !== null) await this.deps.derivations.afterWrite([sportEventId], [EventWrite.POLL_WRITTEN]);
  }

  /** The week, its poll size and the entered poll in rank order, refused by every rule of an entry but its override's. */
  private async entryOf(seasonSlotId: string, ranks: readonly WeekPollRank[]): Promise<{ week: PollWeek; pollRankCount: number; entered: readonly WeekPollRank[] }> {
    const { week, pollRankCount } = await this.weekOf(seasonSlotId);
    const shape = weekPollShapeRefusal(ranks, pollRankCount);
    if (shape !== null) throw shape;
    const ofLeague = await this.deps.participants.findIdsInLeague(week.sportLeagueId, ranks.map((rank) => rank.participantId));
    const outside = ranks.filter((rank) => !ofLeague.has(rank.participantId));
    if (outside.length > 0) {
      throw new SportEventError(`${outside.length} of the poll's teams are not the league's: ${outside.map((rank) => rank.participantId).join(', ')}.`, 'WEEK_POLL_TEAM_NOT_IN_LEAGUE', 422);
    }
    return { week, pollRankCount, entered: weekPollInOrder(ranks) };
  }

  /** The week and its poll size, refused when its league takes no poll, it is no longer scheduled, or it holds its poll. */
  private async weekOf(seasonSlotId: string): Promise<{ week: PollWeek; pollRankCount: number }> {
    const slot = await this.require(seasonSlotId);
    const pollRankCount = await this.deps.pollSizes.ofSeason(slot.sportLeagueSeasonId);
    if (pollRankCount === null) throw new SportEventError(`Season slot ${seasonSlotId}'s league takes no weekly poll from its feed.`, 'WEEK_POLL_NOT_SENT', 422);
    if (slot.status !== SeasonSlotStatus.SCHEDULED) throw new SportEventError(`Season slot ${seasonSlotId} is under way, finished or cancelled.`, 'WEEK_POLL_NOT_SCHEDULED', 409);
    const stored = await this.deps.polls.findWeekPolls([seasonSlotId]);
    if (stored.has(seasonSlotId)) throw new SportEventError(`Season slot ${seasonSlotId} already holds a poll.`, 'WEEK_POLL_STORED', 409);
    return { week: { ...slot, sportEventId: await this.deps.slotPlays.findEventIdOnSlot(seasonSlotId) }, pollRankCount };
  }

  /** How many contests run on the week's event: those the week's poll sets the slate of, named by the fill's entry and by its Remove alike; none while no event plays the week. */
  async contestCountOf(seasonSlotId: string): Promise<number> {
    return this.contestsOn(await this.deps.slotPlays.findEventIdOnSlot(seasonSlotId));
  }

  /** What the poll does: the contests on the week's event. One bounded read, none without an event. */
  private async consequenceOf(week: PollWeek, pollRankCount: number): Promise<WeekPollFillConsequence> {
    return { contestCount: await this.contestsOn(week.sportEventId), pollRankCount };
  }

  private async contestsOn(sportEventId: string | null): Promise<number> {
    if (sportEventId === null) return 0;
    const contests = await this.deps.sportEvents.countContests([sportEventId]);
    return contests.get(sportEventId) ?? 0;
  }

  private async require(seasonSlotId: string): Promise<SeasonSlotStartFacts> {
    const slot = (await this.deps.seasons.findSlotStartFacts([seasonSlotId])).at(0);
    if (slot === undefined) throw new SportEventError(`Season slot ${seasonSlotId} was not found.`, 'SEASON_SLOT_NOT_FOUND', 404);
    return slot;
  }
}
