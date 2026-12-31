/** The limits a commissioner's invitation requests refuse past: how long a join link lasts, and how long a message is. */
import { expect } from '@jest/globals';
import { GenerateInviteLinkRequestSchema, SendLeagueInvitationsRequestSchema } from '@poolmaster/shared/dto';

describe('GenerateInviteLinkRequestSchema', () => {
  it('takes a join link that lasts from 1 to 90 days, or one with no end, and refuses 0 and 91 days', () => {
    const takes = (expiresInDays?: number) => GenerateInviteLinkRequestSchema.safeParse({ expiresInDays }).success;

    expect([undefined, 1, 90].map(takes)).toEqual([true, true, true]);
    expect([0, 91].map(takes)).toEqual([false, false]);
  });
});

describe('SendLeagueInvitationsRequestSchema', () => {
  it('takes a message of 500 characters and refuses one of 501', () => {
    const takes = (length: number) => SendLeagueInvitationsRequestSchema.safeParse({ emails: ['ann@example.com'], message: 'a'.repeat(length) }).success;

    expect(takes(500)).toBe(true);
    expect(takes(501)).toBe(false);
  });
});
