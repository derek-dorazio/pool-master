/**
 * The declared moves of a squad's (a team's) status (#3024). A team goes INACTIVE when its last
 * owner leaves or a commissioner ends it, and ACTIVE again when an owner is seated on it; it is
 * created ACTIVE. It moves only in `PrismaSquadRepository`, by one of these moves, under the team's
 * row lock, which every write to the team's seats takes too: so an active seat is only ever on an
 * active team. An active team with no owner is legal while it is handed on to a new one.
 */
import { SquadChangeRefusal, SquadStatus } from '@poolmaster/contract';
import type { AnyStatusMove, StatusMove, StatusMoves } from './status-moves';

export const SQUAD_STATUS_MOVES = {
  [SquadStatus.ACTIVE]: [SquadStatus.INACTIVE],
  [SquadStatus.INACTIVE]: [SquadStatus.ACTIVE],
} as const satisfies StatusMoves<SquadStatus>;

/** The status a squad is created in. */
export const SQUAD_INITIAL_STATUS = SquadStatus.ACTIVE;

/** A declared move of a squad's status: into `To`, or any declared move. */
export type SquadStatusMove<To extends SquadStatus = SquadStatus> = To extends SquadStatus
  ? ([To] extends [AnyStatusMove<typeof SQUAD_STATUS_MOVES>['to']] ? StatusMove<typeof SQUAD_STATUS_MOVES, To> : never)
  : never;

/** Whether the team is active: the one question every reader asks, never a comparison of its own. */
export function isActiveSquad(squad: { status: SquadStatus }): boolean {
  return squad.status === SquadStatus.ACTIVE;
}

/**
 * Why a team takes no changes now (#4384), or null while it takes them: what every read of a team
 * answers, and what an edit of the team, a co-owner invitation and an owner's replacement refuse by.
 * It is the team's own reason. An inactive league's is `leagueChangeRefusal`, answered on the league.
 */
export function squadChangeRefusal(squad: { status: SquadStatus }): SquadChangeRefusal | null {
  return isActiveSquad(squad) ? null : SquadChangeRefusal.SQUAD_INACTIVE;
}

/**
 * What ending a seat does to a team its last owner leaves: INACTIVATE_TEAM, or KEEP_TEAM when the
 * team is being handed on to a new owner and stays active with none until they accept.
 */
export type WhenLastOwnerLeaves = 'INACTIVATE_TEAM' | 'KEEP_TEAM';

/**
 * What seating an owner does to an inactive team: ACTIVATE (the team goes with its owner, so an
 * owner coming back brings it back), or REFUSE with SQUAD_INACTIVE, writing nothing (an invitation
 * onto a team a commissioner has ended).
 */
export type IfTeamInactive = 'ACTIVATE' | 'REFUSE';

/** In what capacity a person acts on a team. Never sent: a route's gate works it out for its write. */
export const SquadActorRole = {
  /** A root admin (access rule A10). */
  ROOT_ADMIN: 'ROOT_ADMIN',
  /** An active commissioner of the team's league, acting for a member (A7). */
  COMMISSIONER: 'COMMISSIONER',
  /** An active owner of the team, an active member of its league. */
  OWNER: 'OWNER',
} as const;
export type SquadActorRole = (typeof SquadActorRole)[keyof typeof SquadActorRole];
