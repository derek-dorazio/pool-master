/**
 * The account-access repositories against Postgres (#3004): refresh tokens, password reset links,
 * email-change undo links and the password hash. Each method the sign-in, password and account
 * services call is run here on its own, with the rows it must pick and the rows it must leave.
 */
import { createHash, randomUUID } from 'node:crypto';
import {
  asWriteRoute,
  createTestUser,
  getPrisma,
  integrationAdapters,
  setupIntegrationTests,
  teardownIntegrationTests,
} from '../helpers';
import { waitUntilBlockedBy } from '../contest-lock';
import { holdMemberLock } from '../member-lock';

beforeAll(() => setupIntegrationTests());
afterAll(() => teardownIntegrationTests());

const MINUTE_MS = 60_000;
const NOW = new Date('2026-12-14T12:00:00.000Z');
const minutesFromNow = (minutes: number) => new Date(NOW.getTime() + minutes * MINUTE_MS);
/** A stored hash no other test row holds. */
const freshHash = () => createHash('sha256').update(randomUUID()).digest('hex');

async function seedRefreshToken(userId: string, fields: { sessionId?: string; expiresAt?: Date; revokedAt?: Date | null; rotatedAt?: Date | null } = {}) {
  return getPrisma().refreshToken.create({
    data: {
      tokenHash: freshHash(),
      userId,
      sessionId: fields.sessionId ?? randomUUID(),
      expiresAt: fields.expiresAt ?? minutesFromNow(60),
      revokedAt: fields.revokedAt ?? null,
      rotatedAt: fields.rotatedAt ?? null,
    },
  });
}

async function seedResetLink(userId: string, fields: { expiresAt?: Date; usedAt?: Date | null; cancelledAt?: Date | null; createdAt?: Date } = {}) {
  return getPrisma().passwordResetToken.create({
    data: {
      tokenHash: freshHash(),
      userId,
      expiresAt: fields.expiresAt ?? minutesFromNow(10),
      usedAt: fields.usedAt ?? null,
      cancelledAt: fields.cancelledAt ?? null,
      createdAt: fields.createdAt ?? NOW,
    },
  });
}

async function seedUndoLink(userId: string, fields: { expiresAt?: Date; usedAt?: Date | null; cancelledAt?: Date | null; createdAt?: Date } = {}) {
  return getPrisma().emailChangeUndoToken.create({
    data: {
      tokenHash: freshHash(),
      userId,
      oldEmail: `old-${randomUUID()}@integration.test`,
      expiresAt: fields.expiresAt ?? minutesFromNow(60),
      usedAt: fields.usedAt ?? null,
      cancelledAt: fields.cancelledAt ?? null,
      createdAt: fields.createdAt ?? NOW,
    },
  });
}

const refreshTokenRow = (id: string) => getPrisma().refreshToken.findUniqueOrThrow({ where: { id }, select: { revokedAt: true, rotatedAt: true } });
const resetLinkRow = (id: string) => getPrisma().passwordResetToken.findUnique({ where: { id }, select: { usedAt: true, cancelledAt: true } });
const undoLinkRow = (id: string) => getPrisma().emailChangeUndoToken.findUniqueOrThrow({ where: { id }, select: { usedAt: true, cancelledAt: true } });
const passwordHashOf = async (userId: string) => (await getPrisma().user.findUniqueOrThrow({ where: { id: userId }, select: { passwordHash: true } })).passwordHash;

