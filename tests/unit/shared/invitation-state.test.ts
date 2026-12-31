/**
 * Where an invitation stands (#2411): its stored status, with a pending one past its expiresAt read
 * as EXPIRED. Expiry is never stored, so a late invitation nobody tried still reads expired.
 */
import { expect } from '@jest/globals';
import { canAcceptInvitation, canResendInvitation, canRevokeInvitation, InvitationState, invitationStateOf, InviteType } from '@poolmaster/shared/domain';

const NOW = new Date('2026-12-03T12:00:00.000Z');
const earlier = new Date(NOW.getTime() - 1);
const later = new Date(NOW.getTime() + 1);

describe('invitationStateOf', () => {
  it('reads a pending invitation past its expiry as EXPIRED', () => {
    expect(invitationStateOf({ inviteType: InviteType.EMAIL, status: 'PENDING', expiresAt: earlier }, NOW)).toBe(InvitationState.EXPIRED);
  });

  it('reads an emailed invitation before its expiry, at it, or with none as PENDING', () => {
    expect(invitationStateOf({ inviteType: InviteType.EMAIL, status: 'PENDING', expiresAt: later }, NOW)).toBe(InvitationState.PENDING);
    expect(invitationStateOf({ inviteType: InviteType.EMAIL, status: 'PENDING', expiresAt: NOW }, NOW)).toBe(InvitationState.PENDING);
    expect(invitationStateOf({ inviteType: InviteType.EMAIL, status: 'PENDING', expiresAt: null }, NOW)).toBe(InvitationState.PENDING);
    expect(invitationStateOf({ inviteType: InviteType.EMAIL, status: 'PENDING' }, NOW)).toBe(InvitationState.PENDING);
  });

  it('reads a join link still usable as ACTIVE, since it waits on nobody, and one past its expiry as EXPIRED', () => {
    expect(invitationStateOf({ inviteType: InviteType.LINK, status: 'PENDING', expiresAt: later }, NOW)).toBe(InvitationState.ACTIVE);
    expect(invitationStateOf({ inviteType: InviteType.LINK, status: 'PENDING', expiresAt: null }, NOW)).toBe(InvitationState.ACTIVE);
    expect(invitationStateOf({ inviteType: InviteType.LINK, status: 'PENDING', expiresAt: earlier }, NOW)).toBe(InvitationState.EXPIRED);
    expect(invitationStateOf({ inviteType: InviteType.LINK, status: 'REVOKED', expiresAt: later }, NOW)).toBe(InvitationState.REVOKED);
  });

  it('keeps an accepted or revoked invitation as stored, past its expiry or not', () => {
    expect(invitationStateOf({ inviteType: InviteType.EMAIL, status: 'ACCEPTED', expiresAt: earlier }, NOW)).toBe(InvitationState.ACCEPTED);
    expect(invitationStateOf({ inviteType: InviteType.EMAIL, status: 'REVOKED', expiresAt: earlier }, NOW)).toBe(InvitationState.REVOKED);
    expect(invitationStateOf({ inviteType: InviteType.EMAIL, status: 'ACCEPTED', expiresAt: later }, NOW)).toBe(InvitationState.ACCEPTED);
  });
});

describe('invitationStateOf on a status it does not know', () => {
  it('throws rather than answering a state, so a new stored status cannot read as pending', () => {
    // A stored status outside the type: written into a valid row, as a newer database could hold it.
    const stored: Parameters<typeof invitationStateOf>[0] = { inviteType: InviteType.EMAIL, status: 'PENDING', expiresAt: NOW };
    Reflect.set(stored, 'status', 'ARCHIVED');
    expect(() => invitationStateOf(stored, NOW)).toThrow();
  });
});

describe('what an invitation\'s state allows', () => {
  it.each([
    [InvitationState.PENDING, { accept: true, revoke: true, resend: true }],
    [InvitationState.ACTIVE, { accept: true, revoke: true, resend: true }],
    [InvitationState.EXPIRED, { accept: false, revoke: true, resend: true }],
    [InvitationState.ACCEPTED, { accept: false, revoke: false, resend: false }],
    [InvitationState.REVOKED, { accept: false, revoke: false, resend: false }],
  ])('answers for %s whether it can be accepted, revoked and, when emailed, resent', (state, allowed) => {
    expect({ accept: canAcceptInvitation(state), revoke: canRevokeInvitation(state), resend: canResendInvitation(state, InviteType.EMAIL) }).toEqual(allowed);
  });

  it('never lets a join link be resent, in any state', () => {
    expect(Object.values(InvitationState).filter((state) => canResendInvitation(state, InviteType.LINK))).toEqual([]);
  });
});
