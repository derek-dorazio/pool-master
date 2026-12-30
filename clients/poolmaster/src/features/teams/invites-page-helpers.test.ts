import { describe, expect, it } from 'vitest';
import type { LeagueInvitationDto } from '@/lib/api';
import { buildGeneratedInviteLink } from '@/features/leagues/test/fixtures';
import {
  buildInviteUrl,
  describeInviteResults,
  emailStatusLabel,
  isEmailProblem,
  isExpiredInvitation,
  isInviteFilter,
  joinedCount,
  splitEmailList,
} from './invites-page-helpers';

function invite(overrides: Partial<LeagueInvitationDto> = {}): LeagueInvitationDto {
  return { ...buildGeneratedInviteLink(), ...overrides };
}

function sent(overrides: Partial<LeagueInvitationDto> = {}) {
  return { sent: [invite({ email: 'friend@example.com', inviteType: 'EMAIL', ...overrides })], skippedDuplicates: [], skippedMembers: [] };
}

describe('invite page helpers', () => {
  it('accepts only Pending and Expired as the list\'s filter', () => {
    expect(isInviteFilter('pending')).toBe(true);
    expect(isInviteFilter('expired')).toBe(true);
    expect(isInviteFilter('accepted')).toBe(false);
  });

  it('builds an invite\'s link on this site from its code', () => {
    expect(buildInviteUrl('abc123')).toBe(`${window.location.origin}/invite/abc123`);
  });

  it('counts an invite as expired only when the server answers EXPIRED, never from its expiry date', () => {
    expect(isExpiredInvitation(invite({ status: 'EXPIRED', expiresAt: '2020-01-01T00:00:00.000Z' }))).toBe(true);
    expect(isExpiredInvitation(invite({ status: 'PENDING', expiresAt: '2020-01-01T00:00:00.000Z' }))).toBe(false);
    expect(isExpiredInvitation(invite({ status: 'PENDING', expiresAt: null }))).toBe(false);
  });

  it('confirms one sent invite with a toast naming the address, and says no one was emailed, with a notice kept on the page, when no email went out', () => {
    expect(describeInviteResults(sent({ emailStatus: 'QUEUED' }))).toEqual({ toast: { title: 'Invitation sent to friend@example.com', tone: 'success' }, notices: [] });
    expect(describeInviteResults(sent({ emailStatus: 'SKIPPED' }))).toEqual({
      toast: { title: 'No invitations were emailed' },
      notices: [{ message: 'Invitation made for friend@example.com, but no email was sent. Copy its link below to share it.', tone: 'warning' }],
    });
    expect(describeInviteResults(sent({ emailSkipReason: 'SUPPRESSED', emailStatus: 'SKIPPED' }))).toEqual({
      toast: { title: 'No invitations were emailed' },
      notices: [{ message: 'Invitation made for friend@example.com, but we can\'t email that address. Copy its link below to share it.', tone: 'warning' }],
    });
  });

  it('counts a pasted list\'s sent invites in one toast, and lists every address skipped as a member or already invited, or not emailed', () => {
    const result = {
      sent: [
        invite({ email: 'a@example.com', inviteType: 'EMAIL', emailStatus: 'QUEUED' }),
        invite({ email: 'b@example.com', inviteType: 'EMAIL', emailStatus: 'QUEUED' }),
        invite({ email: 'c@example.com', inviteType: 'EMAIL', emailStatus: 'SKIPPED' }),
      ],
      skippedDuplicates: ['sam@example.com'],
      skippedMembers: ['pat@example.com', 'lee@example.com'],
    };
    expect(describeInviteResults(result)).toEqual({
      toast: { title: 'Invitations sent to 2 people', tone: 'success' },
      notices: [
        { message: 'Invitation made for c@example.com, but no email was sent. Copy its link below to share it.', tone: 'warning' },
        { message: 'pat@example.com is already a member of this league.', tone: 'info' },
        { message: 'lee@example.com is already a member of this league.', tone: 'info' },
        { message: 'sam@example.com already has a pending invitation.', tone: 'info' },
      ],
    });
    expect(describeInviteResults({ sent: [], skippedDuplicates: [], skippedMembers: [] })).toEqual({ toast: { title: 'No invitations were emailed' }, notices: [] });
  });

  it('splits a pasted list into addresses on commas, semicolons, spaces and new lines, dropping blanks and leaving each address for the API to check', () => {
    expect(splitEmailList(' a@example.com, b@example.com;c@example.com\n\n d@example.com\tnot-an-email ')).toEqual([
      'a@example.com', 'b@example.com', 'c@example.com', 'd@example.com', 'not-an-email',
    ]);
    expect(splitEmailList(' , \n ')).toEqual([]);
  });

  it('says where an invite\'s email stands, and calls a suppressed address one we can\'t email without saying why', () => {
    expect(emailStatusLabel(invite(), 'DELIVERED')).toBe('Email delivered');
    expect(emailStatusLabel(invite({ emailSkipReason: 'SUPPRESSED' }), 'SKIPPED')).toBe('We can\'t email this address. Copy the link to share it.');
  });

  it('marks a failed, bounced, complained or suppressed email as a problem, and a sent one as not', () => {
    expect(isEmailProblem(invite(), 'FAILED')).toBe(true);
    expect(isEmailProblem(invite(), 'BOUNCED')).toBe(true);
    expect(isEmailProblem(invite(), 'COMPLAINED')).toBe(true);
    expect(isEmailProblem(invite({ emailSkipReason: 'SUPPRESSED' }), 'SKIPPED')).toBe(true);
    expect(isEmailProblem(invite(), 'SENT')).toBe(false);
  });

  it('counts the people who used a join link in words', () => {
    expect(joinedCount(1)).toBe('1 person has used it');
    expect(joinedCount(3)).toBe('3 people have used it');
  });
});
