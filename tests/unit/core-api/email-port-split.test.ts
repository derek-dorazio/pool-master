/**
 * Only the email sender can claim an email or end its try (#4594): the record port the app uses, and
 * the ports the composition root hands a module, have no such method, so naming one does not compile.
 * The cases are checked when the tests are type-checked (`npm run typecheck:tests`); a port that
 * gains one of them leaves its `@ts-expect-error` unused, which makes that check fail.
 */
import type { EmailMessageDelivery, EmailMessageRepository } from '@poolmaster/shared/db';
import type { modulePorts } from '../../../packages/core-api/src/composition/services';

type RecordMethod = keyof EmailMessageRepository;
type DeliveryMethod = keyof EmailMessageDelivery;
type ModulePort = keyof ReturnType<typeof modulePorts>;

describe('the two ports of the email outbox', () => {
  it('give the record port no claim and no outcome mark, so app code that names one does not compile', () => {
    // @ts-expect-error Claiming due emails is the sender's.
    const claimDue: RecordMethod = 'claimDue';
    // @ts-expect-error Marking one sent is the sender's.
    const markSent: RecordMethod = 'markSent';
    // @ts-expect-error Putting one back for another try is the sender's.
    const markRetry: RecordMethod = 'markRetry';
    // @ts-expect-error Putting one back with the try not counted is the sender's.
    const markThrottled: RecordMethod = 'markThrottled';
    // @ts-expect-error Skipping a queued one is the sender's.
    const markSkipped: RecordMethod = 'markSkipped';
    // @ts-expect-error Giving one up is the sender's.
    const markFailed: RecordMethod = 'markFailed';
    const delivery: DeliveryMethod[] = ['claimDue', 'markSent', 'markRetry', 'markThrottled', 'markSkipped', 'markFailed'];
    expect([claimDue, markSent, markRetry, markThrottled, markSkipped, markFailed]).toEqual(delivery);
  });

  it('share no method, so one added to the sender\'s port cannot also be put on the record port without failing to compile', () => {
    const apart: [Extract<RecordMethod, DeliveryMethod>] extends [never] ? true : false = true;
    expect(apart).toBe(true);
  });

  it('hand a module the record port only, so a module factory that asks for the sender\'s port does not compile', () => {
    const record: ModulePort = 'emailMessages';
    // @ts-expect-error The sender's port is not among the ports modules are handed.
    const delivery: ModulePort = 'emailDelivery';
    expect([record, delivery]).toEqual(['emailMessages', 'emailDelivery']);
  });
});
