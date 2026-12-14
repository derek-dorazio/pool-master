/**
 * #2817 — the route table test's checked exceptions (`route-table.integration.ts`). Every route in
 * the generated API is in the table automatically; an entry here is the only way a route answers
 * one of its checks other than the table expects, and review sees each one with its reason.
 *
 * #2818 adds the double-submit check: an entry for it leaves the route out, with its reason.
 * #3161 adds the holder check (a read's role lets its holder past the access check).
 *
 * An entry does one of three things. It names the answer the route gives instead (`expect`), which
 * the test still asserts. It names an open defect (`defect`): the check still runs for the route and
 * must still fail, so the suite fails the day the fix lands until the entry is deleted (#2903). Or,
 * with neither, it leaves the check out for the route by design. The test fails on an entry whose
 * route is gone from the API or never runs the check, so the list cannot go stale.
 */

import type { LeagueScopedId } from './route-table-fixture';

/** Which of the route table's checks an entry is about. */
export type RouteTableCheck = 'crossLeague' | 'inactiveWrite' | 'inactiveWriteAsRootAdmin' | 'doubleSubmit' | 'holder';

export interface RouteTableException {
  operationId: string;
  check: RouteTableCheck;
  /** crossLeague only: the one id swapped for league B's the entry is about; omitted, every swap. */
  swapped?: LeagueScopedId;
  reason: string;
  /**
   * What the route answers instead, still asserted: a refusal's status and code, or (crossLeague
   * only) a success status with no code, whose body must hold none of league B's ids. Omitted, the
   * check is left out for the route.
   */
  expect?: { status: number; code?: string };
  /**
   * The open ticket for a defect the check exposes on this route. The check runs and must fail; once
   * it passes, the fix has landed and the suite fails until this entry is deleted. Not with `expect`.
   * The check must show the defect on every run (a race included), or a run that misses it reads as fixed.
   */
  defect?: number;
}

const LIFECYCLE = 'A lifecycle action: a league is deleted only once inactive, and activating is how it takes writes again.';
const REVOCATION = 'A revocation takes access away, the direction an inactive league allows: an old invite stops working.';
const ROOT_ADMIN_ONLY = 'Root admin only: the commissioner is refused by role first; the root admin check covers the inactive league.';
const INVITATIONS_INACTIVE = 'Invitations refuse an inactive league with their own typed code, LEAGUE_INACTIVE, which the web app shows as "reactivate it first".';
const PREVIEW = 'A preview writes nothing: it is a POST only because it carries the unsaved setup form, so it answers an inactive league\'s commissioner as any other read does.';
const ROOT_ADMIN_BILLING = 'A root admin\'s free grant on the league\'s plan or a contest\'s size is taken in an inactive league too, so the league comes back with it (#2694: "Reactivating soon").';
const REPEATABLE = 'Each send is a new row by design, with no key that makes two the same: a repeat afterwards makes another too. A double tap is held off by the pending state the web shows while it waits (react-ui-rules.md *Pending UI Is Required*).';
const ALREADY_INACTIVE = 'Inactivating an inactive league is refused as already done.';

/** Each entry for both callers of the inactive-league check. */
function bothCallers(operationId: string, reason: string, expect?: RouteTableException['expect']): RouteTableException[] {
  return (['inactiveWrite', 'inactiveWriteAsRootAdmin'] as const).map((check) => ({ operationId, check, reason, ...(expect === undefined ? {} : { expect }) }));
}

export const ROUTE_TABLE_EXCEPTIONS: readonly RouteTableException[] = [
  {
    operationId: 'listEvents',
    check: 'holder',
    reason: 'Any signed-in user may list one Season\'s events or a sport\'s open ones, for contest setup; the other filters are a root admin\'s (#1348), a rule on the query the route documents. The table\'s request names a sport league, which only a root admin may list by.',
    expect: { status: 403, code: 'ROOT_ADMIN_ACCESS_REQUIRED' },
  },
  ...bothCallers('deleteLeague', LIFECYCLE),
  ...bothCallers('activateLeague', LIFECYCLE),
  ...bothCallers('inactivateLeague', ALREADY_INACTIVE, { status: 400, code: 'LEAGUE_ALREADY_INACTIVE' }),
  ...bothCallers('revokeInviteLink', REVOCATION),
  ...bothCallers('revokeSquadOwnerInvitation', REVOCATION),
  ...bothCallers('previewRosterPicks', PREVIEW),
  ...bothCallers('previewGamePicks', PREVIEW),
  ...bothCallers('sendLeagueInvitations', INVITATIONS_INACTIVE, { status: 400, code: 'LEAGUE_INACTIVE' }),
  ...bothCallers('resendLeagueInvitation', INVITATIONS_INACTIVE, { status: 409, code: 'LEAGUE_INACTIVE' }),
  ...bothCallers('generateInviteLink', INVITATIONS_INACTIVE, { status: 400, code: 'LEAGUE_INACTIVE' }),
  ...bothCallers('createSquadOwnerInvitation', INVITATIONS_INACTIVE, { status: 400, code: 'LEAGUE_INACTIVE' }),
  ...bothCallers('replaceSquadOwner', INVITATIONS_INACTIVE, { status: 400, code: 'LEAGUE_INACTIVE' }),
  { operationId: 'extendLeaguePlanRenewal', check: 'inactiveWrite', reason: ROOT_ADMIN_ONLY, expect: { status: 403, code: 'ROOT_ADMIN_ACCESS_REQUIRED' } },
  { operationId: 'updateCustomerLeaguePlan', check: 'inactiveWrite', reason: ROOT_ADMIN_ONLY, expect: { status: 403, code: 'ROOT_ADMIN_ACCESS_REQUIRED' } },
  { operationId: 'grantContestExpansion', check: 'inactiveWrite', reason: ROOT_ADMIN_ONLY, expect: { status: 403, code: 'ROOT_ADMIN_ACCESS_REQUIRED' } },
  { operationId: 'deleteLeagueSquad', check: 'inactiveWrite', reason: ROOT_ADMIN_ONLY, expect: { status: 403, code: 'ROOT_ADMIN_ACCESS_REQUIRED' } },
  { operationId: 'grantContestExpansion', check: 'inactiveWriteAsRootAdmin', reason: ROOT_ADMIN_BILLING },
  { operationId: 'extendLeaguePlanRenewal', check: 'inactiveWriteAsRootAdmin', reason: ROOT_ADMIN_BILLING },
  {
    operationId: 'deleteLeagueSquad',
    check: 'inactiveWriteAsRootAdmin',
    reason: 'Root-admin QA cleanup of an inactive team, the end of its lifecycle as deleteLeague is the league\'s.',
  },
  {
    operationId: 'addSquadOwner',
    check: 'crossLeague',
    swapped: 'userId',
    reason: 'The body\'s userId names a person, not a row of league B: a person outside the league is refused as not a member (400), before any row is read.',
    expect: { status: 400, code: 'LEAGUE_MEMBERSHIP_REQUIRED' },
  },
  {
    operationId: 'getSelectionState',
    check: 'crossLeague',
    swapped: 'entryId',
    reason: 'entryId only chooses whose picks the room shows; one it may not show (another league\'s included) falls back to the caller\'s own, as documented. The test asserts no row of league B is in the answer.',
    expect: { status: 200 },
  },
  ...['generateInviteLink', 'enterContest', 'createContest', 'createParticipant']
    .map((operationId) => ({ operationId, check: 'doubleSubmit' as const, reason: REPEATABLE })),
];
