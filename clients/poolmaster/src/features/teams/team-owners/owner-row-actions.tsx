import { displayString } from '@poolmaster/contract/display-strings';
import { actionOf, type ActionData, type StatedRefusal } from '@/features/shared/ui';
import type { SquadDto } from '@/lib/api';
import { COMMISSIONER_ROLE, MEMBER_ROLE, demoteOwnerWrite, promoteOwnerWrite, removeOwnerWrite } from './owner-writes';

/**
 * The "⋯" on an owner's row. Which role change the seat takes is the owner row's own answer, and
 * only a viewer who manages the league is offered it. The API refuses removing the only owner,
 * and says so in the question.
 */
export function ownerRowActions({ leagueId, leagueRefusal, managesLeague, onReplace, owner, replaceRefusal, squadId }: {
  leagueId: string;
  leagueRefusal: StatedRefusal | null;
  managesLeague: boolean;
  /** Opens the replacement; null on the viewer's own row, who cannot replace themselves. */
  onReplace: (() => void) | null;
  owner: Pick<SquadDto['members'][number], 'userId' | 'user' | 'canPromote' | 'canDemote'>;
  replaceRefusal: StatedRefusal | null;
  squadId: string;
}): ActionData[] {
  const { userId } = owner;
  const shown = { ownerName: owner.user.name };
  const testId = `team-owner-actions-${userId}`;
  return [
    ...(managesLeague && owner.canPromote
      ? [actionOf.runs({
          action: { write: promoteOwnerWrite, request: { path: { id: leagueId, userId }, body: COMMISSIONER_ROLE }, shown },
          label: displayString('page.teams.teamOwnerMakeCommissioner'),
          refusal: leagueRefusal,
          testId: `${testId}-promote`,
        })]
      : []),
    ...(managesLeague && owner.canDemote
      ? [actionOf.remove({
          action: { write: demoteOwnerWrite, request: { path: { id: leagueId, userId }, body: MEMBER_ROLE }, shown },
          label: displayString('page.teams.teamOwnerRemoveAsCommissioner'),
          refusal: leagueRefusal,
          testId: `${testId}-demote`,
        })]
      : []),
    ...(onReplace
      ? [actionOf.opens({ label: displayString('page.teams.ownersReplaceOwner'), opens: onReplace, refusal: replaceRefusal, testId: `${testId}-replace` })]
      : []),
    actionOf.remove({
      action: { write: removeOwnerWrite, request: { path: { id: leagueId, squadId, userId } }, shown },
      label: displayString('page.teams.teamOwnerRemoveOwner'),
      refusal: leagueRefusal,
      testId: `${testId}-remove`,
    }),
  ];
}