describe('RefreshTokenRepository', () => {
  const refreshTokens = () => integrationAdapters().refreshTokens;

  describe('findByTokenHash', () => {
    it('answers the token stored under the hash with its account\'s id, email, role and status, and null for a hash nobody holds', async () => {
      const { user } = await createTestUser({ isRootAdmin: true });
      const rotatedAt = minutesFromNow(-5);
      const stored = await seedRefreshToken(user.id, { revokedAt: rotatedAt, rotatedAt });
      await seedRefreshToken(user.id);

      await expect(refreshTokens().findByTokenHash(stored.tokenHash)).resolves.toEqual({
        id: stored.id,
        userId: user.id,
        sessionId: stored.sessionId,
        expiresAt: stored.expiresAt,
        revokedAt: rotatedAt,
        rotatedAt,
        user: { id: user.id, email: user.email, isRootAdmin: true, status: 'ACTIVE' },
      });
      await expect(refreshTokens().findByTokenHash(freshHash())).resolves.toBeNull();
    });
  });

  describe('issue', () => {
    it('stores a live token for the session, found again by its hash', async () => {
      const { user } = await createTestUser();
      const token = { tokenHash: freshHash(), sessionId: randomUUID(), userId: user.id, expiresAt: minutesFromNow(60) };

      await asWriteRoute(() => refreshTokens().issue(token));

      await expect(refreshTokens().findByTokenHash(token.tokenHash)).resolves.toMatchObject({
        userId: user.id, sessionId: token.sessionId, expiresAt: token.expiresAt, revokedAt: null, rotatedAt: null,
      });
    });
  });

  describe('rotate', () => {
    it('[leaves-others] revokes a live token and marks it rotated, answers false for one already revoked, and leaves the session\'s other token live', async () => {
      const { user } = await createTestUser();
      const sessionId = randomUUID();
      const live = await seedRefreshToken(user.id, { sessionId });
      const neighbour = await seedRefreshToken(user.id, { sessionId });
      const signedOutAt = minutesFromNow(-30);
      const signedOut = await seedRefreshToken(user.id, { revokedAt: signedOutAt });

      await expect(asWriteRoute(() => refreshTokens().rotate(live.id, NOW))).resolves.toBe(true);
      await expect(asWriteRoute(() => refreshTokens().rotate(live.id, minutesFromNow(1)))).resolves.toBe(false);
      await expect(asWriteRoute(() => refreshTokens().rotate(signedOut.id, NOW))).resolves.toBe(false);

      await expect(refreshTokenRow(live.id)).resolves.toEqual({ revokedAt: NOW, rotatedAt: NOW });
      await expect(refreshTokenRow(neighbour.id)).resolves.toEqual({ revokedAt: null, rotatedAt: null });
      await expect(refreshTokenRow(signedOut.id)).resolves.toEqual({ revokedAt: signedOutAt, rotatedAt: null });
    });
  });

  describe('revokeByTokenHash', () => {
    it('[leaves-others] revokes the live token under the hash and no other token of the user, and revokes nothing the second time', async () => {
      const { user } = await createTestUser();
      const phone = await seedRefreshToken(user.id);
      const laptop = await seedRefreshToken(user.id);

      await expect(asWriteRoute(() => refreshTokens().revokeByTokenHash(phone.tokenHash, NOW))).resolves.toBe(1);
      await expect(asWriteRoute(() => refreshTokens().revokeByTokenHash(phone.tokenHash, minutesFromNow(1)))).resolves.toBe(0);

      await expect(refreshTokenRow(phone.id)).resolves.toEqual({ revokedAt: NOW, rotatedAt: null });
      await expect(refreshTokenRow(laptop.id)).resolves.toEqual({ revokedAt: null, rotatedAt: null });
    });
  });

  describe('revokeSession', () => {
    it('[leaves-others] revokes every live token of the one session, leaving the user\'s other session and a token of the session already revoked as they were', async () => {
      const { user } = await createTestUser();
      const sessionId = randomUUID();
      const earlier = minutesFromNow(-30);
      const rotated = await seedRefreshToken(user.id, { sessionId, revokedAt: earlier, rotatedAt: earlier });
      const current = await seedRefreshToken(user.id, { sessionId });
      const otherDevice = await seedRefreshToken(user.id);

      await expect(asWriteRoute(() => refreshTokens().revokeSession(user.id, sessionId, NOW))).resolves.toBe(1);

      await expect(refreshTokenRow(current.id)).resolves.toEqual({ revokedAt: NOW, rotatedAt: null });
      await expect(refreshTokenRow(rotated.id)).resolves.toEqual({ revokedAt: earlier, rotatedAt: earlier });
      await expect(refreshTokenRow(otherDevice.id)).resolves.toEqual({ revokedAt: null, rotatedAt: null });
    });
  });

  describe('revokeAllOfUser', () => {
    it('[every-session] revokes only the live tokens and reports how many, and nothing the second time', async () => {
      const { user } = await createTestUser({ lastName: 'Sessions' });
      const earlier = minutesFromNow(-30);
      const [first, second, alreadyRevoked] = [await seedRefreshToken(user.id), await seedRefreshToken(user.id), await seedRefreshToken(user.id, { revokedAt: earlier })];

      await expect(asWriteRoute(() => refreshTokens().revokeAllOfUser(user.id, NOW, null))).resolves.toBe(2);
      await expect(asWriteRoute(() => refreshTokens().revokeAllOfUser(user.id, minutesFromNow(1), null))).resolves.toBe(0);

      await expect(refreshTokenRow(first.id)).resolves.toMatchObject({ revokedAt: NOW });
      await expect(refreshTokenRow(second.id)).resolves.toMatchObject({ revokedAt: NOW });
      await expect(refreshTokenRow(alreadyRevoked.id)).resolves.toMatchObject({ revokedAt: earlier });
    });

    it('[keep-one] [leaves-others] revokes every live token but the one kept, leaving another user\'s token live', async () => {
      const { user } = await createTestUser({ lastName: 'Keeps' });
      const { user: bystander } = await createTestUser({ lastName: 'Bystander' });
      const [kept, other, bystanders] = [await seedRefreshToken(user.id), await seedRefreshToken(user.id), await seedRefreshToken(bystander.id)];

      await expect(asWriteRoute(() => refreshTokens().revokeAllOfUser(user.id, NOW, kept.tokenHash))).resolves.toBe(1);

      await expect(refreshTokenRow(kept.id)).resolves.toMatchObject({ revokedAt: null });
      await expect(refreshTokenRow(other.id)).resolves.toMatchObject({ revokedAt: NOW });
      await expect(refreshTokenRow(bystanders.id)).resolves.toMatchObject({ revokedAt: null });
    });
  });

  describe('deleteBatchExpiredBefore', () => {
    it('[leaves-others] deletes at most the limit of the tokens expired before the time given, and none that expire at or after it', async () => {
      const { user } = await createTestUser();
      // Far before any other test's tokens, so this test's rows are the only ones the cutoff reaches.
      const cutoff = new Date('2001-01-01T00:00:00.000Z');
      const before = new Date(cutoff.getTime() - MINUTE_MS);
      await seedRefreshToken(user.id, { expiresAt: before });
      await seedRefreshToken(user.id, { expiresAt: before });
      await seedRefreshToken(user.id, { expiresAt: before, revokedAt: before });
      const atCutoff = await seedRefreshToken(user.id, { expiresAt: cutoff });
      const live = await seedRefreshToken(user.id);
      const remaining = () => getPrisma().refreshToken.findMany({ where: { userId: user.id }, select: { id: true } });

      await expect(asWriteRoute(() => refreshTokens().deleteBatchExpiredBefore(cutoff, 2))).resolves.toBe(2);
      await expect(remaining()).resolves.toHaveLength(3);
      await expect(asWriteRoute(() => refreshTokens().deleteBatchExpiredBefore(cutoff, 2))).resolves.toBe(1);
      await expect(asWriteRoute(() => refreshTokens().deleteBatchExpiredBefore(cutoff, 2))).resolves.toBe(0);

      expect((await remaining()).map((row) => row.id).sort()).toEqual([atCutoff.id, live.id].sort());
    });
  });
});

