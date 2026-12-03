/**
 * The one invitation lifecycle league and team-owner invitations share (#2411): fresh terms for a
 * new or resent invitation, and the accept guard (status, expiry, uses, the invited address).
 */
import { expect } from '@jest/globals';
import {
  acceptRefusalOf,
  freshInviteTerms,
  inviteEmailAbout,
  inviteEmailRefusal,
  InvitationRefusal,
} from '../../../packages/core-api/src/modules/invitations/invitation-lifecycle';

const NOW = new Date('2026-12-03T12:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;

describe('freshInviteTerms', () => {
  it('gives a new 12-character code and an expiry seven days from now', () => {
    const terms = freshInviteTerms(NOW);

    expect(terms.inviteCode).toMatch(/^[0-9a-f]{12}$/);
    expect(terms.expiresAt.getTime() - NOW.getTime()).toBe(7 * DAY_MS);
    expect(freshInviteTerms(NOW).inviteCode).not.toBe(terms.inviteCode);
  });
});

describe('inviteEmailAbout', () => {
  it('keys the invite email on the invitation and its code, so a new code is a new email', () => {
    expect(inviteEmailAbout({ id: 'inv-1', inviteCode: 'abc' })).not.toBe(inviteEmailAbout({ id: 'inv-1', inviteCode: 'def' }));
  });
});

describe('acceptRefusalOf', () => {
  it('lets a pending invitation before its expiry with uses left be accepted', () => {
    expect(acceptRefusalOf({ status: 'PENDING', expiresAt: new Date(NOW.getTime() + 1), uses: { max: 2, current: 1 } }, NOW)).toBeNull();
    expect(acceptRefusalOf({ status: 'PENDING', expiresAt: null, uses: { max: 0, current: 50 } }, NOW)).toBeNull();
    expect(acceptRefusalOf({ status: 'PENDING', expiresAt: null }, NOW)).toBeNull();
  });

  it('refuses an accepted, revoked or past-expiry invitation with the matching reason', () => {
    expect(acceptRefusalOf({ status: 'ACCEPTED' }, NOW)).toBe(InvitationRefusal.ACCEPTED);
    expect(acceptRefusalOf({ status: 'REVOKED' }, NOW)).toBe(InvitationRefusal.REVOKED);
    expect(acceptRefusalOf({ status: 'PENDING', expiresAt: new Date(NOW.getTime() - 1) }, NOW)).toBe(InvitationRefusal.EXPIRED);
  });

  it('refuses a pending invitation whose limited uses are all taken as EXHAUSTED', () => {
    expect(acceptRefusalOf({ status: 'PENDING', uses: { max: 3, current: 3 } }, NOW)).toBe(InvitationRefusal.EXHAUSTED);
  });
});

describe('inviteEmailRefusal', () => {
  it('lets anyone use an invitation with no invited address, such as a shared link', () => {
    expect(inviteEmailRefusal(null, 'anyone@example.com')).toBeNull();
  });

  it('accepts the invited address whatever its case or spacing, and refuses any other or none', () => {
    expect(inviteEmailRefusal('Alice@Example.com', '  alice@example.com ')).toBeNull();
    expect(inviteEmailRefusal('alice@example.com', 'bob@example.com')).toBe(InvitationRefusal.EMAIL_MISMATCH);
    expect(inviteEmailRefusal('alice@example.com', undefined)).toBe(InvitationRefusal.EMAIL_MISMATCH);
  });
});
