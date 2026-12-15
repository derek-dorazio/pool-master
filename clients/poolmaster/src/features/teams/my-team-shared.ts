import { displayString } from '@poolmaster/contract/display-strings';
import type { SquadDto } from '@/lib/api';

export type TeamMember = NonNullable<SquadDto['members']>[number];
export type ActiveTeamDialog = 'inactivate' | 'delete' | null;

export function teamPageFallbackError(): string {
  return displayString('page.teams.teamPageFallback');
}
