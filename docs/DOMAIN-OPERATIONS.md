# PoolMaster — Domain Operations by Role

The operations each domain object supports, who may call them, and the access rules that
decide it. This is **product truth** — what the model permits under any implementation —
organised by aggregate. It deliberately does not list fields: `schema.prisma` and
`packages/shared/domain` are the source for those, and a field table here would be a second
copy that drifts.

Section references (§N) without a file name are to
[`rules/domain-model-conventions-rules.md`](../rules/domain-model-conventions-rules.md),
whose §13 *Operation Access Roles* states the role model these tables apply. When the routes
and this document disagree, the routes are the defect.

## Role vocabulary

| Tag | Who |
|---|---|
| `public` | No authenticated session required |
| `authenticated` | Any signed-in user, regardless of league |
| `member` | Holder of a `LeagueMembership` in the league in question |
| `member:own` | …acting on their own data |
| `member:peer` | …acting on another member's data in the same league |
| `commissioner` | `LeagueMembership.role = COMMISSIONER` for that league |
| `rootAdmin` | `User.isRootAdmin` — every league, every object |

`rootAdmin` is omitted from the tables below unless it is the *only* caller — it may call
everything, and repeating it on every row adds noise.

## Access rules

**These rules decide every row in the tables below.** A1–A7 decide *who may call* an
operation; A11 decides which objects A1 applies to; A8 decides *what viewer context the
response carries*; A9 decides what being inactive does and does not constrain, and what a suspended account may do; A10 and A12 decide
*where authority is read from* — the token for root admin, a query for membership. Where a table
and a rule disagree, the rule wins and the table is a bug. New operations are assigned a role by
applying these rules, not by precedent from a similar-looking route.

**A1. Only `rootAdmin` may read across all rows of a tenant-scoped object.** An unscoped
`findAll` over tenant-scoped data is a root-admin operation. Every other caller reads
through a scope — their leagues, their league's squads, their own user. **A11 decides which
objects are tenant-scoped.** A1 says nothing about global objects, where there is no scope
to read through.

**A2. A member sees only leagues they are a member of.** League visibility is
`LeagueMembership`, not a query filter someone remembered to apply.

**A3. A commissioner edits leagues; a member only views them.** Write access to a league
and its configuration is the commissioner's.

**A4. A member sees squads and members of their own league(s), one league at a time.**
Every league-scoped read takes a league. There is no cross-league read for a member —
**the product works a single league at a time**, and the UI presents one league, with a
selector when the user belongs to more than one. Cross-league reads are `rootAdmin` by A1.

**A5. A member writes only their own squad.** They read peers' squads (A4); they change
nothing that is not theirs.

**A7. A commissioner may perform any member operation on behalf of any member of their
league.** Rename a squad, invite a co-owner, change membership — everything a member may
do for themselves, a commissioner may do for anyone in the league they run.

This is a rule that **generates rows rather than needing them listed**: every `member:own`
operation below is also available to that league's `commissioner`, without the table
saying so each time. A7 stops at the league boundary and at `User` — a commissioner acts
within their league, and A6 still gives them no user write operations.

**A6. Only `rootAdmin` may *write* a user other than themselves.** A user writes their own
`User` and no one else's. **A commissioner has no user write operations** — being a
commissioner grants league authority, not authority over people.

**Reading is different.** League members **can and should** read each other's user data —
name and email — because that is what a member roster is. The read is scoped **indirectly,
through the join to `LeagueMembership`**, so it returns only users sharing a league with
the caller. There is no unscoped user read for a member; that is `rootAdmin` by A1.

### What A4 and A6 together require of the edges

A member reads peer users, but only through the league join, and only who they are: the
edges embed a **`MemberUserDto`**, the member's id and the API's one person name.
`LeagueMembership` and `SquadMembership` carry the person, not just a `userId` the client must
resolve with a second call it is not permitted to make unscoped.

