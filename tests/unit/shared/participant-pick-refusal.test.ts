import { ParticipantPickRefusal, participantPickRefusal, SportEventParticipantStatus } from '../../../packages/shared/domain';

describe('participantPickRefusal', () => {
  it.each([
    [SportEventParticipantStatus.WITHDRAWN, ParticipantPickRefusal.WITHDRAWN],
    [SportEventParticipantStatus.ELIMINATED, ParticipantPickRefusal.ELIMINATED],
    [SportEventParticipantStatus.DISQUALIFIED, ParticipantPickRefusal.DISQUALIFIED],
  ])('refuses a participant who is %s, ahead of a price they also lack', (status, refusal) => {
    expect(participantPickRefusal({ status, price: null }, { needsPrice: true })).toBe(refusal);
    expect(participantPickRefusal({ status, price: 100 }, { needsPrice: false })).toBe(refusal);
  });

  it.each([null, undefined])('refuses a participant in the field whose price is %s only where the contest spends one', (price) => {
    const row = { status: SportEventParticipantStatus.ACTIVE, price };

    expect(participantPickRefusal(row, { needsPrice: true })).toBe(ParticipantPickRefusal.NO_PRICE);
    expect(participantPickRefusal(row, { needsPrice: false })).toBeNull();
  });

  it('takes a price of zero as a price', () => {
    expect(participantPickRefusal({ status: SportEventParticipantStatus.ACTIVE, price: 0 }, { needsPrice: true })).toBeNull();
  });
});
