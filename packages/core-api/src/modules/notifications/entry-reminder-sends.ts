/**
 * A commissioner's "Send reminder" on a contest (#4109, Derek 2026-12-29): the entry reminder, sent
 * once by hand to the members of teams not entered yet, as an email and a plan feature of its own
 * (`CONTEST_ENTRY_REMINDER_SEND`, #4545). This class says whether they may send one now, for the contest page's offer and the send alike, and writes the
 * press with the job that emails it. Who is told is `EntryReminders`'.
 * Don't use for: the automatic reminders (`EntryRemindersSweep`), which no press starts or stops.
 */

import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import type { ApiErrorCode } from '@poolmaster/contract';
import type { ContestEntryReminderSendRepository, ContestRepository } from '@poolmaster/shared/db';
import type { EmailConfig } from '@poolmaster/shared/dto';
import { EntryReminderBlock, PlanFeature, type ContestWithCoverage, isLeagueReadOnly, type LeaguePlan, HOUR_MS } from '@poolmaster/shared/domain';
import type { Clock } from '../../core/clock';
import type { DomainEvents } from '../domain-events';
import { DomainEventType } from '../domain-events/domain-event';
import { LEAGUE_READ_ONLY } from '../leagues/league-read-only';
import { planFeatureNotIncludedError } from '../plans/plan-feature-error';
import { planUnlocking, type PlanEntitlementsService } from '../plans/plan-entitlements-service';
import { manualReminderSlotOf, type EntryReminders } from './entry-reminders';


/** Whether a commissioner may send a contest's entry reminder now, and if not, why and from when. */
export interface EntryReminderOffer {
  /** Why not; null when they may. */
  block: EntryReminderBlock | null;
  /** When the wait after the last send ends, while it is the reason; else null. */
  availableAgainAt: Date | null;
  /** The lowest plan with the reminder sent by hand, while the league's plan leaving it out is the reason; else null. */
  unlockedBy: LeaguePlan | null;
}

/** One send: its row's id, and how many people it was for as it was pressed. */
export interface EntryReminderSent {
  id: string;
  peopleCount: number;
}

/** A manual entry reminder refused: `statusCode` and `code` are what the API answers. */
class EntryReminderSendError extends Error {
  constructor(message: string, readonly code: ApiErrorCode, readonly statusCode: number) {
    super(message);
    this.name = 'EntryReminderSendError';
  }
}

export interface EntryReminderSendsDeps {
  contests: Pick<ContestRepository, 'findWithDrawById'>;
  sends: Pick<ContestEntryReminderSendRepository, 'lockContest' | 'findNewestSentAt' | 'record'>;
  reminders: Pick<EntryReminders, 'findManual'>;
  planEntitlements: Pick<PlanEntitlementsService, 'forLeague'>;
  readConfig: () => Pick<EmailConfig, 'manualEntryReminderWaitHours'>;
  domainEvents: Pick<DomainEvents, 'collect'>;
  now: Clock;
  logger?: FastifyBaseLogger;
}

export class EntryReminderSends {
  constructor(private readonly deps: EntryReminderSendsDeps) {}

  /**
   * Whether the contest page offers its commissioner "Send reminder": what is cheap to know, so not
   * whether anyone is left to remind, which the send answers. `entriesOpen` is the page's own answer.
   * Don't use for: a member's page, which offers no reminder and so asks nothing.
   */
  offerOf(contest: ContestWithCoverage, entriesOpen: boolean): Promise<EntryReminderOffer> {
    return this.offerFor(contest, entriesOpen ? manualReminderSlotOf(contest, this.deps.now()) : null);
  }

