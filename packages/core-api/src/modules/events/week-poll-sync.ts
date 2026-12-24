/**
 * A Season's weekly polls, the part of the league events sync that reads and writes them (#2165).
 * The sync core decides which weeks to ask a poll for (`weekPollPlan`): only a league whose
 * provider league's poll ranks teams, only its weeks still SCHEDULED with no stored poll and with
 * their Games placed, each once a run. The provider only answers, and a failed read fails the run
 * as any failed read does, never as no poll.
 *
 * A published poll is written once and whole, in the Season's events unit of work under its lock:
 * every team it ranks within the poll size maps to a participant of the league, or nothing is
 * written. A team that maps none raises the UNMAPPED_PARTICIPANT finding with reason
 * WEEK_POLL_WAITING, and the poll is asked for again on each run until it is mapped, since a poll
 * written without a team would fix a wrong slate for good. The write's follow-up (the week's
 * tiebreaker games among the ranked ones) is the WEEK_POLL_WRITTEN domain event's.
 *
 * A week still with no poll a day before its first game (`isPollOverdue`) raises POLL_MISSING,
 * which resolves when its poll is written or the week stops waiting (started or cancelled).
 */

import {
  ProviderSyncFindingKind,
  ProviderSyncFindingReason,
  ProviderSyncFindingSeverity,
  SyncWriteDisposition,
  SyncWriteSubject,
  pollRanksToStore,
  samePlace,
  weekPollPlan,
  weeksMissingPoll,
  type ProviderCode,
  type ProviderRowRef,
  type ProviderWeekPoll,
  type WeekPollAsk,
} from '@poolmaster/shared/domain';
import type { ParticipantProviderMappingRepository, PollRankReader, PollRankWriter, SportLeagueSeasonRepository } from '@poolmaster/shared/db';
import type { Clock } from '../../core/clock';
import { DomainEventType } from '../domain-events/domain-event';
import type { DomainEvents } from '../domain-events/domain-events';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import type { SyncWriteDetailRow } from '../ingestion/core/sync-write-diagnostics';
import type { ProviderSeasonScheduleReader } from './provider-season-schedule-reader';

export interface WeekPollSyncOptions {
  seasons: Pick<SportLeagueSeasonRepository, 'findSyncSlots' | 'findTestSyncSlots'>;
  polls: Pick<PollRankReader, 'findPollRankCountOfSeason' | 'findPolledSeasonSlotIds'>;
  schedule: Pick<ProviderSeasonScheduleReader, 'listWeekPolls'>;
  mappings: Pick<ParticipantProviderMappingRepository, 'findByProviderExternalIds'>;
  writer: PollRankWriter;
  findings: Pick<ProviderSyncFindingService, 'raiseOfProvider' | 'resolveSlotsOfProvider'>;
  domainEvents: Pick<DomainEvents, 'collectEach'>;
  now: Clock;
}

/** What the sync read of a Season's polls before its unit of work: its poll size, its plan, and the provider's answers. */
export interface WeekPollRead {
  pollRankCount: number | null;
  ask: readonly WeekPollAsk[];
  notWaitingSeasonSlotIds: readonly string[];
  answers: readonly ProviderWeekPoll[];
}

/** No poll read: a league whose feed sends none, or a Season with no week waiting. */
export const NO_WEEK_POLL_READ: WeekPollRead = { pollRankCount: null, ask: [], notWaitingSeasonSlotIds: [], answers: [] };

/** What the Season's poll write did: a change row per poll stored, and the weeks whose poll is now missing. */
export interface WeekPollWritten {
  rows: SyncWriteDetailRow[];
  /** The events of the weeks that raised POLL_MISSING: their tiebreaker games stop waiting for the poll. */
  missingPollEventIds: string[];
}

export class WeekPollSync {
  constructor(private readonly options: WeekPollSyncOptions) {}

  /**
   * The Season's weeks waiting for a poll and the provider's answer for each, read before the
   * sync's unit of work opens (#3005), so the provider is asked outside it. A failed provider read
   * throws, and the run fails.
   */
  async read(
    sportLeagueId: string,
    provider: { providerCode: ProviderCode; sportLeagueProviderMappingId: string },
    season: { id: string; providerSeasonId: string },
  ): Promise<WeekPollRead> {
    const pollRankCount = await this.options.polls.findPollRankCountOfSeason(season.id);
    if (pollRankCount === null) return NO_WEEK_POLL_READ;
    const [slots, testSlots] = await Promise.all([
      this.options.seasons.findSyncSlots(season.id, provider.sportLeagueProviderMappingId),
      this.options.seasons.findTestSyncSlots(season.id, provider.sportLeagueProviderMappingId),
    ]);
    const all = [...slots, ...testSlots];
    const polled = await this.options.polls.findPolledSeasonSlotIds(all.map((slot) => slot.seasonSlotId));
    const { ask, notWaitingSeasonSlotIds } = weekPollPlan(all, polled, pollRankCount);
    const answers = await this.options.schedule.listWeekPolls(sportLeagueId, provider.providerCode, season.providerSeasonId, ask.map((week) => week.place));
    return { pollRankCount, ask, notWaitingSeasonSlotIds, answers };
  }

