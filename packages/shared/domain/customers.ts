/**
 * The root admin's Customers page (#1882): every league and every user on the platform, each one
 * row of a grid that loads them all and filters on the client. Read whole, never paged.
 */
import type { LeaguePlan, LeagueStatus, UserStatus } from '@poolmaster/contract';

/**
 * An active commissioner a Customers league row lists (#2416). A league has no owner: every
 * commissioner has the same powers, so the row lists them all.
 */
export interface CustomerCommissioner {
  userId: string;
  firstName: string;
  lastName: string;
}

/** One league on the Customers › Leagues grid. */
export interface CustomerLeague {
  id: string;
  leagueCode: string;
  name: string;
  status: LeagueStatus;
  plan: LeaguePlan;
  /** The league's active commissioners, by last then first name; empty when it has none. */
  commissioners: CustomerCommissioner[];
  /** Active members. */
  memberCount: number;
  /** Open and live contests; drafts are not counted. */
  activeContestCount: number;
  /** When the league's gifted plan (the Premium preview) ends, or null once it has ended. */
  giftEndsAt: Date | null;
  createdAt: Date;
}

/** A league a Customers user row belongs to. */
export interface CustomerUserLeague {
  id: string;
  leagueCode: string;
  name: string;
}

/** One user on the Customers › Users grid. */
export interface CustomerUser {
  id: string;
  email: string;
  username: string;
  firstName: string;
  lastName: string;
  isRootAdmin: boolean;
  status: UserStatus;
  /** The leagues the user is an active member of, by name. */
  leagues: CustomerUserLeague[];
  /** When the account was created. */
  joinedAt: Date;
  /** When the user last started a session, or null if they have not since it was first recorded. */
  lastSignInAt: Date | null;
}
