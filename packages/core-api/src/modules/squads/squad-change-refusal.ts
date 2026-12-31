import { isActiveSquad, SquadChangeRefusal, type Squad } from '@poolmaster/shared/domain';

/**
 * Why a team takes no changes now (#4384), or null while it takes them: what every read of a team
 * answers, and what an edit of the team, a co-owner invitation and an owner's replacement refuse by.
 * It is the team's own reason. An inactive league's is `leagueChangeRefusal`, answered on the league.
 */
export function squadChangeRefusal(squad: Pick<Squad, 'status'>): SquadChangeRefusal | null {
  return isActiveSquad(squad) ? null : SquadChangeRefusal.SQUAD_INACTIVE;
}