  /**
   * Writes what `read` read, in the Season's events unit of work after the Season's lock: each
   * published poll whose ranked teams all map, once; the unmapped teams of any other raise their
   * finding; the weeks still waiting and overdue raise POLL_MISSING, and the weeks no longer waiting
   * resolve it.
   */
  async write(sportLeagueId: string, providerRow: ProviderRowRef, read: WeekPollRead): Promise<WeekPollWritten> {
    if (read.pollRankCount === null) return { rows: [], missingPollEventIds: [] };
    const pollRankCount = read.pollRankCount;
    const published = read.ask.flatMap((week) => {
      const answer = read.answers.find((each) => samePlace(each.place, week.place));
      const ranks = answer?.published === true ? pollRanksToStore(answer.ranks, pollRankCount) : [];
      return ranks.length === 0 ? [] : [{ week, ranks }];
    });
    const participantOf = await this.participantsOf(providerRow.code, published);
    // A poll with a team that maps no participant is held whole: its teams raise their finding.
    const unmapped = [...new Set(published.flatMap(({ ranks }) => ranks.map((rank) => rank.externalId)).filter((externalId) => !participantOf.has(externalId)))];
    if (unmapped.length > 0) await this.options.findings.raiseOfProvider(providerRow, unmapped.map((externalId) => ({
      kind: ProviderSyncFindingKind.UNMAPPED_PARTICIPANT,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId,
      sportEventId: null,
      providerValue: externalId,
      providerValueName: null,
      reason: ProviderSyncFindingReason.WEEK_POLL_WAITING,
    })));
    const whole = published.flatMap(({ week, ranks }) => {
      const mapped = ranks.flatMap((rank) => {
        const participantId = participantOf.get(rank.externalId);
        return participantId === undefined ? [] : [{ participantId, rank: rank.rank }];
      });
      return mapped.length === ranks.length ? [{ week, ranks, mapped }] : [];
    });
    const written = await this.writePolls(whole.map(({ week, mapped }) => ({ week, ranks: mapped })));
    const rows = whole.filter(({ week }) => written.has(week.seasonSlotId)).map(({ week, ranks }): SyncWriteDetailRow => ({
      id: week.seasonSlotId,
      entityType: SyncWriteSubject.SEASON_SLOT_POLL,
      disposition: SyncWriteDisposition.CREATED,
      providerCode: providerRow.code,
      internalId: week.seasonSlotId,
      after: { ranks },
    }));
    const missing = weeksMissingPoll(read.ask.filter((week) => !written.has(week.seasonSlotId)), this.options.now());
    if (missing.length > 0) await this.options.findings.raiseOfProvider(providerRow, missing.map((week) => ({
      kind: ProviderSyncFindingKind.POLL_MISSING,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId,
      sportEventId: week.sportEventId,
      seasonSlotId: week.seasonSlotId,
      providerValue: null,
      providerValueName: null,
    })));
    // Every week that takes a poll and is not missing one now: its poll is stored, it no longer waits, or it is not yet due.
    const missingIds = new Set(missing.map((week) => week.seasonSlotId));
    const notMissing = [...read.notWaitingSeasonSlotIds, ...read.ask.map((week) => week.seasonSlotId).filter((id) => !missingIds.has(id))];
    if (notMissing.length > 0) await this.options.findings.resolveSlotsOfProvider(providerRow, { kind: ProviderSyncFindingKind.POLL_MISSING, sportLeagueId, seasonSlotIds: notMissing });
    return { rows, missingPollEventIds: missing.map((week) => week.sportEventId) };
  }

  /**
   * Our participants of the feed's team ids the published polls rank, in one read: the weeks are
   * all of one Season, so of one sport league, which any of their events names.
   */
  private async participantsOf(providerCode: ProviderCode, published: readonly { week: WeekPollAsk; ranks: readonly { externalId: string }[] }[]): Promise<Map<string, string>> {
    const [first] = published;
    if (first === undefined) return new Map();
    const externalIds = [...new Set(published.flatMap(({ ranks }) => ranks.map((rank) => rank.externalId)))];
    const mappings = await this.options.mappings.findByProviderExternalIds(providerCode, { sportEventId: first.week.sportEventId }, externalIds);
    return new Map(mappings.map((mapping) => [mapping.externalId, mapping.participantId]));
  }

  /** The whole polls, written in one write with the jobs their WEEK_POLL_WRITTEN events follow up with; answers the weeks stored. */
  private async writePolls(polls: readonly { week: WeekPollAsk; ranks: readonly { participantId: string; rank: number }[] }[]): Promise<Set<string>> {
    if (polls.length === 0) return new Set();
    const followUps = await this.options.domainEvents.collectEach(
      polls.map(({ week }) => ({ type: DomainEventType.WEEK_POLL_WRITTEN, sportEventId: week.sportEventId, seasonSlotId: week.seasonSlotId })),
      (event) => event.seasonSlotId,
    );
    const stored = await this.options.writer.writeWeekPolls(polls.map(({ week, ranks }) => ({ seasonSlotId: week.seasonSlotId, ranks })), (written) => followUps.jobsFor(written));
    if (stored.length > 0) followUps.queued();
    return new Set(stored);
  }
}