describe('PasswordResetTokenRepository', () => {
  const resetTokens = () => integrationAdapters().passwordResetTokens;

  describe('countIssuedSince', () => {
    it('counts the user\'s links issued after the time given, not one issued at or before it and not another user\'s', async () => {
      const { user } = await createTestUser();
      const { user: bystander } = await createTestUser();
      await seedResetLink(user.id, { createdAt: minutesFromNow(-10) });
      await seedResetLink(user.id, { createdAt: minutesFromNow(-59), usedAt: minutesFromNow(-50) });
      await seedResetLink(user.id, { createdAt: minutesFromNow(-60) });
      await seedResetLink(bystander.id, { createdAt: minutesFromNow(-10) });

      await expect(resetTokens().countIssuedSince(user.id, minutesFromNow(-60))).resolves.toBe(2);
    });
  });

  describe('deleteIssuedBefore', () => {
    it('[leaves-others] deletes the user\'s links issued before the time given, keeping one issued at it and another user\'s old link', async () => {
      const { user } = await createTestUser();
      const { user: bystander } = await createTestUser();
      const cutoff = minutesFromNow(-60);
      const old = await seedResetLink(user.id, { createdAt: minutesFromNow(-61) });
      const atCutoff = await seedResetLink(user.id, { createdAt: cutoff });
      const others = await seedResetLink(bystander.id, { createdAt: minutesFromNow(-61) });

      await asWriteRoute(() => resetTokens().deleteIssuedBefore(user.id, cutoff));

      await expect(resetLinkRow(old.id)).resolves.toBeNull();
      await expect(resetLinkRow(atCutoff.id)).resolves.not.toBeNull();
      await expect(resetLinkRow(others.id)).resolves.not.toBeNull();
    });
  });

  describe('cancelOpen', () => {
    it('[leaves-others] cancels the user\'s open links at the time given, leaving a used one and another user\'s open link', async () => {
      const { user } = await createTestUser({ lastName: 'Resets' });
      const { user: bystander } = await createTestUser({ lastName: 'Bystander' });
      const usedAt = minutesFromNow(-5);
      const [open, used, others] = [await seedResetLink(user.id), await seedResetLink(user.id, { usedAt }), await seedResetLink(bystander.id)];

      await expect(asWriteRoute(() => resetTokens().cancelOpen(user.id, NOW))).resolves.toBe(1);

      await expect(resetLinkRow(open.id)).resolves.toEqual({ usedAt: null, cancelledAt: NOW });
      await expect(resetLinkRow(used.id)).resolves.toEqual({ usedAt, cancelledAt: null });
      await expect(resetLinkRow(others.id)).resolves.toEqual({ usedAt: null, cancelledAt: null });
    });
  });

  describe('issue', () => {
    it('stores an open link under its hash and answers its id', async () => {
      const { user } = await createTestUser();
      const token = { userId: user.id, tokenHash: freshHash(), expiresAt: minutesFromNow(10), createdAt: NOW };

      const issued = await asWriteRoute(() => resetTokens().issue(token));

      await expect(getPrisma().passwordResetToken.findUniqueOrThrow({ where: { id: issued.id } }))
        .resolves.toMatchObject({ ...token, usedAt: null, cancelledAt: null });
    });
  });

  describe('isLive', () => {
    it('says a link is live until its expiry, and that a used, a cancelled, an expired and an unknown one are not', async () => {
      const { user } = await createTestUser();
      const live = await seedResetLink(user.id, { expiresAt: minutesFromNow(1) });
      const used = await seedResetLink(user.id, { usedAt: minutesFromNow(-1) });
      const cancelled = await seedResetLink(user.id, { cancelledAt: minutesFromNow(-1) });
      const expired = await seedResetLink(user.id, { expiresAt: NOW });

      await expect(resetTokens().isLive(live.tokenHash, NOW)).resolves.toBe(true);
      await expect(resetTokens().isLive(used.tokenHash, NOW)).resolves.toBe(false);
      await expect(resetTokens().isLive(cancelled.tokenHash, NOW)).resolves.toBe(false);
      await expect(resetTokens().isLive(expired.tokenHash, NOW)).resolves.toBe(false);
      await expect(resetTokens().isLive(freshHash(), NOW)).resolves.toBe(false);
    });
  });

  describe('claim', () => {
    it('[leaves-others] marks a live link used and answers its user, once only, and claims no cancelled or expired link nor the user\'s other live link', async () => {
      const { user } = await createTestUser();
      const live = await seedResetLink(user.id);
      const neighbour = await seedResetLink(user.id);
      const cancelledAt = minutesFromNow(-1);
      const cancelled = await seedResetLink(user.id, { cancelledAt });
      const expired = await seedResetLink(user.id, { expiresAt: NOW });

      await expect(asWriteRoute(() => resetTokens().claim(live.tokenHash, NOW))).resolves.toBe(user.id);
      await expect(asWriteRoute(() => resetTokens().claim(live.tokenHash, minutesFromNow(1)))).resolves.toBeNull();
      await expect(asWriteRoute(() => resetTokens().claim(cancelled.tokenHash, NOW))).resolves.toBeNull();
      await expect(asWriteRoute(() => resetTokens().claim(expired.tokenHash, NOW))).resolves.toBeNull();

      await expect(resetLinkRow(live.id)).resolves.toEqual({ usedAt: NOW, cancelledAt: null });
      await expect(resetLinkRow(neighbour.id)).resolves.toEqual({ usedAt: null, cancelledAt: null });
      await expect(resetLinkRow(cancelled.id)).resolves.toEqual({ usedAt: null, cancelledAt });
      await expect(resetLinkRow(expired.id)).resolves.toEqual({ usedAt: null, cancelledAt: null });
    });
  });
});

