/**
 * Where an invitation stands (#2411): its stored status, with a pending one past its expiresAt read
 * as EXPIRED. Expiry is never stored, so a late invitation nobody tried still reads expired.
 */
import { expect } from '@jest/globals';
import { InvitationState, invitationStateOf } from '@poolmaster/shared/domain';

const NOW = new Date('2026-12-03T12:00:00.000Z');
const earlier = new Date(NOW.getTime() - 1);
const later = new Date(NOW.getTime() + 1);

describe('invitationStateOf', () => {
  it('reads a pending invitation past its expiry as EXPIRED', () => {
    expect(invitationStateOf({ status: 'PENDING', expiresAt: earlier }, NOW)).toBe(InvitationState.EXPIRED);
  });

  it('reads a pending invitation before its expiry, at it, or with none as PENDING', () => {
    expect(invitationStateOf({ status: 'PENDING', expiresAt: later }, NOW)).toBe(InvitationState.PENDING);
    expect(invitationStateOf({ status: 'PENDING', expiresAt: NOW }, NOW)).toBe(InvitationState.PENDING);
    expect(invitationStateOf({ status: 'PENDING', expiresAt: null }, NOW)).toBe(InvitationState.PENDING);
    expect(invitationStateOf({ status: 'PENDING' }, NOW)).toBe(InvitationState.PENDING);
  });

  it('keeps an accepted or revoked invitation as stored, past its expiry or not', () => {
    expect(invitationStateOf({ status: 'ACCEPTED', expiresAt: earlier }, NOW)).toBe(InvitationState.ACCEPTED);
    expect(invitationStateOf({ status: 'REVOKED', expiresAt: earlier }, NOW)).toBe(InvitationState.REVOKED);
    expect(invitationStateOf({ status: 'ACCEPTED', expiresAt: later }, NOW)).toBe(InvitationState.ACCEPTED);
  });
});

describe('invitationStateOf on a status it does not know', () => {
  it('throws rather than answering a state, so a new stored status cannot read as pending', () => {
    // A stored status outside the type: written into a valid row, as a newer database could hold it.
    const stored: Parameters<typeof invitationStateOf>[0] = { status: 'PENDING', expiresAt: NOW };
    Reflect.set(stored, 'status', 'ARCHIVED');
    expect(() => invitationStateOf(stored, NOW)).toThrow();
  });
});