They once embedded the whole canonical `UserDto`, which sent every member's email, username,
account status, root-admin flag and display settings to every other member (#2485). No screen
shows a peer anything but their name, so a peer gets nothing else. The canonical `UserDto` is
the caller's own account (`/auth/me`) and root-admin user surfaces. A field joins
`MemberUserDto` only when a screen shows it to that viewer.

## A8. Viewer context is delivered once per league, never per row

**Settled 2026-09-26 with the repo owner.** This is the answer to "where does viewer
context live", and it is load-bearing for every DTO below.

### The problem it solves

`LeagueDto` and `SquadDto` carried the requester's relationship to the object *as fields on
the object*, in five different encodings:

| Field | On | Shape |
|---|---|---|
| `leagueRelationship` | `LeagueSummaryDto` | `{ leagueMember, commissioner }` |
| `memberType` | `LeagueSummaryDto` | nullable `LeagueRole` |
| `isRootAdmin` | `LeagueSummaryDto`, `SquadDto` | `boolean`, repeated on every row |
| `teamRelationship` | `SquadDto` | `{ leagueMember, owner, commissioner }` |
| `viewerAuthority` | `UserDetailResponse` | `{ self, rootAdmin, viewer }` |

Two requesters therefore got **different `LeagueDto` values for the same league**, which
makes the DTO not a value of the entity, breaks caching, and was the seed of the
admin/member DTO split this whole pass exists to undo.

### Why "one round trip per league" is the answer

The webapp is a single-page app whose league context is already URL-scoped and already
cached client-side. This is not a new mechanism to build — it exists:

- every league route is `/league/:leagueCode/…`
- `resolveDefaultLeagueCode()` (`league-routing.ts`) picks the landing league — the
  `poolmaster_recent_league` cookie if it still matches a membership, else newest
- the league chooser's rows are links to each league's home, and the league page that opens
  persists it with `rememberRecentLeagueCode()` (`use-league-context.ts`)
- selecting a league fetches `getLeagueByCode` once, cached under its generated key
  (`getLeagueByCodeQueryKey`)
- TanStack Query is the state store, deliberately, with no Zustand mirror
  (`auth-state-ownership.test.ts` enforces this)

So the client already receives the viewer's league context in one round trip on league
selection and holds it for the session. **Every other response repeating it is
duplication, not delivery.**

### The rule

| Surface | Viewer context it carries |
|---|---|
| League-scoped responses — squads, members, contests, entries | **none.** The client has it from the league-context call |
| The league-context call — `getLeagueByCode` **and** `getLeague` | the viewer's active `LeagueMembership` for that league **and** their active `SquadMembership` in it, each null once it has ended (#4383); beside them what the API decides for the viewer there: `managesLeague`, `seesSetupGuide`, `canLeave`, `canActivate`, and `changeRefusal`, why the league takes no changes now (#4382) |
| The leagues list — the one inherently multi-league surface | the viewer's `LeagueMembership[]`, once, as an array beside the leagues |
| `isRootAdmin` | **neither.** It is a property of the `User`, read from the cached `UserDto` |

**Both league reads return the context (added 2026-09-27).** `getLeague` (by id) originally
returned a bare `LeagueResponse` while `getLeagueByCode` returned `LeagueContextResponse` —
two reads of one object with two shapes, which is the shadow projection this pass removes, one
level up from the DTOs. They share one handler now and one response.

It matters beyond tidiness. A contest-rooted surface resolves a contest first and learns a
`leagueId`, never a `leagueCode`, so before the by-id read carried context those pages
answered "which squad is mine?" by fetching every squad in the league and scanning each one's
member list for the signed-in user. That is the read A8 exists to replace, written by hand
instead of as a per-row flag — which is why removing the flags from the DTOs did not flush it
out and a later sweep had to.

`LeagueDto` and `SquadDto` become pure entity values. No new DTO is invented: the viewer's
context *is* `UserDto` + `LeagueMembership[]` + `SquadMembership[]`, all of which already
exist as canonical shapes. This satisfies working rule 5 — the apparent gap turned out to
already exist under another name.

### The leagues list is not an exception

This section once excused the web filtering and sorting the leagues list by the viewer's
relationship. `rules/react-ui-rules.md` §3 *The web never reworks an API answer* now forbids
that: `getLeagueSelectorOptions()` dropping inactive leagues unless the viewer runs them, and
the start and plans pages picking the leagues the viewer runs, are defects under epic #3017.
#3169 has the API answer those lists; #3140 has it send them in display order.

### Evidence that these were already residue, not design

- `app-shell.tsx` reads **both sources in one file** — line 49 uses `auth.isRootAdmin`
  from the cached user, line 64 uses `activeLeague?.isRootAdmin`. Around twelve call sites
  read that global boolean off a league or squad while `auth-provider.tsx:175` has exposed
  it all along.
- `my-team-page.tsx:149` identifies the viewer's own squad with
  `teamsQuery.data?.find(team => team.teamRelationship.owner)` — it fetches every squad in
  the league and scans a per-row viewer flag. With the viewer's `SquadMembership` in the
  league context this is `find(t => t.id === viewer.squadId)`, and `teamRelationship` comes
  off `SquadDto` entirely.
- `league-cache.ts:6` has a `toLeagueSummary()` that hand-projects `LeagueDetailDto` down
  to `LeagueSummaryDto` field by field — the shadow-projection problem replicated in the
  **client**. Collapsing the two into one `LeagueDto` deletes the function.

### What this does not change

Working rule 4 still holds: admin-only *fields* are noted, not enforced. A8 is about
**whose relationship to the object** travels in the payload, not about trimming fields per
caller. Nothing here authorises a redacted variant.

---

## A9. Inactive is a read filter, not a write lock

**Settled 2026-09-26 with the repo owner**, after this was got wrong while planning slice 1's
service migration.

Inactivating anything — a `User`, `Squad`, `League`, `SportEvent` — means it is **excluded
from views and from use**. That is the whole of what it means, and it is enforced where
reads happen:

- `SquadRepository.findByLeague(leagueId, includeInactive = false)`
- `SquadMembershipRepository.findBySquad(squadId)` and `findBySquads`, ACTIVE rows only
- `LeagueMembershipRepository.findByLeague` / `findByUser` / `countActiveByLeagues`, all
  filtering `status = ACTIVE`

**It does not freeze the row against writes.** An inactive object can still be edited; the
edit simply is not visible anywhere, because the reads exclude it. So a guard that refuses a
*write* because the target is inactive is not protecting anything — it is a second,
weaker version of a rule the read layer already enforces completely.

### The one exception, and why it is not the same thing

**Permanent delete requires the row to be inactive already.** That is a genuine write
precondition, and the rules that state it (`deleteInactiveSquad`, `deleteInactiveLeague`,
admin and self user delete) stay exactly as they are.

The difference: that gate exists so a destructive, irreversible operation cannot be reached
in one step from the normal state. It is sequencing, not freezing. Blocking a *profile edit*
on an inactive account protects nothing by comparison — nothing renders it either way.

### What this ruled out in slice 1

`account/service`'s `requireUserForMutableAccountAction` refused profile, username and
preference updates whenever the account was inactive. It reads as a generalisation of the
delete gate, applied to all writes. It was dropped: nothing in the operation set makes an
inactive account read-only, and a user must be able to sign in while inactive in order to
reactivate, so the account was never actually frozen.

Sign-in and session refresh therefore accept an inactive account, and inactivating your own
account keeps the session you did it from while revoking the others. Until 2026-10 both
refused with `ACCOUNT_INACTIVE` and self-inactivation signed the user out, so an account
that inactivated itself could never sign back in to reactivate or delete itself.

### An account's three statuses (#2415, settled 2026-12-02)

A `User` has one `status`, not a flag: `isActive` once meant both "I left the site" and "a root
admin switched this person off", and gave a root admin no way to lock anyone out.

| Status | Meaning | Who sets it |
|---|---|---|
| `ACTIVE` | A normal account. | The member (coming back), or a root admin. |
| `INACTIVE` | The member left the site. Hidden from views as above, and still signs in, so they can come back or delete the account. | The member, or a root admin on their behalf. |
| `SUSPENDED` | Locked out by a root admin. Its sessions are revoked, and sign-in is refused with 403 `ACCOUNT_SUSPENDED` and refresh with 401, so it is out once its last access token expires (at most 15 minutes; the token is not re-checked per request, Derek 12-03). Hidden from views like `INACTIVE`. | Only a root admin sets or clears it. |

A member moves their own account only between `ACTIVE` and `INACTIVE` (`POST /users/me/disable`
and `/enable`); a root admin sets any of the three on any account (`PUT /users/:userId/status`).
Leaving `ACTIVE` revokes the account's sessions in the same transaction (a member leaving keeps
the session they did it from). Neither `INACTIVE` nor `SUSPENDED` counts toward the
last-root-admin rule, and delete's precondition is "not `ACTIVE`". That rule is
`requireRootAdminLeft` in `users/user-lifecycle.ts`: every write that takes a root admin out of
`ACTIVE` or out of the role checks it in the request's unit of work, after
`UserRepository.lockActiveRootAdmins` locks the active root admins' rows in id order, so two root
admins removing each other at once leave one (#2474). Who may make which move is
`userStatusMoveAllowed` in `packages/shared/domain/user-status.ts`; which accounts count as active
is `isActiveAccount` beside it.

The signed-in user's answer says what this means for them, so no page works it out from the status
(#4385): `accountLimit` is what the account is limited to (`HIDDEN_FROM_LEAGUES`, or null for an
active one), and `canInactivate`, `canReactivate` and `canDelete` say which actions its status allows, from
the functions the writes check. None of them is a write lock.

---

## A10. Root-admin authority is read from the access-token claim

**Settled 2026-09-28 with the repo owner (#213, #195).** Every surface answers "is this caller a
root admin" the same way: from the `isRootAdmin` claim on the access token, set when the token was
issued. No route re-reads the `User` row to decide it.

### The inconsistency this replaced

`/api/v1/users/*` (11 routes) already trusted the claim, because #202 built them that way.
`/api/v1/admin/*` — leagues, providers, golf, config, audit — ran `prisma.user.findUnique` on every
request inside `plugins/admin-auth.ts`. So a role change took effect immediately on one surface and
on the next token for the other, and nobody had decided that; it arrived by attrition.

It surfaced as a test failure rather than a review finding. `root-admin.functional.ts` promoted a
user by writing `isRootAdmin: true` straight to the database and then called a route with the
client it already held. Against `/admin/*` that worked, because the row was re-read. Against the
user routes it got a 403, because the token in hand still said `isRootAdmin: false`.

### Why the claim is the safe side of the trade

The obvious objection to a claim is that a demotion does not take effect until the token expires.
That objection does not apply here, because **a root-admin demotion (`isRootAdmin: false` on `updateUserProfile`) already revokes the subject's
sessions on demotion**, deliberately. Removed authority cannot be used until they log in again,
and the next login mints a token without the claim. The window is closed for the case that
matters.

What genuinely does get slower is **promotion**: a newly promoted root admin waits for their next
token, at most the access token's lifetime. Nobody is harmed by gaining authority a few minutes
late.

### What follows from it

- A test that promotes a user in the database **must re-issue their session** before calling any
  route as a root admin. `promoteToRootAdmin` in `tests/functional/builders.ts` does both; three
  suites previously promoted without the re-login and passed only because `/admin/*` re-read the
  row.
- `RootAdminContext` carries `id` and `email`, both signed claims. It used to carry a `name` built
  from the row, which had no consumers.
- `ROOT_ADMIN_USER_NOT_FOUND` is gone with the lookup. A signed token for a deleted user now reads
  as a plain 403, the same answer for the caller with one fewer code to distinguish.
  `ROOT_ADMIN_SESSION_REQUIRED` and `ROOT_ADMIN_SESSION_INVALID` are unchanged, which matters
  because `clients/poolmaster/src/lib/api.ts` treats both as refresh-triggering.

### Every route has a request limit, set by who may call it

**#1834, #1858, #3227.** One plugin (`plugins/request-limit.ts`, `@fastify/rate-limit`) is
registered at the root, right after the auth guard and before every module. As each route registers
it reads the route's declared `access` (#3161) and gives the route the limit of its role from one
typed table, `REQUEST_LIMIT_PROFILE` (a new `AccessRole` does not compile without a limit); a route
of several roles takes the tightest. A route may name a tighter profile with its access
(`access.limit`; Activity's Retry and Close take `sensitive`, and every league and co-owner
route that emails an address its caller names takes `mailTrigger`; a resend does not, as the league's 500 invitation emails a day bound it, #4628). A looser one stops the app from
starting, no route opts out (webhooks included), and no module registers a limiter of its own.

The profiles and their requests a minute, loosest first (#4468; the numbers live only in the system
config, `requestLimits.<profile>.perMinute`): `machine` 1200, `open` 600, `member` 300, `guarded`
60, `perAddress` 30, `sensitive` 10, `mailTrigger` 5. The config refuses to start on numbers that
rise along that order. The sign-in, sign-up, password reset, email change undo and client log
limits name the same profiles.

A role that needs a session counts per user id, after the guard admits the session, so an office
pool behind one address is many callers. `PUBLIC`, `INVITE_HOLDER` and `WEBHOOK_SIGNED` count per
address, before the body is read or a delivery's signature is checked (#4620), so a refused request
has been counted. Every route counts on its own. More than the limit in a minute answers 429 `RATE_LIMITED`
with `Retry-After`, and the web's one error interceptor shows its display string on any screen. Each
operation's OpenAPI entry carries the 429, a sentence naming the profile, and
`x-rate-limit: { profile, per: user | address }`, never a number, so the document is the same under
every override; the route table integration test fails on a route without one, or with one looser
than its role's. The count is per process, so the real ceiling
is the number times the running core-api tasks. The numbers are set from measured honest traffic
with room above it: the Load test data run (about 300 a minute on its busiest root admin route,
whose CLI waits out a 429 by its Retry-After), the functional suite (about 55 sign-ins a minute per
worker from one address) and a member's busiest page. `guarded` (60) is the exception: a judgement,
not a measurement, since each of an invite code's routes counts on its own. The sign-in, sign-up and password-reset limits
stay apart: they count tries at a credential, which is a different rule.

---

## A11. The model has a tenant half and a global half, and only the tenant half is scoped

**Settled 2026-09-29 with the repo owner**, after #236 widened the sport-catalog reads and A1
as written appeared to forbid it.

PoolMaster's domain divides in two, and the division is **ownership, not sensitivity**:

- **Tenant-scoped objects** belong to somebody — a `User`, a `League`, a `Squad`. Two members
  of different pools see different rows, and one must never see the other's.
- **Global objects** describe the world outside the product. The NCAA March Madness bracket
  and the Masters field are the same facts for every account on the platform. Scottie
  Scheffler is on the PGA Tour whether or not anyone has ever created a pool.

A1 was written when every unscoped table in the schema happened to be tenant-scoped, so it
generalised from a sample of one kind. Applied to a global object its own wording breaks
down: there is no "your sports" to read through.

### The rule

**On a global object, reads are `authenticated` and writes are `rootAdmin`.**

Reads are open because there is nothing to protect: every authenticated caller would see
byte-identical rows, so withholding them guards no one's data. It only forces the product to
invent a second, member-visible copy of the same facts — the shadow-DTO duplication this
epic exists to remove. A member choosing golfers for a contest needs the field and the
rankings; that is the product working, not a leak.

Writes stay `rootAdmin` because global rows are platform state: one bad edit is wrong for
every tenant at once.

### The test — all three, or it is tenant-scoped

1. **No owner.** No column, directly or transitively, resolves to a `User`, `League` or
   `Squad`.
2. **Identical for every viewer.** Two users in different pools see the same rows. "Yours"
   is meaningless for it.
3. **Not produced by anyone's activity.** Nothing in the row exists because a user did
   something in the product.

Default to tenant-scoped. An object that fails any condition is tenant-scoped, and a
borderline object is tenant-scoped until the repo owner says otherwise.

### Classification

| | Objects |
|---|---|
| **Global** | `Sport`, `SportLeague`, `SportEvent`, `SportEventRound`, `SportEventSlotTier`, `SportLeagueParticipant`, `SportLeagueParticipantProviderMapping`, `SportEventParticipant` and its standing, round and valuation rows, `ContestConfigTemplate`, `EventPage` and its offers |
| **Tenant-scoped** | `User`, `League`, `LeagueMembership`, `Squad`, `SquadMembership`, both invitation objects, `Contest` and everything under it — configuration, scoring configuration, entries, picks, prizes |

The boundary is where the two halves meet: `SportEventParticipant` is global (a golfer in a
tournament), `ContestEntryPick` is tenant-scoped (a squad chose that golfer). The pick fails
condition 3.

**`ContestConfigTemplate` is global — classified in slice 3 (#245).** It passes all three
conditions: platform seeded, no owner, not produced by anyone's activity. Its reads were
`authenticated` — a commissioner needs the templates to create a contest, and a template is
the same row for every viewer — and its one write stays `rootAdmin`. Since #803 its list is
`public`: the exception below, not an application of this rule. Until #245 it was held at
`rootAdmin` pending this call, which is why the commissioner flow had its own copy of the read.
A contest's *configuration*, copied from a template at create, is tenant-scoped like the rest
of the contest: the template is where it came from, not what it is.

### What this rule does not do

- **Global is not public.** A valid session is still required. A11 moves an object from
  `rootAdmin` to `authenticated`, never to anonymous. The exceptions are the
  `ContestConfigTemplate` list (#803) and the `SportLeague` list, which the same page reads to
  name each sport's leagues (the NFL, the PGA TOUR): reference data with nothing about a league
  or a user. Reading one sport league still needs a session. Its rows are product copy, names and descriptions written
  to advertise each contest, and the signed-out How to Play page shows them, so a visitor can see
  what PoolMaster runs before signing up. Retired (inactive) templates are public too: they are
  the same kind of copy, with nothing about a league or a user. It was opened for that reason, not
  because it is global; the other global objects stay `authenticated`.
- **Global is not unbounded.** A catalog list that grows with every season or sport stays with
  the root admin (#1348): the participant list and a participant's provider identities are
  `rootAdmin`, and the event list answers anyone else only for events that can still take a
  contest or one sport league season. The plan list (#971) is
  the third exception: every plan's caps and features, built from the plan settings alone, for
  the signed-out Plans page. It holds nothing about any league or user; a league's own plan
  still needs a session.
- **Global is not a field-level exemption.** A11 decides which *rows* a caller may read.
  Whether a particular column should be visible stays §13: admin-only fields are annotated on
  the entity's DTO, not enforced. If a field on a global object turns out to be genuinely
  operational — provider identifiers are the live example — that is a §13 question, and
  answering it does not require re-gating the object.
- **Global is not an argument for widening tenant reads.** No tenant-scoped object becomes
  readable because it is "not very sensitive". A11 is a structural test, not a judgement
  about harm.

---

## A12. Relational authority is resolved by query in the pre-check, never carried on the token

**Settled 2026-10-01 with the repo owner (#193).** League membership and squad affiliation —
the authority a caller has *relative to a resource* — are resolved per request, by query, inside
the scope of the route's `access` (#3161). They are never carried on the access token as claims.

The roles are `LEAGUE_MEMBER` for read-only access within a league's scope (browsing contests,
the leaderboard, other squads and members), `COMMISSIONER` for league administration, and
`SQUAD_ACTOR` with the team in the path (#292) for anything done on a named squad's behalf.
Entries act for the caller's own squad (#458): `LEAGUE_MEMBER` on the contest's league admits
them, and the service reads the caller's one active squad membership,
which every active league member holds (`domain-model-conventions-rules.md` §12). Each one resolves the resource's league from the database and reads the caller's
membership there.

### Why A10 does not transfer

A10 reads root-admin authority from a claim, and someone reading it could reasonably conclude
that claims are how authority works here. They are not; A10 is the exception, and the line is
**a global property of the user versus a relation to data**, not tolerance for staleness.

| | Root-admin authority (A10) | League and squad membership |
|---|---|---|
| Shape | one global property of the user | a relation between a user and a specific resource |
| Needs data to interpret | no | yes — which league owns this contest, this squad |
| Changes | effectively never within a session | constantly, and by side effect: inactivating a team ends its owners' league memberships (`rules/domain-model-concepts.md` §3) |
| Cardinality | one boolean | many leagues, many squads per user |
| Revocation | a root-admin demotion (`updateUserProfile` with `isRootAdmin: false`) revokes the subject's sessions | nothing comparable exists |

Root-admin is safe as a claim because it needs no data to interpret, does not change within a
session, and has a revocation path that closes the window when it does. Membership has none of
those properties. And a claim could not remove the database read anyway: the pre-check must
resolve the resource's league from the database whatever the token says, so a membership claim
would not save the query, only add a second and staler source of truth beside it.

### A 30-second per-task membership cache, and still no claims (#1438)

**Revisited 2026-11-07 with the repo owner (scalability recommendation 3.4).** Nearly every
league request reads the caller's membership, so each API task now keeps an ACTIVE membership it
read for 30 seconds (`LeagueMembershipCache`, `packages/core-api/src/core/league-membership-cache.ts`;
TTL `cache.liveMs`, 30 seconds, 0 keeps none). `findByLeagueAndUser` reads
through it, behind the request read memo, so every gate and service that asks shares it.

- **"Not a member" is never kept**: no row, or a row that is not ACTIVE. A user turned away who
  then joins, on whichever task, is let in on their very next request; caching the refusal
  would make them think the join failed and keep retrying.
- **A task's own membership writes forget at once.** Every write to `league_memberships` goes
  through `PrismaLeagueMembershipRepository.create`/`update` (join, leave, removal, role change,
  a team inactivation's side effect) or through
  league deletion; each forgets the entries it touches, and nothing read while a write is under
  way, or by a read that started before it finished, is kept.
- **The accepted staleness runs one way.** After a removal or role change made on another task,
  this task can keep granting the old access for up to 30 seconds. The owner accepted that window
  in place of a cross-task revocation path; past about six tasks, or if immediate cross-task
  revocation is ever needed, shared Redis (recommendation 3.6) is the next step.

Membership still never rides on the token: the reasons above stand, and the cache leaves the
pre-check resolving the resource's league from the database on every request.

---

## A13. Public reads are kept at CloudFront for an hour

The public, anonymous reads (#1181) answer every visitor alike and change only when a root admin
saves something: `listEventPages`, `listNextEventPages`, `getEventPage`, `listSportLeagues`, `listContestConfigTemplates`,
`getHowToPlayCatalog`, `getContestTypesCatalog`, `listContestConfigTemplateChoices` and `listLeaguePlans`. The list is `PUBLIC_CACHED_READS` in `core/public-cache.ts`.

- **Headers.** A 200 from one of them to a request with no session (no Authorization header, no
  access cookie) is `public, max-age=300, s-maxage=3600, stale-while-revalidate=60`: 5 minutes
  in the browser, 1 hour at CloudFront. Every other GET answer, including these reads asked for
  with a session and their 404s, is `private, no-cache`, revalidated by its ETag.
- **CloudFront.** One cache behavior per `PublicReadPath`, ahead of `/api/*`, keyed on the query
  string, the Authorization header and the access cookie, so visitors without a session share one
  copy and a signed-in request never shares one (`infrastructure/terraform/cloudfront.tf`).
- **Invalidation.** A write that lands clears what it changed: a sport league write (and its
  participants' ranks) the sport league list and the event pages; a template
  update the templates and the event pages; a save or reset of `PLAN_CONFIG` or `BILLING_CONFIG`
  the Plans page. Writes share one CreateInvalidation once 5 seconds pass with no further write (at
  most 60 seconds after the first, as in a data load), sent again 95 seconds later, once every API
  task has caught up. One refused for too many invalidations in progress is sent again 1, 5 and 30
  minutes later, then logged as failed. A refused write clears nothing.
- **Event pages.** Every change an event page shows (the list is `EventPagesRead` in
  `clear-event-pages-job.ts`) queues the `CLEAR_EVENT_PAGES` job with its write, one waiting at
  most. Its run awaits CloudFront and is tried again when refused, and queues the settled round as
  its own next run 95 seconds later, so no job worker waits out the settle.
- **In each API task.** The same reads, and `listSports`, are kept for
  `cache.liveMs` (30 seconds unless set; the functional API and browser E2E lanes
  set 0). A write through the sport league or template routes clears that task's copy at once.
- **Never past a cutoff.** Nothing writes when an event starts, so an event page answer is kept
  only until its soonest offer cutoff (the event's start, a later-round bracket's round start, or
  the next squares kickoff): `s-maxage` is the seconds until then, `max-age` at most 5 minutes of
  it, and an answer whose cutoff has passed is `private, no-cache`. A task's own copy is read
  afresh once an offer in it has closed. So no page shows a closed contest as open.

## Identity and membership

Cluster: `User`, `League`, `LeagueMembership`, `Squad`, `SquadMembership`,
`LeagueInvitation`, `SquadOwnerInvitation`.

### User

The principal. One object; the caller's relationship to it decides the role, not a
separate object.

**A6 governs writes: self, or `rootAdmin`. A commissioner has no write row here.** Reads
are wider — see the league-scoped row.

| Operation | Role | Rule |
|---|---|---|
| Register | `public` | — |
| Read one | `self`, `rootAdmin` | A6 · `me` resolves to the caller |
| **Read league peers** | `member` | **A4 + A6** · scoped through the `LeagueMembership` join; returns users sharing a league with the caller, each as a `MemberUserDto` (id and name) |
| List / search *(unscoped)* | `rootAdmin` | **A1** |
| List every user for Customers | `rootAdmin` | **A1** · `listCustomerUsers`, `GET /customers/users` (#1882): every user, active or not, by last then first name, never paged or searched on the server (the Customers › Users grid filters on the client). Each row carries its role, status, the leagues it is an active member of, `joinedAt` and `lastSignInAt`. Two queries however many users. Rate limited as every root admin route (A10) |
| Record a sign-in | system | `UserRepository.recordSignIn` (#1882) stamps `users.last_sign_in_at` whenever a session starts: sign-in, sign-up, or a session issued for the user. A refresh continues a session and does not stamp it |
| Update profile, username, preferences | `self`, `rootAdmin` | A6 · **one operation, either caller** — `modules/users/user-service.ts` `updateProfile`; one save (`updateUserProfile`) carries the email, names, username and, for a root admin only, `isRootAdmin`, all written in one unit of work; the authority rule is `requireWritableUser`, and a caller who is neither gets 403 `USER_WRITE_FORBIDDEN` |
| Read / set email notifications | `self`, `rootAdmin` | A6 · `GET` and `PUT /users/:userId/email-preferences` (#844 slice 5): one switch per category a member can turn off, and whether the address is suppressed. Read through the read rule, written through `UserService.writableUser` |
| Unsubscribe from one category by an email's link | `public` | `POST /email/unsubscribe?token=` (#844 slice 5). **No session: the token is its whole authority**, and it can only turn off the one category it names for the one user it names. Repeating it changes nothing; a token this app did not issue is 400 `EMAIL_UNSUBSCRIBE_LINK_INVALID` |
| Change own password | `self` | A6 · requires the current password |
| Reset another's password | `rootAdmin` | A6 · no current password; the subject differs, not just the precondition |
| Reset own password with an emailed link | `public` | **The one unauthenticated user write** (#847). The request route (`POST /auth/password-reset/request`) answers 202 whether or not an account matches; the confirm route writes the password of whichever account the token was issued to, with no session. The token is its whole authority: random 256-bit, stored only as SHA-256, single use, 10 minutes, cancelled by a newer link or any password change. A confirm signs the account out everywhere |
| Leave the site *(ACTIVE → INACTIVE)* | `self` | A9 · your own account only; another account answers 403 `USER_WRITE_FORBIDDEN` |
| Come back *(INACTIVE → ACTIVE)* | `self` | A9 · your own account only; a suspended account cannot clear itself |
| Set status *(ACTIVE, INACTIVE or SUSPENDED)* | `rootAdmin` | A9 · any account; replaces the admin half of disable and enable (#2415) |
| Delete | `self`, `rootAdmin` | A6 |
| Revoke sessions | `self`, `rootAdmin` | A6 · self-logout and admin force-logout are **one operation** |
| Grant / revoke root admin | `rootAdmin` | A6 |

**The scope is a parameter, not a second operation.** The account routes pass the
authenticated caller as both actor and subject; an admin route passes a `userId`. That is the
only difference between the two callers, and it is an argument — which is why there is one
implementation. Before #202 the `self` half lived in `account/service.ts` with the authority
rule implicit in the route prefix, and the `rootAdmin` half did not exist.

**A member reads peers' names through the league join, never unscoped, and never their
email or settings.** A `MemberUserDto` (id and name) travels on the `LeagueMembership` /
`SquadMembership` edge. A6 restricts *writing* other users, not reading them.

### League

| Operation | Role | Notes |
|---|---|---|
| Create | `authenticated` | Three effects, all part of the one operation: the `League`, a `LeagueMembership` for the creator with `role = COMMISSIONER`, and a default `Squad` with the creator as its member/owner. **The commissioner membership — not a column on `League` — is the authoritative record of who runs the league.** Already implemented this way in `leagues/service.ts` |
| Read one | `member`, `rootAdmin` | **A2** |
| Read by invite code | `authenticated` | Precedes membership, so it cannot require it |
| List | `member`, `rootAdmin` | **A1 + A2** · a member gets their leagues (scoped read), root admin gets all (`findAll`). **One operation, scoped by role** |
| List every league for Customers | `rootAdmin` | **A1** · `listCustomerLeagues`, `GET /customers/leagues` (#1882): every league, active or not, by name, never paged or searched on the server (the Customers › Leagues grid filters on the client). Each row carries its plan, commissioners (every active one, by last then first name, empty when it has none; a league has no owner, #2416), active member and open-or-live contest counts, and `giftEndsAt` (its `planRenewsAt` while the gift still runs, meaning the date is ahead **and** the league is on `previewPlan`, else null; #2417). Four queries however many leagues. Rate limited as every root admin route (A10) |
| Update details, icon | `commissioner` | **A3** |
| Update championship settings | `commissioner` | A3 · `updateLeagueChampionshipSettings`, `PUT /leagues/:id/championship-settings` (#841, #2035, #2667, #4123): the league's switches, the championship name (`cupName`, trimmed), where the points come from (`pointsSource`: `PROFILE` with `platformPointsProfileId`, a platform profile, or `CUSTOM` with `customPoints`, 1 to 50 whole numbers of 0 to 1000, 1st place first), the championship profile (`platformChampionshipProfileId`) and whether the record book shows its Hall of Lame (`hallOfLameVisible`, on at creation, #873) in one write, every setting sent. `championshipSwitch` and `cupsSwitch` (both `ON` at creation) hide a part: `PlanEntitlementsService.forLeagueRow` takes a switched-off part's features away (championship: `CHAMPIONSHIP`; cups: `CUP_STANDINGS`, `TROPHY_SHELF`) and lists them in `planEntitlements.switchedOff`; their routes answer 403 `LEAGUE_FEATURE_SWITCHED_OFF`, while cups are still made and crowned and the year still closes. A setting the plan leaves out is sent as it stands (custom points compared place by place): changing it is 403 `PLAN_FEATURE_NOT_INCLUDED` naming `CHAMPIONSHIP`, `CUP_STANDINGS`, `CUP_SETTINGS` (name, points, contests counted) or `RECORD_BOOK` (Hall of Lame). The first save writes `setupGuideChampionshipsChosenAt` (the guide's `CHOOSE_CHAMPIONSHIPS`). Custom points become a profile the league owns (the same places reuse it); the one they replace is removed when nothing else names it. 422 `CUP_CUSTOM_POINTS_INVALID`, naming `customPoints`, for a place that earns more than the one above it; 422 `POINTS_PROFILE_NOT_ALLOWED`, naming `platformPointsProfileId`, for a profile that is not a platform one; 422 `CHAMPIONSHIP_PROFILE_NOT_FOUND`. Read-only while inactive (409 `LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE`). Open cups and the open championship year rescore at once; crowned cups and closed years keep the profiles they froze |
| Change the league's plan | `commissioner` | A3 · `updateLeaguePlan`, `PUT /leagues/:id/plan` (#945): moves the league to any of the four plans (`FREE`, `PRO`, `PREMIUM`, `PLATINUM`), free and at once; a root admin outside the league may too. A plan whose `commissionerSelectable` is false (Platinum, #986) only a root admin may pick: 422 `LEAGUE_PLAN_NOT_AVAILABLE` for a commissioner. Every change writes one `league_plan_changes` row (from, to, who, when, `changeReason` `CHOSEN`); choosing the plan the league is already on writes nothing. Read-only while inactive (409 `LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE`). Every league read carries `planEntitlements`: the plan, its caps and features, each feature it lacks with the lowest plan that unlocks it (`lockedFeatures`), and the plan that brings the favorite-sport emails (`favoriteSportEmailsUnlockedBy`, null when it has one) (#4510); the app shows the plan's name to commissioners only |
| List the plans | `public` | `listLeaguePlans`, `GET /plans` (#945, public since #971): every plan's caps and features, lowest first, from `PLAN_CONFIG`, with its kind of price (`pricing`) and what it adds to the plan below it (`adds`) (#4510), and none of the facts only a league's own plan has, for the public Plans page (`/plans`) and the commissioner's comparison table; Platinum has every feature, and `commissionerSelectable` says whether commissioners may pick the plan yet. It also carries `previewPlan` and `previewPeriodMonths`: the plan every new league is gifted (Premium, the `leagues.plan` default) and for how many months (#986). `previewPlan` is null while no preview is offered, and the Plans page then shows no offer and tints no column (#1614). From `BILLING_CONFIG`, `paymentsEnabled` and each plan's `expansionPrices` (#973) |
| Save a league's plan and preview end together | `rootAdmin` | `updateCustomerLeaguePlan`, `PUT /leagues/:id/customer-plan` (#3132): the one save of Customers › Leagues. Sends `plan` and `extendRenewalMonths`, each optional, and runs the plan change (as `updateLeaguePlan`, any plan) and then the extension in one transaction, so a refused part leaves the league as it was. A `plan` below the gifted plan sent with an extension is refused with 422 `LEAGUE_PLAN_BELOW_PREVIEW` on the field `plan`, since the extension would move the league off it (#4617). Answers the league as the save leaves it. The extension (#986): every league starts on the gifted plan (`previewPlan`) until `planRenewsAt`, six months after signup, and this moves the date to `extendRenewalMonths` (1 to 24) from now, in an inactive league too; a later date is kept. Each move writes one `league_plan_renewal_changes` row (from, to, who, when). A league below the gifted plan, whatever moved it there, moves up to it even when its later date is kept, logged as a `league_plan_changes` row by the root admin with `changeReason` `GIFT_RESTORED`; one at or above it keeps its plan (#1026, #2417). The change log is never read to decide. Every league read answers `giftEndsAt`: its `planRenewsAt` while the gift runs (date ahead and on the gifted plan), else null, and the web's Plan page shows that answer |
| Extend every running Premium preview period | `rootAdmin` | `extendRunningPlanRenewals`, `POST /leagues/plan-renewals/extend` (#986): the same for every league still on the gift plan (Premium) whose `planRenewsAt` is still ahead and sooner than the new date (a league moved off it has no gift and is left alone, #2679), one log row each; returns how many moved and the date |
| Move ended preview periods to Free | system | `LeaguePlanService.moveEndedToFree`, run by the `MOVE_ENDED_PLANS_TO_FREE` job, which the plan preview notices' sweep (`PLAN_PREVIEW_NOTICES`, a clock-driven email sweep) queues every five minutes while any league's preview has ended (#986, #3415): every league not on Free whose `planRenewsAt` has passed moves to `FREE`, with no grace period, each writing one `league_plan_changes` row with no changer and `changeReason` `PREVIEW_ENDED`. Rows are locked first (`FOR UPDATE`), so an extension committing meanwhile keeps the league on its plan. Its commissioners were reminded 30, 7 and 1 days before (`LEAGUE_PLAN_PREVIEW_ENDING`, `docs/EMAIL-DELIVERY.md`) |
| Update event email settings | `commissioner` | A3 · `updateLeagueEventEmailSettings`, `PUT /leagues/:id/event-email-settings` (#851, #2709): replaces the league's favorite sport leagues (`favoriteSportLeagueIds`, each saved once, at most 200; `[]`, the default, has no favorites) and its delivery, and answers the league with the favorites as saved. A favorite whose sport league is turned off sleeps (#4267): no read answers it, the emails go as if it were not there, no save drops it, and it is back once the sport league is on again. Commissioner event emails go for favorites only while the league has any. Turning the weekly digest on needs `EMAIL_EVENT_NOTICES` in the league's plan (403 `PLAN_FEATURE_NOT_INCLUDED`, #4123); `PER_EVENT`, or a digest the league already has, saves on every plan. An id that is not a sport league is refused (404 `SPORT_LEAGUE_NOT_FOUND`). Read-only while inactive (409 `LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE`) |
| Read League settings | `commissioner` | `getLeagueSettings`, `GET /leagues/:id/settings` (#4390, #2709): what the League settings pages show beyond the league itself: the active commissioners by id and name, in the order they joined, the sport leagues the favorites are chosen from (`choosableSportLeagues`: every one turned on, in the platform's sport league order, #4267), which of them are favorites, which the favorites form starts from, how many days ahead the "Coming up soon" email goes (`comingUpEmailLeadDays`, #4382), and `deleteRefusal`, why the league cannot be permanently deleted now, by the rule the delete refuses by (#4404). Favorites never restrict anything. Create contest's menu reads its own (`getCreateContestMenu`). Five statements |
| Read the setup guide | `commissioner` | A3 · `getLeagueSetupGuide`, `GET /leagues/:id/setup-guide` (#2705): the new league's steps, each worked out from its rows: `INVITE_MEMBERS` (a member beyond the first joined, an email invitation sent or a join link made, a link nobody has shared included), `CHOOSE_FAVORITES` (#2709: the league has a favorite sport league), `CHOOSE_CHAMPIONSHIPS` (#2667: the switches saved once, `setupGuideChampionshipsChosenAt`), `REVIEW_SETTINGS` (`setupGuideReviewedAt`) and `CREATE_CONTEST` (any contest, a Set up draft included, so the abandoned-draft sweep deleting it makes the step not done again); each done step names the fact that made it done (`doneBy`), never how many (#4106). `isShown` is false once every step is done, once dismissed, or while inactive; League Home shows the guide to commissioners only, from that answer. Three statements |
| Confirm settings / dismiss the setup guide | `commissioner` | A3 · `confirmLeagueSetupSettings`, `POST /leagues/:id/setup-guide/settings-confirmed`, and `dismissLeagueSetupGuide`, `POST /leagues/:id/setup-guide/dismiss` (#2705): each writes its league-wide timestamp once (a second commissioner's call keeps the first time; nothing reopens the guide) and answers the guide. Read-only while inactive (409 `LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE`). The migration dismissed the guide for every league that already had a contest |
| Activate / inactivate *(soft)* | `commissioner` | **A3** · `inactivateLeague`, `activateLeague` · `status` (`LEAGUE_STATUS_MOVES`). Each moves only from the status it starts from: a second inactivation answers 409 `LEAGUE_ALREADY_INACTIVE`, a second activation 409 `LEAGUE_ALREADY_ACTIVE`, also when another request's move landed between the check and the write (#3024) |
| Delete permanently *(hard)* | `commissioner` | A3 · `deleteInactiveLeague` — **gated: throws unless already inactive** (409 `LEAGUE_DELETE_REQUIRES_INACTIVE`, also when the league was activated between the check and the delete: the cascade re-reads the status under the league's row lock, #3024), and requires typing the `leagueCode` to confirm |

### LeagueMembership — the User↔League edge

Carries `role: COMMISSIONER \| MEMBER` and `status`. Unique on `(leagueId, userId)`.

| Operation | Role | Notes |
|---|---|---|
| Create | *(via invitation acceptance)* | Not a direct operation — see `LeagueInvitation` |
| Read list for a league | `member`, `commissioner` | **A4** · takes a league; this is how members see each other. Embeds a `MemberUserDto` (id and name) |
| Read one | `member`, `commissioner` | A4 |
| Change role | `commissioner` | **A3** |
| Remove | `commissioner`, `member:own` | Commissioner removes a member; a member leaves. **One operation, two callers** |

### Squad — a team within a league

Never a sports team. Unique on `(leagueId, name)`.

| Operation | Role | Notes |
|---|---|---|
| Create | `member`, `commissioner` | **A7** · creates the subject's squad plus their `SquadMembership`; a commissioner may do this on a member's behalf |
| Read one | `member`, `commissioner` | **A4** · peers readable. Each owner (`SquadOwnerDto`) carries their `leagueRole` in the squad's league (#1202), so a team page marks a commissioner owner without reading the roster. Active owners only (#4390); `changeRefusal` says why the team takes no changes (#4384), and `hasCommissioner` whether an owner is a commissioner |
| List for a league | `member`, `commissioner` | **A4** · takes a league; owners carry `leagueRole` as above |
| Update name, icon | `member:own`, `commissioner` | **A5 + A7** · `updateLeagueSquad`. An inactive team is refused with 409 `SQUAD_INACTIVE` (#4384), the reason every read of the team gives as `changeRefusal` |
| Inactivate *(soft)* | `commissioner` | `inactivateSquad` · `status` `INACTIVE` (`SQUAD_STATUS_MOVES`). The normal path. A team also goes inactive when its last owner leaves, and active again when an owner is seated on it; its seats and its status take the team's row lock, so no seat begins on a team going inactive, and an invitation that would seat an owner on an inactive team answers 409 `SQUAD_INACTIVE` (#3024). Ends every owner's league membership, so it is league administration, not an owner's button (#219). Undone by inviting an owner back |
| Delete permanently *(hard)* | `rootAdmin` | `deleteInactiveSquad` (#292) — **gated: throws unless already inactive** (409 `SQUAD_DELETE_REQUIRES_INACTIVE`, also when an owner was seated on it between the check and the delete: the cascade re-reads the status under the team's row lock), and refused for a squad with a place in a `COMPLETED` contest (409 `SQUAD_DELETE_HAS_RESULTS`, #841), or that any closed championship year or crowned cup names, one that only entered a contest there included (#4017), whose results cups and championships keep; it stays inactive instead. Otherwise cascades to its entries, picks, owner invitations and memberships. QA-residue cleanup. See the note below |

### SquadMembership — the User↔Squad edge, and ownership

**Membership and ownership are the same thing.** No role column: every member of a squad
is an owner of it. Unique on `(squadId, userId)` *and* on `(leagueId, userId)` — **a user
belongs to at most one squad per league.**

| Operation | Role | Notes |
|---|---|---|
| Create | *(via invitation acceptance)* | See `SquadOwnerInvitation` |
| Read list for a squad | `member`, `commissioner` | **A4** · embeds a `MemberUserDto` (id and name) |
| Remove | `member:own`, `commissioner` | **A5 + A7** · leaving your squad and being removed are **one operation** |
| Replace | `commissioner` | **A7** · swap one owner for another; see `replacementForUserId` on the invitation |

### LeagueInvitation

Two kinds on one entity, discriminated by `inviteType`: an email invite, and a reusable
link with `maxUses` / `currentUses`.

| Operation | Role | Notes |
|---|---|---|
| Send email invitations | `commissioner` | |
| Generate invite link | `commissioner` | |
| List for a league | `commissioner` | |
| Preview by code | `authenticated` | The invitee has no membership yet, so this cannot require one |
| Accept | `authenticated` | Creates the `LeagueMembership` |
| Revoke | `commissioner` | |

### SquadOwnerInvitation

| Operation | Role | Notes |
|---|---|---|
| Create | `member:own`, `commissioner` | A squad member invites a co-owner to **their own** squad; a commissioner may invite to any squad in the league |
| List for a league | `member:own`, `commissioner` | |
| Preview by code | `authenticated` | Same reasoning as league invitations |
| Accept | `authenticated` | Creates the `SquadMembership`. Subject to one-squad-per-league |
| Revoke | `member:own`, `commissioner` | |

## Events and participants (the cross-sport core)

Cluster: `Sport`, `SportLeague`, `SportEvent`, `SportEventRound`,
`SportEventParticipant`, `SportEventParticipantStanding`,
`SportEventSlotTier`, `SportEventSlotParticipantValuation`, `SportEventRoundMatch`, `SportLeagueParticipant`,
`SportLeagueParticipantProviderMapping`. A `SportLeagueParticipant` belongs to one `SportLeague` (#1853).
The tree is `SportLeague → SportLeagueSeason → SportEvent`: an event sits in one of its
league's Seasons (#2003), and plays the Season slots its event slots name (#2010; the series
an event was once an edition of went in #2010).

**Every object in this cluster is global (A11).** No row here belongs to a user, league or
squad, so A1–A7 do not apply: reads are `authenticated`, writes are `rootAdmin`. The one
exception is a read that exposes operational detail — it still returns the canonical object,
with the admin-only fields annotated in the DTO rather than stripped (rule 4, §13).

**Sport is established once, then inherited** (stage 2, decision 5). Selecting a
`SportLeague` fixes the sport; a Season, an event, a roster or a participant is reached
through that parent, so none of their operations takes a sport filter. Only the
sport-league list, and the event list — which is the member's entry point and has no
parent — take one.

**`SportLeague` is never abbreviated to "league"** (decision 6). `League` is the product's
pool of players; `SportLeague` is the PGA Tour or the NFL.

**One guard for every write** (#236). Each write on these objects declares `ROOT_ADMIN` access, which the
auth guard decides (`plugins/auth-guard.ts`, #3161): 403 `ROOT_ADMIN_ACCESS_REQUIRED` from the
access-token claim (A10). It runs at `onRequest`, before validation, so a non-admin never learns
an operation's shape from a 400 — the answer the `/admin` routes these replaced gave too.

### Sport

| Operation | Role | Notes |
|---|---|---|
| List | `authenticated` | `listSports`. Rows are seeded with the platform; there is no create operation. The port is `SportRepository` |

### SportLeague

| Operation | Role | Notes |
|---|---|---|
| List | `public` | `listSportLeagues` takes the sport — the one list that does — and `isActive`. Each row carries its sport, its `name` (always naming the sport, "NCAA Men's Basketball"), its `displayOrder` (its place among its sport's leagues, major professional leagues first; reference data), its participant and event counts, its `timeZone`, its `currentSeasonId` and the contest types its active templates offer (`contestTypes`). The contest types pages read a sport's formats from their own reads (`getHowToPlayCatalog`, `getContestTypesCatalog`), not from here (#3982). Public (see A11) |
| Read one's settings | `rootAdmin` | `getSportLeagueSettings`, `GET /sport-leagues/:id/settings` (#4022): whether it is on, its automatic release window and the profiles its settings dialog shows. Its own row alone, no counts and no contest types. `updateSportLeague` answers the same shape. There is no read of the whole league: a page that needs one fact of it carries that fact on its own read, as `listUpcomingStarts` carries each slot's league time zone. 404 `SPORT_LEAGUE_NOT_FOUND` |
| Update | `rootAdmin` | There is no create (#2075): every sport league is added by migration (the `add-sport` skill), with its Seasons, its `participantType` and `scoringFamily` (#2001, fixed; a reference-data test checks each seeded league's pair against its sport's tournament format, #2083), and the tier and pricing profiles it names (`platformTierProfileId`, #1844; `pricingProfile`, a profile's code, #4427). `updateSportLeague` moves either profile: 404 `PLATFORM_TIER_PROFILE_NOT_FOUND` for an unknown tier profile (an unknown pricing profile's code is a 400 from the body's schema), a new pricing profile priced into the league's draft events by their next field sync, and 409 `PLATFORM_TIER_PROFILE_TIER_TOO_SMALL` for a tier profile that would leave a tier of a team playoff the league has a tiered setup for with fewer than four teams, every place in its field filled (#4367; `findThinPlayoffTier`). It moves the lock profile too (`platformLockProfileId`, #3080; the profiles are listed by `listPlatformLockProfiles`, `GET /lock-profiles`): 404 `PLATFORM_LOCK_PROFILE_NOT_FOUND`. A new lock profile answers `lockProfileChange`, `{ events, adminLocksMovedEarlier }`: the league's events not over whose locks the new profile moves, and how many root admins' hand-set locks it takes over because its start lock comes earlier, read once by `LockTimeService.lockProfileChange` with the lock rule the refresh uses. The save writes `SPORT_LEAGUE_LOCK_PROFILE_CHANGED` with those events, and its handler queues one `REFRESH_EVENT_DERIVATIONS` per event in the same insert, joining any that waits; each job reads the profile as it runs. Unchanged or omitted, `lockProfileChange` is null and nothing is queued. The browser journeys play in seeded leagues on their own test slots (#2004). `timeZone` (an IANA zone, 422 `TIME_ZONE_UNKNOWN` otherwise) is where its calendar weeks break |
| Delete | `rootAdmin` | `deleteSportLeague` (#1400) deletes a sport league nothing uses, and with it every league's favorite of it (`LeagueFavoriteSportLeague` cascades, #2709). 409 `SPORT_LEAGUE_IN_USE`, naming what still uses it, while it has an event in any year, a participant (#1853: delete them first), a contest setup, an event page offer, or a league's cup. One transaction locks the sport league and its series `FOR UPDATE` before counting, so a cup (which would cascade) or event made meanwhile is either counted or fails cleanly |
| List its Seasons | `authenticated` | `listSportLeagueSeasons`, `GET /sport-leagues/:id/seasons` (#2003): every Season, latest first, each with its name, `championshipYear`, span, whether it is current, each provider's id for it, and its phases and slots in play order, each phase with whether nothing of it is left to play (`isOver`, #3409) and each slot with what a root admin may do to it now: the status moves its event's route takes (`allowedStatusMoves`, none on a slot no event plays) and why its date window cannot be set (`windowRefusal`, #4053), neither once the championship year is closing. What the league page's Season tab lists and every Season picker offers, labelled by name and defaulting to the current Season. Seasons are unique on `(sportLeagueId, championshipYear)`; the ones up to the reset came by migration, and a root admin adds the next one (below). A constant number of queries however many Seasons and slots |
| Add its next Season | `rootAdmin` | `getNextSportLeagueSeasonProposal`, `GET /sport-leagues/:id/seasons/next-proposal`, prefills the form: the latest Season's championship year and dates moved on by the gap between the last two Seasons (nothing with fewer than two), with the latest name and provider season id shown for reference only; a name or id is never built from another. `createSportLeagueSeason`, `POST /sport-leagues/:id/seasons` (#1995), takes the admin's `name`, `championshipYear`, `startsAt`, `endsAt` and `providerSeasonId` at the league's selected provider mapping, and in one write copies the league's phases, competitions, a Season slot for every slot definition that mapping does not place by name (`NAME_PATTERN` slots are made by the sync as before), bracket seats and play-in links; it queues the events sync for the new Season (`SPORT_LEAGUE_SEASON_CREATED`) and sets `currentSeasonId` when the new Season is current by the one rule. A slot whose dates come from a `DATE_WINDOW` gets none until its window is entered (`SLOT_DATES_NEEDED`). Other provider mappings get no id for it: re-mapping onto another provider league raises a `REMAP_MAPPING_MISSING` ERROR for a Season it has no id for, which holds the switch until a root admin enters the id there (`addSportLeagueSeasonProviderId`, below). 404 `SPORT_LEAGUE_NOT_FOUND`; 409 `SPORT_LEAGUE_NOT_SYNCED`; 422 `SEASON_DATES_INVALID`, `SEASON_NOT_AFTER_LATEST`; 409 `PROVIDER_SEASON_ID_TAKEN`, `SEASON_EXISTS`. Logged with the admin's user id |
| Read or state a Season's schedule complete | `rootAdmin` | `getSportLeagueSeasonScheduleState`, `GET /sport-leagues/:id/seasons/:seasonId/schedule-state` (#2644): the Season's `scheduleState` (`COMPLETE`, `INCOMPLETE` or null while no source has said), the `adminOverrideId` of the root admin's entry holding it (null when the value, if any, is the feed's) and `completeConsequence`, what stating it complete would do (`openCupCount`, the Season's open all-slots cups in every league, and `unfinishedSlotCount`, its real slots neither completed nor cancelled), null when it is not offered. `setSportLeagueSeasonScheduleState`, `PUT` on the same path, takes `scheduleState: COMPLETE` (the only value an admin enters: undo is the override's Remove) and a `note`, writes it as a FILL `AdminOverride` (`SEASON_SCHEDULE_STATE`, keyed by the Season) under the Season's row lock, and answers the same consequence. The feed (the push provider's EVENTS document) is the other writer; nothing works the fact out from slots or dates. 404 `SPORT_LEAGUE_NOT_FOUND`, `SPORT_LEAGUE_SEASON_NOT_FOUND`; 409 `ADMIN_OVERRIDE_SAME_AS_FEED` when it is COMPLETE already, `SEASON_SCHEDULE_STATE_FED` when the feed states INCOMPLETE. Logged with the admin's user id |
| Enter a Season's id at another provider league | `rootAdmin` | `addSportLeagueSeasonProviderId`, `POST /sport-leagues/:id/seasons/:seasonId/provider-ids` (#2596), from the Season's dialog on the Season tab: takes a `providerLeagueId` the league is mapped to and the `providerSeasonId` that provider's feed names the Season by, entered and never derived, and writes it once. The form offers the provider leagues the league may re-map onto where the Season has no id yet. 404 `SPORT_LEAGUE_NOT_FOUND`, `SPORT_LEAGUE_SEASON_NOT_FOUND`, `PROVIDER_LEAGUE_NOT_FOUND` for one the league is not mapped to; 409 `PROVIDER_SEASON_ID_SET` when the Season has an id there, `PROVIDER_SEASON_ID_TAKEN` when another Season has that id there. Logged with the admin's user id |
| The current Season | (none) | `currentSeasonId` is never set by hand: the nightly cleanup's `currentSeasons` step recomputes it for every league from its Seasons (`currentSeasonOf`): the Season whose span holds now; between Seasons the next one once a slot has a synced event, otherwise the last one (#2003). It replaced the hand-set `currentEventYear`, its "make current" button and year clone |
| Choose the provider of a league's syncs, or turn them off | `rootAdmin` | `selectSyncProviders` (`PUT /sport-leagues/{id}/sync-providers`, #3288) with the provider league, or null for off, and optionally the `syncKinds` it is for (else every sync it offers, or every sync when turning off); the provider league is mapped to the league when it is not yet, and the league's mappings are kept. `previewSyncProviderChange` (`GET .../sync-providers/change`) answers the same check first. 404 `PROVIDER_LEAGUE_NOT_FOUND`; 422 `PROVIDER_SPORT_MISMATCH`, `SYNC_KIND_NOT_OFFERED`; 409 `PROVIDER_NOT_RUNNING`, `SYNC_PROVIDER_EVENTS_REQUIRED`, `SPORT_LEAGUE_NOT_SYNCED` (an active league losing its events provider); 409 `PROVIDER_SWITCH_NOT_READY` unless the preview is READY |
| List positions | `rootAdmin` | `listSportLeaguePositions`, `GET /sport-leagues/:sportLeagueId/positions` (#2001): every playing position of the league by display order, never paged, with whether its players can be picked into a field and each provider's codes for it. Positions and their codes are set by migration and never edited through the API (the NFL's QB, RB, WR and TE are field-eligible; FB, K and P are listed so the roster sync drops them). A fixed number of reads. 404 `SPORT_LEAGUE_NOT_FOUND` |
| List conferences | `rootAdmin` | `listSportLeagueConferences`, `GET /sport-leagues/:sportLeagueId/conferences` (#2052): every conference of the league by display order, never paged, each with its proper name, a plain-English description for agents and root admins, each provider's codes for it, and its divisions by display order with their own codes. A division code is read within its conference, so the NFL's `EAST` is two divisions. Conferences, divisions and their codes are set by migration and never edited through the API; the events sync places each team in one for the Season. The Structure tab's Conferences section lists them. A fixed number of reads however many conferences. 404 `SPORT_LEAGUE_NOT_FOUND` |

### PlatformTierProfile — `profiles`

A platform-level definition each sport league names one of (#1844; `rules/domain-model-concepts.md`
§2, "Platform definitions, league picks"). Mounted at `/api/v1/tier-profiles`; every operation is root admin only, and rate limited as every root
admin route is (A10).

The root admin edits them on Manage › Sports › Profiles (`/manage/sports/profiles`, #1849): a
grid, a row opening its dialog (see it, then Edit) with the sport leagues naming it,
New on the grid, and Delete in each row's menu, which shows the server's refusal while a league
names the profile.

| Operation | Role | Notes |
|---|---|---|
| List | `rootAdmin` | `listPlatformTierProfiles`: by name, each with `sportLeagueCount`, the leagues naming it (two reads however many profiles) |
| Create, update | `rootAdmin` | `createPlatformTierProfile`, `updatePlatformTierProfile` take the whole profile. 409 `…_NAME_TAKEN` for another profile's name; `lastTierMax` is part of the request only for a `CAPPED` last tier, and required there. 422 `PLATFORM_TIER_PROFILE_INVALID` when a ranges layout's ranges or sources cannot be used. An edit applies to every league naming the profile from then on; an event keeps the layout it was tiered with |
| Delete | `rootAdmin` | `deletePlatformTierProfile`. 409 `…_IN_USE` while any sport league names it |

### PricingProfileDefinition — `pricing-profiles`

How an event's field is priced for budget contests (#4427): the budget, the order of the field,
and the two values of the price bands (#4428): how much wider each band is than the one above, and
how far its middle price steps down. The profiles are definitions in `packages/shared/domain/static-data/`, not a table, so
nothing creates, edits or deletes one in the app; a root admin picks which one a league names in
the league's settings (`updateSportLeague`).

| Operation | Role | Notes |
|---|---|---|
| List | `rootAdmin` | `listPricingProfiles`, `GET /api/v1/pricing-profiles`: every profile with its facts, the default first. It reads no table |

### PlatformScoringProfile — `profiles`

The composites a player's Game is scored by (#2027): Redzone, Triple Threat, Power Play, Box
Score and Hat Trick, each a row of weights, `points` for every `perUnits` of a `SportStat` ("1
point per 10 passing yards"), in box score order. A migration seeds them and nothing in the app
edits them, since a weight change would change what every past score meant. Each sport league
names one or none (`platformScoringProfileId`, set through `updateSportLeague`; 404
`PLATFORM_SCORING_PROFILE_NOT_FOUND` for an unknown one), and a contest records the one it counts
(`Contest.platformScoringProfileId`). Mounted at `/api/v1/scoring-profiles`, root admin only,
with the root admin rate limit (A10). Manage › Sports › Profiles lists them in a read-only grid,
each row opening its view with the sport leagues naming it; the league's settings dialog picks
one, or None.

| Operation | Role | Notes |
|---|---|---|
| List | `rootAdmin` | `listPlatformScoringProfiles`: by code, each with its weights and `sportLeagueCount` (two reads however many profiles) |

A player's score in a Game, `SportEventRoundMatchGamePlayerScore`, is written by one writer,
`GamePlayerScoreService.scoreGames`: a box score write that changes a Game's stat rows scores those
Games in its own unit of work (#3118), under the league's profile and every profile a contest not
yet final covering the Game's slot names, replacing only those rows, so a Game's points never lag
its box score. The `SCORE_GAME_PLAYERS` job runs the same scoring only for a rating run's Games
scored under an older composite; one such job waits per event and set of Games (its dedupe key
hashes the Games, #2808). The sum is taken in whole numbers and rounded down once per Game; scores are keyed by
player and Game, so a card over several slots of one event sums by player
(`docs/BACKGROUND-JOBS.md`). A scoring that would write the rows the Games already hold, and marks
no Game final for the first time, writes nothing and queues no rebuild or rating (#2809), so a
retry or a second job for the same Games changes nothing.

A contest scored by `COMPOSITE_TOTAL` (the Clutch Card, #2030) ranks each picked player by these
rows summed: under the contest's own `platformScoringProfileId`, over every Game of the event in
the Season slots it covers, read for the whole field in one statement
(`GamePlayerScoreRepository.findCompositeTotals`). A player no covered Game has scored yet is
unscored. The live leaderboard and settlement both score here (`scoreContestField`), and the
opened row's pick block for it is `composite`: the Games counted and their stat line: each stat the contest's profile weights, its stored box-score values of the same Games summed, in the profile's order, with the points it earns under its weight (`weightedStatPoints`, unrounded; a Game's score rounds down once, so the line can sum a little above the points). A stat the profile does not weight is left out, so the web app shows the line as given. It is read with the totals, one more statement however many players. Its rows are laid out as a field's whatever the event's family, since it ranks players, not the event's teams. Its
field is the event's player rows, valued in the player set of its first covered slot holding one,
so its lineup size counts that set's tiers.

### PlatformRatingProfile — `profiles`

How a player is rated (#2028): the average of their scores under the league's composite in their
team's latest `gamesCounted` completed Games (a Game they missed counts 0), the lowest
`lowestDropped` dropped, and a team's short history filled with `baselineFillPercent` of the
position's `baselineRating`. A migration seeds STANDARD (4 Games, 1 dropped, 100%); the root admin
edits a profile's three numbers, never its code. Each sport league names one or none
(`platformRatingProfileId`, through `updateSportLeague`; 404 `PLATFORM_RATING_PROFILE_NOT_FOUND`
for an unknown one). A league that offers a player-pick contest names a player tier profile too
(`playerPlatformTierProfileId`, #2030): its player sets are laid out by it, so its first source
must be RATING (422 `PLAYER_TIER_PROFILE_NOT_BY_RATING`). While one of a league's Clutch Cards is
not yet finished, an edit that leaves the league no longer offering the Clutch Card (clearing its
scoring, rating or player tier profile) is refused with 409 `SPORT_LEAGUE_CLUTCH_CARD_RUNNING`
(#3520): its next round could neither rate nor tier the players. The edit and a new Clutch Card
both hold the sport league's row, so one waits for the other. The same Clutch Card holds the
league's box scores sync to a provider that sends player stats (#3536): a change of that sync to
a provider sending none, or turning it off, is BLOCKED with `CLUTCH_CARD_RUNNING` (409
`PROVIDER_SWITCH_NOT_READY`, the preview listing the cards as `strandedClutchCards`), and turning
a provider's player stats off while such a card reads them is 409 `PROVIDER_CLUTCH_CARD_RUNNING`. Mounted at `/api/v1/rating-profiles`, root admin only, with the root
admin rate limit (A10). Manage › Sports › Profiles lists them, each row opening its view and Edit.

| Operation | Role | Notes |
|---|---|---|
| List | `rootAdmin` | `listPlatformRatingProfiles`: by code, each with its `sportLeagueCount` (two reads however many profiles), and `numberRanges`, the range each number is held to |
| Update | `rootAdmin` | `updatePlatformRatingProfile`: the three numbers, the whole of them. 400 for a number out of its range; 422 `PLATFORM_RATING_PROFILE_INVALID` when `lowestDropped` is not below `gamesCounted`. The next rating run reads them |

A player's rating is stored on their roster row with the Season slot it is as of, written by one
writer, the `RATE_LEAGUE_PLAYERS` job (`docs/BACKGROUND-JOBS.md`). Every reader takes the stored
value: the League page's Participants grid, and a field ordered by `RATING` (a tier or pricing
profile's source), whose row takes the price source `AUTO_RATING`. A team with a completed Game
that has no box score raises a `PLAYER_RATING_HISTORY_MISSING` warning keyed by the team, whose
Re-run (`rerunProviderSyncFindingRatings`) queues the league's rating again; the run resolves it
once the Game has stats.

### A sport league's participants and their ranks

A participant belongs to one sport league (#1853), its `sportLeagueId`; the sport is the league's.
The participant's `ranking` is its rank in that league, not a world ranking.

| Operation | Role | Notes |
|---|---|---|
| List for a sport league | `authenticated` | `listSportLeagueParticipants`: best rank first, unranked last, then by name |
| Update rankings | `rootAdmin` | One write for the set, all or none: every participant must be the league's |
| Edit or correct | `rootAdmin` | `updateParticipant`, `PATCH /participants/:id`. Short name and ranking are plain edits. A name (with its first and last names), nationality or status sent is a root admin's correction of what the feed writes (#3285): each changed one opens a `CORRECTION` `AdminOverride` (`PARTICIPANT_NAME`, `PARTICIPANT_NATIONALITY`, `PARTICIPANT_STATUS`, keyed by the participant) under the participant's row lock, held over the field, events and roster syncs until the feed agrees or the correction is removed. Needs a `note` (422 `ADMIN_OVERRIDE_NOTE_REQUIRED`); a note no override would keep, sent alone, beside only a short name or rank, or for a participant no feed writes, refuses the whole edit (422 `ADMIN_OVERRIDE_NOTE_UNUSED`, #4653); 409 `ADMIN_OVERRIDE_SAME_AS_FEED` when every value sent is the one it holds; 404 `PARTICIPANT_NOT_FOUND` |

The six golf-named roster operations these replace (`adminGetGolfLeagueRoster` and siblings)
are gone (#236).

### SportEvent

| Operation | Role | Notes |
|---|---|---|
| Find by a provider's id | `rootAdmin` | `findSportLeagueEventsAtProviderId`, `GET /events/at-provider-id?sportLeagueId=&providerCode=&externalId=` (#3974): the sport league's events that provider names by that id, each its `id` and `status` only, by start. How the test data sender finds the event a loaded document is for and whether it is still a draft to release. No screen calls it (`noScreen`) |
| Read one | `authenticated` | `getEvent`. A `DRAFT` event is 404 `EVENT_NOT_FOUND` to anyone but a root admin (#431). A root admin's read carries `adminCounts` (untiered, unpriced, empty tiers, contests across every league), counted for this one event only (#1198, #3974); `null` to anyone else. `lastAutoReleaseCheck` is the latest automatic release try as the sweep stored it (#1847, #1889): when, `RELEASED` or `HELD`, and the checks that held it, read off the row, never judged again; null until the first try and after a release by hand |
| Read an event's overview | `rootAdmin` | `getEventOverview`, `GET /events/:eventId/overview` (#1889): the Event page header and sync rows, by the League page's rules applied to one event. Its FIELD and SCORES syncs from the event's own latest runs (every row OFF for an event no provider syncs), its sync health, its SYNC and RELEASE issues, its release mode and date, the value that orders its active field for tiers and prices (`tierOrderBasis`, `tierOrderCoversField`), each field row's feed id and last time in the feed, and the path of the active event page with an offer on a slot definition the event plays (`eventPagePath`, `/play/<sport segment>/<sport league segment>/<page segment>`, the first by display order; null when none does). A fixed number of reads however large the field. 404 `EVENT_NOT_FOUND`; rate limited as every root admin route (A10) |
| List the contests on an event | `rootAdmin` | `listEventContests`, `GET /events/:eventId/contests` (#1889): every customer contest on the event across every league, newest first, unpaged, with its league (id, code for the contest's link, and name), contest template (null for one set up without), status and entry count, in one read however many. The root admin's Event page Contests tab reads it. 404 `EVENT_NOT_FOUND`; rate limited as every root admin route (A10) |
| Create a test slot | `rootAdmin` | `createTestSlot`, `POST /sport-leagues/:sportLeagueId/test-slots` (#2004): a labelled test slot of one of the league's slot definitions in its current Season, in that Season's phase for the definition, copying the definition's series format and pairing. QA only: the sync never reads or writes it, and a hand-made event is made on one. 404 `SPORT_LEAGUE_NOT_FOUND`, `SLOT_DEFINITION_NOT_FOUND` (a definition not the league's); 409 `SPORT_LEAGUE_HAS_NO_SEASON`; 422 `TEST_SLOT_ENDS_BEFORE_START`; 409 `TEST_SLOT_LABEL_TAKEN` for a label the Season already has on that definition. The Season list says which event covers each slot (`sportEventId`) |
| Delete a test slot | `rootAdmin` | `deleteTestSlot`, `DELETE /sport-leagues/:sportLeagueId/test-slots/:seasonSlotId` (#2075): removes, in one transaction, the slot and its event, and no participant: a participant is its league's, whatever loaded it (#3871); 204. 404 `SEASON_SLOT_NOT_FOUND` (another league's slot too); 422 `SEASON_SLOT_NOT_TEST` for a slot the sync keeps; 409 `EVENT_HAS_CONTESTS` while a contest is on its event. The journeys' teardown and the residue sweep use it |
| Update | `rootAdmin` | `updateEvent` edits any event, linked to a provider or not. On a synced sport league, the synced event creation sweep writes the provider's name, venue and dates (domain-model-concepts §1 *The sync owns events*, #1727): all four before play, name, venue and end while `IN_PROGRESS`, none once `COMPLETED` or `CANCELLED`; its moved start shifts the rounds and tells the leagues through the same event update an admin's edit uses. No other sync writes these fields (#435). A synced event's name and venue sent here are a root admin's correction of the feed's (#3285, `docs/LIVE-SPORTS-DATA-SYNC.md` *An event's own name and venue*): a `note` is required (422 `ADMIN_OVERRIDE_NOTE_REQUIRED`; a note sent where the edit records no override is 422 `ADMIN_OVERRIDE_NOTE_UNUSED`, #4653), each changed one opens an override the sync holds the feed's value against, a venue the feed sends none for is a fill, a cleared venue is 422 `ADMIN_OVERRIDE_REMOVE_TO_CLEAR`, and a name the event's competition or slot definition sets (`nameSetBy` on the root admin's event read) is 422 `EVENT_NAME_SET_BY_COMPETITION` or `EVENT_NAME_SET_BY_SLOT_DEFINITION`. Manage offers the name only where `nameSetBy` is `FEED` or `ADMIN`, and asks for the note when either changes. A test event's (`isTestData` true: on a test slot) are written as sent. Every event plays Season slots and takes its dates from them (#2004), so an edit carries no dates: only the sync moves them (#2625). The round schedule follows the edit: a new start date moves every round (start and end) by the same amount. An edit cannot change the rounds (#2008): a synced event's come from its feed's schedule, a test event's from its create |
| Delete | `rootAdmin` | 409 `EVENT_HAS_CONTESTS`. Deletes the event's rounds and tiers first — before #236 it failed on the foreign key for any event that had them |
| Release for contests | `rootAdmin` | `releaseEvent`, `POST /events/:eventId/release` (#431): `DRAFT` → `SCHEDULED`, the only way out of `DRAFT` apart from cancelling. 409 `SPORT_EVENT_NOT_DRAFT`. A late release is allowed (#2049): an event released after its first slot started serves only its slots still to start, and its status then follows its slots through the `refresh-released-event-status` job. With the event's automatic lifecycle off, that refresh holds, so it stays `SCHEDULED` until the lifecycle is switched on and the switch's catch-up moves it. 409 `SPORT_EVENT_NOT_READY` until the field is loaded, every active participant has a tier and a price (#93), and every tier has an active participant (the event's `adminCounts.emptyTierLabels` lists the tiers that do not: no entry could pick from them). The tier and price checks apply only to an event an active tiered or budget setup covers, by one of its slots (#2154): an event no such setup reaches, such as a bowl slate or a pick'em week, is released without them. A bracket event (#698) also needs its bracket: every side of every match names a team or is fed by an earlier match, every active team is in it, and no withdrawn team is. A reseeded round's empty sides wait for the round before's winners, so in each of its regions there is exactly one empty side per match of the round before that links nowhere (#731): one more is a bye team left out, one fewer a team too many, and the blocker names the round and region. An event whose Season's postseason has bracket seats (#2182) also needs every seat to hold a team once its field is loaded: `SEATS_FILLED` holds every release inside its sport league's automatic release window, whatever its slots' pairing (#3919), and is a warning that holds nothing before the window or in a league with automatic release off (#2049). A seated event's seeds are its seats', and every competition with a slot that pairs by seed (`RESEEDED`) has seats, so this is the one seed check. An event whose feed names how it is decided (`SportEvent.format`, #2430) is refused every release while its sport league's selected provider mapping does not score that format (`FORMAT_SCORED`, read from `SportLeagueProviderMappingScoredFormat`): a team stroke play tournament on a feed scored golfer by golfer is never released. Each check says which releases it holds (`holds`: `EVERY_RELEASE`, `AUTOMATIC_RELEASE` or `NOTHING`). Release locks the event's tiers and prices for good; rank, odds and withdrawals stay editable, and a participant added later stays untiered. The event's start time is the contest cutoff: no contest is created or opened after it. A root admin's read of one draft carries `releaseChecks`, every ready check with its value (#1823), and `releaseConsequence` (#3300): what the release will do (`eventBecomes`, `slotsToStart`, `slotsStarted`, `locksTiers`, `locksSeeds`, `undoable`), non-null exactly when the release is allowed, worked out by `SportEventService.releaseConsequenceOf` from what the read already holds. The release answers `{ eventId, consequence }`, the same object; the event as it stands after is read through `getEvent`, and the Release confirm words the consequence (`event-release-text.ts`); the automatic release also waits for rounds scheduled, every active participant linked to a synced event's provider and an active contest setup on its league, which this button does not |
| Automatic release | the hourly sweep | A synced `DRAFT` event inside its sport league's `autoReleaseDaysBeforeStart` window before its next slot to start (7 days by default; null turns it off; an event with no slot left to start is never in it, #2049) is tried each hour by a `RELEASE_SPORT_EVENT` job (`docs/BACKGROUND-JOBS.md`): every ready check passing releases it through `releaseEvent`'s path, any failing holds it as a draft; the job's result is every check and its value (#1823). A hold for the same failed checks as the stored one leaves no Activity row (#1865) |
| Set slot status | `rootAdmin` | `setEventSlotStatus` (`POST /events/:eventId/slots/:seasonSlotId/status`) sets one Season slot to a status its `allowedStatusMoves` lists (start, complete or cancel), records `statusSetAt` and `statusSetByUserId`, and moves the event to follow its slots, with its automatic lifecycle on or off; a draft stays a draft. Starting a test slot, or completing one before it started, starts it then (#3078): its posted start and its Games' kickoffs still ahead move to now in the same write, and its locks are worked out again in the request, so its contests go live at the passed lock; a synced slot's starts and locks are the feed's and do not move. What each move will do is answered before the confirm (#3300): `listEventSlotStatusMoves` (`GET /events/:eventId/slots/:seasonSlotId/status-moves`) gives one consequence per status in `allowedStatusMoves` (the contests a start takes live, the contests a complete or cancel settles and those that go Final with it, in how many leagues, whether the results are final, the status the event takes, and that it cannot be undone), and `setEventSlotStatus` answers that object, and only it, for the move it made, worked out by the same function inside the move's transaction (the event as it stands after is read through `getEvent`). There is no event transition: `/transition` was removed (#2013). Linking an event to a provider event by hand, and unlinking it, went in #2004: an event's provider ids are the sync's alone, and each event reads them back as `providerMappings` (provider code and name, and the id) |
| Finish a Season slot no event plays | `rootAdmin` | `setSeasonSlotStatus` (`POST /sport-leagues/:id/seasons/:seasonId/slots/:seasonSlotId/status`, #2644) completes or cancels a real Season slot the import made no event for (its provider event had started when the league was synced, no template lists it): nothing else moves its status, so every cup covering it would wait for good. The same guarded move as `setEventSlotStatus`, with `statusSetAt` and `statusSetByUserId`; its Season competition follows in the request, its contests settle, OPEN ones too, since no go-live job can take them live and the slot counts for nothing, as a cancelled one does (#3625), the cups it finishes crown, and its `SLOT_NOT_PLAYED` finding resolves in the write. `listSeasonSlotStatusMoves` (`GET` on `…/status-moves`) offers COMPLETED and CANCELLED only (`adminSlotStatusMoves` with `playedByEvent: false`: nothing starts such a slot), each with the contests its finish reaches and `eventMayStillBeMade` (true until the Season's schedule is stated complete, #3505: a finished slot takes no event, so one the feed lists later is not played and raises `EVENT_LISTED_FOR_FINISHED_SLOT`), and the move answers the same consequence. 404 `SEASON_SLOT_NOT_FOUND` for a slot not of the league's Season; 409 `SEASON_SLOT_HAS_EVENT` for a slot an event plays (its event's route is the way in), `SEASON_SLOT_STATUS_MOVE_NOT_ALLOWED` for a status not offered or a slot that moved meanwhile. No screen until #3504 |

### SportEventRound, SportEventSlotTier

Children of an event; always reached through it.

| Operation | Role | Notes |
|---|---|---|
| List for an event | `authenticated` | `listEventRounds` in `roundNumber` order; `listEventSlotTiers` (one slot's set, #2044) in `tierNumber` order. Every round is played in one of its event's slots (`SportEventRound.sportEventSlotId`, required, #2006) and carries it as `slot`: the Season slot, its definition's name, kind and week. Screens name a round by its slot (`roundLabels`: the slot's name, else its kind's or week's words), and rounds that share a slot (a golf tournament's four) by number. Each round carries where it stands, read off its results in two grouped reads and never stored (#1889, `roundProgressOf`): a round with matches is `COMPLETED` once every match is finished or cancelled and `IN_PROGRESS` once any has started; a round without (a golf round) is `COMPLETED` once some participant rounds are recorded and none is under way. `resultCount` counts the matches with a result or the finished participant rounds; `completedAt` is the latest result's time once the round is `COMPLETED` |
| List slot tiebreaker games | `rootAdmin` | `listEventSlotTiebreakers`, `GET /events/:eventId/slots/tiebreakers` (#2048): each slot of the event with its tiebreaker game, who chose it and when (null while the rule chose it), whether it can still change (`editable`: not once the slot's lock has passed, #3078), and every Game of the slot with whether a root admin can choose it now (`choosable`: the slot not locked, and the Game not cancelled, moved or started). 404 `EVENT_NOT_FOUND` |
| Choose a slot's tiebreaker game | `rootAdmin` | `chooseEventSlotTiebreakerGame`, `PUT /events/:eventId/slots/:seasonSlotId/tiebreaker-game` with `gameId` (#2048): keeps the choice with who made it and when (logged `events.slotTiebreaker.chosenByAdmin`), and the rule leaves it alone. Once the slot's lock passes the game is fixed, unless it is cancelled or moved out (#3078). The event's next board reads the choice (#3114). 404 `SEASON_SLOT_NOT_FOUND` for a slot the event does not cover; 422 `TIEBREAKER_GAME_NOT_IN_SLOT` for a game of another slot, `TIEBREAKER_GAME_NOT_ELIGIBLE` for one cancelled or moved; 409 `SEASON_SLOT_LOCK_PASSED` once the slot's lock has passed, and `TIEBREAKER_GAME_STARTED` once the slot's game, or the one asked for, has started |
| Set a Season slot's bracket seats | `rootAdmin` | `setSeasonSlotBracketSeats`, `PUT /events/season-slots/:seasonSlotId/bracket-seats` with `seats: [{ seatId, participantId }]` (#2182, #2053): sets seats of a postseason the feed sends no seed for, from the league's published bracket, all or none, before or after the postseason's event exists; read with `getSeasonSlotBracketSeats`, which lists every team of the Season and, on each seat, the teams it can take now (`choices`: its group's teams that hold no other seat, and its own; #3295), which the Seeds dialog offers. The read also draws the competition's bracket (`bracketGames`, #3407): which seats meet in each game of each round, each side's seed and team, the teams still playing for a seat a play-in fills, and the seat an admin may choose a team for (`choosableSeatId`); `bracketUnreadableSlot` names the slot whose seats make no bracket. A seat holds only a Season team (the seat's foreign key is the Season's team row), and a conference group's seat only a team of that conference. The seat is the seed's one home: where an event plays the slot, its field rows are read with their seats' seeds, so a team taken out of its seat loses its seed with no field write (10h.2c.5). Logged `events.seasonBracketSeats.set`. The `BRACKET_SEATS_EMPTY` finding resolves once no seat is empty; the bracket loads from the seats on the event's next field sync, and with no event yet the next events sync places the first round by the seats. 404 `SEASON_SLOT_NOT_FOUND`; 409 `SPORT_EVENT_BRACKET_LOCKED` once the event is released; 422 `BRACKET_SEAT_NOT_IN_SLOT`, `BRACKET_SEAT_TEAM_NOT_IN_SEASON`, `BRACKET_SEAT_TEAM_NOT_IN_GROUP`; 409 `BRACKET_SEAT_TEAM_TAKEN`, `BRACKET_SEAT_FED_BY_PLAY_IN` |
| Set a slot's date window | `rootAdmin` | `setSeasonSlotWindow`, `PATCH /events/season-slots/:seasonSlotId/window` with `startsAt`, `endsAt` (exclusive) and `status` (`TENTATIVE` or `CONFIRMED`) (#2149): sets the date window of a Season slot its league's selected provider places by date window (the Season read's `placedByWindow`; the rule is `placesByWindow` in `slot-matching.ts`), from the league's published schedule, the three parts written together. The next events sync places by it, and resolves the slot's `SLOT_DATES_NEEDED` once its window is confirmed; the write runs no sync. The Season tab's row menu offers it as Change window, held with its reason (`windowRefusal`) while the window cannot change. Logged `events.seasonSlotWindow.set`. 404 `SEASON_SLOT_NOT_FOUND`; 422 `SEASON_SLOT_TAKES_NO_WINDOW`, and 409 `SEASON_SLOT_WINDOW_LOCKED` once the slot has completed (the sync would re-place its played games); 422 `SEASON_SLOT_WINDOW_INVALID` when it does not end after it starts, `SEASON_SLOT_WINDOW_OVERLAPS` when it overlaps another window of the slot's competition (one ending as the next starts does not). The dialog reads and takes its times in the league's time zone |
| Confirm a slot's feed games | `rootAdmin` | `getSeasonSlotGames` and `setSeasonSlotGames`, `GET`/`PUT /events/season-slots/:seasonSlotId/games` (#2349, #2375): for a Season slot its provider places by confirmed games (a bowl or a conference title game; the Season slot read's `placedByConfirmedGames`, true where the league's selected mapping places the slot's definition `REST_OF_PHASE`), the Season's feed games with no place of their own, read from the provider now, each with the slot it is confirmed on and `proposed` when the slot's window holds its start; `confirmable` and `editable` (until the slot's event is released); and `findings`, the open sync findings these games settle (the Season's `GAMES_UNPLACED` and a `GAME_PLACEMENT_CONFLICT` on any listed game), one read whatever the count. The `PUT` takes `gameIds`, the slot keeps exactly those and a game confirmed on another slot moves here; it answers the same read. The Season tab's row menu offers Games on such a slot. 404 `SEASON_SLOT_NOT_FOUND`; 422 `SEASON_SLOT_TAKES_NO_CONFIRMED_GAMES`; 409 `SPORT_EVENT_GAMES_LOCKED`; 422 `SEASON_SLOT_GAME_NOT_IN_FEED` |
| Link a Season's play-in games | `rootAdmin` | `setSeasonSlotPlayInLinks`, `PUT /events/season-slots/:seasonSlotId/play-in-links` with `links: [{ matchNumber, outcome, toSeatId, toMatchNumber, toSideNumber }]` (10h.2f.2): replaces where a PLAY_IN Season slot's games send their winners (a main-round seat, which then holds no team of its own: the NCAA's First Four) and losers (a side of another game of the same slot), from the league's published bracket. Each link names exactly one target and a loser never goes to a seat. The bracket load lays the links onto the event's matches, and a correction re-applies them to the stored play-in matches while each changed match is undecided. A correction that changes which play-in teams a seat may hold voids every bracket pick of that seat (`PLAY_IN_LINK_CHANGED`), and the entry picks again. A linked seat is refused a team (`BRACKET_SEAT_FED_BY_PLAY_IN` on the seats PUT), no longer counts as empty once its play-in teams are seated, and gives them its seed. Read on the seats read's `playInLinks`. Logged `events.playInLinks.set`. 404 `SEASON_SLOT_NOT_FOUND`; 409 `SPORT_EVENT_BRACKET_LOCKED` when a released event has no stored match for a target; 409 `PLAY_IN_DECIDED`, `PLAY_IN_LINK_SEAT_TAKEN`, `PLAY_IN_LINK_SIDE_NOT_OPEN`; 422 `PLAY_IN_LINK_SLOT_NOT_PLAY_IN`, `PLAY_IN_LINK_TARGET_INVALID`, `PLAY_IN_LINK_LISTED_TWICE`, `PLAY_IN_LINK_MATCH_NOT_IN_SLOT`, `PLAY_IN_LINK_SEAT_NOT_MAIN_ROUND`, `PLAY_IN_LINK_TARGET_TAKEN`, `PLAY_IN_LINK_CYCLE` |
| Name a Season's seed groups | `rootAdmin` | `setSeasonSlotBracketSeats`, `PUT /events/season-slots/:seasonSlotId/bracket-seats` with `seedGroupNames: [{ seedGroupId, name }]` (10h.2f; one save with the seats since #3132, names written first, a refused part leaving nothing written): names each seed group of the slot's competition that takes a name each Season (`namedPerSeason`, a March Madness region) for the slot's Season, from the league's published bracket, all or none; `null` clears a name. Logged `events.seasonSeedGroupNames.set`. Allowed after release with no `seats` in the save, since a name is read, never copied: every match of the Season shows the new name at once. Read with `getSeasonSeedGroups`, `GET` the same slot plus `/seed-groups`, and on the seats read's `groups`. 404 `SEASON_SLOT_NOT_FOUND`; 422 `SEED_GROUP_LISTED_TWICE`, `SEED_GROUP_NOT_IN_COMPETITION`, `SEED_GROUP_NOT_NAMED_PER_SEASON` |
| Reschedule rounds | `rootAdmin` | `updateEventRounds` |
| Re-settle a slot | `rootAdmin` | `previewEventSlotResettle`, `GET /events/:eventId/slots/:seasonSlotId/resettle`, and `resettleEventSlot`, `POST` on the same path (18.B, domain-model-concepts §4 *Not in the model*): a result or a player's stats corrected after a slot `COMPLETED` is stored, settled results stay frozen, and a `RESULT_CHANGED_AFTER_SETTLEMENT`, `STATS_CHANGED_AFTER_SETTLEMENT` or `SLOT_CHANGED_AFTER_COMPLETED` finding names the slot. A `RESULT_CHANGED_AFTER_SETTLEMENT` or `STATS_CHANGED_AFTER_SETTLEMENT` also queues the slot's Re-settle by itself, half an hour out, and the root admins are emailed how it ended (#3060). The preview answers what the Re-settle will do (#3300): `consequence` counts the contests it settles again and the leagues they are in, by the filter the job lists them by (`resettleCandidatesWhere`, shared with `findCandidates`), and `canResettle`; it names no contest, changes nothing and costs a fixed number of reads. The POST answers the same `consequence` for what it queued, and the slot's id. The POST queues one `RESETTLE_SLOT_CONTESTS` job, recorded as the root admin who asked; the jobs' rows are the Re-settle's record, and no table of its own. That job queues one `RESETTLE_CONTEST` job per contest and one `CLOSE_RESETTLED_SLOT_FINDINGS` job. Each contest job settles its contest again through the one settlement path (`ContestSettlementService.resettleContest`; a squares contest on its game), completed ones included: the slot's frozen standings, the totals and the championship finishes are rewritten (each finish keeping when the contest first settled), and the contest stays `COMPLETED`. It sets `Contest.resettledAt` and writes `CONTEST_RESULTS_CORRECTED`: the commissioners' "Results corrected" email, sent at most once per contest, slot and US Eastern day (#3060). A contest already re-settled since the request is skipped. The close job looks every 5 minutes (an INFO wait, not an error) until every contest has been re-settled since the request, then resolves the slot's findings last seen before it; after 24 hours it gives up and leaves them open, so a Re-settle whose contest job failed for good is seen and can be asked for again. A Re-settle asked for while the slot's championship year was open and run once it has begun to close changes nothing (#4017); a correction's tells the root admins so by the email it always ends with. 404 `SEASON_SLOT_NOT_FOUND`; 409 `SEASON_SLOT_NOT_COMPLETED`, and `CHAMPIONSHIP_YEAR_CLOSED` once the slot's championship year is closing or settled. On Findings, each of the three kinds offers **Re-settle** (`ProviderSyncFindingAction.RESETTLE`, 18.B2): its confirm says what it will do in the preview's counts (`slot-resettle-text.ts`), and cannot be confirmed until that answer is in, on a failed read, or when `canResettle` is false. A finding that offers Re-settle carries `resettleQueuedAt`, when the slot's Re-settle waiting to run is due (null when none waits), read once for the whole list from the slot's one waiting job (`queuedResettlesOf`, the read the Re-settle's own answers use; #3088): the list, the finding and its Re-settle confirm say "Re-settle queued at …". It replaces Settle again (`rebuildEventLeaderboards`, retired): a settled contest changes only through Re-settle |
| Adjust a slot's or Game's lock | `rootAdmin` | `getSeasonSlotLockOptions` / `getGameLockOptions`, `GET /events/:eventId/slots/:seasonSlotId/lock` and `GET /events/:eventId/games/:gameId/lock` (#3080, epic #3074 §2d): the row's lock, why it cannot be set by hand now (`adjustRefusal`: `LOCK_NOT_TAKEN` for a cancelled slot or a Game cancelled or moved, `LOCK_PASSED`), `latestLocksAt` (the lock its fed start gives, the latest time a set may take; null when no start is fed), and the clear's refusal or `consequence`, each worked out by the same functions the actions take; the set answers its own consequence. It takes no query parameter: reading a set's consequence for a chosen time before the confirm comes with the web dialog that sends it (#3080). A consequence is `toldOfMove`: the open and live contests whose entries or picks close at another time, and their leagues, counted by the lock-moved notice's own rule. `setSeasonSlotLock` / `setGameLock` (`PUT` on the same path, `locksAt`) set an ADMIN lock: a time still ahead (422 `LOCK_NOT_AHEAD`) and no later than the lock its fed start gives (422 `LOCK_AFTER_START`, since that earlier lock would win at the next refresh), while it has not passed (409 `LOCK_PASSED`). A Game's lock moves its slot's with it, as a fed lock, so the slot keeps following its Games. `clearSeasonSlotLock` / `clearGameLock` (`DELETE`) put the computed lock back: 409 `LOCK_NOT_SET_BY_ADMIN`, `LOCK_NOT_COMPUTED` when nothing dates the row. Both take the event's row lock before they read, as the lock refresh does, write through `LockTimeService` with `CONTEST_LOCKS_MOVED` (the lock-moved email), which raises the event's `scheduleVersion` so its contests' next boards are new ones (#3114), answer `{ sportEventId, consequence }`, and log `events.lock.setByHand` with the admin's user id and the lock before and after (there is no root-admin activity table). 404 `EVENT_NOT_FOUND`, `LOCK_SLOT_NOT_FOUND`, `LOCK_GAME_NOT_FOUND`. Upcoming starts offers `ADJUST_LOCK` on a row whose lock can be set by hand, with its `locksAt` and `lockSource` |
| Replace tiers | `rootAdmin` | `replaceEventSlotTiers`: a slot's optional override of the tiers it copied from its sport league's tier profile (the Event page's ⚙ › *Edit tiers*, on the tier-set slot). It then places the field in the new tiers, as `autoAssignEventSlotTiers` does, in a second write that the next auto-assign or field sync repeats should it fail. A participant placed by hand (an admin override, #3287) keeps its tier; one whose tier the replace removes has that override closed as released by the admin and is placed with the field. `previewEventSlotTiersReplace` (`GET …/tiers/replace-preview?tierKeys=`) answers, before the save, which hand placements a list of tier keys would end; 409 `SPORT_EVENT_TIERS_LOCKED` once the set is locked |

### SportEventParticipant — the Participant↔SportEvent edge

Carries `ranking` (the rank that applied at this event), `seedNumber`, `oddsToWin`, and a
`status`: `ACTIVE` while it competes, or `WITHDRAWN`, `ELIMINATED` (a missed cut or a knock-out)
or `DISQUALIFIED` once it is out (#2184).

| Operation | Role | Notes |
|---|---|---|
| List for an event | `root admin` | `listEventParticipants`. The field's competitors: a player row (#2025) is never listed. Embeds the canonical `SportLeagueParticipant`, the valuation, the standing and each round, with their golf rows, and a race's result (`race`). It serves the root admin's field tab. A member's screen reads `listEventFieldTeams` or `listEventSlotParticipants` instead (#3985). The field is one repository call (`findFieldForEvent`, #1163): every row with its participant, valuations, standing and golf rounds or race result, whatever the event's scoring family; never a head-to-head game, which is the event's to read (#3985). It is read each time it is asked for (#4049), so a write shows on the next read. A write to one row (a golf score correction) answers with that row alone |
| Name an event's teams | `authenticated` | `listEventFieldTeams` (#3985): each row's id and who it is, by name, for a member's screen that shows names (the survivor pick, the squares game choices). No valuation, seed, standing or result |
| Label an event's matches | `root admin` | `listEventBracketTeams` (#3985): each team's field row id, name and seed, in seed order, for the root admin's matches card and slot dialog (`findBracketTeams`). No valuation, standing or result |
| Score or settle | service | `EventFieldReader`, one read per question (#3985): `scoringField` and `scoringPlayers` (standing and own results, no price or tier) for settling and for a leaderboard's events not shown, `leaderboardField` and `leaderboardPlayers` for the event a leaderboard shows, `bracketTeams` for a bracket's picks, `roundProgress` for the standings emails' last finished round |
| List player rows | `rootAdmin` | `listEventPlayerField`, `GET /events/:eventId/player-field` (#2025): the players of the field teams, active and withdrawn, each with its team row, the team's name and the player's position code in the event's Season (from the roster row; null when the roster no longer lists them), by team name then player name, never paged. The Field tab's Players view. A fixed number of reads. 404 `EVENT_NOT_FOUND` |
| Edit, remove | `rootAdmin` | `updateEventParticipants` (`tierKey` included, until release; a price is worked out, never entered (#4428): a `tierKey` moves the row last into that tier as a manual tier, after the highest place held there, in the same transaction as the rest of the save, 422 `UNKNOWN_TIER_KEY` for a tier the event lacks; 409 `SPORT_EVENT_TIERS_LOCKED` after; on a released bracket event a changed seed is 409 `SPORT_EVENT_SEEDS_LOCKED`, and a provider sync keeps the stored seed), `removeEventParticipant` — 409 `EVENT_PARTICIPANT_HAS_PICKS` once a contest entry picked it, 409 `EVENT_PARTICIPANT_IN_BRACKET` while a match names it. The grid's save sets no status: one that sends a `status` is refused with 400. A row's status is set through its own route (#3300): `listEventParticipantAdminActions`, `GET /events/:eventId/participants/:sportEventParticipantId/admin-actions`, answers every root admin action on the row: one `noteRequired` for both of its writes, what an entry of its ranking, seed and odds may do (`entries`, #3894, by the save's own refusals), and each status the row may move to (`SPORT_EVENT_PARTICIPANT_STATUS_MOVES`) with what the move will do (`toStatus`, `boardsShowingIt`: the active and final contests on the event and their leagues, whose next board shows the move (`ContestRepository.countOnEvent`, #3114), `undoable`), and `setEventParticipantStatus`, `POST …/:sportEventParticipantId/status` with `{ toStatus, note }`, writes it through the field row's status owner and answers `{ sportEventParticipantId, consequence }`, the same object, or a null consequence when the row already had that status. 404 `EVENT_PARTICIPANT_NOT_FOUND` for a row not on the event. Both write routes take a `note` (#3286), required on every event, test events included (422 `ADMIN_OVERRIDE_NOTE_REQUIRED`, #3870; a note on a write that records no override, a move to the status the row holds included, is 422 `ADMIN_OVERRIDE_NOTE_UNUSED`, #4653): a status move is an admin override CORRECTION the feed's sync holds its differing status against, and a ranking, seed or odds the feed does not state is a FILL its first value replaces (409 `FIELD_ROW_VALUE_FROM_FEED` for one it states, 422 `ADMIN_OVERRIDE_REMOVE_TO_CLEAR` to clear one). The status moves offered leave out the move back to the status that removing the row's standing override writes, which is that removal's (409 `ADMIN_OVERRIDE_REMOVE_TO_RESTORE` if sent). On a draft, a status change or a change of a seated event's teams also writes the field's player rows from the event Season's roster (`writePlayerFieldRows`, #2031), as the field sync does, when the league has an active player-pick template |
| No upload | — | The field upload and the league's ranking upload are gone (#2008): rankings, seeds and odds come from the feed, and a hand correction goes through the grid save. Rows never match a participant by name (#2114). In the grid save, `ranking` and `seedNumber` are whole numbers from 1 to 2,147,483,647 (the 32-bit columns' limit); anything else is a 400 validation error (#437) |
| Refresh from the provider | `rootAdmin` | `refreshEventParticipants` queues a provider sync (202), which writes each golfer's ranking from the provider's field onto the event participant (#384) |

**Golf surfaces render `ELIMINATED` as "Cut"** (decision 1). That is a display mapping, not
a stored value: `enumLabel` in the contract package, given the sport, used by every surface
that shows the status.

### SportEventRoundMatch — a bracket event's games, or a week's

The matches of an event that plays matches: one of its slots' match format is `HEAD_TO_HEAD` (`eventPlaysMatches`, #698, #2008; the API's `playsMatches`). An NFL week's games are matches that form no bracket. Each
names its round, its home and away field rows, the match and side its winner advances to, and
the seed group it is played in (`seedGroupId`, a region, conference or draw quarter of the event's
competition, null for none; 10h.2f). The API gives the group's `seedGroupCode` and `seedGroupName`,
its name this Season where the group takes one (a March Madness region, set on the Season slot's
seeds: `seedGroupNames` on `PUT /api/v1/events/season-slots/:seasonSlotId/bracket-seats`), else its own; a seated event's release check
`SEATS_FILLED` waits for every such name;
the database refuses a match feeding itself, two matches feeding one side, a winner on a match
that is not `COMPLETED`, and a field row's delete while a match names it.

**Results come from documents (#2074, #3290, domain-model-concepts §4 *Not in the model*).** Results,
pairings and scores come from the feed, or on a test event from the `TEST_DATA` provider's
loaded documents; there is no admin write of a whole bracket, a match's teams or a match's
result. A root admin corrects one fact through its entry below (a side's line, a game's status, a
kickoff, a box score line), as an override on a fed fact. Reads, the previews and the reseed
proposal stay open on any event.

| Operation | Role | Notes |
|---|---|---|
| Read the event's games | `authenticated` | `getEventSchedule`, `GET /events/:eventId/schedule`, in round, then match-number order: rounds, teams, status, starts, where each side plays and who won, and no score (#4177). Each match's `completedAt` is when its result was last recorded (#1889): set by every `COMPLETED` result, a correction included, and cleared by a cancel. It is read from the match's Games, the latest of their completion times once the match is `COMPLETED`, and so is `isNeutralSite`, true when every Game is at a neutral site (#2047): a match stores neither. A `DRAFT` event is 404 `EVENT_NOT_FOUND` to anyone but a root admin. 422 `SPORT_EVENT_NOT_BRACKET` for a sport that plays none |
| Read one game's score | `authenticated` | `getGameResult`, `GET /events/:eventId/games/:gameId/result` (#4177): each side's score, shoot-out and running period scores in one Game, read when a screen opens it. Access and refusals are the schedule's; 404 `BRACKET_MATCH_NOT_FOUND` for a Game that is not the event's |
| Read a match's or a round's results with their sources | `rootAdmin` | `getEventMatchResults`, `GET /events/:eventId/matches/:matchId/results` (every Game of a head-to-head match, its kickoff, status and each side's score, with the score by period where the slot's games keep one), and `getEventRoundResults`, `GET /events/:eventId/rounds/:roundNumber/results` (the one Game of a round the whole field plays, every competitor's result by finishing place, then score to par, then name; no Game before the round is played) (#3284). Each value carries its `source` (`FEED`, `ADMIN`, or null where there is no value), the admin's standing override (who, when, the note, and the feed's value it holds out), and `entryRefusal`: the code the entry would be refused with now whatever value is typed, or null. The write still refuses what depends on the value or its note. A round of the field is called off with `callOffEventRound`, so its status takes no entry. 404 `EVENT_NOT_FOUND`, `BRACKET_MATCH_NOT_FOUND`, `ROUND_NOT_FOUND` |
| Set a game's spread | `rootAdmin` | `setMatchSpread` by round and match number (`PUT /events/:eventId/bracket/rounds/:roundNumber/matches/:matchNumber/spread`, #720, #3673), the one writer of a spread, on any event (loaded from documents, synced or built by hand) and in every league the same way. Side 1's spread in half points from -99.5 to 99.5 (400 otherwise), null to clear. No feed of ours sends a spread, so the value sent is the value: a plain entry, with no override and no note. It changes freely until release, and after it only while no entry has picked the game (409 `MATCH_SPREAD_LOCKED`) and never back to none (409 `MATCH_SPREAD_REQUIRED`); the same spread sent again changes nothing. 404 `BRACKET_MATCH_NOT_FOUND` |
| Enter a side's line | `rootAdmin` | `saveGameSideLine`, `PUT /events/:eventId/games/:gameId/sides/:sideNumber/line` (#3284, replacing the per-period route of #772): one side of one Game, its periods of play (`periodScores`, each `REGULAR` or `OVERTIME` with its number and the side's own points in it, the whole set replacing what the side holds, an empty set clearing it), its `final` (score and shoot-out kicks), or both, with one `note`. Each left out keeps what is stored. Nothing is worked out from another value: a final the periods do not add up to is saved as sent. On any released event, a synced one included: there each value sent opens its own `AdminOverride` on the side's Game result (`GAME_PERIOD_SCORES`, `GAME_SIDE_SCORE`), the note required (422 `ADMIN_OVERRIDE_NOTE_REQUIRED`), and a value the side already holds refuses the whole line (409 `ADMIN_OVERRIDE_SAME_AS_FEED`). A test event's line is its own data, no note needed. The final of a decided single game goes in as its result (the winner the scores name); any other final is the Game's score. A series Game's final counts the series again from its Games, the same count the score sync uses: a series it decides, or whose winner it changes, takes that result in the same write (422 `MATCH_RESULT_INVALID` where the series would hold more decided games than it can, 409 `SERIES_RESULT_REOPENS` where a decided series would be left with no winner). Squares pools read the periods (#711). 400 `BAD_REQUEST` for a line that sends neither; 404 `BRACKET_MATCH_NOT_FOUND` for no such Game or side; 409 `SPORT_EVENT_NOT_RELEASED` for a draft; 409 `MATCH_CANCELLED` for a cancelled game; 409 `GAME_NOT_UNDER_WAY` for a final on a Game not yet played; 422 `MATCH_PERIOD_INVALID` for a game whose slot keeps no score by period, a period of regulation past its count, a period sent twice, a shoot-out among the periods, or periods on a walkover; 409 `MATCH_SIDES_NOT_SET` while a side waits for its team |
| Enter a Season slot's missing start | `rootAdmin` | `previewSeasonSlotStart`, `GET /events/season-slots/:seasonSlotId/start?startsAt=` (#3498), answers what entering that start does, saving nothing: `contestCount` on the slot's event, `locksAt` by the one lock rule and `locksAtOnce`. `enterSeasonSlotStart`, `PUT` on the same path, takes `startsAt` (a time of day) and a required `note`, and writes the start through the slot's start writer (an end earlier than it moves to it) with a FILL `AdminOverride` (`SEASON_SLOT_START`, keyed by the slot), under the Season's lock and then the slot's event's; the slot's locks follow in the same unit of work. It is for a synced slot whose feed sent no start, or a day only, with no Game placed (a golf tournament or a race before its first results): the `START_TIME_MISSING` finding's `ENTER_SLOT_START`. The feed's first timed start, or a placed Game's timed kickoff, replaces it (`ADMIN_FILL_REPLACED` when it differs); removing it clears the start. 404 `SEASON_SLOT_NOT_FOUND`; 422 `SEASON_SLOT_START_TEST_SLOT`; 409 `SEASON_SLOT_START_GAMES_PLACED`, `SEASON_SLOT_START_NOT_SCHEDULED`, `SEASON_SLOT_START_FED`, `ADMIN_OVERRIDE_SAME_AS_FEED`. Logged with the admin's user id |
| Enter a week's missing poll | `rootAdmin` | `previewWeekPoll`, `GET /events/season-slots/:seasonSlotId/poll` (#3898), answers how many teams the league's poll ranks (`pollRankCount`) and how many contests run on the week's event, saving nothing; `enterWeekPoll`, `PUT` the same path with `ranks` (`participantId`, `rank`) and a `note`, stores the poll through the one poll writer with a `WEEK_POLL` FILL override on the week, resolves its `POLL_MISSING` and re-derives its tiebreaker game. Teams the poll ties share a rank, so a whole poll ranks at least `pollRankCount` teams. 404 `SEASON_SLOT_NOT_FOUND`; 422 `WEEK_POLL_NOT_SENT` for a league whose feed sends no poll; 409 `WEEK_POLL_NOT_SCHEDULED`, `WEEK_POLL_STORED` (a week's poll is written once, whoever writes it); 422 `WEEK_POLL_TEAM_TWICE`, `WEEK_POLL_RANK_OUT_OF_RANGE`, `WEEK_POLL_INCOMPLETE`; 422 `WEEK_POLL_TEAM_NOT_IN_LEAGUE`. The feed's later poll closes the fill where it agrees and raises `FEED_DISAGREES_WITH_OVERRIDE` where it differs, never written. |
| Enter a player's box score stats | `rootAdmin` | `enterEventGamePlayerStats`, `PUT /events/:eventId/games/:gameId/players/:participantId/stats` (#3284), on a test or a real event alike: a list of one player's stats in one Game with one `note`, written in one unit through the one box score writer, each stat named taking the value sent and the player's other stats kept; the Game's players are scored once. The line goes on the side the writer's rule places it (the player's own, else the side their rows are on): 422 `BOX_SCORE_PLAYER_NOT_IN_GAME` for a player with no rows in the Game who is not a side of it. On a real event each stat is its own `AdminOverride` (`GAME_PLAYER_STAT`, keyed by its stat row): a correction of a fed value, a fill of one never sent, each opened with the write; the box score sync keeps it while the feed differs and closes it when the feed agrees. Removing a correction writes the feed's value it held out (or the next box score write brings it); removing a fill empties the stat and keeps its row, with the closed override as its history (a stat with no row and an emptied one read alike), and the feed's later value lands in the same row. Every stat's override of one entry is recorded in one call. 422 `ADMIN_OVERRIDE_NOTE_REQUIRED`, 409 `ADMIN_OVERRIDE_SAME_AS_FEED`, `ADMIN_OVERRIDE_REMOVE_TO_RESTORE`, `CHAMPIONSHIP_YEAR_CLOSED`; 404 `BOX_SCORE_GAME_NOT_FOUND`; 422 `BOX_SCORE_PLAYER_NOT_IN_LEAGUE`. An event's delete, a participant's delete and a bracket reload that drops a Game remove the stat overrides first, as their key restricts the stat row's delete |
| Enter a missing kickoff | `rootAdmin` | `enterGameKickoff`, `PUT /events/:eventId/games/:gameId/kickoff` (#3066): a synced Game's kickoff where the feed sent none, or its day only (the Starting soon row's `ENTER_KICKOFF`). Written through its owner (Game 1's on its match, a later series Game's on itself) as a time of day, its slot dated again as after any Game write; with a required `note`, as a FILL `AdminOverride` of the Game's kickoff opened in the same unit of work (#3281). While it stands the sync keeps the entry where the feed sends none or a day only; the feed's first timed kickoff closes it, raising `ADMIN_FILL_REPLACED` when it differs (`decideAutoWrite`). Entering it again supersedes the standing entry; 409 `ADMIN_OVERRIDE_SAME_AS_FEED` for the kickoff the Game already has. 404 `EVENT_NOT_FOUND`; 404 `GAME_KICKOFF_GAME_NOT_FOUND` for a Game not in the event; 409 `GAME_KICKOFF_FED` when the feed sent the kickoff with its time |
| Act on a root admin override | `rootAdmin` | `getAdminOverride`, then `removeAdminOverride`, `keepAdminOverride`, `putBackAdminOverrideValue`, `acknowledgeAdminOverrideReplaced` (#3281): the read answers each action the override offers now with its consequence (`AdminOverrideConsequence`), the one list each action is checked against. An action that changes the value (removing it, putting a replaced fill back) names the automatic Re-settle that follows on a settled result (#3346, `automaticResettle`): the slot settles again by itself once the correction's quiet window after the change has passed (#3060; the answer's `resettleQueued.dueAt`), reaching the contests a Re-settle of the slot counts (`SlotResettleService.automaticResettleOf`, the Re-settle job's own filter). The action answers the same consequence and the Re-settle it left waiting with when it is due (`resettleQueued`, from the slot's one waiting job); removing a correction brings the feed's value back as the consequence's `removal` says (#3502): by the event's sync while a Sync now of it would run, the window, the provider running here and the event's id there (`SYNCS_FEED`; its Re-settle is queued when that sync writes the value), else by writing the feed value the correction held out now (`WRITES_HELD_FEED_VALUE`, with `feedValue` and `feedValueAt`); where neither exists, Remove is not offered. Once the championship year of its event or Season is closing or settled, the read answers `yearClosed`, offers no change of the value, and the change is refused 409 `CHAMPIONSHIP_YEAR_CLOSED` (#4017); Keep and Acknowledge, which change no value, are still offered |
| Cancel a game | `rootAdmin` | `enterGameStatus`, `PUT /events/:eventId/games/:gameId/status` with `{ status: CANCELLED, note }` (#715, #3284): a single game of a released week whose games form no bracket is `CANCELLED` and counts for nothing in any contest; the admin adds it to the week it moves to while that week is a draft. Only CANCELLED is entered (`ADMIN_ENTERED_GAME_STATUSES`); in progress and completed follow from scores. On a test event the status is its own data. On a synced event it is the admin's correction of the `GAME_STATUS` fact (note required): the score sync holds the game as entered and raises `FEED_DISAGREES_WITH_OVERRIDE` while the feed differs, the correction closes once the feed cancels the game too, and Remove puts the game back to SCHEDULED (and asks for the scores sync) while its slot is not settled. The answer carries `entry`: the standing picks, the contests they are in and the squares contests the cancellation reaches, counted before the write. 422 `GAME_STATUS_INVALID` for another status or a series game; 409 `SPORT_EVENT_NOT_RELEASED` for a draft; 409 `SPORT_EVENT_TAKES_NO_SCORES` for an event that takes no scores now; 409 `MATCH_ALREADY_PLAYED` for a game with a result; 422 `MATCH_IN_BRACKET` for a game that links to another, is fed by one, or sits among games of several rounds; 409 `ADMIN_OVERRIDE_SAME_AS_FEED` for a synced game already cancelled |
| Propose a reseeded round | `rootAdmin` | `proposeEventRoundMatchups`, `GET /events/:eventId/bracket/rounds/:roundNumber/reseed` (#722), saving nothing: in each region the best seed left hosts the worst, the second best the second worst, and a bye or a linked winner keeps its match and side. 422 `BRACKET_NOT_RESEEDED` when no round of the event is played in a `RESEEDED` slot or the round is not one after matches that link nowhere; 409 `SPORT_EVENT_NOT_RELEASED` for a draft; 409 `BRACKET_ROUND_NOT_FINISHED` while a match of the round before has no result; 409 `BRACKET_ROUND_ALREADY_PLAYED` once a match of the round has started; 422 `BRACKET_INVALID` when the teams left do not fill a region's matches |

**Reseeded brackets** (#722). In an event whose rounds' slots are paired `RESEEDED` (the Season
slot's `pairing`, from its definition; the NFL's postseason, #2006) a round's matches may name no
next match; release lets the round after them wait with empty sides, one per winner still to
come in each region, and a result there places no one. The final is still the one match of the FINAL slot's round. Once the admin sets the next round,
a changed or cleared result in the round before swaps or empties the team it placed, until that
team's next match has a result (409 `SPORT_EVENT_ROUND_MATCH_RESULT_LOCKED`). A winner waiting to be
placed stands `ACTIVE`. A team seated on a later round of a seated bracket that starts no match there (a 1 seed's bye,
#2749) is a bye still to come: release counts it as one more team entering that round in its group,
the proposal pairs it with the round before's winners, and it is never counted twice once a side names
it. A reseeded round's match that no seat or link reaches has no conference or region of its own:
it takes its teams'. Each team keeps the group it was seated in (a winner from the match it won, a
bye from its seat), meets a team of its own group while another enters the round, and only a group's
last team meets another group's (the Super Bowl). Release also holds a group entering such matches
with an odd number of teams other than one. A bracket pick'em reads the same byes: an entry's 1 seed
enters its predicted Divisional game by the same reseeding, and contest create and opening find the
bracket fillable before Wild Card weekend.

A bracket contest scores by `KNOCKOUT_ROUND_POINTS` over the rounds it covers, those whose slot
its template lists (#2014): a play-in the template leaves out takes no pick and scores nothing,
and a covered round's points follow its place n among the covered rounds (1 the first covered
round, whatever its number in the event): `pointsPerWin × roundMultiplier^(n−1)` (#2018). Each
win scores its round's points, plus `upsetBonusPerSeed` for each seed of difference when the
worse seed wins (0 is no bonus; an unseeded team counts as the field's worst seed). A bye counts
as a win: a team placed straight into a later covered round scores the points of each covered
round it skipped once that round is decided, with no upset bonus (#2170). The settings fit any
number of covered rounds. Contest setup refuses an event whose games form no bracket (a regular-season week, #715) with
422 `CONTEST_EVENT_NOT_A_BRACKET`, since no team goes a round further. A slate of one-off games is
scored (#2225): every game in one round of a TOURNAMENT slot, none leading to another (a
season's bowl games; a week's games or a knockout's first round alone are not one), each game its own final, so a win scores the first round's points. A bracket
pick'em still needs a bracket. Until the bracket has a result, no team is scored.

### A golf round — a FIELD Game's side results, and SportEventParticipantStanding

A golfer's round is their side result in that round's FIELD Game (#2008): each round of a golf
event holds one FIELD Match with every golfer who played it as a side, and one Game. The side
result's `score` is the golfer's strokes, `scoreToPar` their to-par, and `periodsCompleted`
their holes thru; a finished round with no thru sent stores the round's full holes (its slot's
period count), so no reader derives it. Its `status` is null while the golfer is on the course,
`FINISHED` once through (a missed cut too: the cut is on the standing), `DID_NOT_FINISH` or
`DISQUALIFIED`. The Game is `COMPLETED` once every golfer in it has a status, at the latest
completion time sent (the time of the write when none is): a round's completion time is its
Game's, not a golfer's. A golfer cut after round 2 has no side in rounds 3 and 4. The field
read carries the row's side results as `fieldResults`; the API shows them as the row's
`rounds`, each with its side `status` and `periodsCompleted`. The feed and the test-slot score
routes send the same vocabulary: a round's side status, and `missedCut` on a cut golfer's last
round, which turns their standing ELIMINATED (a DID_NOT_FINISH, DISQUALIFIED or DID_NOT_START
round turns it WITHDRAWN).

The standing is the running result in the event: `position`, `displayPosition`, `status`, and
for golf the event totals `total` (strokes) and `scoreToPar`. The current round's holes thru is
read off that round, never stored.

| Operation | Role | Notes |
|---|---|---|
| Read for an event | `authenticated` | Through `listEventSlotParticipants`, a contest's leaderboard, or the root admin's `listEventParticipants`. Standing `position` is the cross-sport rank key and is direction-free: **1 is best in every sport.** A reader ranks on it and reads the totals only to display a score |
| Write | *(scoring feed or `rootAdmin`)* | The rounds, their Games' statuses and every standing in one transaction, in a fixed number of statements however big the field, two more for each round written (#1252). A write that changes nothing writes nothing and keeps the event's results version. A test event's whole rounds come from its loaded documents (#3290); there is no round upload. One golfer's round, `updateEventParticipantGolfRoundScore` (`PATCH /events/:eventId/rounds/:roundNumber/golf-scores/:sportEventParticipantId`, #3284), on every event alike, test events included (#3870): the round (strokes, to par, holes thru and status together) opens one `STROKE_PLAY_ROUND` `AdminOverride` on its side result, a `FILL` where the feed sent none and a `CORRECTION` where it had, the note required (422 `ADMIN_OVERRIDE_NOTE_REQUIRED`), the round the golfer already holds refused (409 `ADMIN_OVERRIDE_SAME_AS_FEED`). A round is never cleared, so removing a fill leaves the round as entered. The score sync then keeps the corrected round while the feed differs. A golfer's place the feed states is corrected through `enterEventParticipantPlace` (`PUT /events/:eventId/participants/:sportEventParticipantId/place`, #3284), a `FIELD_ROW_PLACE` correction on the field row that every standings write keeps (see LIVE-SPORTS-DATA-SYNC); a place worked out from results is never entered (422 `EVENT_PLACE_WORKED_OUT`). A stroke play event's places are fed on every event, so a round a root admin enters works out no place: on a hand-made test event no provider feeds, each golfer's place is entered this way, with a note, before the board ranks them (#3870). A race's standings are written by its finishing order (below) |
| Rank | *(every score write)* | `position` and `displayPosition` are decided once per write and written with it, so no reader re-derives them. Where the feed states a golfer's place (`1`, `T4`), that place is stored, so a playoff the feed settled is not shown as a tie (#2352); a golfer the feed names with no place and who is out is unplaced, and golfers the write does not name keep theirs. Where a feed's write states no place, the whole event is ranked on to-par (#246); a root admin's round entry ranks nothing (#3870): ties share a position and display as "T3"; a withdrawn or eliminated golfer is unranked |

### A race's result — a FIELD Game's side results

How one runner's race ended (#622, #2008). A race is one FIELD Match in its event's first round
(the round's slot definition plays `FIELD`), every runner a side numbered 1 to n, with one Game.
A runner's result is its side result there: `status` (`GameSideStatus`: `FINISHED`,
`DID_NOT_FINISH`, `DISQUALIFIED`, `DID_NOT_START`), `position` (1 the winner; a dead heat shares a
place) and `startPosition`; no jockey is stored. The race is official once its Game is `COMPLETED`
(`completedAt` the time it was made official); while provisional the Game is `IN_PROGRESS`. A
runner's side goes with its field row. The table refuses a place or start below 1 and a place on
a runner that did not finish; an official finisher's place is the finishing order's check. The
race's FIELD Match is not one of a runner's head-to-head `matches` on a field read: the field
read carries the row's own side results as `fieldResults`. The finishing order comes from the
race's feed (#2045), a test event's from its loaded documents (#3290); there is no admin upload.

| Operation | Role | Notes |
|---|---|---|
| Read for an event | `authenticated` | On each `listEventSlotParticipants` row (and the root admin's `listEventParticipants`) as `race`, null until a result is entered |
| Write | *(scoring feed)* | `RaceResultService.persistSessionUpdatesForSportEvent`: each session the league plays is its Round, its runners resolved to the field through their provider mappings. Every value is stored as sent and none is derived. `isOfficial` follows the feed's final call on the session: the race is official as a whole. Also writes each runner's core standing: `position` its place, displayed "T2" in a dead heat, `COMPLETE` once it started and `WITHDRAWN` when it did not start. A race sent as it is stored writes nothing |
| Enter one runner's result | `rootAdmin` | `enterEventRaceResult` (`PUT /events/:eventId/rounds/:roundNumber/race-results/:sportEventParticipantId`, #3284), on a test or a synced event alike: the runner's status and place in the session played as that round, entered whole and stored as sent. On a test event it is the admin's own result with `note` null; on a synced event it opens one `RACE_RESULT` `AdminOverride` on the runner's side result, a `FILL` where the feed has given the runner no result and a `CORRECTION` where it has, the note required (422 `ADMIN_OVERRIDE_NOTE_REQUIRED`), the result the runner already holds refused (409 `ADMIN_OVERRIDE_SAME_AS_FEED`). One runner at a time: no entry checks the whole finishing order, so a stewards' swap of two places is two entries; the race's official state is its Game's and is left as it stands. 422 `RACE_RESULT_ROWS_INVALID` for a place on a runner that did not finish, 404 `EVENT_PARTICIPANT_NOT_FOUND` for a runner with no result in that round. The score sync then keeps the corrected result while the feed differs, and the event's standing ranks the admin's place |
| Score | *(contest scoring)* | Only an official result scores. A finisher scores its contest's place points for its place (0 beyond the places set; both runners of a dead heat take the full points); `DID_NOT_FINISH`, `DISQUALIFIED` and `DID_NOT_START` score `didNotFinishPoints`, and so does a scratched runner with no result once the race is official. A runner with no result, or any result not yet official, is unscored |

### SportEventSlotParticipantValuation

The tier assignment and prices for a participant in one event slot's tier set (#2044): at most
one per field row per slot. A price is for a number of picks (#4428), so a valuation has one price
row (`SportEventSlotParticipantPrice`) for each roster size a budget contest may ask for. Tiers (`SportEventSlotTier`) and the set's tier and pricing settings
are the slot's too. A slot holds a set when a contest of an active tiered or budget template may
start there (`eventSlotSets`): every slot a ONE_SLOT or FROM_SLOT template lists, but only the
first listed slot of an ALL_LISTED one, whose one contest covers every round; with no such
template, the event's first slot holds the set. The first holding slot in play order is the
event's tier-set slot (`isTierSetSlot` on the event read's `tierSets`), and a contest picks from
the set of the first slot it covers that holds one (`contestTierSetSlot`; the one-contest read
names it as `tierSetSeasonSlotId`). The tier and price routes take the Season slot
(`/events/{eventId}/slots/{seasonSlotId}/...`): 404 `SPORT_EVENT_SLOT_NOT_FOUND` for a slot the
event is not played in, 409 `SLOT_HOLDS_NO_TIER_SET` for one holding no set. The tier-set slot's
set locks when the event is released; a later slot's stays editable until that slot's lock passes (#3078), and
covers the field still in going into it: everyone but the losers of decided matches in earlier
slots (`knockedOutBefore`), so a team with a bye is in.

A slot can also hold a player set (`setKind` PLAYER, a Clutch Card's, #2030), built from ratings
and never edited by hand. The event read lists it in `tierSets` beside the slot's team set, with
`setKind`, always locked, never the tier-set slot, and with its own `tieredRosterChoices` (null
on a team set, whose choices are the event's). `listEventSlotTiers` reads a slot's player tiers
with `?setKind=PLAYER` (team tiers by default); `listEventPlayerField` takes `?seasonSlotId=` and
gives each player row its `tierNumber` in that slot's player set (null without a slot, or before
the set is built). Each contest opening names the set its type picks from (`tierSetKind`, null
for a type picking from no tiers), and the managed contest detail says whether it picks by tier
(`picksByTier`), so the web reads both rather than deriving them (#2054).

**One valuation per field row, shared by every contest on the event — deliberate (#249).**
The row is keyed by the slot and `sportEventParticipantId` and tiers by `(sportEventSlotId,
tierKey)`, so two leagues running contests on the same event read the
same tiers and the same prices. Nothing is scoped to a contest or a league, and only a
root admin writes them. That is the intent, not an accident of early modelling: it gives
one valuation per event to maintain, keeps entries comparable across pools, and spares
every commissioner the work of tiering a full field. A commissioner who wants a different
difficulty curve cannot have one, and that is the accepted cost.

The alternative — re-keying the valuation to the contest so each pool tunes its own — was
considered and rejected. It would move the valuation out of the global half of A11 into
tenant data, needing a commissioner write path, seeding rules for a contest created after
its event was priced, and a rule for what a price change means once entries exist. Nothing
has asked for it.

**Price and tier get the same answer.** The price a budget contest spends against is the
event's, by the ruling above, and so is its salary cap: the `salaryCap` of the
first slot the contest covers holding a set. Of the slot's prices a contest reads those of its own number
of picks (`pricedRosterSizeOf`), so a three-pick and a four-pick contest on one event show
different prices. The cap is read there by `SportEventTierService.salaryCaps`
and never copied into the contest's rules (#93, #2050). The managed-contest read answers it as
`salaryCap`, the room as its lineup summary's, so a cap priced again before the set locks is the
one every reader sees.

| Operation | Role | Notes |
|---|---|---|
| Read for an event | `authenticated` | On each `listEventSlotParticipants` row (and the root admin's `listEventParticipants`) |
| Auto-assign tiers, replace assignments, auto-assign prices | `rootAdmin` | On one slot's set (#2044; the Field tab picks the slot). `autoAssignEventSlotTiers` (the field's one order, shared with prices (#1807, `orderField`): odds, then seed, then rank, decided for the whole field by the first value every active participant has, only later values breaking ties, then name; with none of the three in the field there is no order, and both refuse with 409 `FIELD_HAS_NO_ORDER` rather than order by name (#2040). Each automatic tier and price records the deciding value as its source: `AUTO_ODDS`, `AUTO_SEED` or `AUTO_RANKING`. With no `tierSize`, an event that keeps its sport league's tier profile's tier count gets the profile's tier size per tier and the last tier takes the rest (or, for a CAPPED profile, at most its `lastTierMax`, leaving anyone beyond in no tier: release does not wait on them) while the field reaches the last tier, the profile and any tier size sent recorded on the slot and read back on its set as `tierLayout` (#1844, #2044), and any other tier count, or a field too small for that, gets the active field spread evenly, larger tiers first), `replaceEventSlotTierAssignments`, `autoAssignEventSlotPrices`. All three refuse with 409 `SPORT_EVENT_TIERS_LOCKED` once the set is locked (#431). A provider field sync runs the same two assignments on a draft event by itself, in the job it writes with the field (#1822, #1952), keeping each row whose tier an admin set by hand (an admin override, #3287; removing it calculates the row again); the buttons stay for corrections (`docs/LIVE-SPORTS-DATA-SYNC.md` §3 *Tiers and prices*). Prices are worked out in bands, once for each number of picks a budget contest may ask for (#4428, `priceFieldInBands`): the field in its order is cut into as many bands as there are picks, each half as wide again as the one above; each band's middle price is 65% of the one above, and the middles add up to the budget; the price slopes evenly inside a band, rounded to a step that follows the budget ($100 for $50,000). So on a field at least twice the number of picks the favorites together always cost more than the budget, and one of them always fits with the cheapest others. The budget, the two band values and the order of the field are those of the pricing profile the event's sport league names (`PricingProfileDefinition`, #4427), so the request names only the slot. The budget is stored on the slot in the same write and read back on its set as `salaryCap`; the `salaryCap` of the first slot a budget contest covers is that contest's cap, read there and never stored on its rules (#2050). Replacing assignments with a note where no participant changes tier is 422 `ADMIN_OVERRIDE_NOTE_UNUSED` (#4653) |

### Participant

| Operation | Role | Notes |
|---|---|---|
| List / search | `rootAdmin` | **A10** · 403 `ROOT_ADMIN_ACCESS_REQUIRED` (#1348): only the admin screens browse the catalog; a league reads participants through an event's field. Filtered by sport, status, `role` and more, unpaged (§16). `role` is the playing role ("GOLFER"); it was `position` until #246, which left `position` meaning rank alone |
| Read one | `authenticated` | |
| Create, update | `rootAdmin` | **A10** · 403 `ROOT_ADMIN_ACCESS_REQUIRED` from the claim. Before #235 any signed-in user could create or rename a catalog participant |
| Delete | `rootAdmin` | `deleteParticipant` (#1400) deletes a participant no event field holds, with their provider identities. 409 `PARTICIPANT_IN_USE` while any event's field, in any year, has them: the field row is what picks and scores hang from. The participant row is locked `FOR UPDATE` before the count, in the delete's transaction |

### SportLeagueParticipantProviderMapping

Provider plumbing. Written by sync; read and repaired by `rootAdmin`. #236 adds one read,
`listParticipantProviderMappings` (`rootAdmin` since #1348; it was `authenticated`), for the admin player
page — the mapping count the golf player list carried is gone. #205 added the repair, a
provider's identifier bound to the participant (moving it if another participant held it); since
#3290 a root admin does it only from an unmapped participant finding's fix. Since #2040 a participant's feed ids
live only here: `SportLeagueParticipant` has no `externalId` or `externalIds`. A mapping names its `Provider`
row (`providerId` is that row's id, and the response adds its `providerName`), the participant's
sport league and participant type, and the provider's raw feed id, never prefixed; it is unique on
(provider, feed id, sport league, participant type), so a team and a player with the same raw id
in one league stay apart. Mappings carry no confidence. It
replaced `adminMapParticipant`, which took both ids in the body under `/admin/providers`.

`ParticipantRankingSnapshot` and the `PARTICIPANTRANKINGS` feed that wrote it were retired in
#125. A golfer's current ranking is `SportLeagueParticipant.ranking`, its rank in its sport league (#1853),, owned by the root
admin; an event participant's ranking comes from the provider's field (#384), and a field that
carries none leaves the ranking already on the row.

The `EVENTSCHEDULE` and `EVENTRESULTS` feeds were retired in #126, and with them the sport-level
sync (`submitSportSync`). `rules/domain-model-concepts.md` §1 *The sync owns events* (replacing the October 2026 admin-authored rule) makes a live league's sync the source of
its events, built on the per-league readers rather than these retired feeds: each event it creates
is kept under the provider's id for it, one `SportEventProviderMapping` row per provider, under the
league's provider mapping (#2004). No admin links an event to a provider by hand any more. An event
syncs two kinds, `FIELD` and `SCORES` (`ProviderSyncKind`, the one name for a sync kind, #2093),
and reaches only the events their provider has such an id for; a test event has none. A field sync
writes the field and its size, never the event's details or status (a synced league's sweep keeps
those, #1727), and a score for a round the
admin did not schedule is skipped, never creating the round (#435). A live score is written only
while its event is `IN_PROGRESS`: before, there is nothing to score, and after, corrections are
the admin's alone. An event's lifecycle is moved
by the admin or by the date-driven lifecycle scheduler. Sync-run history rows for the retired
feeds were deleted by migration, and stored ingestion config drops their keys on boot. The stale
provider event cleanup went too: it cleared events the retired sync used to create.

## Contests and entries

Cluster: `ContestConfigTemplate`, `Contest`, `ContestConfiguration`, `ContestEntry`,
`ContestEntryPick`, `ContestEntryRoundMatchPrediction` and the scoring and prize rules under a
configuration.

**`ContestConfigTemplate` is global (A11); everything else here is tenant-scoped** — it
belongs to a league through its contest.

### ContestConfigTemplate

A seeded starting configuration for a contest. Keyed by sport league and its template key, with a
contest format and contest type. Every template belongs to one sport league
(#1825; `sportLeagueId` is required) and is offered only for that league's events: the NASCAR,
IndyCar or F1 points table, an LPGA template. A setup two leagues both offer, such as golf's
tiered pick 6, is one row per league with the same key, so each league's copy changes on its own.
Templates are seeded by migration; there is no create or copy in the API or the UI, so a new
sport league gets its setups from the migration that adds it.
The league's FK is `ON DELETE RESTRICT`: a league with templates is retired, not deleted.
A template lists the slots of its league's Season shape it covers (`ContestConfigTemplateSlot`,
one row per slot definition, #2010) and how a contest made from it covers them (`coverageMode`):
`ONE_SLOT`, any one listed slot; `ALL_LISTED`, every listed slot, all of one event (a bracket's
knockout rounds); `FROM_SLOT`, every listed slot from a chosen one on (survivor), in play order with slots of one
definition ordered by start; from a test slot, only the test slots the contest's chosen events hold,
so a contest on QA never covers another test-data load's test slot of the same definition (#2855);
`SEASON`, every listed slot of the Season, across its competitions and events (a full-tournament
sweepstake, survivor, pick'em, tiered or budget), made only on the event holding the first of them (422 `SLOT_NOT_COVERABLE` otherwise),
for the contest types that take it (`ContestTypeDefinition.allowsSeasonCoverage`: random draw, survivor, pick'em, tiered
and budget; 422 `CONTEST_CONFIG_TEMPLATE_SEASON_NOT_ALLOWED` otherwise). A whole-Season survivor
or pick'em takes each covered slot as a week, whichever competition holds it: a survivor's used
teams and the week that put an entry out carry across the change of competition. A whole-Season
random draw deals the Season's teams (`ContestEntrySeasonTeamPick`), not an event's field rows.
A whole-Season tiered or budget contest (#3075) is picked once, from the tier set or prices of
its first covered slot: a member picks a team's field row there and the pick is kept as its
Season team. It is created, and offered, only once that set values exactly the Season's teams:
every Season team holds a tier or a price there, and no valued row is a team's that is not one
of the Season's (a team whose conference the league has no row for plays and is valued, but has
no Season team). Never for a Season holding no teams (`seasonPoolOf`; 409
`CONTEST_SEASON_TEAMS_NOT_VALUED` otherwise). A row added after release holds no tier or price,
so every pickable row's team is one of the Season's: a pick of one that is not is a fault, not a
refusal. Its best N count in each covered event and the contest total is their sum, as a draw's.
The coverage mode
cannot change once a contest was made from the template (409
`CONTEST_CONFIG_TEMPLATE_COVERAGE_MODE_IN_USE`). A bracket lists
only knockout slots played head to head, never a WEEK slot, in any phase. The rules are
`templateCoverageProblem` in `@poolmaster/shared/domain`, checked on every template write
(422 `CONTEST_CONFIG_TEMPLATE_ALL_LISTED_SPANS_EVENTS`, `CONTEST_CONFIG_TEMPLATE_BRACKET_OUTSIDE_KNOCKOUT`)
and by the seeded-template test. A slot definition a template covers cannot be deleted.

| Operation | Role | Notes |
|---|---|---|
| Read How to Play's contest types | `public` | `getHowToPlayCatalog`, `GET /contest-config-templates/how-to-play` (#3977): How to Play's read alone. Every way to play across all sports (`waysToPlay`, in the contest types' order), each with its leading setup and the sports and leagues that offer it; then every sport with a switched-on sport league that has an active setup, in the sports' display order, with its formats as How to Play's tiles and how many there are; then each such sport league in the platform order with one setup per format, its default. Each setup is its id, key, name, description and sport league only (no slots, rules or scoring), and no other setups of a format: those are the Contest types page's (`getContestTypesCatalog`). The page shows it as sent and groups nothing itself. Public (A11, A13) |
| Read a league's contest types | `public` | `getContestTypesCatalog`, `GET /contest-config-templates/contest-types` (#3977): a league's Contest types page's read alone. Each switched-on sport league with an active setup, under its sport, in the platform order, with its own tiles, one per format, led by its default, its other setups of the format as variations; no sport-level tiles (those are How to Play's, `getHowToPlayCatalog`). Setups as above. Both answers are built by one grouping (`contestTypeCatalog`) from one read, worked out once per API task and kept (`ReadCache`) until a root admin saves a template or a sport league, either of which clears it here and at CloudFront. A player-pick setup of a league that does not offer the Clutch Card is left out of both, as Create contest leaves it out (#2030). Public (A11, A13) |
| List choices on an event | `public` | `listContestConfigTemplateChoices`, `GET /contest-config-templates/choices?sportLeagueId=&slotDefinitionIds=` (#3977): Create contest's choices for one event, its sport league's active templates covering any of the slot definitions its slots play (`SportEventDto.slotDefinitionIds`, #2010), each with its rules and scoring but not its slots (read without them), in the catalog order; the create flow starts on that league's default. Both parameters are required (400 `FST_ERR_VALIDATION` without them). A template belongs to one sport league (#1825), so golf's setups are copied to the PGA TOUR and the LPGA Tour, each league's to change on its own, and another league's are never listed |
| List | `public` | `listContestConfigTemplates`, `GET /contest-config-templates?sportLeagueId=` (#245; public since #803, see A11): one sport league's templates, active or not, whole, in the catalog order, for the root admin League page. `sportLeagueId` is required (400 `FST_ERR_VALIDATION` without it). Not the contest types pages' reads (`getHowToPlayCatalog`, `getContestTypesCatalog`) nor Create contest's (`listContestConfigTemplateChoices`) |
| Update | `rootAdmin` | `updateContestConfigTemplate`, `PUT /api/v1/contest-config-templates/:templateId`, `ROOT_ADMIN` access like every other global-object write. Seeded rows only; there is no create or delete. The rules keep the template's contest type: a body of another type is 422 `CONTEST_CONFIG_TEMPLATE_RULES_MISMATCH` (#93). Only an active template can be the default: deactivating one clears it, and an inactive one cannot take it. Making one the default clears the default of the others with its sport league and contest type, so each sport league keeps one default for each format (#624, #802; a partial unique index since #2010). Until #248 it was `adminUpdateContestConfigTemplate` under `/api/v1/admin`, the last route there |

### ContestTypeDefinition — `contest-type-definitions`

What a contest type is, the same for every league (#4419): the first of three levels, above a
`ContestConfigTemplate` (a setup of the type we ship for a sport league) and a
`ContestConfiguration` (one contest's own settings). It is no table. The definitions are a list
in `packages/shared/domain/static-data/`, read through `ContestTypeDefinitionReader`, so adding a
type or a fact is a code change and there is no write operation.

| Operation | Role | Notes |
|---|---|---|
| List | `authenticated` | `listContestTypeDefinitions`, `GET /contest-type-definitions` (#4419): every contest type's definition in the contest types' declared order, each whole: its code, an English description for agents and root admins (not a display string), and its facts as codes, yes-or-no values and its rules' limits (what it picks from, how an entry is made and entered, what it may cover). No sport league and no words for members. Not the Contest types page's read (`getContestTypesCatalog`, the templates of each sport league grouped by type) nor How to Play's (`getHowToPlayCatalog`); a contest's own type facts come on the contest answer. A setup's come on its pick preview. No screen reads it yet (`noScreen`) |

### EventPage — `event-pages`

A public page for one event a fan would name, Championship Weekend at
`/play/football/nfl/championship-weekend` (#1007, #2466, the #998 plan). A
curated grouping: the page names one slot definition of one sport league (#2010, #2050), and its
`EventPageOffer` rows carry only the page and a contest template of that league (the template
holds the coverage), with a sort order and one
primary offer, whose edition heads the page (at most one per page, by a partial unique index). The URL segment is
unique site-wide (#2414), stored and checked by the table against `URL_SEGMENT_PATTERN` (#2042). Its address is
`/play/<the sport's urlSegment>/<its sport league's urlSegment>/<its urlSegment>` (#2466): the page's sport is its sport league's, and both
segments are read through the page's sport league; the API returns the whole `path`. The address from before #2466,
`/play/<sport>/<page>`, still finds the page by its unique segment (`getEventPageAtSportAddress`), and the web app moves to its `path`. Migration-seeded reference data like the
templates: there is no write operation. A retired page has `isActive` false and an optional
`redirectToPageId`.

| Operation | Role | Notes |
|---|---|---|
| List | `public` | `listEventPages`, optionally by `sport`: the active pages whose primary offer shows a slot coming, with their offers, soonest first (#1202), for one sport's Coming up row; with `contestType`, only that type's offers and the pages left with one, each dated by its soonest such offer (#2507), for the Clutch Card page's calendar. A player-pick offer shows only where its league offers the Clutch Card (`offeredTemplates`), so no page advertises a card Create contest refuses. Every offer carries its `closesAt` (the setup's cutoff on its next slot's event). The read is cached for the public TTL, so a change to a league's offering shows within it |
| List the next | `public` | `listNextEventPages`, `GET /event-pages/next` (#4674): the soonest pages coming, whatever their sport, `NEXT_EVENT_PAGES` at most, in the list's own order, for the Coming up row of the welcome page and of How to Play with no sport chosen. Kept and cached as the list is |
| Read how a contest type's coming offers score players | `public` | `getEventPageScoringProfiles`, `GET /event-pages/scoring-profiles` by `contestType` (#4566): each scoring profile the type's offers on the coming pages score by, once, with its weights in order and the sport leagues that use it, for the Clutch Card page's card types. Drawn from the same kept read as the list of that contest type's pages, so the two agree and cost one computation, and a change to a league's scoring profile shows within the public TTL |
| Read one | `public` | `getEventPage` by the sport's URL segment and the page's, as the web address spells them, active or retired; 404 `EVENT_PAGE_NOT_FOUND` for an address no page has. The page carries its sport league and slot definition, and each offer the event playing the page's slot definition's soonest Season slot not yet over (#2010, #2050) still able to take the contest, why it cannot be set up now (`setUpRefusal`, null when it can) and its badge's `OPEN` or `NOT_YET` from that one reason (`eventPageOfferRefusal`; an offer waits while its event is not released, its field not loaded or decided, or its bracket not set, #2015; a tiered, budget or sweepstakes offer waits with `FIELD_NOT_DECIDED` until every game of the slot it would start at has both teams, while brackets and pick'em, which pick sides, open earlier), from the same checks Create contest makes (`contestOpening`, which starts from the event list's one event-level rule `eventOpening` and only narrows it, #1932; on a reader whose reads are batched across the page's offers, so a page or the list costs the same statements for 2 offers as for 20, #1316); an offer with no such edition, or whose template is inactive (Create contest refuses one), is left out. `primaryOfferId` names the offer that heads the page, null when it has no slot left (`primaryOfferOf`). A retired page has no offers. An exception to #431: an edition still `DRAFT` shows its name and dates on the public page, as `NOT_YET`, so a fan learns when the event opens before a root admin releases it; nothing else of a draft event is shown |

### Contest

| Operation | Role | Notes |
|---|---|---|
| List events for contests | `commissioner` | `listContestEvents`, `GET /api/v1/leagues/:id/contest-management/sport-leagues/:sportLeagueId/events` (#3960): Create contest's event list for one sport league, in two groups, `READY` (a contest can be set up on the event now) then `COMING_SOON` (none can yet, and it starts within the coming-soon window: 4 weeks, `COMING_SOON_WITHIN_WEEKS` behind the one shared-domain rule `contestEventGroup`, the same for every league). Each event carries its name, start and the contest types the sport league's active templates offer on it by the event-level rule (released, field loaded, not locked); a type can still wait on the event's games (a bracket not set), which its Set up page says. An event in neither group, or offered no setup, is left out. Beside the events, the answer names the window, `comingSoonWithinWeeks`, and `nextLaterStartDate`, the start of the soonest event of the league beyond it that may yet take a contest (`null` when none), so an empty list can say why it is empty and when the next event is, with no second read. `answeredAt` and `checkAgainAt` say when to read it again (#4401, `contestEventListChangeAt`): the soonest time ahead that what a setup offers on a listed event closes (its slots' first lock), that it or the event starts, or that the next later event comes within the window. The list is not office-league data, so it is worked out once per sport league and kept for 30 seconds, and never past such a time (`readCurrent` over a `ReadCache`, `cache-control: private, no-cache`), shared by every league; inside a unit of work it is worked out afresh. On top, the league's own overlay: on a `READY` event each type's `runningContestIds`, the league's current contests of that type on the slots of one of its offerings (#3460, #3468), which the tile marks and links. Every league sees every sport league and event: the plan's sports-leagues-a-year cap is checked by `createContest` alone. The same statements for 2 events as for 20, and for 2 running contests as for 20 |
| Read what Set up offers | `commissioner` | `getCreateContestSetUp`, `GET /api/v1/leagues/:id/contest-management/set-up` (#2020, #3960, #4569): what a contest can be made of on one event (`sportEventId`, required: 400 without it, 404 `SPORT_EVENT_NOT_FOUND` for an event that does not exist), Create contest's Set up page. `contestTypes` lists the contest types the event's sport league offers on it, in the contest type definitions' order, each with its `presets` (active templates, in their own order, one of them `isDefault`) and each preset with its `starts`, soonest first; the page groups and drops nothing. A type none can be set up of yet says why as `setUpRefusal` (null when one can) and has no presets; `existingContestId` is the league's contest already running it. Behind them, every active template of the event's sport league, with the Season slots of its league's current Season a contest of it would cover, resolved by the same coverage rule `createContest` runs: under ONE_SLOT one offering per listed slot not finished, under ALL_LISTED one per event holding a listed slot not finished, under FROM_SLOT one per listed slot not started; only those on the asked event. Each start carries its `label` and `suggestedName` from the covered slots' names (a test slot adds its label), its dates, what its `games` are like for its rules sentence (`contestGamesOf`, #4623), its `participantCount` (#3453: how many teams, golfers or drivers a contest of it covers, so a start at a later round counts the teams still in; null until every team of its starting slot, and every bye into a later one of the same event, is known, so it never grows), which Set up shows beside what it covers, and the tiers it picks from; whether it opens now is judged by the same checks create makes, the bracket check included (#3836), a start that waits is left out while another of its type can open, and one that can no longer open is left out. `event` names the event with `nextSlotName`, its next slot whose lock is still ahead by the one rule (`slotToLockNext`, #3078), which Set up's fact line shows ("Under way · Super Bowl next"). `answeredAt` and `checkAgainAt` say when to read it again (#4401, `offeringsCheckTimesOf`): the soonest time ahead that a start closes (its slots' first lock), starts or ends, that the event starts, or that its next slot locks. Set up offers the formats that open now, shows a waiting one disabled with its reason, sends the chosen preset's `templateId`, the type, the event and the start's `startingSlotId`, and starts from its `suggestedName`; the contest covers exactly its `seasonSlotIds`. The same reads however many templates and slots. Which contest types a league offers (an event's `contestOpenings`, a sport league's `contestTypes`) is its active templates', in its own template order, never the sport's |
| List who an offering covers | `commissioner` | `listContestOfferingParticipants`, `GET /api/v1/leagues/:id/contest-management/offerings/participants` (#3453): the names behind an offering's `participantCount`, read when someone opens the count and never before. Takes the offering's `sportEventId` and its `seasonSlotIds` (repeated, at least one); 404 `SPORT_EVENT_NOT_FOUND` for an event that does not exist. Answers each participant once with its id and name, in name order: the teams in the slots' games and those entering on a bye, or, on an event that plays no matches, its field |
| Create | `commissioner` | `createContest` (#245) — the one way a contest is made. Takes `name`, `sportEventIds` (one or more events of one sport league, kept in start order, #713; 422 `CONTEST_EVENTS_LEAGUE_MISMATCH` otherwise, and a random draw takes one: 422 `CONTEST_DRAW_SINGLE_EVENT`, as does a bracket: 422 `CONTEST_BRACKET_SINGLE_EVENT`, and a Clutch Card: 422 `CONTEST_CLUTCH_CARD_SINGLE_EVENT`, #2030; a Clutch Card is made only on a sport league that offers it, `offersClutchCard`: its roster sync reads a provider league that lists players (`listsPlayers`, #3878: a card with no players to pick cannot be made), its box scores sync reads a provider that sends player stats, and it names a scoring, a rating and a player tier profile (#2845: a league with no rating profile is never rated, so its later rounds could not be tiered), 422 `CONTEST_CLUTCH_CARD_NOT_OFFERED` otherwise, and the template list and the create flow's offerings leave its templates out on any other league; its rules are tiered rules, `picksPerTier` and `countedScores`, checked against the player tier set it picks from once that set is built), `contestType` (`TIERED`, `BUDGET_PICK`, `RANDOM_DRAW`, `PICK_EM`, `BRACKET`, `SURVIVOR` or `SQUARES`; others wait on a typed configuration, #99/#199; the contest format is never sent or stored: it follows from the contest type, `ROSTER`, `PREDICTION` for pick'em, survivor and brackets, or `SQUARES`, #2051, and must be one the event allows, 422 `CONTEST_FORMAT_NOT_ALLOWED` otherwise), and a `templateId`, a `configuration`, or both. The configuration is typed by its own `contestType`: tiered rules carry `picksPerTier` (no more than the event's smallest tier holds, #2107) and `countedScores` (no more than the roster); either out of range is 422 `CONTEST_TIER_FIELD_OUT_OF_RANGE`. Each event read answers the picks per tier its tiers allow as `tieredRosterChoices`, with each choice's roster and default counted scores, and each template and the managed contest detail answer the rules' other bounds as `rulesLimits`, so the rules form holds none of its own. Budget rules carry `rosterSize` (1 to 12) and `countedScores`, random-draw rules `picksPerEntry` (1 to 12, how many golfers the draw deals each entry) and `countedScores`, no more than `picksPerEntry` (422 `CONTEST_DRAW_FIELD_OUT_OF_RANGE`, #601), pick'em rules a `mode`, `STRAIGHT_UP` or `CONFIDENCE` (whether a pool is against the spread is its scoring's `pickBasis`, below; 422 `CONTEST_SPREAD_NOT_OFFERED` for a pool against the spread whose template is not itself against the spread: whether a spread is offered is the template's scoring, never the sport's, #792, #2016, #2018; the check runs on create, on a rules change, on a coverage change and on opening), survivor rules nothing more (#719), squares rules `maxSquaresPerEntry` (1 to 100, #711), and `maxEntriesPerSquad` 1: a squares contest takes one entry per squad, which the template and detail answer as `fixedEntryLimit` (#2629), and any other limit, unlimited included, is 422 `CONTEST_ENTRY_LIMIT_FIXED` on create and update; its Game is sent as `sportEventRoundMatchGameId` (#2050), one of its one event's squares Game choices (`listEventSquaresGames` below: a Game of a slot that takes squares, not under way, cancelled or scored, whose kickoff is ahead) (422 `CONTEST_SQUARES_GAME_REQUIRED` without one, `CONTEST_SQUARES_GAME_INVALID` for any other Game, or for a Game sent with any other contest type, `CONTEST_SQUARES_SINGLE_EVENT` for more than one event); the contest's coverage starts at the Game's slot, so a Game of a slot its template does not list is 422 `CONTEST_COVERAGE_SLOT_NOT_COVERABLE`, and the event a pick'em or survivor contest starts on must have games (409 `CONTEST_EVENT_HAS_NO_GAMES`, #716), both teams of each game of its opening round known, as release already holds them: a playoff's later rounds, and a whole-Season contest's later events, get their games and teams from the feed and the results before them (#2971), and in a pick'em pool against the spread a spread on each game (409 `CONTEST_EVENT_SPREAD_MISSING`, #720); bracket rules carry nothing more (a `startsAtRound` or tiered `tiersUsed` key is dropped like any unknown key and never stored, #2172), and the event's games must fill in as a bracket: every game offers two teams once the games before it are picked, and the last round is one final (422 `CONTEST_EVENT_NOT_A_BRACKET`, #721). Rules of another type than the contest's: 422 `CONTEST_RULES_CONTEST_TYPE_MISMATCH`. Which contest types a league offers is its active templates' (#2020): a contest is made from one of them, so the template checks below are the only ones. Budget rules take the event's salary cap, so they need a priced event (409 `CONTEST_EVENT_NOT_PRICED`) whose cheapest `rosterSize` active golfers fit under it (409 `CONTEST_BUDGET_UNFILLABLE`), and `countedScores` no more than `rosterSize` (422 `CONTEST_BUDGET_FIELD_OUT_OF_RANGE`). With both, the template is recorded as provenance and the configuration replaces the template's whole — no merge. Neither: 400 `CONTEST_CONFIGURATION_REQUIRED`. A template that is missing, inactive, or of another contest type: 422 `CONTEST_CONFIGURATION_INVALID`. A template that is one sport league's own preset, for an event of another league (the event's league is read through its series): 422 `CONTEST_CONFIG_TEMPLATE_LEAGUE_MISMATCH` (#624). The event must be released, not yet started, and its field loaded (422 `SPORT_EVENT_*`). How the contest is scored is its template's scoring (#2018): every template has a scoring definition, with typed settings for a participant-scored one (golf's `unplayedRoundToPar`, a finish-position contest's `places` and `didNotFinishPoints`, a knockout's `pointsPerWin`, `roundMultiplier` and `upsetBonusPerSeed`), each within the bounds the template and the managed contest detail answer as `scoringBounds`. The configuration's optional `scoring` changes the settings: it must be of the template's own definition (422 `CONTEST_SCORING_DEFINITION_NOT_ALLOWED` otherwise), and the template's settings apply when the request sends none, even with its rules replaced. A pick'em scores correct picks with typed settings too (18b.2b): `pointsPerWin` (what a correct pick scores, times its confidence in a confidence pool) and `pickBasis`, `STRAIGHT_UP` or `AGAINST_THE_SPREAD` (#720); a pick'em has no round multiplier, since no stored order numbers its weeks. A survivor contest scores correct picks with no settings, and a squares contest a box's period win (#718): either refuses a sent `scoring` with the same 422. The league's plan caps the sports leagues its contests use in a year (`SPORTS_LEAGUES_PER_YEAR`, #947; Free 5, Pro 15, Premium 30, Platinum 50): the contest's year is its first event's Season's `championshipYear` (stored on the contest, #2021; a year the league has closed is 409 `CHAMPIONSHIP_YEAR_CLOSED`), its sports league is its events' one, and a contest in a sports league the year's contests (drafts included) do not already use is 403 `PLAN_SPORTS_LEAGUE_LIMIT_REACHED` once they use as many as the plan allows. The refusal's `details.offers` is the next step this viewer may take, `SEE_PLANS`, and the web links to it (#4312). Create contest answers that refusal with an upgrade prompt: the cap and plan from the league's `planEntitlements`, the plan to move to `getLeaguePlanUsage`'s `upgradeTo` (null on the top plan; the API picks it, the page compares no caps), with no new error details (#3960). The count is taken in the create's transaction under the league's row lock, so two contests racing for the year's last sports league cannot both get it. Deleting a contest frees its sports league; moving the plan down removes no contest. The contest is saved `DRAFT` (#117): only the league's commissioners (and root admins) see it, nobody can enter it, and its name and configuration stay editable. Answers 201 with the canonical contest read |
| Read one | `member`, `rootAdmin` | `getContest`, `GET /contests/:contestId`: the contest with its entry summary and, per covered slot, its pick window (#2016): `closesAt` (its first covered Game's start, a squares grid's own Game's kickoff), `isOpen` (the contest takes picks and has dealt no draw, the slot's matchups are known and its picks have not closed) and `isRevealed` (from its close once the contest is live). A contest picked slot by slot (pick'em, survivor) gives each slot its own window; any other (a bracket over four rounds, a field contest) has the one window of its first slot under the whole contest's cutoff, shown on every slot. `isPickingOver` says no slot takes picks any more; a pick'em or survivor week takes them until its last game locks (#4110). There is no opening time: a slot opens when its matchups are known, a state the model holds, not a time. One read of the contest's games, whatever it covers |
| Read Create contest's menu | `commissioner` | `getCreateContestMenu`, `GET /api/v1/leagues/:id/contest-management/menu` (#3960): every sport with an active sport league and those leagues, in the platform's order, each marked used when the league's contests use it in an open championship year (the plan usage owner, `listOpenYearSportLeagues`, as the Plan page counts); the "Your leagues" group (used leagues, then favorites not already there); the league the page opens on (the group's first); and each open year's sports leagues used, for the "Sports leagues in 2026: n of m" line. Indication only: nothing is locked. Four reads whatever the league has |
| Show plan usage | `commissioner` | `getLeaguePlanUsage`, `GET /leagues/:id/contests/plan-usage` (#972): each open championship year's sports leagues (`listOpenYearSportLeagues`, the one owner Create contest's menu also reads), and every contest still taking entries with its entries, drafts included, as the entry cap counts them. The commissioner Plan page shows them and warns before a lower plan whose caps the league is over |
| Change event | `commissioner` | `setContestCoverage`, `PUT …/contest-management/contests/:contestId/coverage` (#2014): moves a contest still in Set up (`DRAFT`) to other events of its Season and, optionally, another starting slot. The covered Season slots are resolved again from the contest's template, as at create, and the events are checked as at create (released, not started, field loaded, the template's sport league, the rules fit them); a budget draft's roster must fit under the new event's salary cap, which it reads from that event's slot (409 `CONTEST_EVENT_NOT_PRICED` for an unpriced one), and its rules are left as they were. Refused once the contest has opened, checked again under the contest row lock as the coverage is written, and for a squares contest, whose event came with its game (409 `CONTEST_EVENTS_LOCKED`); and for an event of another Season (422 `CONTEST_EVENTS_SEASON_MISMATCH`). Answers the managed-contest read. The commissioner's contest page offers it as **Change** on the Event row of a one-event contest other than squares |
| Change event's starts | `commissioner` | `listContestStarts`, `GET …/contest-management/contests/:contestId/starts` (#3960): the starts a contest in Set up can move to, which the Change event dialog lists as given. They are its template's offerings in its Season that can open now, from the reader `getCreateContestSetUp` reads, so each is checked as create checks it, less any whose slots the league already runs another contest of the same preset on (`CONTEST_ALREADY_RUNNING` at the PUT). Its own start is in the list with `isCurrent`. Empty while its coverage cannot change (open, or squares) |
| Open to league | `commissioner` | `openContest`, `POST …/contest-management/contests/:contestId/open` (#117): `DRAFT` → `OPEN` with a compare-and-set, so a double press runs once. Members see and enter the contest from then on; its name, configuration and existence are locked for good, with no undo. 409 `CONTEST_NOT_DRAFT` when it is not a draft; 409 `CONTEST_EVENT_ALREADY_STARTED` once the event's start time has passed or it is `IN_PROGRESS` or later (the draft stays a draft); 409 `SPORT_EVENT_NOT_RELEASED` while one of its events is still a draft, and 409 `SPORT_EVENT_FIELD_NOT_LOADED` while one has no field loaded (#2672); 409 `CONTEST_FIELD_NOT_DECIDED` for a contest picking from the field (tiered, budget, sweepstakes) while a game of its first covered slot still waits for a team, since its field is that slot's teams (#2015); a draft whose first slot starts that way can never open, and the lifecycle raises one `FIELD_CONTEST_CANNOT_OPEN` warning for the event; 409 `CONTEST_PICKS_NOT_TIERED` for a contest picking by tier (tiered, Clutch Card) until its first covered slot's set is built with somebody still in the field in every tier (#2030, #4337), since an entry is complete only with its picks from each; 422 `CONTEST_TIER_FIELD_OUT_OF_RANGE` when its picks per tier or counted scores are more than its tiers allow (`tieredRulesProblem`, over the `tieredRosterChoices` the rules form is given). While a tier is empty there are no choices, so create, edit and Change event check neither, and a contest can be set up before its field is placed. Budget rules run the create's price checks again without saving anything (409 `CONTEST_EVENT_NOT_PRICED` or `CONTEST_BUDGET_UNFILLABLE`), because withdrawals can shrink the event's active field after the rules were saved. Every reason Open is refused is also the managed contest's `openBlockedBy`, the one rule the manage page and the contests list's Open dialog show (#2672). Telling the league (feed post, email) will hang off this action |
| Send entry reminder | `commissioner` | `sendContestEntryReminder`, `POST …/contest-management/contests/:contestId/entry-reminders` (#4109): emails the members of teams that have not entered, once, the entry reminder as an email of its own (`CONTEST_ENTRY_REMINDER_SEND`, #4545) with a line saying a commissioner sent it, and answers how many people it was queued for. Under the contest's row lock it refuses, writing nothing: 409 `CONTEST_ENTRY_REMINDER_ENTRIES_CLOSED` while the contest takes no entries, 403 `PLAN_FEATURE_NOT_INCLUDED` on a plan without `EMAIL_CONTEST_ENTRY_REMINDER_SEND` (the automatic reminders are another plan feature), 409 `CONTEST_ENTRY_REMINDER_SENT_RECENTLY` within `manualEntryReminderWaitHours` of the last send for the slot whose entries close next, and 409 `CONTEST_ENTRY_REMINDER_NOBODY_LEFT` when everyone has entered. Whether it is allowed now, by the same rule but for who is left, is `entryReminder` on `getContest`, for commissioners only and null once entries are closed: why not (`block`), when it is again (`availableAgainAt`) and, on a plan without it, the lowest plan that has it (`unlockedBy`). The contest page's button reads it |
| Read configuration | `commissioner` | `getContestConfiguration` (was `getManagedContest` until #248): the contest with its configuration and the tiers it inherits from its event, what the configuration editor reads. Its `configuration` carries the contest's `scoring` inside it, typed by the contest type (#3379): a roster contest's participant scoring, a bracket's knockout round points, a pick'em's correct picks with their settings, a survivor's correct picks and a squares contest's period win with no settings; a template's `configuration` answers the same way. `games` says what the games it covers are like, for its rules sentence (#4623): whether one can finish level, and the periods they are played in. A stored pairing the model forbids fails the read (500) with an error naming the contest or template, so no answer pairs a type with another type's scoring. A draft's `openBlockedBy` says what Open to league would refuse now, by the rule the Open action applies (#2015): `EVENT_STARTED` once its cutoff on one of its events has passed, `FIELD_NOT_DECIDED` while a contest picking from the field starts at a slot with a team still to be decided, `PICKS_NOT_TIERED` while a contest picking by tier starts at a slot whose set is not built or has an empty tier (#2030, #4337), `RULES_DO_NOT_FIT_TIERS` while its rules are more than those tiers allow (#4337); null when it would open, and for a contest past its draft. The manage page and the list's Open dialog show it as their last readiness check, with the contest's computed start |
| Update configuration | `commissioner` | `updateContestConfiguration` (was `updateManagedContestConfiguration` until #248). `DRAFT` only: refused with 409 `CONTEST_CONFIGURATION_LOCKED` once the contest is opened to the league (#117), except a squares contest's box limit, which may change while it is `OPEN` and its digits are not drawn (#711); its entries per squad stay as they are. A squares contest's game is set at create and never changes. The rules are checked as at create, against the contest's own contest type. An update that sends no `scoring` keeps the contest's (its points table, say). Members enter against these rules, so nothing reopens them: no operation returns a contest to `DRAFT` |
| List for a league | `member` | `listCurrentContests`, `GET /leagues/:id/contests/` (was `listContests` until #3980). The league's current contests (#1161): `DRAFT`, `OPEN` and `ACTIVE`, less any `DRAFT` that can never open (#1217): one with an event `COMPLETED` or `CANCELLED`, and one closing at its event's start once an event has started (a started event cannot be removed). A `DRAFT` with no events yet is listed, and so is a bracket starting after round 1 or a squares `DRAFT` with its game until its event finishes, since those close at their round or game. A `COMPLETED` one is on `listYearFinishedContests`, a championship year at a time. `DRAFT` contests are listed only to the league's commissioners and root admins (#117); the contest detail read answers a draft 404 to anyone else. Each row is a `ContestSummaryDto` (#3980, `rules/architecture-rules.md` §2 *A list answers summaries; an id answers the detail*): the contest's own facts (name, status, format, type, sport, championship year, whether members pick, when it was drawn), whether it can be opened to the league or deleted (`canOpen`, `canDelete`, by the rules those routes refuse by, #4386), and four facts one join of its covered slots gives: `locksAt` and `startsAt` (the lock and first start `getContest` answers, by the same function), `entriesOpen` (whether it takes entries now, by the rule the entry create applies) and `eventName` (what it is played on: its event's name and week, or its Season's name when it covers several events, which its template's coverage mode decides and never the count of events made so far; none with no event). The read answers its own shape (`ListedContest`, #4146): which slots each listed contest covers, with each Season slot read once however many of the contests cover it, and the events of an open contest (only the first event of one that is not open). It carries no events, covered slots, entry counts, cap, progress or anything about the viewer: a list offers the way in to a contest taking entries and the enter call refuses a full one or a team out of entries, which the contest's own read says first (`entryRefusal`). Screens about one contest read it with `getContest` instead |
| Read one | `member` | `getContest`, answering a `ContestDetailDto`: every `ContestSummaryDto` field and the contest's events, covered slots, cap and what the viewer may do. Like every contest row it carries `championshipYear` (#2021), the year it counts toward: a finished contest's breadcrumb opens Past contests at `historyYear`, the same year once the contest is final and null until then (#4386). `resultsShown` says whether its page is its board (live or final) or who has entered. No contest page prints it; Create contest's Set up alone says "Counts toward the 2025 championship", from the chosen event (#4163). A draft answers 404 to anyone but its commissioners and root admins (#117). `isBeingSetUp` says its commissioners are still setting it up. Once it is final `myFinishes` holds the places of the reader's own entries, best first, from their saved standings (#4270). Carries `isFull` (the entry cap is reached, drafts counted) and `myEntryIds` (the reader's own squad's entries, drafts included), so a page need not read the entry list to find the reader's own (#1197). It carries no count of the entries or of who has entered (#4108): `listContestEntries` answers the rows with how many of the league's active teams have entered (`enteredTeamCount`, worked out from its own rows, of `leagueTeamCount`), and only the contest page, which lists them, shows it: "8 of 30 members have entered". Where an entry has one pick a slot (survivor), the reader's own rows name that pick on the slot the contest's pages open on (`currentPick`, #4380); nobody else's row does. The reader's own rows also say whether the entry is submitted for that slot (`currentSlotStatus`, #4593), null on everyone else's. For its commissioners it carries `entryReminder`, whether they may send the entry reminder now (#4109), at one more read, the slot's last send; null for everyone else and once entries are closed. `entryRefusal` says why the viewer cannot start an entry now (`ENTRIES_CLOSED`, `NO_TEAM`, `TEAM_ENTRIES_USED`, `CONTEST_FULL`; null when they can), by the checks the entry create runs, so the contest page says it before any pick screen (#3980). An entry page reads its one entry with `getContestEntry`, whose slots each say why the viewer cannot change their picks there, null when they can (`editRefusal`), with the slot the page opens on (`shownSlotId`) and the slots it has results for (`resultSlotIds`), then either that slot's pick screen read or `getContestEntryStanding`, never both |
| Check whether it changed | `member` | `getContestStatus`, `GET /contests/:contestId/status` (#4095): the contest's `status`, `locksAt`, `startsAt`, `drawnAt` and `updatedAt`, the same for every viewer, with `answeredAt` and `checkAgainAt`, when the API wants to be asked again: half an hour before the lock while that is ahead, then every 30 seconds until it goes live, and null once it is live or final, while it has no lock, or for a `DRAFT` past its lock. An open contest page asks on load, at that time and when its tab is looked at again, and reads `getContest` again only when one of those five differs; once live, each board's `contestStatus` tells it the contest is final. A change of coverage or of rules alone moves the contest's `updatedAt`; a moved lock or first start, which leaves it, is told by its own field. It loads no event and no entry. Each API task keeps `locksAt`, `startsAt` and `drawnAt` for `cache.liveMs` (30 seconds unless set; the functional API and browser E2E lanes set 0); the `status` and `updatedAt` are the contest's own row's, read on every request, the two times are worked out, and access and a draft's 404 checked, on every request. |
| List my entries | `member` | `listMyContestEntries`, `GET /leagues/:id/contests/my-entries` (#1197): the reader's own squad's entries, drafts included and without picks, one flat list of `MyContestEntrySummaryDto` rows (#3317, #3980) for every `OPEN` and `ACTIVE` contest of the league the squad has an entry in. Each row names its contest and carries the entry's status, `openPickSlot` (the first slot of a live contest picked slot by slot whose picks this entry can change now, by the rule the pick saves refuse by, #4148, or null: a week is named until its last game an entry can pick locks, for an entry submitted for it before its first; a survivor entry is out as soon as its deciding game ends, from its own picks and their games, #4166), and `addEntryRefusal` (why the team may not start another entry in that contest, by the rule `enterContest` refuses by: closed, or the team's entries used, or null when neither holds; whether the contest is full is not weighed here, `getContest` says it, #4445), in a fixed number of reads however many contests are current. It reads no leaderboard, and no row carries a live place: that is on the contest's own page (#4166). League Home (its heroes and More contests) and My team's Your entries read it (#1763); empty without an active squad |
| Delete | `authenticated` today | `deleteContest`, `DRAFT` only. **No league check** (#193, held for discussion: any signed-in user can delete any `DRAFT` contest). Takes the entries, picks, selection state, configuration, its scoring configuration and its prize definitions with it |
| Abandoned draft cleanup | nightly cleanup | No route (#1195). Each night the cleanup deletes every `DRAFT` contest whose last event started more than 90 days ago, the same rows `deleteContest` takes, in batches of set-based deletes under the drafts' row locks; each batch is read again under the locks, so a draft opened or given a later event meanwhile is kept. A draft with no event is kept. No email goes out: members never saw the draft. The run's log line names the leagues |
| Start | *(event lifecycle)* | At its lock (its first covered slot's `locksAt`, #3078), every `OPEN` contest on it becomes `ACTIVE` in one guarded write, run by the `ACTIVATE_EVENT_CONTESTS` job, which the lock-time writer's `CONTEST_LOCKS_MOVED` queues and which queues itself for the next lock (#2927), and by each lifecycle sweep as the backstop; no event or slot status takes a contest live, and its commissioners and entrants are emailed once; a re-sent transition finds nothing left to start |
| A start that moves later reopens nothing | *(event lifecycle)* | A contest locks at its covered slot's stored lock (`locksAt`, #3074), written by the lock-time writer and frozen once it passes (#3078). Before it passes the lock follows the feed's start both ways, so a contest still open simply closes later. Once it has passed nothing moves it: a game postponed or moved later after the lock leaves the contest live and its picks locked, and a game postponed before its lock with no new date keeps its old lock (#2701 reversed). The `REOPEN_EVENT_CONTESTS` job and its handlers are retired; the "Event postponed, picks are open again" email (`CONTEST_REOPENED`) and its job had no case left and were removed (#3105, #3189). A season contest's later week takes pick changes until its own slot's lock as any later week does |
| Read the contest leaderboard | `member` | `getContestLeaderboard`, answering the cross-sport `ContestLeaderboardResponse` (#248): each entry as a `ContestEntryStandingSummaryDto`, its place and contest total (`totalText`, as the scoring definition shows it) with no pick (#4097); `getContestEntryStanding` opens one entry's lineup in one event. Every contest type's leaderboard says how many entries its whole board holds (`entryCount`, the same when it is narrowed), a survivor board how many are still in (`stillInCount`), and a bracket board the reader's own best placed entry (`myBestEntryId`, added to the kept board for each reader at one read of their team, with an ETag of its own) (#4270). On every contest type's leaderboard a final board's rows also state their `podiumPlace` (#4386): 1st, 2nd or 3rd by finishing place, ties sharing it. Beside the rows: the covered slot an opened row is read for (`contestSeasonSlotId`), every event the contest covers as the board's own `events` (#4095: name, start, status and whether its picks are revealed, which the page's event switcher and cancelled notice read), the counting rule, and the round one event is on (`currentRound`) for the event asked for (`sportEventId`), else the latest whose picks are revealed; 404 `CONTEST_EVENT_NOT_IN_CONTEST` for an event the contest does not cover. It says when to read it again (`checkAgainAt`, 30 seconds on while the contest is live, null once it is final). A prediction contest is 422 `CONTEST_FORMAT_MISMATCH`: a bracket has its own leaderboard, below. Live contests compute from event scores; a `COMPLETED` contest answers from its `ContestEntryStanding` rows (#246), so a score correction after settlement does not rewrite a finished result. A settled event answers from its frozen `ContestEntrySlotStanding` rows (on the event's first covered slot, #2016), so only the events still live are scored, from one read of the contest's entries and one of their picks in those events (#1162). A board showing a settled event reads none of its field, picks or games (#4159): `currentRound` is then null, and an opened row reads its own saved picks. In a contest of several events, an entry that skipped an event under way ranks in it at its missed lineup's score (#714), as settlement ranks it, so the last live board is the settled result. Settlement ranks each event with the board's own function (`rankContestEvent`), and a bracket, pick'em or survivor contest freezes the standings its live board reads, so there is one computation and the frozen places and scores are the ones the board last showed. The board is computed on a read and kept by the leaderboard cache (`LeaderboardCache`, #3114), one per API task, under a key of what the board is computed from: the contest's version, its entries, its locked slots and covered events, and the sum of those events' schedule versions (`SportEvent.scheduleVersion`, moved by each write that moves an event's locks or its start, so a moved kickoff or lock that changes when the next picks reveal brings a new board, and a write that moved neither keeps the board) (the structural part), and the sum of those events' results versions (`SportEvent.resultsVersion`, moved by every write of their results, #3113). A read whose key matches a kept board answers it with no computation. A change to the structural part waits for a new board. A change of results versions alone answers the board kept for the earlier versions while one computation of the new one runs, for at most `cache.board.staleMs` (60 seconds) after the last read whose key matched it. A kept board is never answered past its next reveal (the soonest start of an event or game whose picks it still hides). No write queues a leaderboard job, and a read writes nothing. A participant's or a squad's name is not in the key, so a rename shows on the next board the key brings. The access check runs on every read. Each answer carries an ETag that is the hash of the board's key (`"lb-…"`, #1436), the same from every API task, so a poll that sends it back in `If-None-Match` while the board is unchanged is answered 304 with no body, without the board being mapped or serialized; this holds for the bracket, survivor and pick'em leaderboards too. The live standings emails compute their board afresh. There is no golf fallback: every contest is created with the configuration it scores by, so one without is a fault (500); a contest whose scoring definition scores no participant is 422 `CONTEST_LEADERBOARD_SCORING_MISMATCH` |
| Open one entry's row on a leaderboard, or its own page once its picks have closed (#4105), whatever the contest type (#4096) | `member` | `getContestEntryStanding`, `GET /api/v1/contests/:contestId/leaderboard/entries/:entryId?contestSeasonSlotId=`, answering `ContestEntryStandingDetailDto`: the entry's place and total in the contest, its place and total in that covered slot, its scored picks there (a survivor pick's game with how the picked team came out of it), and in a contest picked slot by slot whether the entry missed the slot (`slotMissed`, #4381). `ContestEntryStandingService` slices the kept board while the slot is in play and reads this entry's saved rows once it has settled; it builds no board of its own. A bracket's picks carry the round it is on (`currentRoundNumber`) and how each side came out of its game (#4389). It says when to read it again (`checkAgainAt`, counted from `answeredAt`): every half minute while the slot is in play, never once it has settled. The web app shows an entry's page with it, a bracket opened from its leaderboard included; the other leaderboards' rows move onto it in #4097. A pick'em or survivor pick is its own team's until its game has kicked off. 422 `CONTEST_FORMAT_MISMATCH` for a squares contest, `CONTEST_LEADERBOARD_PICKS_HIDDEN` before a lineup's or bracket's picks are revealed; 404 `CONTEST_SLOT_NOT_IN_CONTEST`, `CONTEST_ENTRY_NOT_FOUND` |

### ContestEntryStanding

An entry's result, frozen when its contest settles. One row in every sport: `totalScore` is the
settled total its position was ranked from, in the unit of the contest's scoring definition (a
golf to-par total, a race's points), so no scoring family keeps a settled-total table (#695).
No counting rule's N is frozen with it (#2016): a board counts picks under the rule as configured.

| Operation | Role | Notes |
|---|---|---|
| Write | *(settlement)* | Written once per entry when the contest's last covered slot finishes (`COMPLETED` or `CANCELLED`, 18.A), in the contest's item of the slot's `SETTLE_SLOT_CONTESTS` job, as the sum of the entry's `ContestEntrySlotStanding` totals. A cancelled slot writes no standings and adds nothing to any total, so a contest whose every covered slot is cancelled completes with no standings (#743); settlement is its single writer. An event's own status settles nothing. A contest already `COMPLETED` is skipped, so re-settling cannot rewrite it; a `DRAFT` (never opened) contest is skipped too and keeps its status, since a draft leaves only by being opened or deleted (#117). No route moves a contest back out of `COMPLETED` (the unused reopen, close-early and extend-deadline endpoints were deleted) |
| Read | `member` | Through the contest leaderboard of a `COMPLETED` contest |

### ContestEntrySlotStanding

An entry's result in one covered slot of its contest (#713, #2016), frozen when that play
completes: the same columns as `ContestEntryStanding` plus `contestSeasonSlotId`, a slot of the
contest's own: the finished week itself in a contest picked week by week (pick'em, survivor), the
contest's one entry slot in any other (18.A). Only entries that submitted get one; a contest of one
event has one per entry, equal to its total.

| Operation | Role | Notes |
|---|---|---|
| Write | *(settlement)* | Once per contest per covered slot, when the slot is `COMPLETED` (18.A); a weekly contest's week as it finishes, any other contest's when its last slot does. A slot that already holds its rows is not rewritten, and a `CANCELLED` slot writes none |
| Read | `member` | As `slotResult` on an entry's opened leaderboard row (`getContestEntryStanding`), null in a contest that ranks one part, whose result is the contest's (`hasSeveralResults`, #4270) |

### ContestEntryPick

A selection on an entry. **One write path**, `ContestEntryPickService`: `changeEntryPick` for a
select or unselect (#1259), which locks the entry row and decides on its picks under that lock,
and `recordDraw` for a random draw. A submit goes through `settleEntryEvent`, which takes the same
lock, so a submit and a pick change on one entry judge the lineup and the entry's status one after
the other (#1300): a pick change that leaves a submitted lineup short sends it back to DRAFT even
when the submit committed while the change waited. Both copy the contest's format onto the pick inside their
transaction so the per-format unique indexes hold (plans/117 §7.1, deleted with its epic; retrieve via
`git show c0191969^:plans/117-league-contest-substrate-redesign.md`). Its port, `ContestEntryPickRepository`, is read-only by
design (#247), so no adapter or fake can become a second way in. The selection operations
themselves are the selection room's: `SelectionService` is the shared handler (auth, the pick window,
availability, persistence) for the room, a submit and a draw, and `EntryPickChangeService` saves one
pick (#3973), reading only the one entry, the actor's seat on its squad, the field row's one event and
that event's pick sheet (`SportEventTierService.getPickSheet`: the set's tiers and cap, no rows or names).
Each of the room's loaders reads its one event and is named for the one operation it serves
(`loadRoom`, `loadEntrySlotRoom`, `loadDrawRoom`, `loadDraw`, `loadReceipts`). Until the event's picks are
revealed the room, and a submit's answer, read only the viewer's own entries' picks and every entry's
pick count (`countByEntriesInEvent`), never the other teams' picks it hides; the counts only decide
whether every entry is full (`isComplete`, the room's status), and the answer carries none. A pick
change reads its picked row by id and, under the entry's lock, the tier and price of the rows the
entry holds (`getPickSheetRows`), and a budget answer only the cheapest open rows
(`getCheapestOpenRows`), so nothing it reads grows with the field. The receipts job and the
automatic draw read their own narrow sets (`loadReceipts`, `loadDraw`: no field names). What varies by contest type, including the tiered
replace-on-full rule, is a `SelectionEngine` looked up by `ContestType`
(`selections/selection-engines/`, #198). The registry is exhaustive: every contest type has an engine (#605).

**Entries and picks change in one window**, `areContestEntriesOpen` (contests/entry-window): the
contest is `OPEN`, not yet drawn (a random draw closes entries, #601), its league is active
(#2692), and its event has not reached its scheduled start time, the cutoff opening a
contest also uses. The scheduled start closes the window even when the event's status update to
`IN_PROGRESS` is late. Entering, renaming, setting a tiebreaker and withdrawing answer 409
`CONTEST_ENTRY_LOCKED` outside it; the selection room's picks answer 409 (below). A re-entry is
numbered past the highest entry number the team holds in the contest, because a withdrawal
deletes only the entry it names and keeps the others. The list and single-contest reads answer
`entriesOpen` from this rule (#2881), and the web reads it rather than judging the window itself.

**Whether an entry's picks can change is one rule**, `slotPicksRefusal` (contests/entry-window,
#4110), asked per covered slot: the entry is the viewer's own team's, the league is active, the
contest is `OPEN` or `ACTIVE` and undrawn, the entry is not out (survivor), it was submitted before
the slot's first lock once that has passed, and the slot still has a game to lock (every pick closes
at the first lock in a contest not picked game by game). The pick saves and the submit refuse by it,
and the reads answer it: `editRefusal` on each slot of `getContestEntry` (null when they can change), `canEdit` on the game picks read,
`acceptsPicks` on the selection room, and `isPickingOver` on the contest for every slot at once.

**A league's plan caps a contest's entries** (#947): `ENTRIES_PER_CONTEST` (Free 20, Pro 50,
Premium 100, Platinum 500) counts every entry in the contest, every team's and drafts
included. Entering a full contest answers 409 `CONTEST_FULL`. The count is taken inside the
entry's create transaction, under the contest's row lock, so two entries racing for the last
place cannot both get it. The cap is read when the entry is created: moving the league up lets
the next entry in at once, and moving it down removes no entry, which can still be renamed,
picked and submitted.

**An expansion raises one contest's cap** (#980, the #931 plan §4). A `contest_expansions`
row says the contest takes up to its band; the cap is the higher of the plan's and the
contest's highest band (`contestEntriesCap` in the plan entitlements service), so an expansion
never lowers a cap and a plan with more room always wins. Rows are append-only: a step up adds
one, and the lower bands stay as its history. Each expansion has a `league_payments` line, the
league's payment history (date, amount in cents, description, contest, payer; no card data),
which is $0 while payments are off or when a root admin gives it. The entry repository reads the
contest's band under the same row lock it counts under. Deleting a contest drops its expansions
and keeps its payment lines with no contest named.

**Expanding a contest** (#987). Each plan has its own expansion price list in the `BILLING_CONFIG`
settings group (Root admin › Pricing, a plan's dialog; bands and prices must rise down each list). A
contest is offered the bands above its current cap, from its creation until it stops taking
entries, and a step up costs the band's price less what was paid for the contest's expansions
so far, never less than nothing (#2412): an expansion given free earns no credit, and a price
change never moves the credit. Commissioners see this under Commissioner tools › the contest › Entries
(`GET`/`POST /api/v1/leagues/:id/billing/contests/:contestId/expansion`); a contest's
`entriesPerContest` on `ContestDetailDto` is its cap with the expansion applied. While
`paymentsEnabled` is off, Expand applies at once and records a $0 line described "free while
payments are off"; while it is on, Expand answers 409 `PAYMENTS_CHECKOUT_UNAVAILABLE` until
checkout exists (#981), never a pretend charge. A root admin can give any band above the cap
free with a reason (`POST …/expansion/grant`), recorded as a $0 line naming the reason. Each
expansion emails the league's other commissioners ("Contest expanded", `CONTEST_EXPANDED`); a
grant names Poolmaster and goes to every commissioner.

**Payment history** (#987). A league's commissioners and root admins see every `league_payments`
line on the league's Plan page (Commissioner tools › Settings › Plan) (`GET /api/v1/leagues/:id/billing/payments`), newest
first, with its contest and payer; a user sees the payments they made in any league on My
profile (`GET /api/v1/users/:userId/payments`, the user themselves or a root admin). Lines keep
their description when the contest or payer is later deleted. A root admin's grant names no payer
to the league and is not on the admin's own list. Its reason is kept in its own row (`league_payment_grants`),
and the page words the line "given free by" the product's current name when it shows it (#1080),
so the stored description never names the product.

**An entry counts only once submitted** (#481). It is created `DRAFT`, and its owner submits it
when the lineup is complete. The leaderboard, settlement, the contest-started email and a
contest's `entryCount` read `SUBMITTED` entries alone. A draft is kept, never deleted, so its
team can still see and finish it before tee-off; one left unsubmitted at tee-off simply doesn't
count.

| Operation | Role | Notes |
|---|---|---|
| Read the selection room | `member` | `getSelectionState`, for one event of the contest (`sportEventId`; default the next event not yet started, else the last; 404 `CONTEST_EVENT_NOT_IN_CONTEST` otherwise). The response names the event, whether it takes picks now (`acceptsPicks`) and why the viewed entry cannot be submitted (`submitRefusal`, null when it can, #4364; a pick change answers the same). A contest that covers no event (only a pre-#713 row whose event was never set) answers 409 `CONTEST_EVENT_REQUIRED`. A `DRAFT` contest answers 404 `CONTEST_NOT_FOUND` to anyone but its league's commissioners and root admins, as the contest read does (#117). While the contest is `DRAFT` or `OPEN` and not yet drawn, picks are hidden from other teams (`areEventPicksRevealed`; from `ACTIVE` on, an event's picks are revealed once that event starts): the history carries only the caller's own entries, and `entryId` names another team's entry only from `ACTIVE` on, falling back to the caller's own before that. Any active member of the entry's squad, co-owners included, reads it as their own. A tiered room lists the field by tier; a budget room lists it as one group, dearest first, and adds `lineupSummary` for the viewed entry: spent, remaining, whether it is over the cap, open places and what the cheapest available golfers would cost to fill them (#93) |
| Place, swap, unselect | squad member | `selectContestPick` and `unselectContestPick` (#1259), one field row of one entry by its id, on the event of that row, only while the contest is `OPEN` or `ACTIVE` and that event's start time has not passed (the status follows the event's move to `IN_PROGRESS`, which can lag): 409 `CONTEST_ENTRY_LOCKED` otherwise, the code the entry's own create, edit and withdraw answer with 400. Selecting a held golfer, or unselecting one not held, changes nothing; unselecting works for a golfer who has since withdrawn, but never in a random draw, whose dealt picks are final (422 `SELECTION_DEALT_BY_DRAW`); a new pick of a withdrawn golfer is 409 `PARTICIPANT_UNAVAILABLE`. Budget (#93): the salary cap never refuses a pick, so an entry can go over while it rearranges; a golfer with no price is 409 `PRICE_MISSING`. A change that leaves a `SUBMITTED` entry's lineup short, or over a budget contest's cap, sends that event back to `DRAFT`; a swap within a full tier, or one that stays under the cap, keeps it submitted. Each answers with only what changed on the entry: its picks in the event, its status there and its lineup summary, never the whole room |
| Withdraw an entry | squad member | `withdrawContestEntry`, `DELETE /api/v1/contests/:contestId/entries/:entryId` (#2673): removes the named entry of the team (404 `CONTEST_ENTRY_NOT_FOUND` for another team's), with its picks, predictions and squares boxes, for every contest type, picks made or not, until the contest's entry cutoff: while it is `OPEN`, undrawn (a random draw's deal or a squares board's digits) and its first covered game has not started. 409 `CONTEST_ENTRY_LOCKED` after that. The contest read's `canWithdraw` answers the same rule, and the contest page offers "Withdraw" on each of the viewer's own entries, naming it in the confirm, only on it |
| Submit an entry | squad member | `submitContestEntry`, `POST /api/v1/selections/:contestId/entries/:entryId/events/:sportEventId/submit` (#481, per event since #713): submits that event's picks (its `ContestEntrySlot`, #2016), in the same window as picks (409 `CONTEST_ENTRY_LOCKED`). The lineup must hold the full roster with exactly each tier's picks: 409 `ENTRY_LINEUP_INCOMPLETE` names the short tiers otherwise. A budget lineup must also cost no more than the salary cap, summed in cents: 409 `ENTRY_OVER_BUDGET` otherwise, reported only once the lineup is complete (#93). Where the contest has a tiebreaker the entry must have a guess, saved before or sent with the submit: 409 `CONTEST_TIEBREAKER_MISSING` otherwise, naming `tiebreakerValue`, reported last (#4323). Submitting a draft sends the "Entry submitted" email. The body is optional, `{ entryName?, tiebreakerValue? }` (#4313): each left out stays as it is, and the call is all or none, so a refusal of the name (409 `CONTEST_ENTRY_NAME_DUPLICATE`, or `CONTEST_ENTRY_LOCKED` once the contest's entries have closed), of the tiebreaker (409 `CONTEST_TIEBREAKER_NOT_TAKEN`, 422 `CONTEST_TIEBREAKER_OUT_OF_RANGE`) or of the submit saves nothing. Their one owner is `ContestService.changeEntryDetails`, which `updateContestEntry` calls too. Submitting a submitted entry leaves it submitted and saves only what it carries |
| Run a random draw | `commissioner` | `runContestDraw`, `POST /api/v1/selections/:contestId/draw` (#601). A random-draw contest's one explicit release action, after members enter and before tee-off: the event's available field is shuffled by a fresh seed and dealt round-robin to the shuffled entries, `picksPerEntry` each; leftovers are not dealt, and withdrawn golfers never are. One transaction writes the `contest_draws` row (seed, field order, entry order, who ran it), every pick (`isAutoPicked`), submits every entry, and queues the job that emails the receipts. From then on the contest's entries are closed and its picks are public (`areEventPicksRevealed`), though it stays `OPEN` until its event starts. Final: no undo, no redraw. Before the draw an entry holds no picks; any pick is 422 `SELECTION_DEALT_BY_DRAW`. A draw picks from no tier set (#4080): its room and receipts read none, the room lists the field by name, and no row or pick carries a tier or a price. 422 `CONTEST_NOT_RANDOM_DRAW`; 409 `CONTEST_DRAW_ALREADY_RUN` (also a draw racing another), `CONTEST_DRAW_NOT_OPEN`, `CONTEST_EVENT_ALREADY_STARTED`, `CONTEST_DRAW_NO_ENTRIES`, `CONTEST_DRAW_FIELD_TOO_SMALL` (fewer available golfers than entries × `picksPerEntry`), `CONTEST_DRAW_ENTRIES_CHANGED` (an entry came or went while it dealt; nothing written). A contest nobody draws is drawn the same way at its covered slot's lock (#3078) by the `DRAW_SWEEPSTAKES` job, with no one as its drawer (#2700); one its field cannot deal raises a `SWEEPSTAKES_CANNOT_DRAW` error for root admins |
| Preview a roster setup | `commissioner` | `previewRosterPicks`, `POST /api/v1/leagues/:id/pick-preview/roster` (#1612): the pick screen a tiered or budget setup gives members, from the create or edit form's unsaved rules and the event's real field, tiers and prices, with the commissioner's trial picks marked. The tapped row (`change`) is taken on the picks sent by the rule an entry's tap follows, the answer holds the picks that stand (`sportEventParticipantIds`), and a refused tap changes nothing. It reads the event the way the room does and writes nothing; whether the trial picks make a submittable lineup and a budget setup's spend come from the same engine calls the room makes. 404 `SPORT_EVENT_NOT_FOUND`, 422 `PARTICIPANT_NOT_IN_EVENT` for a trial pick or a tapped row outside the field, 409 `CONTEST_EVENT_NOT_PRICED` for a budget setup on an unpriced event |

### ContestEntryRoundMatchPrediction

A prediction contest entry's pick of one game (#716): the team it says wins (a field row of one
of the teams the game offers the entry) and, in a confidence pool, a value from 1 to the event's
number of games. One per entry per game; the database checks the value is at least 1, and the
service everything else. `PredictionService` is the shared handler and `PredictionEngine`
(`selections/prediction-engines/`) the code that varies by type: which teams each game
offers, the rules on confidence values, the tiebreaker, and a week that may be submitted, and how
picks score. When a type's picks close (`pickWindow`: each at its game's start for pick'em and
survivor, at the event's start for a bracket) is a fact of its `ContestTypeDefinition` (#4573).

A bracket is picked from the event's first round to its final, and its window closes at the
event's start. The window is the typed `ContestCutoff` in `contests/entry-window.ts`:
`EVENT_START`, or `GAME_START` with the Game for a squares contest (#2050). A bracket that starts at a
later round is not offered (#2172); a late-start bracket returns as its own setup (#2171).

In a bracket (#721) a later game offers the teams the entry picked to win the games feeding it,
and in a reseeded round its picked winners paired by seed (`proposeRoundMatchups`, the rule the
admin's reseeding uses); the rules are in `scoring-families/head-to-head/bracket-picks.ts`. A
pick is correct when its team wins a game in that round, and earns the round's value under the
contest's `KNOCKOUT_ROUND_POINTS` settings plus any upset bonus; a pick whose team is out is
busted. Settlement freezes a bracket's standings and completes the contest.

In a pick'em pool (#717) a correct pick earns 1 point straight up, or its confidence value in a
confidence pool; a pick on a lost game or a tie earns nothing, and a pick on a game cancelled
after it was made is not scored or counted, the other values kept as submitted. A confidence
week's values run 1 to its confidence count (`contestConfidenceGames`, #2674): its
covered games (never a cancelled one), those postponed or moved away included, and for an
entry a game cancelled after it gave that game a value. A voided or cancelled pick keeps its
value and scores 0, no other pick may take that value, and so a void never leaves an entry's
values out of range; the API answers the week's `confidenceCount` and the values a pick may
take (`confidenceValues`), and the pick screen offers those. A game's first pick saved with no
value takes the highest of them no other pick holds, and a value another pick holds is exchanged
with it. The rules are in
`scoring-families/head-to-head/game-picks.ts`, and `contests/pick-em-standings.ts` is the one
read of a week's standings for the leaderboard and settlement. When a week's slot completes,
settlement freezes each submitted entry's points and place for it as a
`ContestEntrySlotStanding` (place 1 is the week's winner), once: a later result correction
changes nothing. When the last week finishes, the weeks are summed into each entry's
`ContestEntryStanding` and the contest is `COMPLETED`. A cancelled week counts for nothing (#743).

In a survivor pool (#719) an entry picks one team a week to win, never a team it picked in
another week it submitted (compared by participant, since each week has its own field rows). A
new pick replaces the entry's other one, while the old pick's game is still open. A loss, a tie,
or a week not submitted by its first kickoff costs the entry a life, and it is out when that was
its last: a contest gives each entry 1 life, or 2 when its rules set `lives` (#1754). A week that
costs a life the entry stays in with is `LIFE_LOST`; its team counts as used, and the entry keeps
picking. A pick on a cancelled game survives, and a cancelled week counts for nothing. An entry
that is out picks no later week. The
rules are in `scoring-families/head-to-head/survivor.ts`, and `contests/survivor-standings.ts` is
the one read of the season for the week screen, the leaderboard and settlement. When a week's
slot completes, settlement freezes 1 for each entry that came in still standing and survived the
week, 0 for one that went out in it, and nothing for an entry already out. When a week leaves one
entry in, or none (#4625), or the last week finishes, the weeks survived are summed into
`ContestEntryStanding` and the contest is `COMPLETED`. A contest that ends with weeks left to
play saves the week it ended on (`endedEarlyOnContestSeasonSlotId`): no later week is settled,
picked, listed in `coveredSlots` or shown on the board, and a Re-settle of a corrected week writes
the places again over the weeks played without starting the contest again or moving its end.
Entries still in rank first, then by lives left, then by weeks survived; entries
out in the same week share a place. A survivor week has no tiebreaker. The "you're out" line of
the live standings email reads the week that put the entry out, so a lost life it stays in with
sends none. Lives, like every setting, lock once the contest opens.

A survivor pool on a playoff bracket (#785) picks each covered round as a week of its own: a
survivor week is a covered slot (#2016), keyed by its `contestSeasonSlotId` on the board and the
pick screen alike, and named by its slot. The event is submitted once, with exactly one pick in its
first round; each later round takes at most one pick, saved any time before that round's first
game, a new pick replacing the old one in the round. A team is
used once across every round and week. A round that starts with no pick puts the entry out, so an
entry left with no unused team in a round is out. Only the opening round's games must have both
teams when the contest is created. The event's standing is the rounds it survived.

A contest's tiebreaker is in the model (#368, #2018): its `ContestScoringConfiguration`'s
`ContestScoringTiebreaker` names what an entry guesses (`GAME_TOTAL_POINTS`, the tiebreaker game's
total points; `WINNING_SCORE_TO_PAR`, the winning score against par) and the lowest and highest
guess taken. Templates are seeded with their league's range by migration and a contest copies its
template's at creation; no row means the contest has no tiebreaker. Every save of a guess checks it
the same way for every sport (`tiebreakerGuessIssue`): 422 `CONTEST_TIEBREAKER_OUT_OF_RANGE` outside
the range, and `CONTEST_TIEBREAKER_NOT_TAKEN` (409 on game picks, 400 on the entry update) where the
contest has none. An entry is submitted with a guess wherever the contest has a tiebreaker (409
`CONTEST_TIEBREAKER_MISSING`), whatever its contest type (#4323); a roster entry's guess can be changed, never
cleared. A random draw submits every entry itself, with or without a guess. Entries tied on score in a slot are ordered by the guess closest to the actual
value, an entry with no guess after every guess; still tied share the place.

Every pick'em and bracket setup is seeded with a tiebreaker (#717): a guess of its tiebreaker game's total points.
The tiebreaker game is the event slot's (#2048, `SportEventSlot.tiebreakerGameId`, read on each
round's `slot.tiebreakerMatchId`): a bracket's is its FINAL slot's, a pick'em week's its week's.
The rule chooses it as soon as the slot has a game: the latest scheduled start with ties to the
lower Game id, a game with no start yet ranking after every scheduled one (the later round first),
so a bracket's final is its tiebreaker game from entry time, before the schedule dates it. It runs again after each write to the event's games (`EventDerivations`)
until the chosen game starts. A root admin can choose another of the slot's games until then
(below). A cancelled or moved game is replaced by the rule's choice, whoever chose it, with a
`TIEBREAKER_GAME_REPLACED` finding; guesses stay on the entries and carry over, open again until
the new game starts. Every replacement of one game by another, the rule's or a root admin's, is
written with the `SLOT_TIEBREAKER_GAMES_CHANGED` domain event's `CONTEST_EVENT_CHANGED_EMAILS` job
for each open or live contest covering the slot (#2016); the job emails only the owners of the
entries that guessed on that slot ("New tiebreaker game: Week 14"). A slot's first game, or a slot
left with none, tells nobody. It is kept per
event on `ContestEntrySlot.tiebreakerValue`, saved with the picks (the entry update refuses
one with 422 `CONTEST_FORMAT_MISMATCH` on a prediction contest), needed to submit where the contest has a tiebreaker, changeable,
and hidden from other teams, until that game's pick locks. Among entries with the same points
for the event, the one closest to the game's total ranks first. The total follows the slot's
`seriesFormat` (`tiebreakerTotalOf`, #4622): a single game's combined score, the last Game played of
a best-of series, every leg of a tie over legs; the answers name it as `tiebreakerSeriesFormat`, so a
screen says which. In a decided series, a later correction of a score that total is read from raises
`RESULT_CHANGED_AFTER_SETTLEMENT` for the slot, whoever still won. Every route
below answers 422 `CONTEST_FORMAT_MISMATCH` for a roster contest, as the selection room does
for a prediction contest. Cancelled games are not picked and are left out.

A pick'em or survivor pick on a game that will not be played in its week is voided (#2016): the
feed marks the game `POSTPONED`, or every Game of it moves to another week. The write that says
so queues `VOID_UNPLAYED_GAME_PICKS` for the event (`GAMES_POSTPONED_OR_MOVED`), whose job stamps
each standing pick on those games with `voidedAt` and `voidReason` (`GAME_POSTPONED` or
`GAME_MOVED`), with the event's new results version (#3113) and one `REOPEN_VOIDED_ENTRY_WEEKS` job per
contest it voided in (#2916) in the same write; each contest's job sends its own weeks back to
draft, as below. The game leaves the week's
games, so the week needs one pick fewer; a voided pick scores nothing, and in a survivor pool
its week is survived and its team is not used. Before the week's first kickoff, a submitted
week the void leaves short (a confidence pool's values no longer 1 to the game count) goes back
to `DRAFT` for the entry to fix and submit again; after it, the week stays as it is and, in a
survivor pool, a draft week can be picked again on a game still to start. A bracket's picks are
never voided: its postponed game is still played. A pick saved again on the game stands.

| Operation | Role | Notes |
|---|---|---|
| Read an event's game picks, for a pick screen | `member` | `getGamePicks`, `GET /api/v1/selections/:contestId/entries/:entryId/events/:sportEventId/game-picks`: the event's games in game-number order with the entry's pick on each, whether each game is locked and revealed, the entry's status for the event and why the caller cannot submit it now (`submitRefusal`, null when they can, #4323). Each game carries its sides (#2016), in side-number order: where each plays game 1 (`homeAway`: `HOME`, `AWAY`, or `NONE` at a neutral site), the team really on it (`team`), the team the entry's own picks put there (`predictedTeam`: in a bracket the picked winner of the game feeding the side, or on a third-place game's side the team picked to lose the semifinal that sends its loser there, #3853), and the side's own spread in a pool against the spread (`sideSpread`, #4613: -3.5 on one side and 3.5 on the other, null in every other pool). Each pick names its team and its side (`sideNumber`; there are no tie picks, #2016). The entry's own team sees every pick; anyone else sees a pick once its game is revealed (`areMatchPicksRevealed`: at that match's Game 1 lock once the contest is `ACTIVE`, or in a bracket at the contest's lock, #3078), and until then the real teams as the predicted ones. No score is sent: a side says whether its team won (#4064). Each pick carries its outcome and points, and the entry its points, its max possible points (shown to another team once every pick is revealed), its tiebreaker, the tiebreaker game and why the caller cannot give or change the guess now (`tiebreakerRefusal`, null when they can, #4613: the rule a save of the guess refuses by). While the week is played they follow the results; once it has settled (`ContestSeasonSlot.countedGameCount` is set) they are what its settlement saved, so a corrected score changes them only with the slot's Re-settle: a submitted pick with nothing saved is still undecided, and a week never submitted has none (#4064). A bracket also carries `bracket` (#4389): the round it is on (`currentRoundNumber`: the lowest with a game still to finish, null once all have) and the champion picked, with `isOut` once that pick is busted; a side's outcome names the team that beat a wrong pick. The pick preview sends the same. A survivor week (#719) also carries `survivor`: the week number that put the entry out, the week number of each of the event's covered slots (`slotWeeks`, by `contestSeasonSlotId`, each with its `name` and `roundOfEvent` as on the survivor leaderboard: a survivor week is a covered slot, in play order, #2016; one for a regular-season week, and each game carries the Season slot it is played in), and, to its own team only, on each side whose team it has used, the week it was picked in (`pickRefusal` `TEAM_USED` with `usedInSlot`, #4294), so the pick screen can grey a used team as "Used · Week 11". An entry picks only the games of the contest's covered slots, in every contest type: a game of a slot the contest leaves out (a play-in) is 404 `PREDICTION_GAME_NOT_FOUND`. The entry's own team also gets its voided picks (`voidedPicks`, each with its team, `reason` and, for a game moved to another week, `movedToSlotName`: that slot's name as every screen shows it, read in one statement only when the entry has a moved pick, #2016); anyone else gets none |
| Save picks | squad member | `saveGamePicks`, `PUT` on the same path: one or more picks, all or none, each replacing the entry's pick on its game. A pick names the team it says wins; there are no tie picks (#2016). While the contest is `OPEN` or `ACTIVE` (409 `CONTEST_ENTRY_LOCKED` otherwise, and once the event's first game has started for a week still in draft, which doesn't count). 404 `PREDICTION_GAME_NOT_FOUND` for a game not in the event; 409 `PREDICTION_GAME_STARTED` once a game kicks off (its scheduled time, else the event's start, or its status moved on); 422 `PREDICTION_TEAM_NOT_IN_GAME` for a team the game does not offer the entry; 422 `PREDICTION_CONFIDENCE_INVALID` for a value in a straight-up pool, a bracket or a survivor pool, or outside 1 to the game count. In a survivor pool one pick per request (422 `PREDICTION_ONE_PICK_REQUIRED`), replacing the entry's pick on another game while that game is open (409 `PREDICTION_GAME_STARTED` once it has kicked off); 409 `PREDICTION_TEAM_ALREADY_USED` for a team the entry picked in another week it submitted, and 409 `PREDICTION_ENTRY_ELIMINATED` for an entry that is out, on every write. A value may repeat while the week is a draft. In a bracket, picks in one request can build on each other, a later pick that no longer follows from the entry's picks is cleared in the same write, and `tiebreakerValue` sets the event's tiebreaker (409 `CONTEST_ENTRY_LOCKED` once the tiebreaker game's pick has locked, and while that game or its lock is not set; 422 `CONTEST_TIEBREAKER_OUT_OF_RANGE` outside the contest's range, 409 `CONTEST_TIEBREAKER_NOT_TAKEN` where it has none, which takes a null, as there is nothing to clear). `entryName` renames the entry in the same save (#4313; 409 `CONTEST_ENTRY_NAME_DUPLICATE`, or `CONTEST_ENTRY_LOCKED` once the contest's entries have closed): only the Save of a submitted entry's name and tiebreaker sends it, never a press on a pick. Before the first kickoff, a change that leaves a submitted week invalid sends it back to `DRAFT`; after it, the change is refused instead |
| Submit the week | squad member | `submitGamePicks`, `POST …/game-picks/submit`: the week's `ContestEntrySlot` goes `SUBMITTED` once every game is picked (409 `PREDICTION_WEEK_INCOMPLETE`) with, in a confidence pool, values 1 to the game count, each once (422 `PREDICTION_CONFIDENCE_INVALID`), and with its tiebreaker where the contest has one (409 `CONTEST_TIEBREAKER_MISSING`), saved before or sent with this submit. The body is optional, `{ entryName?, tiebreakerValue? }` (#4313): each left out stays as it is, and a refusal of the name, the tiebreaker or the submit saves nothing, with the codes *Save picks* gives. A survivor week is submitted with its one pick (422 `PREDICTION_ONE_PICK_REQUIRED`) of a team not used (409 `PREDICTION_TEAM_ALREADY_USED`), and no tiebreaker. Only before the first kickoff (409 `CONTEST_ENTRY_LOCKED`). Submitting a submitted week leaves it submitted and saves only what it carries. No email is sent yet. A save, a clear and a submit each lock the entry's row and judge the week as it stands under that lock (#1268), so a change that committed while another waited is judged too: a submit that waited on a clear is refused for the missing pick, and a clear that waited on a submit sends the week back to `DRAFT`. The contest's next board reads the week's new status (#3114) |
| Preview a game setup | `commissioner` | `previewGamePicks`, `POST /api/v1/leagues/:id/pick-preview/games` (#1612): the pick screen a pick'em, bracket or survivor setup gives members, from the form's unsaved rules and the event's real games and lines: the games an entry would pick, each locked as it would be once the contest opens, with the trial picks resolved as an entry's are (a bracket's later games hold the teams the earlier picks put there; a pick that no longer follows, or a confidence value it does not take, is dropped). Its games are in the shape the pick screen reads of an entry's, never revealed or scored. It says how the screen is drawn from the contest type's definition (`entryMethod`, `onePickPerRound`). Writes nothing. 404 `SPORT_EVENT_NOT_FOUND`, 404 `PREDICTION_GAME_NOT_FOUND` for a trial pick on a game the setup does not pick |
| Read a bracket leaderboard | `member` | `getBracketLeaderboard`, `GET /api/v1/contests/:contestId/bracket-leaderboard` (#721): every entry that submitted its bracket with its points, its max possible points (points plus the round value of every pick whose team is still in, an upper bound), its champion pick and its place. Each row is a `ContestEntryStandingSummaryDto` with no other pick (#4097); `getContestEntryStanding` opens one entry's bracket. The board names its `events`, says whether it `standsLevel`, and says when to read it again (`checkAgainAt`, 30 seconds on while the contest is live, null once it is final). Entries level on points are ordered, once the final is played, by how close their tiebreaker was to the final's total points (of its last game when it is a best-of series, #4622); entries still level share a place. Once the event has started (409 `CONTEST_LEADERBOARD_PICKS_HIDDEN` before); 422 `CONTEST_FORMAT_MISMATCH` for any other contest. A `COMPLETED` contest answers from the standings frozen at settlement. A cancelled event counts for nothing (#743): `eventCancelled` is true and every entry stands unscored. Like the contest leaderboard, it is computed on a read and kept by the leaderboard cache (#3114); every pick is revealed when the event starts |
| Read a survivor leaderboard | `member` | `getSurvivorLeaderboard`, `GET /api/v1/contests/:contestId/survivor-leaderboard` (#719): every entry that submitted a week, with its place (entries still in first, then by lives left, then by weeks survived, ties sharing a place), its weeks survived as its total, whether it is still in (`alive`) or the week that put it out (`eliminatedInSlotId`), its `livesLeft` (#1754, null once the contest is final), and its pick in the week being played (`currentWeekPick`), null for every entry until that game has kicked off. Each row is a `ContestEntryStandingSummaryDto` with no other pick and no week (#4097); `getContestEntryStanding` opens one entry in one of the board's `weeks`. Each week is one covered slot an event plays, in play order and none after the week the contest ended on (#4625), named by its slot in a playoff and by its event otherwise (#2016). A settled week answers from what its settle saved, with none of its games read; a `COMPLETED` contest's places, weeks survived and weeks out are the frozen ones. The board says whether it `standsLevel`, and when to read it again (`checkAgainAt`, 30 seconds on while the contest is live, null once it is final). Like the contest leaderboard, it is computed on a read and kept by the leaderboard cache (#3114); a kept board is good until the next kickoff (its `validUntil`), which reveals more picks, and is computed again after it. 422 `CONTEST_FORMAT_MISMATCH` for any other contest. What its settled weeks saved is read in one statement of the saved survivor rows (#4098) and kept apart from the week being played, as the pick'em board keeps its total: read once per settle or Re-settle, not on a live score |
| Read a pick'em leaderboard | `member` | `getPickEmLeaderboard`, `GET /api/v1/contests/:contestId/pick-em-leaderboard` (#717): every entry that submitted a week, with its place, its season total, its picks right so far (`correctPickCount`) and how many of its picks are winning in the games being played (`winningInPlayPickCount`, null while none is). Each row is a `ContestEntryStandingSummaryDto` with no other pick and no week (#4097); `getContestEntryStanding` opens one entry in one of the board's `weeks`. The board names its weeks and the one it is on (`currentWeekId`: the latest week started, else the first). A week under way is scored live from its played games. Over several weeks the settled ones arrive totalled, in one grouped read of their saved standings (`sumByEntryOfContest`, #4098), the read the final settle totals a contest by; no settled week's own rows are read for the board, and the board keeps that total apart from the week being played, so a live score does not read it again and a settle or Re-settle does. A `COMPLETED` contest's totals and places are the frozen ones, read from the final standings alone. The season ranks by total alone, so level entries share a place. The board says whether it `standsLevel`, and when to read it again (`checkAgainAt`, 30 seconds on while the contest is live, null once it is final). Like the contest leaderboard, it is computed on a read and kept by the leaderboard cache (#3114); a kept board is good until the next kickoff (its `validUntil`), which reveals more picks, and is computed again after it. 422 `CONTEST_FORMAT_MISMATCH` for any other contest |

### Cup — `cups`

A sports league's points race over one Season in a league (#841, #2036): the 2026 PGA TOUR Season
Cup, or a Majors Cup. Each sports league's cups are its cup definitions (`SportLeagueCupDefinition`,
seeded by migration): what the cup covers (`ALL_SLOTS`, every real slot of the Season, or
`LISTED_SLOTS`, the slot definitions it lists), which contest types it counts, and its name kind.
A cup is keyed by league, Season and definition, made when the league creates a contest it counts
(`createContest` calls `CupService.ensureCups` after the create, and the crowning job for a contest
gone final calls it again, so a cup a create missed is made before it is needed), never set up or
deleted by hand; it goes with its league. A contest counts in a cup when its setup's template counts in cups
(`ContestConfigTemplate.countsInCups`: one-slot tiered and budget setups), the definition lists its
contest type, and the definition covers every slot the contest covers (`contestCountsInCup`). Every
contest counts the same, x1: there are no cup weights, and a commissioner cannot leave a contest out
(#2023). A cup is shown (`isShown`) once it counts a contest; the API also answers `isOver` (every
slot it covers finished and every contest it counts final), `expectedCrowning` (the last unfinished
covered slot's end and event, and the day itself when that end is stated as a day alone) and
`isRecentlyCrowned` (crowned in the last 7 days, for the banner).
Which slots a cup covers is known only when nothing more can be added (#2644): a `LISTED_SLOTS` cup
once every listed definition has its Season slot, an `ALL_SLOTS` cup once its Season's schedule is
stated complete (`SportLeagueSeason.scheduleState` COMPLETE, below). Until then the cup is not over,
not due, and answers no `expectedCrowning`.

While a cup is `OPEN`, its standings are worked out on every read from the finishes settlement
wrote for its `COMPLETED` contests (`ContestSquadFinish`, the league championship's rows: each
squad's best entry's place). A contest that went final with nobody placed counts for nothing. A squad scores on the
league's points profile as it stands (`League.platformPointsProfileId`, Standard by default: a
`PlatformPointsProfile` row, a seeded platform one keyed by `code` or the league's own custom
points, #2035), squads tied at a place splitting the points of the places they cover (a squad's own entries at one place count once, #4624). Profiles never
change, so a change of points is a pick of another profile. Points travel in tenths. Squads rank on points, then wins,
then podiums, and share a place when equal on all three. The pure rules are
`@poolmaster/shared/domain/cup-points.ts`.

Crowning makes a cup `CROWNED`: each squad's place is frozen in `CupStanding`, with its trophy
(`CHAMPION`, `RUNNER_UP`, `THIRD` for 1st to 3rd with points, ties sharing), and the cup keeps
the points profile it was crowned on (`Cup.crownedPointsProfileId`), so a later change to the
league's profile leaves it alone. It lists the contests it was crowned with, from its own record
(below); one that goes final later is not on it.

Nobody crowns a cup (#2036): it crowns on its own once it is due (`CupService.crowningOf`): which
slots it covers is known (above), every real slot it covers has finished (completed or cancelled)
and every contest it counts is final. A Season whose schedule is stated complete
(`SEASON_SCHEDULE_STATE_CHANGED` to COMPLETE) queues `CROWN_DUE_CUPS` of the Season (dedupe key
`CROWN_DUE_CUPS:SEASON:<seasonId>`), which queues one cup run per open all-slots cup of the Season,
as a slot's run does: the statement may come after the last slot finished. A
contest going `COMPLETED` and a real slot reaching a settled status each queue `CROWN_DUE_CUPS`
(`CupCrowningService.crownDueCups`). A contest's run crowns each due open cup the contest counts,
guarded on `OPEN` so it lands once. A slot's run reaches every office league's open cups covering
the slot, so it crowns none itself: it queues one `CROWN_DUE_CUPS` run per cup (dedupe key
`CROWN_DUE_CUPS:CUP:<cupId>`) in one insert, and each crowns its own cup, so one league's cup
waiting or failing never holds another's (#2915). A cup with nobody placed still crowns,
with zero standings. The crowning writes the cup's whole record with the move (#3971): its
`cup_standings`, one `cup_contests` row per final contest it counted (named as it read then), and
one `cup_standing_contests` row per squad placed in each (place and points under the cup's
profile), and copies onto the cup the parts of its name as they read then (its championship year,
its sports league's name, its name kind and proper name), so a crowned cup's pages read no contest,
Season, sports league or cup definition: they are read through `CrownedCupReader` alone, and an open
cup's through `CupRepository`. A listed contest that has since been deleted keeps its saved name and
result and has no `contestId` to open. The crowning write carries `CUP_CROWNED`'s follow-up, `CLOSE_LEAGUE_CHAMPIONSHIP_YEAR`:
a championship year closes only once every cup of the year has crowned. A root admin's Re-settle of a
contest a crowned cup counts (`CONTEST_RESULTS_CORRECTED`) queues `FLAG_CROWNED_CUP_CORRECTION`, which
raises a `CUP_CHANGED_AFTER_CROWNING` finding naming the re-settled slot and the cup; the crowned
standings stay. A cup whose covered slots have all finished but whose counted contest never goes
final would hold its year open unseen: the cup's own crowning job waits until two days after the last
covered slot ends (`CUP_CROWNING_GRACE_MS`, `cup-counting.ts`) and then raises `CUP_WAITING_ON_CONTEST` naming the cup,
which resolves when the cup crowns. A finding about a cup names it by `cupId`, a typed subject column.

| Operation | Role | Notes |
|---|---|---|
| List a season's cups | `member` | `listCups`, `GET /leagues/:id/cups?seasonYear=`: each cup with its standings (every active squad, at 0 until it places; an inactive squad once it has placed; `movement`, places gained since before the latest counted contest went final, null until two have; `pointsAfter`, the running total after each counted contest, which the race chart draws; `podiumPlace` and, for a sole leader, `leadMargin`) and its contests (drafts left out, each `OPEN`, `LIVE`, `COUNTED` or `NO_RESULT`, with its winners), the one that will count next (`nextContestToCount`: live before open, null when none is waiting) and whether it is the cup its sports league's name alone opens (`isSportLeagueDefault`); a crowned cup's frozen standings carry their `trophy`, and its contests are the ones its crowning saved. No viewer context (A8): the client finds its own squad's row |
| Read a squad's cup points | `member` | `getCupSquadPoints`, `GET /leagues/:id/cups/:cupId/squads/:squadId` (#1202, #2036): the cup's id and name, and the squad's place and points in each counted contest, in the order they went final; PAST_YEARS for a crowned cup of a championship year the league has closed, read from the year its crowning saved (#961); an open cup's year is never closed; 404 `CUP_NOT_FOUND` for a cup the league does not have, `SQUAD_NOT_FOUND` for another league's squad |
| Project a cup from its live contests | `member` | `getCupProjection`, `GET /leagues/:id/cups/:cupId/projection` (#841 slice 5): an open cup's standings if every live (`ACTIVE`) contest it counts ended now, each scored from its leaderboard's places as they stand (`ContestService.livePositionsOfMany`: every live contest's board built side by side on reads batched across them, in the same statements however many are live (#1315), reading each contest's board of every kind as the leaderboard cache keeps it, #3114, the same read as my entries' places, #1575; so a projection can trail a fresh result by the stored board's freshness window, exactly as the contest's own leaderboard does), on top of the counted contests; each squad's projected place, points and `movement` against the standings as they are. Nothing is stored. A live contest whose picks are not revealed yet ranks nobody. It answers `asOf`, the moment it was worked out. The Points race asks for it when a viewer chooses "If it ended now", offered while the cup's `isProjectionOffered` says a contest it counts is live, never on load or on a timer. PAST_YEARS as `getCupSquadPoints`; 409 `CUP_CROWNED` for a crowned cup |

The web app shows cups under the league menu's **Championships**
(`/league/:code/championships/:year/trophies`): the Trophy case has a card per cup, and Points race one
cup's standings, race chart and contests, a squad opening its cup points and a contest its
leaderboard. A cup's links are `race/cups/:cupId` (old season and sports league links redirect). The
Trophy case shows each cup it counts a contest in, with when it is expected to crown; a crowned
cup's Points race shows its winners banner above the frozen standings, and for 7 days the
Trophy case shows who won it. Under the cups, every year, the Trophy case lists the
perpetual trophies, each with a plate per Season naming its winners (#874, #2024). A year picker (#837) moves every tab to another year with a championship or a cup. A cup that is over drops its live parts (movement, progress, the next contest), and shows "Crowning now" until its job has run; a season that runs into the next year, as the NFL's, stays live until its last slot finishes. While a contest an open cup counts is live, its standings offer an "If it ended now" column, worked out each time a viewer chooses it. Commissioner tools'
Settings has one Championships page, the Championship settings page (#4123): the
championship and the cups on or off, name, points profile or custom points, with a preview of what
each place earns, which contests the championship counts, with how many of the year's final contests
each choice counts, and the Hall of Lame. A setting the plan leaves out is greyed there. The Trophy case's help says which contests count.

### League championship — `championship`

A league's championship across every sport (#863): the 2026 Derek's Pool
Cup, named by `League.cupName` ("<league name> Cup" at creation). A contest counts in its
championship year (#2021): `Contest.championshipYear`, copied from its Season when it is made and
held to it by the `(sport_league_season_id, championship_year)` key, so an NFL contest settled with
the Super Bowl in February counts in the year before. Which contests count is the league's championship profile (`League.platformChampionshipProfileId`,
#2035): All contests (every contest with a finishing order) or Cup contests (those whose Season
has a cup for the league), each x1 (#2023); a contest nobody placed in counts for nothing.
Medals, records and the Hall of Lame count every finish whichever is picked. A championship year (`championship_years`, one row per year, #2666) settles on its
own: its settle date is the latest end of its real (non-test, not cancelled) Season slots, each
plus its provider league's `statCorrectionHours` (`championshipYearSettlesAt`; never stored, and
none while a real slot has no end date). The hourly year check (`ChampionshipYearSettleScheduler`)
only finds each year not yet `SETTLED` past its settle date and queues one `CHECK_CHAMPIONSHIP_YEAR` job per
year (#2922). The job (`ChampionshipYearCheck`) reads the year again: a counted contest still not
final (a draft that can never open aside) raises `CHAMPIONSHIP_YEAR_WAITING_ON_CONTEST` per sport
league and waits for the next hourly check, resolving the other sport leagues' in one statement;
otherwise it moves the year to `CLOSING` and queues one `CLOSE_LEAGUE_CHAMPIONSHIP_YEAR` per league with a final contest in the
year not yet closed, and once every such league has closed it marks the year `SETTLED`
(`settledAt`) and resolves those findings. A root admin reads every year, newest first, on the Sports page's Championship years tab (`listPlatformChampionshipYears`, `GET /championship-years`): its status, settle date, `settledAt` and, until it is SETTLED, the counted contests not final yet (drafts that can never open left out), in three reads whatever the count. Nothing there changes a year.
From `CLOSING` on, nothing changes the year's Seasons, slots, events or results (#4017, `rules/domain-model-concepts.md` §1 *A closed year is read from its own record*): every root admin route that would is refused 409 `CHAMPIONSHIP_YEAR_CLOSED`, and its offer goes from the read that made it. The feed's syncs still run and write nothing: each row left is `YEAR_CLOSED` on the run, and a result that differs raises `FEED_RESULT_NOT_APPLIED`, which a root admin can only waive (`docs/LIVE-SPORTS-DATA-SYNC.md`). The year-end job takes its league's row first, so it and a Re-settle of one of the league's contests never run through each other. It closes a league's year once every
counted contest is `COMPLETED` and every cup of the year is crowned: it writes a
`league_championship_years` row with `closedAt`, the frozen profiles and the championship's name
as the league has it then, and one
`league_championship_year_standings` row per squad (position, "T2" label, points) in the same
write, each with the squad's count of every place and the contests it played. The same write
keeps the year's contests (#3971): one `league_championship_year_contests` row per final contest
with its names as they read at the close, its entry counts and whether it counted, its trophy's
slot definitions in `league_championship_year_contest_trophy_slots`, and one
`league_championship_year_contest_finishes` row per squad that entered (its place and points, or
entered and not placed). A closed year's championship, the All years summary and a squad's years
read these rows through `ClosedYearReader` and never the contests
(`rules/domain-model-concepts.md` §1 *A closed year is read from its own record*). A league whose
points profiles changed between the job's read and its write closes nothing, and the
next hourly check closes it. None of it is ever removed or rewritten. The close says so (`LEAGUE_CHAMPIONSHIP_YEAR_CLOSED`),
and its follow-up, a `YEAR_IN_REVIEW_EMAILS` job that sends the year in review, lands in the same
write (#2666). No event closes a year. A contest can still be made
in a closed year (#2657). Unlike a cup it is stored: as a contest goes final, settlement calls
`ChampionshipService.recordContestFinishes`, the one writer, before completing it, which writes a
`ContestSquadFinish` per squad from its best entry (place, tie and ranked field; its points
are worked out on read from the profile in force, #2035), keyed to its contest's league and championship year (#2022);
when it settled is the contest's `settledAt`. A squares contest writes none. A row is written
once; settling again writes nothing. An open year scores on the league's profiles as they stand;
a closed year (`league_championship_years`) froze the points and championship profiles in force
when it closed, so a later change never shifts a past year.
A Re-settle (the contest already `COMPLETED`) replaces the contest's finishes from its places as
they now stand. If the write fails
the contest stays unsettled, to be settled again. A year freezes itself: it is over once it is
closed (below), when no contest in it is left to go final, and from then on no contest can be
made in it. Whether a year is over, its contests to go, the year review and the PAST_YEARS gate
all read the closed years, never the calendar. Squads rank on points, then 1sts, then 2nds. The pure rules are
`@poolmaster/shared/domain/championship.ts`.

| Operation | Role | Notes |
|---|---|---|
| Get the championship calendar | `member` | `getChampionshipCalendar`, `GET /leagues/:id/championship/calendar` (#2021): the league's championship years, newest first (every year with a counted contest, every closed year and the current year), each with `isClosed`, what still holds an open year open (`closesAfter`: each sport league's last Season slot of the year still to finish, as the year close counts them, earliest first and an undated one last, with `lastDay` when its dates state a day and no time, which a screen shows as that day in every time zone) and its `unfinishedContests` (one in Set up only for the league's commissioners and root admins, #4387); and `currentYear`, the year the league is in now: the earliest open year with a live contest, else its earliest open year, else the earliest current Season year of an active sport league it has not closed (null only when none exists). A screen that names a championship year reads it here, or the current one alone from `getCurrentChampionshipYear`, never from the clock: Championships opens on `currentYear` (League history when it is null), its year picker lists every one of these years whatever the plan and marks each open year "· Open" (a closed one shows the plan notice without `PAST_YEARS`, on a team's page too, #4114), an open year's page says what it closes after, the squad's year on My team defaults to `currentYear`. Not plan gated: it names years, slots and contest names only. A constant number of queries however many years |
| Get the current championship year | `member` | `getCurrentChampionshipYear`, `GET /leagues/:id/championship/current-year` (#3979): `currentYear` alone, worked out by the calendar's own rule (`currentChampionshipYear`) from year numbers, no slot or contest: the Championship settings page. Not plan gated |
| List the championship profiles | `member` | `listChampionshipProfiles`, `GET /leagues/:id/championship/profiles?year=` (#2035): every platform points profile, each with its places and a preview; the points the league is on now (`currentPoints`: one of those profiles, or its own custom points), in the form the championship settings save takes them; the championship profiles, each with how many of the year's final contests it would count; the year's `finalContestCount` (squares never count); and the custom points bounds. The Championship settings page and the Championship tab's help read it. A constant number of queries however many contests |
| List the platform points profiles | `root_admin` | `listPlatformPointsProfiles`, `GET /points-profiles` (#2483): every platform points profile by code, each with its kind, places (1st first) and `pointsAfterTable`. A league's own custom points are left out. Seeded by migration and never edited (#2364), so there is no write route. The root admin's Profiles page lists them. A constant number of queries however many profiles |
| List the platform championship profiles | `root_admin` | `listPlatformChampionshipProfiles`, `GET /championship-profiles` (#2483): every championship profile by code with its `counting`. Seeded by migration and never edited (#2364). The root admin's Profiles page lists them. A constant number of queries however many profiles |
| Read a championship year | `member` | `getChampionship`, `GET /leagues/:id/championship/:year`: standings (every active squad, at 0 until it places; an inactive squad once it has placed) with each squad's finish matrix row (1st to 10th), podiums, top tens and contests played, its `podiumPlace` (null at 0 points) and, for a sole leader, its `leadMargin`; the medal tiles (`MOST_FIRSTS`, `MOST_SECONDS`, `MOST_THIRDS`, `MOST_PODIUMS`, `MOST_TOP_TENS`, `MOST_PLAYED`, ties naming each); `contestsCounted`, and for the current year `contestsToGo` (open and live counted contests) |
| List the years with finished contests | `member` | `listContestFinishedYears`, `GET /leagues/:id/history/contest-years` (#1161, #4066, the `history` module): each championship year the league has a `COMPLETED` contest in, newest first, a closed one from what its close saved (#3971). My team's Past contests and Manage contests' History pick a year from it, then list it with `listSquadEnteredContests` or `listYearFinishedContests` |
| List a year's finished contests without winners | `member` | `listYearFinishedContests`, `GET /leagues/:id/history/finished-contests?year=` (#4066, the `history` module): every completed contest of the championship year, newest first, with its sports league, date and ranked entries (a squares contest's whole field), and nothing about who won. An open year is read from its contests; a closed one from what its close saved, so `contestId` is null for a contest that is gone. Manage contests' History lists it. No paging |
| List a year's final contests | `member` | `listYearContests`, `GET /leagues/:id/history/contests?year=` (#837, the `history` module): every completed contest of the championship year (its Season's year, #2021), newest first, with its sports league, date, winners (co-winners on a tie), ranked entries and `count` (`ContestResultCount`: `COUNTED`, `NO_RESULT`, `NOT_COUNTED` for a contest the year's championship profile leaves out (#2035), or `NOT_IN_CHAMPIONSHIP` for a squares contest). An open year is read from its contests and `ContestSquadFinish`; a closed one from what its close saved (#3971), so `contestId` is null for a contest that is gone. The Championship page lists it. No paging |
| List a squad's counted contests of a year | `member` | `listSquadCountedContests`, `GET /leagues/:id/history/squads/:squadId/counted-contests?year=&place=`: the counted contests the squad placed in, each with its `squadFinish` (place and points), matching its Played count; with `place`, only those it finished in that place, matching its matrix cell. A squad of another league is 404 `SQUAD_NOT_FOUND` |
| List the contests a squad entered in a year | `member` | `listSquadEnteredContests`, `GET /leagues/:id/history/squads/:squadId/entered-contests?year=`: every completed contest the squad entered, counted or not, with its `squadFinish`, null where it did not place. My team's Past contests, a year at a time. A squad of another league is 404 `SQUAD_NOT_FOUND` |
| Get the All years summary | `member` | `getHistorySummary`, `GET /leagues/:id/history/summary` (#837): tiles for the most championships won (years that are over) and the most cups won (crowned cups), with every squad tied at the top; then each year with a champion or a cup that has counted a contest, newest first, with `isOver`, its champions and its cups (crowned ones with their CHAMPION holders, open ones with whoever leads on points). No paging |
| List the perpetual trophies | `member` | `listPerpetualTrophies`, `GET /leagues/:id/history/trophies` (#874, #2024): one trophy for each contest setup the league runs, keyed by typed ids, never a built string: a one-slot setup by its template and the slot definitions it covers, given only when every one of them awards a trophy (`awardsTrophy`: a tournament or a final, never a week), so the Masters tiered and the Memorial tiered are two trophies; a bracket or season-long setup by its template alone. A contest with no template has none, and neither does a squares contest, which names no winner in History (#2022). Named by the API from what it is run on and then the setup's name ("Masters Tiered: 1 golfer per tier"), so two setups on one slot never share a name, with the sports league beside it. A trophy shows from its first Season. Each plate is one Season, newest first, named by the Season ("2025-26"), listing the Season's contests on it (the one completed last first) and every squad that won one of them (every 1st place squad on a tie), or none; a Season the league didn't run it has no plate. Worked out on read: an open year's plates from its completed contests, their templates and slots, and their `ContestSquadFinish` rows; a closed year's from the contests, trophies and finishes its close saved, so nothing changed since moves them (#4015). No paging |
| List the record book | `member` | `listRecords`, `GET /leagues/:id/history/records` (#873): each `RecordType` somebody holds, in enum order, with its best value and every squad holding it, and the next value down with its holders (null when nobody else has one). Worked out on read from every contest that placed a squad, counted in the championship or not: an open year's from its `ContestSquadFinish` rows, a closed year's from what its close saved (#4015). Contests settled at the same moment go by name, so a year's close reorders none: `MOST_CHAMPIONSHIPS` and `BACK_TO_BACK_CHAMPIONS` (two or more in consecutive years) count years that are over; `MOST_WINS_IN_A_YEAR` and `MOST_WINS_ALL_TIME` count 1st places; `LONGEST_PODIUM_RUN` counts contests in a row in 1st to 3rd, in settlement order, of those the squad placed in; `BIGGEST_FIELD_WON` is the win with the most ranked entries, naming the contest; `REPEAT_WINNER` is the most Seasons in a row winning one perpetual trophy (two or more, in the sports league's Season order, a Season the league did not run it breaking the run), naming the last Season's contest. Then the Hall of Lame, left out when the league's `hallOfLameVisible` is off: `MOST_RUNNER_UPS` and `MOST_FOURTHS` count 2nd and 4th places; `MOST_LAST_PLACES` counts the worst place among the squads in a contest of three or more squads; `LONGEST_DROUGHT` counts contests in a row placed in without a win, a run still going included. A holder carries the year it was set in (the year a run ended), null for an all-time count. A record nobody holds is left out. No paging |
| List the league's teams to pick from | `member` | `listLeagueSquadNames`, `GET /leagues/:id/squads/names` (#4122): every team's id and name, inactive ones too, oldest first, for the team picker of the history pages. The Teams page, which shows owners, reads `listLeagueSquads` |
| Get a team's year for its history page | `member` | `getSquadYearHistory`, `GET /leagues/:id/history/squads/:squadId/year?year=` (#872, #4122): the team's row of the championship year (place, points, points behind 1st, movement since before the latest counted contest, finish matrix row, and the year's counted and still-to-go contests), its row of each cup of the season with that year (place, points, movement, trophy), and its contests. Read through the same services as the Championship and Points race tabs, so the pages agree. `squadCount`, how many teams a place is out of, is a closed year's alone, saved with it; null while the year is open. The contests are the counted ones it placed in (`areCounted`); in a league without the championship nothing counts, so they are every final contest it entered. Each section names the feature that keeps it off (`lockedBy`), and holds nothing then. The championship `place` is null for an inactive team that placed in nothing. A closed year without `PAST_YEARS` is refused whole. A team of another league is 404 `SQUAD_NOT_FOUND` |
| Get a team's history over every year | `member` | `getSquadAllTimeHistory`, `GET /leagues/:id/history/squads/:squadId/all-time` (#872, #1996, #4122), four sections, each with its `lockedBy`. The trophy case: its medals over every contest it placed in, counted or not, shown as "All contests" (1sts, 2nds, 3rds and top tens, from `medalsOf`, #2022), its trophies (`TrophyKind` `CHAMPIONSHIP` for a championship finished 1st to 3rd with points in a year that is over, `CUP` for a crowned cup's trophy, each with its `CupTrophy` place), and the perpetual trophy plates its name is on. Its recurring contests: by sports league, its place each Season the league ran them. The records it holds, outright or shared, with when it set each, ranked as `listRecords` ranks them. A line per year it placed in, newest first. A team of another league is 404 `SQUAD_NOT_FOUND` |

**Hidden by plan (#948).** Each view above belongs to a `PlanFeature`, and its route answers 403 `PLAN_FEATURE_NOT_INCLUDED`, with the
missing feature in `details.feature` (`PlanFeatureRefusalDetails`, #3557) and never a plan name, unless the league's plan has it:
`CUP_STANDINGS` for the cup reads, `CHAMPIONSHIP` for the championship,
`TROPHY_SHELF` for perpetual trophies, `ALL_TIME_SUMMARY`, `RECORD_BOOK`. A championship year the league has closed
(#2021) also needs `PAST_YEARS` (a cup's, by its own Season, #961), while a year still open after New Year (an NFL year before its
Super Bowl) does not, and listing the years needs it outright. `CUP_SETTINGS` gates the
championship settings write, and changing `hallOfLameVisible` there
needs `RECORD_BOOK`. A team's two history reads answer on every plan, and each section names the feature
it is locked by, the one the page it belongs to is locked by: `CHAMPIONSHIP`, `CUP_STANDINGS`,
`TROPHY_SHELF` for the trophy case and recurring contests, `RECORD_BOOK`, and `PAST_YEARS` for the
year lines and, whole, for a closed year; a year's final contests always stay open. Root admins are held to
the league's plan too. Nothing is deleted or stops being written, so a higher plan shows it all
again. The app shows a locked note in place of each view: commissioners get a link to change the
plan, members are told only that it isn't turned on.

The web app's Championships page lands on the year's **Championship** tab
(`/league/:code/championships/:year`): the championship's name and who leads it, or, once the
year is over, the trophy and the podium; the medal tiles; the finish matrix; and the year's
contests, each opening its final leaderboard. A count in the matrix narrows the contests to those
behind it (a cell to the squad's finishes in that place, Played to every contest it placed in),
kept in the link as `?squad=…&place=…`.
Contests › History reads the same list one year at a time (`?year=2025`, the newest year with a
completed contest by default), each row naming its winner and opening the contest.
All years (`/league/:code/history`, the fourth Championships tab)
shows the summary's tiles and one line per year, which opens that year's Championship tab; each
cup line opens its Points race. It shows every cup that counts a contest (`isShown`, #2036),
and skips a year with neither a champion nor such a cup.
Below the tiles, the record book lists each record somebody holds, with its holders and the
next best; it is left out until somebody holds one. The Hall of Lame follows in its own section,
unless the commissioner hid it on the Championship settings page.
A team's history is under Championships (#4122), at two addresses of its own that any member can
open for any team. **One year** (`/league/:code/championships/:year/teams/:teamId`, the Teams tab,
which opens on the viewer's own team) shows its championship place with the gap to 1st and its
movement (opening the Championship tab), its medal counts, its finish matrix row, whose counts
narrow its contests below (`?place=`), its place in each cup on show (opening its points in that
cup), and its contests. **All time** (`/league/:code/history/teams/:teamId`, beside All years) shows
its trophy case (contest 1sts, 2nds and 3rds, each trophy, opening where it was won, and each
perpetual trophy plate its name is on), its recurring contests, the records it holds and a line per
year it placed in, which opens that year. A team picker and, on the year, the Championships year
picker change the address. My team and a team's own page show none of it: their "Trophies and
history" row opens All time, and an old link to them with `?year=` lands on that year's page.

### Squares — `selections`

A squares contest (#711) is a 10x10 grid on one Game of one event
(`ContestSquaresGame.sportEventRoundMatchGameId`, #2050), read by that id, never by its place in
its match (#2019). Only a single-game postseason slot takes squares: a database check holds
`squaresEligible` to `SINGLE_GAME` slots that are not a regular-season `WEEK`.
Entries claim boxes up to the contest's `maxSquaresPerEntry` while it is `OPEN`, its digits are
not drawn and its game has not kicked off (its time, else the event's start, or the game moved on:
under way, cancelled, or a quarter's score entered). The commissioner then draws the digits 0 to 9
once along each side, by one seed kept with them: rows are side 1's last digit, columns side 2's. The draw submits every entry holding a box; an entry with none stays a draft and
does not count. It can run from release until the first quarter's score is in, so it does not
wait for kickoff, and there is no redraw. Each scoring moment, the end of each period but the last
(the Game's side results' running period scores) and the Game's final score with overtime, wins
the box under both sides' last digits, or nobody's. The contest goes live at its Game's kickoff
(`GAME_START` cutoff in `contests/entry-window.ts`) and settles when its Game is decided
(`MATCH_GAME_DECIDED`, raised by `MatchResultService` for an admin's result and the provider's
score sync alike), once every earlier period's score is in (whichever is entered last), or the Game is
cancelled, not with its match or event: the winners are frozen (`ContestSquaresWinner`, each
moment's box and entry and whether it is the final, never the score) and each entry holding a box
gets its moments won as its total, ties sharing a place. A score corrected after settlement raises
`RESULT_CHANGED_AFTER_SETTLEMENT` for the Game's slot, whatever the slot's status (a Saturday Wild Card
game settles while its round plays on to Monday), and the slot's Re-settle then reaches that
settled squares contest. A cancelled game, or one
played to a result with no digits drawn, ends the contest `COMPLETED` with no winners. The rules
are in `@poolmaster/shared/domain/squares.ts` and `selections/squares-service.ts`. The selection
room, the game-pick routes and the roster leaderboard answer 422 `CONTEST_FORMAT_MISMATCH` for a
squares contest.

| Operation | Role | Notes |
|---|---|---|
| List the squares Games | `authenticated` | `listEventSquaresGames`, `GET /api/v1/events/:eventId/squares-games` (#2050): the Games of the event a squares contest can be played on, each with its round number, Game number, kickoff and who plays on each side and where in that Game, and the default one (`defaultSportEventRoundMatchGameId`, null when there is none). A Game is offered when its slot takes squares (`squaresEligible` on the slot definition; a two-legged tie's slot does not), and it is still to be played, no period of play is scored, and its lock is ahead (one with no lock yet is not offered, #3078); the database decides, so no score is read (#4064). The final's slot comes first, then by kickoff, round, match and Game number; the first is the default. Create contest's game picker lists these and create checks the chosen Game against them, so the web app works none of it out. 422 `SPORT_EVENT_NOT_BRACKET` for an event that plays no matches |
| Read the board | `member` | `getSquaresBoard`, `GET /api/v1/selections/:contestId/squares`: the contest's one Game, its score by period as score lines (`scoreLines`, each side's points per period and total, and the period being played) and the box winning that period now (`liveBox`), the teams, the box limit and period layout (its sport league's, else its sport's: quarters or halves), every claimed box with its entry's name, whether claiming and the draw are open, the digits once drawn, each scored moment's winner (live until settled, then the frozen ones), and each entry's box count, periods won and, once settled, its place, and the entry the viewer claims for until they choose another (`claimOpensOnEntryId`). A draft answers 404 `CONTEST_NOT_FOUND` to anyone but the league's commissioners and root admins |
| Claim a box | squad member, `commissioner` | `claimSquaresBox`, `PUT …/squares/:rowIndex/:columnIndex` with `contestEntryId`: the caller's own squad's entry, or any entry for a commissioner or root admin (403 `ENTRY_ACCESS_DENIED` otherwise). 409 `SQUARES_BOX_TAKEN` for a held box, 409 `SQUARES_BOX_LIMIT_REACHED` past the limit, 409 `SQUARES_CLAIMING_CLOSED` once claiming has closed. Claims and the draw take the contest row lock, so a claim lands before the digits or is refused. The claim that fills the grid's last box draws the numbers as it lands, as the automatic draw below (#1760), and answers the drawn board |
| Clear a box | squad member, `commissioner` | `clearSquaresBox`, `DELETE` on the same path: the holder's squad, or a commissioner for any box (403 `ENTRY_ACCESS_DENIED`). 404 `SQUARES_BOX_NOT_CLAIMED` for an empty box; 409 `SQUARES_CLAIMING_CLOSED` as for a claim |
| Draw the numbers | `commissioner` | `drawSquaresNumbers`, `POST …/squares/draw`. 409 `SQUARES_ALREADY_DRAWN` for a second draw; 409 `SQUARES_DRAW_CLOSED` unless the contest is `OPEN` or `ACTIVE` and the game is neither over, cancelled nor has its first quarter's score. The commissioner's draw is for drawing early: the numbers are otherwise drawn automatically (#1760, Derek 2026-11-17) at the first of two moments, the claim that fills the grid or the Game's lock (`locksAt`, five minutes before its kickoff by the default lock profile, #3078). A game postponed after its lock passed keeps that lock (Derek's Q3 on #3074, reversing #2701): the board draws and the contest goes live at it. The lock draw is `SquaresAutoDrawScheduler`, a sweep every minute under its own job lock, which reads the Game's lock as it stands, so a lock moved before it passes moves the draw, and queues one `DRAW_SQUARES_BOARD` job per due board (#1773), so boards kicking off together draw in parallel and one failing board holds up none of the others. A draw that fails after the claim that filled the grid leaves the claim standing and is logged; the sweep also reads full undrawn grids, so the next minute draws it. Both go through the same draw as the button, recorded with no `drawnByUserId`; a draw that loses the race to another answers that draw and sends nothing, so the receipts go out once per board |

## Platform and operations

Cluster: `ProviderSyncRun`, `PlatformRuntimeConfig`, and the provider registry they serve.

**Every operation here is `rootAdmin`, reads included.** Neither object passes A11: a sync run
can exist because a root admin submitted it (condition 3), and a runtime-config row names the
user who last wrote it (condition 1). Nor is either tenant data — nothing here belongs to a
league. They are operational state, so both halves stay behind the claim. Each of its routes
declares `ROOT_ADMIN` access (#3161). The one exception is the SES
delivery-events route at the end of this section, which Amazon SNS calls.

**`admin` is the permission, not a place** (#205). The operations live with what they
administer: runtime settings under `/api/v1/platform`, providers and syncs under
`/api/v1/ingestion`. Nothing is left under `/api/v1/admin`: the contest-template write, the last
operation there, moved to `/api/v1/contest-config-templates` in #248, and the `admin-auth` plugin
went with it.

### PlatformRuntimeConfig — `platform`

Runtime-tunable settings groups, one JSON document each: the ingestion schedule, email (`EMAIL_CONFIG`: whether system email is sent, per-email switches,
the allow list; see `docs/EMAIL-DELIVERY.md`), and plans (`PLAN_CONFIG`, #944: each league plan's entries-per-contest and sports-leagues-a-year caps, Free 20 / 5, Pro 50 / 15, Premium 100 / 30, Platinum 500 / 50 (#986; a row saved before Platinum had caps loads with Platinum's defaults), and the plan each `PlanFeature` starts at; a save is refused when a cap falls as the plan rises; edited on the root admin Plans page, `/manage/plans`, #946; read only by the plan entitlements service). Every group is owned by `AppSettingsService` (#450): each core-api task
refreshes them from the database every minute, and every save is recorded in
`platform_runtime_config_history`. Which settings belong here and which stay in env is
`rules/architecture-rules.md` §6 *Runtime settings live in the database, not in env*.

| Operation | Role | Notes |
|---|---|---|
| List, read settings groups | `rootAdmin` | `listSettingsGroups`, `getSettingsGroup` — value in use, defaults, `stored` or `defaults`, who last saved it. Each group is read by the page that edits it: Notifications (`EMAIL_CONFIG`), Providers (`INGESTION_SCHEDULE_CONFIG`), Plans (`PLAN_CONFIG`) and Pricing (`BILLING_CONFIG`); there is no page of every group (#1886) |
| Save a settings group | `rootAdmin` | `updateSettingsGroup` (the whole value plus `expectedUpdatedAt`; 409 `SETTINGS_CONFLICT` if someone saved in between) |
| Read a group's recent changes | `rootAdmin` | `listSettingsGroupHistory` — newest first, at most 20; the limit is the bound on an append-only history. Each value is typed by its group's schema; a change whose stored values no longer validate is logged and left out |
| Switch email, or one email, off | `rootAdmin` | `updateSettingsGroup` on `EMAIL_CONFIG`, from ⚙ Email settings on `/manage/notifications`. A skipped email still counts as sent |
| Send a test email | `rootAdmin` | `sendTestEmail` (#910) — one fixed email to one address through the outbox and the saved `EMAIL_CONFIG`; waits for the sender's first try and returns `SENT`, `SKIPPED` with the reason, or `QUEUED` with the provider's error. The Notifications page (`/manage/notifications`) |
| Set plan prices and expansion bands, switch payments | `rootAdmin` | `updateSettingsGroup` on `BILLING_CONFIG` from `/manage/pricing` (#1886): a plan's dialog sends the whole record with that plan's `planPrices` and `expansionPrices` changed, ⚙ Payments with `paymentsEnabled` changed. Nothing charges `planPrices` yet |
| Read and update the ingestion schedule | `rootAdmin` | `getIngestionSchedule`, `updateIngestionSchedule` (a patch: only the policies and properties it names change). One schedule for every sport league, keyed by sync kind (`EVENTS`, `FIELD`, `SCORES`, #1999). There are no per-sport overrides (#1871) |

### Providers and ProviderSyncRun — `ingestion`

| Operation | Role | Notes |
|---|---|---|
| List providers | `rootAdmin` | `listProviders` — each registered provider with its health from its own sync runs of the last hour (no live provider call, #1999), its scheduled sports, its active event count, the request rate it is paced to, whether its webhooks are on, and how many active sport leagues its sync creates. `ProviderHealthLog` went with the manual health check that wrote it, and the scheduled health check went in #1999 |
| Read one sync run | `rootAdmin` | `getProviderSyncRun` (#1174) — the run's outcome (its status, an outcome code where the status does not say enough, and a failed run's error message, #2095) plus its detailed diagnostics: the rows the sync created, updated or deleted (unchanged rows are counted, not stored), the ingestion job record and the raw provider payload. They live in their own column, `details_json`, and are null before the run starts. The nightly cleanup clears them 30 days after submission and deletes the run after a year. 404 `SYNC_RUN_NOT_FOUND` |
| Submit an event sync | `rootAdmin` | `submitEventSync` — 202 with one `SUBMITTED` run per feed; each run and its own `SYNC_EVENT_FIELD` or `SYNC_EVENT_SCORES` background job commit together, and the job runs it after acceptance on whichever server task claims it (#1441, `docs/BACKGROUND-JOBS.md`). `POST /ingestion/events/:eventId/sync` names the event by its own id and syncs it from its sport league's provider, by the id that provider has for it (#2004): 404 `EVENT_NOT_FOUND`; 409 `EVENT_NOT_LINKED` for an event that provider has no id for, such as a test event; 404 `SPORT_PROVIDER_NOT_FOUND` when the provider is not running for the event's sport |
| List and read sync findings | `rootAdmin` | `listFindings`, `getProviderSyncFinding` (#1999, #3309) — every finding kept beside the failed jobs and the kinds of email not sent, errors first and then most recently seen first, unpaged (resolved ones are deleted after 90 days), each with its league, event, Provider, the admin who last set its status, and the `actions` it offers now |
| Resolve, waive or reopen a sync finding | `rootAdmin` | `changeProviderSyncFindingStatus` — 409 `SYNC_FINDING_ACTION_NOT_OFFERED` for an action it does not offer now; 422 `SYNC_FINDING_WAIVE_NOTE_REQUIRED` for a waive with no note |
| Map a finding's participant | `rootAdmin` | `mapProviderSyncFindingParticipant` — binds an `UNMAPPED_PARTICIPANT` finding's feed id to a participant of its league (422 `SYNC_FINDING_PARTICIPANT_OTHER_LEAGUE` otherwise) and resolves it, in one call, so the web app never holds a provider's feed id |

Deleted in #205, all unbuilt or unused: the health and error-log surface (service health,
infrastructure and business metrics, error search and detail, alert rules and their mute),
the ingestion dashboard, the provider detail and provider config write, the manual health
check, the one-off re-ingest (the event sync is the path), and the tables `plan_tiers`,
`migration_runs`, `commissioner_action_items`, `ingestion_jobs` and `provider_health_log`.

### Email delivery events — `email`

`EmailMessage` and `EmailSuppression` are the outbox and the addresses it no longer emails
(`docs/EMAIL-DELIVERY.md`). Nobody reads or writes them through the API except this one route,
which Amazon SNS calls, not the app, and the email-preferences read, which says whether the
caller's own address is suppressed (*User*).

| Operation | Role | Notes |
|---|---|---|
| Receive an SES delivery event | `public` *(SNS)* | `receiveSesEvent`, `POST /api/v1/email/ses-events` (#844 slice 4). **No session: the SNS signature and the topic are its whole authority.** The signing certificate must come from an https URL under `/SimpleNotificationService-` on the `sns.<region>.amazonaws.com` host of the topic's region, the message must be at most an hour old, and the topic must be `SES_EVENTS_TOPIC_ARN`; anything else is 403 `EMAIL_EVENT_UNVERIFIED`. It moves an email forward only (`SENT` → `DELIVERED`, `BOUNCED`, `COMPLAINED` or `FAILED`), and a permanent bounce or a complaint suppresses the address |

---

## One operation, two callers

**Scope and caller are parameters of an operation, never a reason for a second one.** Every
pair below was once modelled as separate admin and member operations, and every pair had
drifted — different guards, different response shapes, counts computed on one half only,
filters that existed on one half though they described the query rather than the caller.

| One operation | Route |
|---|---|
| Disable / enable a user | `POST /users/:userId/disable`, `/enable` |
| Delete a user | `DELETE /users/:userId` |
| Read a user | `GET /users/:userId` (`me` resolves to the caller) |
| Inactivate / delete a league | `POST /leagues/:id/inactivate`, `DELETE /leagues/:id` |
| List squads | `GET /leagues/:id/squads` |
| List contest templates | `GET /contest-config-templates` |
| Create a contest | `POST /leagues/:id/contests` |

**A path-addressed operation takes the caller's role only to decide whether they may.** A
list is different: a root admin needs both their own leagues (for the selector) and every
league (for management). Those are two reads with different rows, not one read with a scope:
`GET /leagues` is the caller's own leagues for everyone, root admins included, with their
memberships beside them, and every league is `listCustomerLeagues`, whose rows carry what the
Customers grid shows (commissioners, preview end) and no viewer context. The old `scope=all` was
removed with the searched user list once Customers replaced them (#1896).

## Soft and hard delete both exist, and hard delete is gated

Easy to misremember as "soft delete only":

- **Inactivate** moves the record to inactive (a team's or a league's `status` to `INACTIVE`). This is the normal path.
- **Delete permanently** is a real row removal, and it **throws unless the record is already
  inactive**. For a squad it cascades to its entries, picks, owner invitations and
  memberships; for a league it also requires typing the `leagueCode` back. Permanently deleting a league is
  `commissioner`; permanently deleting a squad is `rootAdmin` only, and inactivating one is
  `commissioner`, because it ends its owners' league memberships.

The service methods say so in their names (`deleteInactiveSquad`, `deleteInactiveLeague`),
and this is the "eligibility gating before a later hard delete" pattern of §1 *Lifecycle*.
They are **two operations, not one**; collapsing them would hide the gate.

## Deliberately absent

Each of these existed once, on one of two write paths, and was removed because a rule that
only half the callers enforce is not a rule. Do not reintroduce them.

- **No self-demotion block on root admin.** The rule it reached for — the platform keeps at
  least one root admin — is the last-root-admin count, which applies to every caller. With
  two active root admins one may step down; with one, the count refuses whoever asks. Only
  active root admins count, so administering the platform never depends on someone first
  reactivating an account.
- **No dependency-detail payload on a blocked hard delete.** A typed 409
  `ACCOUNT_DELETE_DEPENDENCIES_EXIST` is the contract. The blockers are visible in the league
  and squad views A9 already governs; resolving one of possibly many into the error envelope
  cost three queries, a payload shape and a client parser.
- **No read-only lock on an inactive account.** Inactive is a read filter, not a write lock
  (A9), and the lock blocked the obvious recovery — correct your details, then reactivate.
- **No creator column on `League`.** Who runs a league is the `COMMISSIONER` membership that
  creation writes in the same operation — §12 *League creation establishes the first
  commissioner*. `Squad.createdBy` is a real relation and is unaffected.
- **No field-level redaction.** Admin-only fields are annotated on the entity's DTO and left
  exposed (§13). This document assigns roles to *operations*, not to fields. The one recorded
  exception is `SportEventDto.adminCounts`, null for anyone but a root admin because counting it
  cost five queries on every member read (`rules/domain-model-conventions-rules.md` §13).

Also settled by the access rules, recorded so they are not reopened: password **change**
(`self`, requires the current one) and **reset** (`rootAdmin`, does not) are two operations
distinguished by subject (A6); a commissioner performs any member operation on behalf of any
member of their league (A7); edges embed a `MemberUserDto` (id and name), and a member reads peers
through the league join.
