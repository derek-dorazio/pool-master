import { LeagueRole } from '@poolmaster/contract';
import { displayString } from '@poolmaster/contract/display-strings';
import type { ReactNode } from 'react';
import { Chip } from '@/features/shared/ui';
import type { SquadDto } from '@/lib/api';

type OwnerRole = NonNullable<SquadDto['members'][number]['leagueRole']>;

/** What each role in the league shows beside an owner's name. */
const ROLE_LOOK: Record<OwnerRole, () => ReactNode> = {
  [LeagueRole.COMMISSIONER]: () => <Chip>{displayString('page.teams.manageTeamsCommissioner')}</Chip>,
  [LeagueRole.MEMBER]: () => null,
};

/** What an owner's row shows beside their name for their role in the league: a chip for a commissioner. */
export function commissionerChip(role: OwnerRole | null) {
  return role ? ROLE_LOOK[role]() : null;
}