describe('EmailChangeUndoTokenRepository', () => {
  const undoTokens = () => integrationAdapters().emailChangeUndoTokens;

  describe('findLive', () => {
    it('answers a live link\'s user and old address, and null for a used, a cancelled, an expired and an unknown one', async () => {
      const { user } = await createTestUser();
      const live = await seedUndoLink(user.id, { expiresAt: minutesFromNow(1) });
      const used = await seedUndoLink(user.id, { usedAt: minutesFromNow(-1) });
      const cancelled = await seedUndoLink(user.id, { cancelledAt: minutesFromNow(-1) });
      const expired = await seedUndoLink(user.id, { expiresAt: NOW });

      await expect(undoTokens().findLive(live.tokenHash, NOW)).resolves.toEqual({ userId: user.id, oldEmail: live.oldEmail });
      await expect(undoTokens().findLive(used.tokenHash, NOW)).resolves.toBeNull();
      await expect(undoTokens().findLive(cancelled.tokenHash, NOW)).resolves.toBeNull();
      await expect(undoTokens().findLive(expired.tokenHash, NOW)).resolves.toBeNull();
      await expect(undoTokens().findLive(freshHash(), NOW)).resolves.toBeNull();
    });
  });

  describe('claim', () => {
    it('[leaves-others] marks a live link used and answers when it was issued, once only, and claims no expired link nor the user\'s other live link', async () => {
      const { user } = await createTestUser();
      const issuedAt = minutesFromNow(-90);
      const live = await seedUndoLink(user.id, { createdAt: issuedAt });
      const neighbour = await seedUndoLink(user.id);
      const expired = await seedUndoLink(user.id, { expiresAt: NOW });

      await expect(asWriteRoute(() => undoTokens().claim(live.tokenHash, NOW))).resolves.toEqual(issuedAt);
      await expect(asWriteRoute(() => undoTokens().claim(live.tokenHash, minutesFromNow(1)))).resolves.toBeNull();
      await expect(asWriteRoute(() => undoTokens().claim(expired.tokenHash, NOW))).resolves.toBeNull();

      await expect(undoLinkRow(live.id)).resolves.toEqual({ usedAt: NOW, cancelledAt: null });
      await expect(undoLinkRow(neighbour.id)).resolves.toEqual({ usedAt: null, cancelledAt: null });
      await expect(undoLinkRow(expired.id)).resolves.toEqual({ usedAt: null, cancelledAt: null });
    });
  });

  describe('cancelIssuedFrom', () => {
    it('[leaves-others] cancels the user\'s unused links issued at or after the time given, leaving an earlier one, a used one and another user\'s link', async () => {
      const { user } = await createTestUser();
      const { user: bystander } = await createTestUser();
      const from = minutesFromNow(-60);
      const earlier = await seedUndoLink(user.id, { createdAt: minutesFromNow(-61) });
      const atFrom = await seedUndoLink(user.id, { createdAt: from });
      const later = await seedUndoLink(user.id, { createdAt: minutesFromNow(-10) });
      const usedAt = minutesFromNow(-5);
      const used = await seedUndoLink(user.id, { createdAt: minutesFromNow(-10), usedAt });
      const others = await seedUndoLink(bystander.id, { createdAt: minutesFromNow(-10) });

      await asWriteRoute(() => undoTokens().cancelIssuedFrom(user.id, from, NOW));

      await expect(undoLinkRow(earlier.id)).resolves.toEqual({ usedAt: null, cancelledAt: null });
      await expect(undoLinkRow(atFrom.id)).resolves.toEqual({ usedAt: null, cancelledAt: NOW });
      await expect(undoLinkRow(later.id)).resolves.toEqual({ usedAt: null, cancelledAt: NOW });
      await expect(undoLinkRow(used.id)).resolves.toEqual({ usedAt, cancelledAt: null });
      await expect(undoLinkRow(others.id)).resolves.toEqual({ usedAt: null, cancelledAt: null });
    });
  });
});

