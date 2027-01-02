/**
 * The root admins' word on an automatic Re-settle (#3060, G2): a correction to a settled slot
 * settled it again by itself, or it could not (some contests were not settled again, the slot's
 * games stopped completing it, or its championship year takes no change), and the slot's findings
 * stay open for them. Called by the close of the slot's settle job (`SlotResettleService`); a
 * root admin's own Re-settle tells no one but the commissioners.
 */
import { eventNameLabel, slotLabel } from '@poolmaster/shared/display-strings';
import type { FastifyBaseLogger } from 'fastify';
import type { SportEventRepository, SportLeagueSeasonRepository, UserRepository } from '@poolmaster/shared/db';
import { EmailSubjectKind } from '@poolmaster/shared/domain';
import { emailRecipientOf, buildSportEventAdminUrl, type EmailService } from '../email';
import type { SlotResettleContestLine, SlotResettleOutcome } from '../email/system-email-templates';

export interface SlotResettleNoticeDeps {
  users: Pick<UserRepository, 'findActiveRootAdmins'>;
  email: Pick<EmailService, 'sendMany'>;
  sportEvents: Pick<SportEventRepository, 'findNoticeEvents'>;
  /** The slot's name, as the event's pages show it. */
  seasons: Pick<SportLeagueSeasonRepository, 'findSlotNames'>;
  appBaseUrl: string;
  logger?: FastifyBaseLogger;
}

/** What one automatic Re-settle of a slot did, as the job that tells it knows it. */
export interface SlotResettleTold {
  seasonSlotId: string;
  sportEventId: string;
  outcome: SlotResettleOutcome;
  contests: SlotResettleContestLine[];
  /**
   * The slot's results revision the settle ran at (#4553): with the slot, what the email is about,
   * so each correction of a slot is told once, however often its job closes, and a later run that
   * settles what this one left tells nothing more.
   */
  resultsRevision: number;
}

export class SlotResettleNotices {
  constructor(private readonly deps: SlotResettleNoticeDeps) {}

  /**
   * Tells every active root admin how the slot's automatic Re-settle ended, in one write (all or
   * none, #3003): a failure throws for the job to retry. An event or slot gone, or no root admin,
   * tells no one. Answers how many emails it recorded.
   */
  async tellRootAdmins(told: SlotResettleTold): Promise<number> {
    const [sportEvent, slot, rootAdmins] = await Promise.all([
      this.deps.sportEvents.findNoticeEvents([told.sportEventId]).then((found) => found.at(0)),
      this.deps.seasons.findSlotNames([told.seasonSlotId]).then((names) => names.get(told.seasonSlotId)),
      this.deps.users.findActiveRootAdmins(),
    ]);
    if (!sportEvent || slot === undefined) {
      this.deps.logger?.warn(
        { action: 'email.slotResettled.skipped', data: { seasonSlotId: told.seasonSlotId, sportEventId: told.sportEventId } },
        'Skipped the automatic Re-settle email because its event or slot is gone',
      );
      return 0;
    }
    if (rootAdmins.length === 0) return 0;
    const eventAdminUrl = buildSportEventAdminUrl(this.deps.appBaseUrl, sportEvent);
    const states = await this.deps.email.sendMany('SLOT_RESETTLED_AUTOMATICALLY', rootAdmins.map((user) => ({
      to: emailRecipientOf(user),
      about: { kind: EmailSubjectKind.SLOT_RESETTLE, seasonSlotId: told.seasonSlotId, resultsRevision: told.resultsRevision },
      data: {
        firstName: user.firstName || user.username,
        eventName: eventNameLabel(sportEvent),
        slotName: slotLabel(slot),
        outcome: told.outcome,
        contests: told.contests,
        eventAdminUrl,
      },
    })));
    return states.filter((state) => state.created).length;
  }
}