  /**
   * Sends one contest's entry reminder by hand: under the contest's lock, refuses what the offer
   * would not allow, and a contest everyone has entered; else writes the press and its job. A
   * second press at once waits on the lock and then meets the first's row.
   */
  async send(leagueId: string, contestId: string, sentByUserId: string): Promise<EntryReminderSent> {
    await this.deps.sends.lockContest(contestId);
    const contest = await this.deps.contests.findWithDrawById(contestId);
    // The route's gate proves the caller commissions `leagueId`; a contest elsewhere answers as missing.
    if (contest === null || contest.leagueId !== leagueId) throw new EntryReminderSendError('Contest not found', 'CONTEST_NOT_FOUND', 404);
    // An inactive league is read-only (#2692), by the league status the contest was read with.
    if (isLeagueReadOnly({ status: contest.leagueStatus })) {
      this.deps.logger?.warn({ action: 'email.entryReminderSend.leagueReadOnly', data: { contestId, leagueId } }, 'Refused a manual entry reminder in an inactive league');
      throw new EntryReminderSendError(LEAGUE_READ_ONLY.message, LEAGUE_READ_ONLY.code, LEAGUE_READ_ONLY.statusCode);
    }
    const now = this.deps.now();
    const reminder = await this.deps.reminders.findManual(contest, now);
    const offer = await this.offerFor(contest, reminder?.contestSeasonSlotId ?? null);
    if (reminder === null || offer.block !== null) throw this.refused(contestId, offer.block ?? EntryReminderBlock.ENTRIES_CLOSED);
    const peopleCount = await reminder.countPeople();
    if (peopleCount === 0) {
      this.deps.logger?.warn({ action: 'email.entryReminderSend.nobodyLeft', data: { contestId, leagueId } }, 'Refused a manual entry reminder: nobody is left to remind');
      throw new EntryReminderSendError('Nobody is left to remind', 'CONTEST_ENTRY_REMINDER_NOBODY_LEFT', 409);
    }
    const id = randomUUID();
    const followUps = await this.deps.domainEvents.collect({ type: DomainEventType.CONTEST_ENTRY_REMINDER_SENT, contestEntryReminderSendId: id });
    await this.deps.sends.record({ id, contestId, contestSeasonSlotId: reminder.contestSeasonSlotId, sentAt: now, sentByUserId }, followUps.jobs);
    followUps.queued();
    this.deps.logger?.info({ action: 'email.entryReminderSend.queued', data: { contestId, leagueId, contestEntryReminderSendId: id, sentByUserId, peopleCount } }, 'A commissioner sent an entry reminder');
    return { id, peopleCount };
  }

  /** The one rule of whether a reminder may be sent now; `contestSeasonSlotId` is null while the contest takes no entries. */
  private async offerFor(contest: ContestWithCoverage, contestSeasonSlotId: string | null): Promise<EntryReminderOffer> {
    if (contestSeasonSlotId === null) return { block: EntryReminderBlock.ENTRIES_CLOSED, availableAgainAt: null, unlockedBy: null };
    const entitlements = await this.deps.planEntitlements.forLeague(contest.leagueId);
    if (!entitlements.features.has(PlanFeature.EMAIL_CONTEST_ENTRY_REMINDER_SEND)) {
      return { block: EntryReminderBlock.NOT_IN_PLAN, availableAgainAt: null, unlockedBy: planUnlocking(entitlements, PlanFeature.EMAIL_CONTEST_ENTRY_REMINDER_SEND) };
    }
    const lastSentAt = await this.deps.sends.findNewestSentAt(contest.id, contestSeasonSlotId);
    if (lastSentAt === null) return { block: null, availableAgainAt: null, unlockedBy: null };
    const availableAgainAt = new Date(lastSentAt.getTime() + this.deps.readConfig().manualEntryReminderWaitHours * HOUR_MS);
    return availableAgainAt > this.deps.now() ? { block: EntryReminderBlock.SENT_RECENTLY, availableAgainAt, unlockedBy: null } : { block: null, availableAgainAt: null, unlockedBy: null };
  }

  private refused(contestId: string, block: EntryReminderBlock): Error {
    this.deps.logger?.warn({ action: 'email.entryReminderSend.refused', data: { contestId, block } }, 'Refused a manual entry reminder');
    switch (block) {
      case EntryReminderBlock.ENTRIES_CLOSED:
        return new EntryReminderSendError('The contest takes no entries', 'CONTEST_ENTRY_REMINDER_ENTRIES_CLOSED', 409);
      case EntryReminderBlock.NOT_IN_PLAN:
        return planFeatureNotIncludedError(PlanFeature.EMAIL_CONTEST_ENTRY_REMINDER_SEND);
      case EntryReminderBlock.SENT_RECENTLY:
        return new EntryReminderSendError('A reminder was sent recently', 'CONTEST_ENTRY_REMINDER_SENT_RECENTLY', 409);
    }
  }
}
