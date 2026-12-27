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
 * written without a team would fix a wrong slate for good. The week's tiebreaker games are derived
 * again in the same unit of work (`EventDerivations`, #3111), among the ranked games.
 *
 * A week still with no poll a day before its first game (`isPollOverdue`) raises POLL_MISSING,
 * which resolves when its poll is written or the week stops waiting (started or cancelled).
 *
 * A week whose poll a root admin filled (#3898, AdminOverride WEEK_POLL) is asked too while it is
 * SCHEDULED, and the feed's poll is decided against the fill by `decideAutoWrite`: one that agrees
 * closes it; one that differs is held out and flagged, never written, since a week's poll is
 * written once (`heldOnceFilled`).
 */

import {
  AdminOverrideFact,
  AdminOverrideSubject,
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
  type AdminOverrideSyncEffect,
  type WeekPollAsk,
} from '@poolmaster/shared/domain';
import type { AdminOverrideRepository, SportLeagueParticipantProviderMappingRepository, WeekPollReader, WeekPollWriter, SportLeagueSeasonRepository } from '@poolmaster/shared/db';
import { decideAutoWrite, type AdminOverrideFlagRaise, type AutoWriteDecision } from '../admin-overrides/decide-auto-write';
import { ADMIN_OVERRIDE_FACT_POLICIES, type WeekPollRank } from '../admin-overrides/fact-policies';
import { standingOverridesToWrite } from '../admin-overrides/scope-locks';
import { OVERRIDE_DISPOSITIONS } from '../ingestion/core/sync-write-diagnostics';
import type { Clock } from '../../core/clock';
import { EventWrite, type EventDerivations } from './event-derivations';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import type { SyncWriteDetailRow } from '../ingestion/core/sync-write-diagnostics';
import type { ProviderSeasonScheduleReader } from './provider-season-schedule-reader';
import type { LeaguePollSizes } from '../sport-catalog/league-poll-sizes';

interface WeekPollSyncOptions {
  seasons: Pick<SportLeagueSeasonRepository, 'findSyncSlots' | 'findTestSyncSlots'>;
  /** How many teams the Season's league's poll ranks; a league with no size takes no poll. */
  pollSizes: Pick<LeaguePollSizes, 'ofSeason'>;
  polls: Pick<WeekPollReader, 'findPolledSeasonSlotIds' | 'findWeekPolls'>;
  /** The root admins' poll fills (#3898): which weeks hold one, before the unit of work, and each standing one under the Season's lock in it. */
  overrides: Pick<AdminOverrideRepository, 'standingOverridesOn' | 'standingOverridesToWrite'>;
  schedule: Pick<ProviderSeasonScheduleReader, 'listWeekPolls'>;
  mappings: Pick<SportLeagueParticipantProviderMappingRepository, 'findByProviderExternalIds'>;
  writer: Pick<WeekPollWriter, 'writeWeekPolls'>;
  findings: Pick<ProviderSyncFindingService, 'raiseOfProvider' | 'resolveSlotsOfProvider' | 'raiseOverrideFlags' | 'resolveOfClosedOverrides'>;
  /** The week's tiebreaker games, derived again in the same unit of work (#3111) once its poll is stored or found missing. */
  derivations: Pick<EventDerivations, 'afterEachWrite'>;
  now: Clock;
}

/** What the sync read of a Season's polls before its unit of work: its poll size, its plan, and the provider's answers. */
export interface WeekPollRead {
  sportLeagueSeasonId: string;
  pollRankCount: number | null;
  ask: readonly WeekPollAsk[];
  notWaitingSeasonSlotIds: readonly string[];
  answers: readonly ProviderWeekPoll[];
}

/** No poll read: a league whose feed sends none, or a Season with no week waiting. */
const noWeekPollRead = (sportLeagueSeasonId: string): WeekPollRead => ({ sportLeagueSeasonId, pollRankCount: null, ask: [], notWaitingSeasonSlotIds: [], answers: [] });

const WEEK_POLL = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.WEEK_POLL];

/** What the feed's polls did to the root admins' poll fills they met (#3898). */
interface WeekPollFillsDecided {
  /** What the write does to the fills, in its own transaction. */
  effects: AdminOverrideSyncEffect[];
  /** The fills the findings list hears of after the write: those the feed's poll differs from. */
  flags: AdminOverrideFlagRaise[];
  /** The fills the feed's poll agreed with, closed by the write: their open findings resolve after it. */
  closedOverrideIds: string[];
  /** Each fill met, with the poll it holds, the feed's, and what the write did to it (a sync's change row). */
  met: Array<{ overrideId: string; seasonSlotId: string; stored: readonly WeekPollRank[] | null; fed: readonly WeekPollRank[]; decision: AutoWriteDecision }>;
}

/** What the Season's poll write did: a change row per poll stored. */
interface WeekPollWritten {
  rows: SyncWriteDetailRow[];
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
    const pollRankCount = await this.options.pollSizes.ofSeason(season.id);
    if (pollRankCount === null) return noWeekPollRead(season.id);
    const [slots, testSlots] = await Promise.all([
      this.options.seasons.findSyncSlots(season.id, provider.sportLeagueProviderMappingId),
      this.options.seasons.findTestSyncSlots(season.id, provider.sportLeagueProviderMappingId),
    ]);
    const all = [...slots, ...testSlots];
    const slotIds = all.map((slot) => slot.seasonSlotId);
    const [polled, fills] = await Promise.all([
      this.options.polls.findPolledSeasonSlotIds(slotIds),
      this.options.overrides.standingOverridesOn(AdminOverrideSubject.SEASON_SLOT, slotIds),
    ]);
    const filled = new Set(fills.flatMap((fill) => (fill.fact === AdminOverrideFact.WEEK_POLL ? [fill.where.seasonSlotId] : [])));
    const { ask, notWaitingSeasonSlotIds } = weekPollPlan(all, polled, pollRankCount, filled);
    const answers = await this.answersInStartOrder(sportLeagueId, provider.providerCode, season.providerSeasonId, ask);
    return { sportLeagueSeasonId: season.id, pollRankCount, ask, notWaitingSeasonSlotIds, answers };
  }

  /**
   * The provider's answers for the waiting weeks, asked one week at a time in start order and no
   * further than the first week with no poll published that is not yet missing: polls are published
   * week by week, so a later week has none yet, and a run makes one call rather than one per week
   * of the season (#2165). A week whose poll is already missing (`weeksMissingPoll`) stops nothing,
   * so a poll the vendor skipped never holds back the weeks after it. A week left unasked is
   * answered as not published. A filled week (#3898) is asked on every run until it starts, so the
   * feed's poll can close the fill or raise the feed-disagrees flag: while the feed's poll differs,
   * each run asks it once more, re-raises the flag and records a KEEP change. That is one call per
   * such week per run, bounded by the weeks of the Season, and accepted.
   */
  private async answersInStartOrder(sportLeagueId: string, providerCode: ProviderCode, providerSeasonId: string, ask: readonly WeekPollAsk[]): Promise<ProviderWeekPoll[]> {
    const answers: ProviderWeekPoll[] = [];
    for (const week of ask) {
      // Each week waits on the answer for the one before it: a later week is asked only once its predecessor's poll is published or missing.
      const answer = await this.options.schedule.listWeekPolls(sportLeagueId, providerCode, providerSeasonId, [week.place]);
      answers.push(...answer);
      const published = answer.some((each) => each.published && samePlace(each.place, week.place));
      // A filled week (#3898) stops nothing either: it is asked only to close or flag its fill.
      if (!published && !week.filled && weeksMissingPoll([week], this.options.now()).length === 0) break;
    }
    return answers;
  }

  /**
   * Writes what `read` read, in the Season's events unit of work after the Season's lock: each
   * published poll whose ranked teams all map, once; the unmapped teams of any other raise their
   * finding; the weeks still waiting and overdue raise POLL_MISSING, and the weeks no longer waiting
   * resolve it.
   */
  async write(sportLeagueId: string, providerRow: ProviderRowRef, read: WeekPollRead): Promise<WeekPollWritten> {
    if (read.pollRankCount === null) return { rows: [] };
    const pollRankCount = read.pollRankCount;
    const published = read.ask.flatMap((week) => {
      const answer = read.answers.find((each) => samePlace(each.place, week.place));
      const ranks = answer?.published === true ? pollRanksToStore(answer.ranks, pollRankCount) : [];
      return ranks.length === 0 ? [] : [{ week, ranks }];
    });
    const participantOf = await this.participantsOf(providerRow.code, sportLeagueId, published);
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
    // A filled week's poll is decided against its fill, never written (#3898); the rest are written once.
    const fills = await this.decideFills(read, whole.filter(({ week }) => week.filled));
    const written = await this.writePolls(whole.filter(({ week }) => !week.filled).map(({ week, mapped }) => ({ week, ranks: mapped })), fills.effects);
    if (fills.flags.length > 0) await this.options.findings.raiseOverrideFlags({ sportLeagueId, sportEventId: null, flags: fills.flags });
    if (fills.closedOverrideIds.length > 0) await this.options.findings.resolveOfClosedOverrides(fills.closedOverrideIds);
    const fillRows = fills.met.map((met): SyncWriteDetailRow => ({
      adminOverrideId: met.overrideId,
      entityType: SyncWriteSubject.ADMIN_OVERRIDE,
      providerCode: providerRow.code,
      internalId: met.seasonSlotId,
      before: { ranks: met.stored },
      after: { ranks: met.fed },
      disposition: OVERRIDE_DISPOSITIONS[met.decision],
    }));
    const rows = whole.filter(({ week }) => written.has(week.seasonSlotId)).map(({ week, ranks }): SyncWriteDetailRow => ({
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
    // The weeks' tiebreaker games follow the poll, under the Season lock the unit already holds.
    // A week whose event this run makes has no event id here, so nothing is derived for it now: its games are placed later (by the field sync), and that write's GAMES_CHANGED derives its tiebreaker games with the poll already stored.
    // One derivation for both kinds of week: a second would take its events' locks after the first's status locks, last in the order.
    const pollEvents = whole.filter(({ week }) => written.has(week.seasonSlotId)).flatMap(({ week }) => (week.sportEventId === null ? [] : [week.sportEventId]));
    const missingEvents = missing.flatMap((week) => (week.sportEventId === null ? [] : [week.sportEventId]));
    const changes = [
      ...[...new Set(pollEvents)].map((sportEventId) => ({ sportEventId, wrote: [EventWrite.POLL_WRITTEN] })),
      ...[...new Set(missingEvents)].map((sportEventId) => ({ sportEventId, wrote: [EventWrite.POLL_MISSING] })),
    ];
    if (changes.length > 0) await this.options.derivations.afterEachWrite(changes);
    return { rows: [...rows, ...fillRows] };
  }

  /**
   * The feed's polls for the weeks a root admin filled (#3898), each decided against its standing
   * fill, read under the Season's lock the unit holds: one that agrees closes it, one that differs is
   * held out and flagged. One read of the fills, and one of the stored polls, only where a filled
   * week's poll was published.
   */
  private async decideFills(read: WeekPollRead, published: ReadonlyArray<{ week: WeekPollAsk; mapped: readonly WeekPollRank[] }>): Promise<WeekPollFillsDecided> {
    const decided: WeekPollFillsDecided = { effects: [], flags: [], closedOverrideIds: [], met: [] };
    if (published.length === 0) return decided;
    const fills = await standingOverridesToWrite(this.options.overrides, [AdminOverrideFact.WEEK_POLL], { sportLeagueSeasonId: read.sportLeagueSeasonId });
    const fillOf = new Map(fills.flatMap((fill) => (fill.fact === AdminOverrideFact.WEEK_POLL ? [[fill.where.seasonSlotId, fill] as const] : [])));
    const met = published.filter(({ week }) => fillOf.has(week.seasonSlotId));
    if (met.length === 0) return decided;
    const stored = await this.options.polls.findWeekPolls(met.map(({ week }) => week.seasonSlotId));
    for (const { week, mapped } of met) {
      const fill = fillOf.get(week.seasonSlotId);
      if (fill === undefined) continue;
      const storedPoll = stored.get(week.seasonSlotId) ?? null;
      const outcome = decideAutoWrite(WEEK_POLL, fill, storedPoll, mapped);
      if (outcome.effect !== null) decided.effects.push(outcome.effect);
      if (outcome.effect?.effect === 'CLOSE') decided.closedOverrideIds.push(fill.id);
      if (outcome.flag !== null) decided.flags.push({ overrideId: fill.id, flag: outcome.flag });
      decided.met.push({ overrideId: fill.id, seasonSlotId: week.seasonSlotId, stored: storedPoll, fed: mapped, decision: outcome.decision });
    }
    return decided;
  }

  /**
   * Our participants of the feed's team ids the published polls rank, in one read: the weeks are
   * all of one Season, so of one sport league, read by the league since a week's event may be made
   * by this run.
   */
  private async participantsOf(providerCode: ProviderCode, sportLeagueId: string, published: readonly { ranks: readonly { externalId: string }[] }[]): Promise<Map<string, string>> {
    if (published.length === 0) return new Map();
    const externalIds = [...new Set(published.flatMap(({ ranks }) => ranks.map((rank) => rank.externalId)))];
    const mappings = await this.options.mappings.findByProviderExternalIds(providerCode, { sportLeagueId }, externalIds);
    return new Map(mappings.map((mapping) => [mapping.externalId, mapping.participantId]));
  }

  /** The whole polls, written in one write; answers the weeks stored. */
  private async writePolls(polls: readonly { week: WeekPollAsk; ranks: readonly { participantId: string; rank: number }[] }[], fillEffects: readonly AdminOverrideSyncEffect[]): Promise<Set<string>> {
    if (polls.length === 0 && fillEffects.length === 0) return new Set();
    return new Set(await this.options.writer.writeWeekPolls(polls.map(({ week, ranks }) => ({ seasonSlotId: week.seasonSlotId, ranks })), { at: this.options.now(), effects: fillEffects }));
  }
}
