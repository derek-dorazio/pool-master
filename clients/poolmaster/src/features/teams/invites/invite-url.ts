import { pathTo } from '@/features/app-shell/navigation/pages';

/** The address a person opens to join with an invite code, in full, to send someone. */
export function inviteUrl(inviteCode: string): string {
  return `${window.location.origin}${pathTo('joinLeague', { inviteCode })}`;
}
