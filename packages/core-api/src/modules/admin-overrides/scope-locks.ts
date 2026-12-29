/**
 * The one lock a root admin's action on an override and the feed's write of the same fact share
 * (#3501; rules/domain-model-conventions-rules.md §17 item 4): the lock of the scope the fact's feed
 * writer works in, named once per fact in the fact policy table (`lockScope`). A root admin's entry
 * or action takes it before it reads the fact; a feed's write step reads its standing overrides
 * under it, in the unit of work that writes. So neither comes between the other's read and its
 * write, and the feed never writes over an entry it did not see.
 *
 * It is the first lock in any unit of work that takes it (`architecture-rules.md` §5, the lock
 * order): a route behind a sync's write step waits at most its lock timeout (#3071).
 */
import { isDeepStrictEqual } from 'node:util';
import type { AdminOverrideRepository } from '@poolmaster/shared/db';
import { AdminOverrideLockScope, type AdminOverrideSubject, type ADMIN_OVERRIDE_FACT_SUBJECTS, type AdminOverrideFact, type AdminOverrideScope, type StandingAdminOverride } from '@poolmaster/shared/domain';
import { ADMIN_OVERRIDE_FACT_POLICIES } from './fact-policies';

/** The brand of a taken lock: only this module holds the key, so no other code can make one. */
const TAKEN: unique symbol = Symbol('admin override scope lock taken');

/**
 * Proof that a unit of work holds a scope's lock for these facts (#3501): what an admin's entry
 * hands the recorder of its override, so an entry that forgot the lock does not compile.
 */
export interface AdminOverrideScopeLock {
  readonly [TAKEN]: true;
  readonly scope: AdminOverrideScope;
  readonly facts: readonly AdminOverrideFact[];
}

/**
 * Where a fact's value is, as much as its scope is found by: the event for a fact of a row of an
 * event, the Season for a Season's own fact (#2644), the participant for a participant's own fact
 * (#3285). An override's location is one. A feed's write step of participants names every
 * existing participant it writes.
 */
export type AdminOverrideScopeAt = { sportEventId: string } | { sportLeagueSeasonId: string } | { participantId: string } | { participantIds: readonly string[] };

/** Where each kind of subject's scope is found: a row of an event by its event, a Season or a participant by itself. */
interface AdminOverrideScopeAtBySubject {
  [AdminOverrideSubject.GAME]: { sportEventId: string };
  [AdminOverrideSubject.GAME_SIDE]: { sportEventId: string };
  [AdminOverrideSubject.GAME_PLAYER_STAT]: { sportEventId: string };
  [AdminOverrideSubject.FIELD_ROW]: { sportEventId: string };
  [AdminOverrideSubject.SEASON]: { sportLeagueSeasonId: string };
  /** A Season slot's start is written with its Season's slots: its scope is found by its Season (#3498). */
  [AdminOverrideSubject.SEASON_SLOT]: { sportLeagueSeasonId: string };
  [AdminOverrideSubject.PARTICIPANT]: { participantId: string };
  [AdminOverrideSubject.SLOT_VALUATION]: { sportEventId: string };
  [AdminOverrideSubject.EVENT]: { sportEventId: string };
}

/**
 * Where these facts' scope is found, read from each fact's subject: a Season's fact asked at an
 * event, or an event's fact at a Season, does not compile.
 */
export type AdminOverrideScopeAtOf<Fact extends AdminOverrideFact> = AdminOverrideScopeAtBySubject[(typeof ADMIN_OVERRIDE_FACT_SUBJECTS)[Fact]];

/**
 * Each kind of scope, built from where the fact is: a new kind does not compile without one. Null
 * where the place is not in a scope of that kind.
 */
const SCOPE_OF: { readonly [Scope in AdminOverrideLockScope]: (at: AdminOverrideScopeAt) => AdminOverrideScope | null } = {
  [AdminOverrideLockScope.SPORT_EVENT]: (at) => ('sportEventId' in at ? { kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId: at.sportEventId } : null),
  [AdminOverrideLockScope.SEASON]: (at) => ('sportLeagueSeasonId' in at ? { kind: AdminOverrideLockScope.SEASON, sportLeagueSeasonId: at.sportLeagueSeasonId } : null),
  [AdminOverrideLockScope.PARTICIPANT]: (at) => {
    if ('participantIds' in at) return { kind: AdminOverrideLockScope.PARTICIPANT, participantIds: [...at.participantIds] };
    return 'participantId' in at ? { kind: AdminOverrideLockScope.PARTICIPANT, participantIds: [at.participantId] } : null;
  },
};

/** The scope whose lock a fact at this place takes; a place outside the fact's scope is a mistake, and throws. */
function adminOverrideScopeOf(fact: AdminOverrideFact, at: AdminOverrideScopeAt): AdminOverrideScope {
  const lockScope = ADMIN_OVERRIDE_FACT_POLICIES[fact].lockScope;
  const scope = SCOPE_OF[lockScope](at);
  if (scope === null) throw new Error(`${fact} locks its ${lockScope}, which the place it was asked at does not name.`);
  return scope;
}

/** The one scope these facts at one place share; a write step of facts in different scopes is a mistake, and throws. */
function sharedScopeOf(facts: readonly AdminOverrideFact[], at: AdminOverrideScopeAt): AdminOverrideScope {
  const [scope, ...others] = facts.map((fact) => adminOverrideScopeOf(fact, at));
  if (scope === undefined || others.some((other) => !isDeepStrictEqual(other, scope))) throw new Error(`A write step's facts (${facts.join(', ')}) do not share one lock scope.`);
  return scope;
}

/**
 * The standing overrides of these facts in the scope they share, read under its lock (#3501): the
 * one read a feed's write step makes, in the unit of work that then writes the values and closes
 * or flags the overrides. With no unit of work open it throws (`RowLocks`), as a lock taken there would be released at once.
 */
export function standingOverridesToWrite(
  overrides: Pick<AdminOverrideRepository, 'standingOverridesToWrite'>,
  facts: readonly AdminOverrideFact[],
  at: AdminOverrideScopeAt,
): Promise<StandingAdminOverride[]> {
  return overrides.standingOverridesToWrite(sharedScopeOf(facts, at), facts);
}

/**
 * Takes the lock of the scope these facts at one place share (#3501), before a root admin's entry
 * or action reads them, and answers the proof of it. With no unit of work open it throws (`RowLocks`).
 */
export async function lockScopeOfFacts<Fact extends AdminOverrideFact>(
  overrides: Pick<AdminOverrideRepository, 'lockScope'>,
  facts: readonly Fact[],
  at: AdminOverrideScopeAtOf<Fact>,
): Promise<AdminOverrideScopeLock> {
  const scope = sharedScopeOf(facts, at);
  await overrides.lockScope(scope);
  return { [TAKEN]: true, scope, facts: [...facts] };
}
