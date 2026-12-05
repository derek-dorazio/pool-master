import { EMAIL_SETTINGS } from '../../../packages/core-api/src/modules/email/email-settings';
import { DomainEventType } from '../../../packages/core-api/src/modules/domain-events';
import { expectDefined } from '../../support/expect-defined';
import { AppEnvironment } from '../../../packages/core-api/src/core/config';

describe('EMAIL_SETTINGS follow-ups', () => {
  const followUps = expectDefined(EMAIL_SETTINGS.followUps);
  const withHours = (entryReminderHours: number[]) => ({ ...EMAIL_SETTINGS.defaults({ POOLMASTER_ENVIRONMENT: AppEnvironment.TEST }), entryReminderHours });

  it('says the entry reminder hours changed, so every open contest\'s reminders are worked out again', () => {
    expect(followUps.events).toEqual([{ type: DomainEventType.ENTRY_REMINDER_HOURS_CHANGED }]);
  });

  it('finds a change when an hour is added, removed or swapped for another', () => {
    expect(followUps.changed(withHours([72, 24, 2]), withHours([24, 2]))).toBe(true);
    expect(followUps.changed(withHours([24]), withHours([24, 2]))).toBe(true);
    expect(followUps.changed(withHours([48, 2]), withHours([24, 2]))).toBe(true);
  });

  it('finds no change when the same hours are saved in another order, or with an hour typed twice', () => {
    expect(followUps.changed(withHours([2, 24]), withHours([24, 2]))).toBe(false);
    expect(followUps.changed(withHours([24, 24, 2]), withHours([24, 2]))).toBe(false);
  });

  it('finds no change when only a setting other than the reminder hours changed', () => {
    expect(followUps.changed({ ...withHours([24, 2]), enabled: false }, withHours([24, 2]))).toBe(false);
  });
});
