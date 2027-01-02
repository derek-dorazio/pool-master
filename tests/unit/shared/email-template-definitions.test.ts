import { DAY_MS, EmailCategory, EmailTemplateKey, EmailTemplateScope, MINUTE_MS, PlanFeature, PlanFeatureGroup, type EmailTemplateDefinition } from '@poolmaster/shared/domain';
import { EMAIL_SETTINGS } from '../../../packages/core-api/src/modules/email';
import { emailTemplateDefinitions, emailTemplateOf } from '../../support/email-template-definitions';
import { planFeatureDefinitions } from '../../support/plan-entitlements';

/** One fact of every email, by its code. */
function factByCode<Fact>(factOf: (template: EmailTemplateDefinition) => Fact) {
  return Object.fromEntries(emailTemplateDefinitions.allDefinitions().map((template) => [template.code, factOf(template)]));
}

describe('the email template definitions', () => {
  it('define every email once, under its own code, so asking for one never answers another', () => {
    expect(emailTemplateDefinitions.allDefinitions().map((template) => template.code).sort()).toEqual(Object.values(EmailTemplateKey).sort());
    for (const code of Object.values(EmailTemplateKey)) expect(emailTemplateDefinitions.definitionOf(code).code).toBe(code);
  });

  it('gives every email a category, with invitations, welcomes, the password reset and password changed emails, the contest expanded email and the root admin\'s test email ones a member can\'t turn off', () => {
    expect(factByCode((template) => template.category)).toEqual({
      LEAGUE_MEMBER_INVITE: EmailCategory.MEMBERSHIP,
      LEAGUE_JOIN_SUCCESS: EmailCategory.MEMBERSHIP,
      CONTEST_ENTRY_COMPLETED: EmailCategory.RECEIPTS,
      CONTEST_STARTED_SUMMARY: EmailCategory.LIVE_STANDINGS,
      CONTEST_ENTRY_REMINDER: EmailCategory.CONTEST_UPDATES,
      CONTEST_ENTRY_REMINDER_SEND: EmailCategory.CONTEST_UPDATES,
      CONTEST_OPENED: EmailCategory.CONTEST_UPDATES,
      CONTEST_STANDINGS: EmailCategory.LIVE_STANDINGS,
      CONTEST_RESULTS: EmailCategory.RESULTS,
      CONTEST_EVENT_CHANGED: EmailCategory.CONTEST_UPDATES,
      EVENT_COMING_UP: EmailCategory.COMMISSIONER_UPDATES,
      EVENT_READY_FOR_CONTESTS: EmailCategory.COMMISSIONER_UPDATES,
      EVENT_WEEKLY_DIGEST: EmailCategory.COMMISSIONER_UPDATES,
      CONTEST_NOT_OPEN: EmailCategory.COMMISSIONER_UPDATES,
      EVENT_STILL_DRAFT: EmailCategory.ROOT_ADMIN,
      SLOT_RESETTLED_AUTOMATICALLY: EmailCategory.ROOT_ADMIN,
      SQUAD_OWNER_INVITE: EmailCategory.MEMBERSHIP,
      SQUAD_OWNER_ADDED: EmailCategory.MEMBERSHIP,
      PASSWORD_RESET: EmailCategory.ACCOUNT,
      PASSWORD_CHANGED: EmailCategory.ACCOUNT,
      EMAIL_CHANGED: EmailCategory.ACCOUNT,
      EMAIL_TEST: EmailCategory.ROOT_ADMIN,
      YEAR_IN_REVIEW: EmailCategory.RESULTS,
      LEAGUE_MEMBER_JOINED: EmailCategory.COMMISSIONER_UPDATES,
      CONTEST_EXPANDED: EmailCategory.ACCOUNT,
      LEAGUE_PLAN_PREVIEW_ENDING: EmailCategory.ACCOUNT,
      CONTEST_RESULTS_CORRECTED: EmailCategory.COMMISSIONER_UPDATES,
    });
  });

  it('gives every optional email its own plan feature and leaves account, membership and root admin email, and a contest\'s event moved or cancelled, to every league, so a plan can stop only the optional ones', () => {
    expect(factByCode((template) => template.planFeature)).toEqual({
      LEAGUE_MEMBER_INVITE: null,
      LEAGUE_JOIN_SUCCESS: null,
      CONTEST_ENTRY_COMPLETED: PlanFeature.EMAIL_CONTEST_ENTRY_COMPLETED,
      CONTEST_STARTED_SUMMARY: PlanFeature.EMAIL_CONTEST_STARTED_SUMMARY,
      CONTEST_ENTRY_REMINDER: PlanFeature.EMAIL_CONTEST_ENTRY_REMINDER,
      CONTEST_ENTRY_REMINDER_SEND: PlanFeature.EMAIL_CONTEST_ENTRY_REMINDER_SEND,
      CONTEST_OPENED: PlanFeature.EMAIL_CONTEST_OPENED,
      CONTEST_STANDINGS: PlanFeature.EMAIL_CONTEST_STANDINGS,
      CONTEST_RESULTS: PlanFeature.EMAIL_CONTEST_RESULTS,
      CONTEST_EVENT_CHANGED: null,
      EVENT_COMING_UP: PlanFeature.EMAIL_EVENT_COMING_UP,
      EVENT_READY_FOR_CONTESTS: PlanFeature.EMAIL_EVENT_READY_FOR_CONTESTS,
      EVENT_WEEKLY_DIGEST: PlanFeature.EMAIL_EVENT_COMING_UP,
      CONTEST_NOT_OPEN: PlanFeature.EMAIL_CONTEST_NOT_OPEN,
      EVENT_STILL_DRAFT: null,
      SLOT_RESETTLED_AUTOMATICALLY: null,
      SQUAD_OWNER_INVITE: null,
      SQUAD_OWNER_ADDED: null,
      PASSWORD_RESET: null,
      PASSWORD_CHANGED: null,
      EMAIL_CHANGED: null,
      EMAIL_TEST: null,
      YEAR_IN_REVIEW: PlanFeature.EMAIL_YEAR_IN_REVIEW,
      LEAGUE_MEMBER_JOINED: PlanFeature.EMAIL_LEAGUE_MEMBER_JOINED,
      CONTEST_EXPANDED: null,
      LEAGUE_PLAN_PREVIEW_ENDING: null,
      CONTEST_RESULTS_CORRECTED: null,
    });
  });

  it('sends every email plan feature from one template, the weekly digest sharing "Coming up soon"\'s, so no email feature on the Plans page switches nothing', () => {
    const emailFeatures = Object.values(PlanFeature).filter((feature) => planFeatureDefinitions.definitionOf(feature).group === PlanFeatureGroup.EMAILS);
    const sentBy = emailTemplateDefinitions.allDefinitions()
      .filter((template) => template.code !== EmailTemplateKey.EVENT_WEEKLY_DIGEST)
      .map((template) => template.planFeature)
      .filter((feature) => feature !== null);

    expect([...sentBy].sort()).toEqual([...emailFeatures].sort());
  });

  it('marks as switchable exactly the emails EMAIL_CONFIG has a switch for, so the service checks the right ones', () => {
    const switchable = emailTemplateDefinitions.allDefinitions()
      .filter((template) => template.settingsSwitch)
      .map((template) => template.code);

    expect(switchable.sort()).toEqual(Object.keys(EMAIL_SETTINGS.defaults('prod').templates).sort());
  });

  it('sends account email and root admin email from the app except the two about a league\'s own plan, so every other email comes from its league', () => {
    const fromTheApp = emailTemplateDefinitions.allDefinitions()
      .filter((template) => template.scope === EmailTemplateScope.PLATFORM)
      .map((template) => template.code);

    expect([...fromTheApp].sort()).toEqual(['EMAIL_CHANGED', 'EMAIL_TEST', 'EVENT_STILL_DRAFT', 'PASSWORD_CHANGED', 'PASSWORD_RESET', 'SLOT_RESETTLED_AUTOMATICALLY']);
  });

  it('keeps no copy of the emails that carry a secret link, and never sends one after its link is dead', () => {
    const secret = emailTemplateDefinitions.allDefinitions().filter((template) => !template.keepsContent).map((template) => template.code);

    expect([...secret].sort()).toEqual(['EMAIL_CHANGED', 'PASSWORD_RESET']);
    const reset = emailTemplateOf('PASSWORD_RESET');
    const changed = emailTemplateOf('EMAIL_CHANGED');
    expect(reset.sendWithinMs).toBe(reset.linkMinutes * MINUTE_MS);
    expect(changed.sendWithinMs).toBe(changed.undoLinkDays * DAY_MS);
  });

  it('tells of an event coming up before it is ready for contests, and lists the digest\'s first week inside its window, so each notice has days of its own', () => {
    const digest = emailTemplateOf('EVENT_WEEKLY_DIGEST');

    expect(emailTemplateOf('EVENT_COMING_UP').comingUpDays).toBeGreaterThan(emailTemplateOf('EVENT_READY_FOR_CONTESTS').readyDays);
    expect(digest.windowDays).toBeGreaterThan(digest.weekDays);
  });
});
