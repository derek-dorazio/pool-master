import { SquadMembershipStatus } from '@poolmaster/contract';
import type { SquadDto } from '@/lib/api';

/** The team's owners who are still active in the league. */
export function getActiveOwners(team: SquadDto) {
  return team.members.filter((member) => member.status === SquadMembershipStatus.ACTIVE);
}

/** "1 owner", "3 owners". */
export function formatOwnerCount(team: SquadDto) {
  const count = getActiveOwners(team).length;
  return `${count} ${count === 1 ? 'owner' : 'owners'}`;
}
