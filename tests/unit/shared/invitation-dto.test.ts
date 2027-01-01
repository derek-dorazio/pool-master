/** The limits a commissioner's requests refuse past: how long a join link lasts, how long a message is, how many addresses one send takes and how many favorite sport leagues one save takes. */
import { expect } from '@jest/globals';
import { EventEmailDelivery } from '@poolmaster/shared/domain';
import { GenerateInviteLinkRequestSchema, SendLeagueInvitationsRequestSchema } from '@poolmaster/shared/dto';
import { registeredSchemas } from '../../../packages/shared/dto/schema-registry';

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

  it('takes 50 addresses in one send and refuses 51', () => {
    const takes = (count: number) => SendLeagueInvitationsRequestSchema.safeParse({ emails: Array.from({ length: count }, (_, index) => `ann${String(index)}@example.com`) }).success;

    expect(takes(50)).toBe(true);
    expect(takes(51)).toBe(false);
  });
});

describe('UpdateLeagueEventEmailSettingsRequestSchema', () => {
  it('takes 200 favorite sport leagues and refuses 201', () => {
    const schema = registeredSchemas().find(({ name }) => name === 'UpdateLeagueEventEmailSettingsRequest')?.schema;
    const takes = (count: number) => schema?.safeParse({
      favoriteSportLeagueIds: Array.from({ length: count }, () => '00000000-0000-4000-8000-000000000000'),
      eventEmailDelivery: EventEmailDelivery.PER_EVENT,
    }).success;

    expect(takes(200)).toBe(true);
    expect(takes(201)).toBe(false);
  });
});
