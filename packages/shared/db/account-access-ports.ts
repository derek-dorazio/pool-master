/**
 * The ports behind sign-in sessions, password recovery and the email-change undo link (#3004):
 * refresh tokens, password reset links, undo links and the password hash. Each method is one
 * question or one change; the services that call them decide what follows.
 *
 * Tokens and links are stored only as hashes, and every method here takes the hash: hashing is
 * the service's.
 */

// --- Refresh tokens ---

/** A stored refresh token. The account it is for is the users owner's (`UserRepository.findById`). */
export interface StoredRefreshToken {
  id: string;
  userId: string;
  sessionId: string;
  expiresAt: Date;
  /** Set when a sign-out, a rotation or a session end made the token dead. */
  revokedAt: Date | null;
  /** Set only when a refresh replaced the token (#1229). */
  rotatedAt: Date | null;
}

/** A refresh token as it is issued. */
export interface RefreshTokenIssue {
  tokenHash: string;
  sessionId: string;
  userId: string;
  expiresAt: Date;
}

/** Refresh tokens: one row per token a session was ever handed, live or dead. */
export interface RefreshTokenRepository {
  /** The token stored under this hash, live or dead, or null. */
  findByTokenHash(tokenHash: string): Promise<StoredRefreshToken | null>;

  /** Stores a new live token. */
  issue(token: RefreshTokenIssue): Promise<void>;

  /**
   * Revokes the token and marks it rotated, only while it is still live: false when another
   * refresh rotated it or a sign-out revoked it first (#1175).
   */
  rotate(id: string, at: Date): Promise<boolean>;

  /** Revokes the live token stored under this hash (sign-out); how many it revoked, 0 or 1. */
  revokeByTokenHash(tokenHash: string, at: Date): Promise<number>;

  /** Revokes every live token of one session of the user (#1229); how many it revoked. */
  revokeSession(userId: string, sessionId: string, at: Date): Promise<number>;

  /**
   * Revokes the user's live tokens, in every session; how many it revoked.
   * Cases:
   * - every-session: every live refresh token of the user
   * - keep-one: every live refresh token but the one stored under `keepTokenHash`
   */
  revokeAllOfUser(userId: string, at: Date, keepTokenHash: string | null): Promise<number>;

  /**
   * Deletes every token of a user whose account is being deleted, dead ones too.
   * Don't use for: signing them out (`revokeAllOfUser`).
   */
  deleteAllOfUser(userId: string): Promise<void>;

  /**
   * Deletes up to `limit` tokens that expired before `expiredBefore`; how many it deleted.
   * Due: retention: a refresh token expired before the kept window is deleted.
   */
  deleteBatchExpiredBefore(expiredBefore: Date, limit: number): Promise<number>;
}

// --- Password reset links ---

/** A password reset link as it is issued (#847). */
export interface PasswordResetTokenIssue {
  userId: string;
  tokenHash: string;
  expiresAt: Date;
  createdAt: Date;
}

/** Password reset links: one row per link an account was ever sent. */
export interface PasswordResetTokenRepository {
  /**
   * How many links the user was issued after `since`.
   * Due: the account's hourly send limit counts the links issued in the last hour.
   */
  countIssuedSince(userId: string, since: Date): Promise<number>;

  /**
   * Deletes the user's links issued before `issuedBefore`.
   * Due: retention: an account's reset links past the kept days are deleted on its next request.
   */
  deleteIssuedBefore(userId: string, issuedBefore: Date): Promise<void>;

  /** Cancels the user's links that are neither used nor cancelled; how many it cancelled. */
  cancelOpen(userId: string, at: Date): Promise<number>;

  /** Stores a new link; its id. */
  issue(token: PasswordResetTokenIssue): Promise<{ id: string }>;

  /**
   * Whether the link stored under this hash can still be used at `now`.
   * Due: a link's expiry has not come.
   */
  isLive(tokenHash: string, now: Date): Promise<boolean>;

  /**
   * Marks the link used, only while it can still be used at `now`, in one statement, so two
   * clicks at once cannot both win: the id of the user it belongs to, or null when it was dead.
   * Due: a link's expiry has not come.
   */
  claim(tokenHash: string, now: Date): Promise<string | null>;

  /** Deletes every link of a user whose account is being deleted, used and cancelled ones too. */
  deleteAllOfUser(userId: string): Promise<void>;
}

// --- Email-change undo links ---

/** What a live undo link puts back (#903 A5). */
export interface LiveEmailChangeUndoLink {
  userId: string;
  oldEmail: string;
}

/** An undo link for one email change (#903 A5), stored only as its hash. */
export interface EmailChangeUndoTokenIssue {
  /** Chosen by the caller, so the email about the link can name it before the write. */
  id: string;
  userId: string;
  tokenHash: string;
  oldEmail: string;
  expiresAt: Date;
  createdAt: Date;
  /** The account's undo rows created before this are deleted. */
  pruneBefore: Date;
}

/**
 * Email-change undo links. A link is issued in the unit of work of the change it undoes (#2680),
 * with the account's new address and the notice to the old one, so the address never changes
 * without the old one being told and given the way back.
 */
export interface EmailChangeUndoTokenRepository {
  /**
   * Stores the link, and deletes the account's undo rows created before `pruneBefore`.
   * Due: retention: the user's undo links older than the kept window are deleted as a new one is issued.
   */
  issue(token: EmailChangeUndoTokenIssue): Promise<void>;

  /**
   * The link stored under this hash, when it can still be used at `now`, or null.
   * Due: a link's expiry has not come.
   */
  findLive(tokenHash: string, now: Date): Promise<LiveEmailChangeUndoLink | null>;

  /**
   * Marks the link used, only while it can still be used at `now`, in one statement: when it was
   * issued, or null when it was dead.
   * Due: a link's expiry has not come.
   */
  claim(tokenHash: string, now: Date): Promise<Date | null>;

  /**
   * Cancels the user's unused links issued at or after `issuedFrom`.
   * Due: an undo cancels the links of the changes made at or after the one it undoes.
   */
  cancelIssuedFrom(userId: string, issuedFrom: Date, at: Date): Promise<void>;
}

// --- Password hash ---

/** The account's sign-in secret. A null hash is an account that signs in without a password. */
export interface UserCredentials {
  passwordHash: string | null;
}

/**
 * The one port that reads or writes `passwordHash`. `UserRepository` never returns it: nothing
 * that reads a user is handed a secret.
 */
export interface UserCredentialsRepository {
  /** The user's credentials, or null for no such user. */
  findByUserId(userId: string): Promise<UserCredentials | null>;

  /** Sets the user's password hash. */
  setPasswordHash(userId: string, passwordHash: string): Promise<void>;

  /** Replaces the password hash of a user that has one; a user without one stays without. */
  replacePasswordHash(userId: string, passwordHash: string): Promise<void>;
}