describe('UserCredentialsRepository', () => {
  const userCredentials = () => integrationAdapters().userCredentials;

  describe('findByUserId', () => {
    it('answers the user\'s stored hash, a null hash for an account without a password, and null for no such user', async () => {
      const { user } = await createTestUser();
      const { user: passwordless } = await createTestUser();
      await getPrisma().user.update({ where: { id: passwordless.id }, data: { passwordHash: null } });

      await expect(userCredentials().findByUserId(user.id)).resolves.toEqual({ passwordHash: await passwordHashOf(user.id) });
      await expect(userCredentials().findByUserId(passwordless.id)).resolves.toEqual({ passwordHash: null });
      await expect(userCredentials().findByUserId(randomUUID())).resolves.toBeNull();
    });
  });

  describe('setPasswordHash', () => {
    it('sets the user\'s hash and leaves another user\'s as it was', async () => {
      const { user } = await createTestUser();
      const { user: bystander } = await createTestUser();
      const bystandersHash = await passwordHashOf(bystander.id);

      await asWriteRoute(() => userCredentials().setPasswordHash(user.id, 'a-new-hash'));

      await expect(passwordHashOf(user.id)).resolves.toBe('a-new-hash');
      await expect(passwordHashOf(bystander.id)).resolves.toBe(bystandersHash);
    });
  });

  describe('replacePasswordHash', () => {
    it('[leaves-others] replaces the hash of a user that has one, leaves an account without a password without one, and leaves another user\'s hash', async () => {
      const { user } = await createTestUser();
      const { user: passwordless } = await createTestUser();
      const { user: bystander } = await createTestUser();
      await getPrisma().user.update({ where: { id: passwordless.id }, data: { passwordHash: null } });
      const bystandersHash = await passwordHashOf(bystander.id);

      await asWriteRoute(() => userCredentials().replacePasswordHash(user.id, 'an-unknown-hash'));
      await asWriteRoute(() => userCredentials().replacePasswordHash(passwordless.id, 'an-unknown-hash'));

      await expect(passwordHashOf(user.id)).resolves.toBe('an-unknown-hash');
      await expect(passwordHashOf(passwordless.id)).resolves.toBeNull();
      await expect(passwordHashOf(bystander.id)).resolves.toBe(bystandersHash);
    });
  });
});

