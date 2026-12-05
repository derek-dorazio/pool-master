import { emailDay, emailSlotSet } from '@poolmaster/shared/domain';

describe('an email\'s slot set', () => {
  it('is the same set whatever order its slots come in, and names a slot named twice once', () => {
    expect(emailSlotSet(['slot-c', 'slot-a', 'slot-b'])).toEqual(emailSlotSet(['slot-b', 'slot-c', 'slot-a']));
    expect(emailSlotSet(['slot-b', 'slot-a', 'slot-b'])).toEqual(['slot-a', 'slot-b']);
  });

  it('refuses a set of no slots, which no email is about', () => {
    expect(() => emailSlotSet([])).toThrow('An email slot set must name at least one Season slot');
  });
});

describe('an email\'s day', () => {
  it('is the day at midnight UTC, so one day is always one value', () => {
    expect(emailDay('2026-10-26')).toEqual(new Date('2026-10-26T00:00:00.000Z'));
  });
});