describe('UserRepository', () => {
  const users = () => integrationAdapters().users;
  const emailOf = async (userId: string) => (await getPrisma().user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } })).email;

  describe('restoreEmail', () => {
    it('puts the address back and answers true', async () => {
      const { user } = await createTestUser();
      const oldEmail = `old-${randomUUID()}@integration.test`;

      await expect(asWriteRoute(() => users().restoreEmail(user.id, oldEmail))).resolves.toBe(true);

      await expect(emailOf(user.id)).resolves.toBe(oldEmail);
    });

    it('answers false and writes nothing when another account holds the address, and the unit of work it ran in can still write', async () => {
      const { user } = await createTestUser();
      const { user: holder } = await createTestUser();

      const answers = await asWriteRoute(async () => {
        const restored = await users().restoreEmail(user.id, holder.email);
        // The refused write undid only itself: a write after it in the same unit of work lands.
        await users().editProfile(user.id, { email: user.email, firstName: 'Still', lastName: user.lastName });
        return restored;
      });

      expect(answers).toBe(false);
      await expect(emailOf(user.id)).resolves.toBe(user.email);
      await expect(emailOf(holder.id)).resolves.toBe(holder.email);
      await expect(getPrisma().user.findUniqueOrThrow({ where: { id: user.id }, select: { firstName: true } })).resolves.toEqual({ firstName: 'Still' });
    });
  });

  describe('lockForSessionChange', () => {
    it('waits while another transaction holds the member\'s row lock, and goes on once it commits', async () => {
      const { user } = await createTestUser();
      const holder = holdMemberLock(getPrisma(), user.id);
      const holderPid = await holder.ready;

      const locking = asWriteRoute(() => users().lockForSessionChange(user.id));
      await waitUntilBlockedBy(getPrisma(), holderPid);
      await holder.release();

      await expect(locking).resolves.toBeUndefined();
    });
  });
});
