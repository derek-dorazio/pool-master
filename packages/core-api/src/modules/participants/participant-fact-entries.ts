/**
 * A root admin's entry of a participant's own facts (#3285; rules/domain-model-conventions-rules.md
 * §17 *A fed value and an admin's override*): its name (with its first and last names), its
 * nationality and its status, each a correction of what the feed writes, recorded as an
 * `AdminOverride` on the participant with the admin's note. The feed's differing value is held out
 * until it agrees or the admin removes the override. It replaces the participant edit's silent
 * write over the feed, and it is the one writer of these facts the override actions write through.
 */
import type { AdminOverrideRepository, ParticipantFactValues, SportLeagueParticipantProviderMappingRepository, SportLeagueParticipantRepository } from '@poolmaster/shared/db';
import { AdminOverrideFact, ParticipantAddedBy, participantAddedByOf, unheldFactsWriteOf, type FactSource, type SportLeagueParticipant, type ParticipantStatus } from '@poolmaster/shared/domain';
import type { ApiErrorCode } from '@poolmaster/contract';
import { AdminEntryRefusal, decideAdminEntry, editChangesNothing, refusalError, type AdminEditBeside, type AdminEntryDecision, type AdminOverrideEntries } from '../admin-overrides/admin-entry';
import { ADMIN_OVERRIDE_FACT_POLICIES, type AdminOverrideFactValues, type ParticipantName } from '../admin-overrides/fact-policies';
import type { Clock } from '../../core/clock';
import { participantNameOf } from './participant-fact-overrides';
import { participantNamesChangedOf } from './participant-names-changed';
import type { DomainEvents } from '../domain-events/domain-events';

/** The facts one entry sets: each given one is entered, an omitted one kept. A name part sent alone keeps the other parts as they stand. */
export interface ParticipantFactEntry {
  name?: string;
  firstName?: string;
  lastName?: string;
  nationality?: string;
  status?: ParticipantStatus;
}

/** The root admin entering, and why. */
export interface ParticipantFactAdmin {
  userId: string;
  note: string | null;
}

export interface ParticipantFactEntriesDeps {
  participants: Pick<SportLeagueParticipantRepository, 'findById' | 'writeFacts'>;
  /** Whether a feed writes the participant: its provider mapping (`participantAddedByOf`). */
  mappings: Pick<SportLeagueParticipantProviderMappingRepository, 'findByParticipant'>;
  overrides: Pick<AdminOverrideRepository, 'standingOverridesOf'>;
  entries: Pick<AdminOverrideEntries, 'lockFor' | 'record'>;
  /** What follows a changed name (#3910): the boards that show the participant are computed again. */
  domainEvents: Pick<DomainEvents, 'collect'>;
  now: Clock;
}

/** One fact an entry sets, with what it held and what the admin entered. */
type Entered<Fact extends EnterableParticipantFact = EnterableParticipantFact> = { [F in Fact]: { fact: F; entered: AdminOverrideFactValues[F]; stored: AdminOverrideFactValues[F] | null } }[Fact];
type EnterableParticipantFact = typeof AdminOverrideFact.PARTICIPANT_NAME | typeof AdminOverrideFact.PARTICIPANT_NATIONALITY | typeof AdminOverrideFact.PARTICIPANT_STATUS;

export class ParticipantFactEntries {
  constructor(private readonly deps: ParticipantFactEntriesDeps) {}

  /**
   * Enters the facts the admin sent, each as a correction (or, where the feed states none, a fill),
   * in the caller's unit of work. The participant's row is locked first, before what it holds or
   * which override stands on it is read: a feed's write of the participant waits for the entry, or
   * the entry for it. A fact sent as it stands is not entered. A participant no feed writes (added
   * by hand, with no provider mapping) takes the facts as a plain write: no note, no override.
   * 404 PARTICIPANT_NOT_FOUND; 422 ADMIN_OVERRIDE_NOTE_REQUIRED without a note on a fed participant
   * for a fact that changes; 409 ADMIN_OVERRIDE_SAME_AS_FEED when every fact sent is the one the
   * participant already holds and the edit sends nothing else (`editChangesNothing`), and nothing is written.
   */
  async enter(participantId: string, entry: ParticipantFactEntry, admin: ParticipantFactAdmin, beside: AdminEditBeside): Promise<void> {
    // An edit of no fact takes no lock and enters nothing.
    if (Object.values(entry).every((value) => value === undefined)) return;
    const lock = await this.deps.entries.lockFor([AdminOverrideFact.PARTICIPANT_NAME, AdminOverrideFact.PARTICIPANT_NATIONALITY, AdminOverrideFact.PARTICIPANT_STATUS], { participantId });
    const participant = await this.deps.participants.findById(participantId);
    if (participant === null) throw new ParticipantFactEntryError(`Participant not found: ${participantId}`, 'PARTICIPANT_NOT_FOUND', 404);
    const sent = enteredOf(participant, entry);
    if (sent.length === 0) return;
    const [mapping] = await this.deps.mappings.findByParticipant(participantId);
    if (participantAddedByOf(mapping ?? null) === ParticipantAddedBy.ADMIN) {
      // No feed writes a participant added by hand: its facts are the admin's alone, written as
      // sent, with no note and no override, which nothing could ever close.
      const changed = sent.filter((each) => !sameAsHeld(each));
      if (changed.length > 0) await this.writeFacts(participantId, changed.reduce<ParticipantFactValues>((values, each) => ({ ...values, ...columnsOf(each) }), {}), { kind: 'UNFED', userId: admin.userId }, this.deps.now());
      return;
    }
    // A fact sent as held is left out: it needs no note, and only an edit that changes nothing at all is refused.
    const changed = sent.filter((each) => !sameAsHeld(each));
    if (editChangesNothing(changed.length, beside)) throw new ParticipantFactEntryError(`Participant ${participantId} already holds every value sent.`, 'ADMIN_OVERRIDE_SAME_AS_FEED', 409);
    if (changed.length === 0) return;
    if (admin.note === null) throw new ParticipantFactEntryError('A correction of a participant\'s name, nationality or status needs a note saying why.', 'ADMIN_OVERRIDE_NOTE_REQUIRED', 422);
    const source = { kind: 'ADMIN', userId: admin.userId, note: admin.note } as const;
    const standing = await this.deps.overrides.standingOverridesOf(changed.map(({ fact }) => ({ fact, subjectId: participantId })));
    const decided = changed.map((each) => ({ each, decision: decide(each, standing.find((override) => override.fact === each.fact) ?? null) }));
    const accepted = decided.flatMap(({ each, decision }) => {
      if (decision.refused === null) return [{ each, decision }];
      throw refusalError(decision.refused, {
        // A fact sent as held was left out above.
        [AdminEntryRefusal.SAME_VALUE]: () => new Error(`Participant ${participantId}'s ${each.fact} was refused as held after the held facts were left out.`),
        [AdminEntryRefusal.REMOVE_TO_RESTORE]: () => new ParticipantFactEntryError(`The ${each.fact} entered is the feed's value the standing correction holds out: remove the correction instead.`, 'ADMIN_OVERRIDE_REMOVE_TO_RESTORE', 409),
        // A participant's facts may always be corrected.
        [AdminEntryRefusal.FEED_STATES_IT]: () => new Error(`Participant ${participantId}'s ${each.fact} was refused as fed in full, which a correctable fact never is.`),
      });
    });
    const at = this.deps.now();
    await this.writeFacts(participantId, accepted.reduce<ParticipantFactValues>((values, { each }) => ({ ...values, ...columnsOf(each) }), {}), source, at);
    for (const { each, decision } of accepted) await this.deps.entries.record(lock, { fact: each.fact, subjectId: participantId }, decision, source, at);
  }

  /**
   * Writes a participant's own facts in a root admin's name, or as the feed's held value written
   * back, through the participants' one writer of them: what an entry writes and what the override
   * actions write through (`createAdminOverrideFactAccesses`).
   */
  async writeFacts(participantId: string, values: ParticipantFactValues, source: FactSource, at: Date): Promise<void> {
    // An entry's own override is recorded after the write, and a feed's value written back meets
    // none: the removal closed it first. So the write itself changes no override.
    const namesChanged = participantNamesChangedOf([{ participantId, values }]);
    const followUps = namesChanged === null ? null : await this.deps.domainEvents.collect(namesChanged);
    await this.deps.participants.writeFacts({ participantId, values, enterableFacts: unheldFactsWriteOf(source, at), jobs: followUps?.jobs ?? [] });
    followUps?.queued();
  }
}

/** The facts an entry sends, each with what the participant holds now. A name part sent alone keeps the others. */
function enteredOf(participant: SportLeagueParticipant, entry: ParticipantFactEntry): Entered[] {
  const held = participantNameOf(participant);
  const sentName = entry.name !== undefined || entry.firstName !== undefined || entry.lastName !== undefined;
  const name: ParticipantName = { name: entry.name ?? held.name, firstName: entry.firstName ?? held.firstName, lastName: entry.lastName ?? held.lastName };
  return [
    ...(sentName ? [{ fact: AdminOverrideFact.PARTICIPANT_NAME, entered: name, stored: held } as const] : []),
    ...(entry.nationality !== undefined ? [{ fact: AdminOverrideFact.PARTICIPANT_NATIONALITY, entered: entry.nationality, stored: participant.nationality ?? null } as const] : []),
    ...(entry.status !== undefined ? [{ fact: AdminOverrideFact.PARTICIPANT_STATUS, entered: entry.status, stored: participant.status } as const] : []),
  ];
}

/** Whether one entered fact is the value the participant already holds, by its fact's own equality. */
function sameAsHeld(each: Entered): boolean {
  switch (each.fact) {
    case AdminOverrideFact.PARTICIPANT_NAME: return each.stored !== null && ADMIN_OVERRIDE_FACT_POLICIES[each.fact].equal(each.entered, each.stored);
    case AdminOverrideFact.PARTICIPANT_NATIONALITY: return each.stored !== null && ADMIN_OVERRIDE_FACT_POLICIES[each.fact].equal(each.entered, each.stored);
    case AdminOverrideFact.PARTICIPANT_STATUS: return each.stored !== null && ADMIN_OVERRIDE_FACT_POLICIES[each.fact].equal(each.entered, each.stored);
  }
}

/** One fact's entry decided by the one admin-entry decision, against its standing override. */
function decide(each: Entered, standing: Parameters<typeof decideAdminEntry>[1]): AdminEntryDecision {
  switch (each.fact) {
    case AdminOverrideFact.PARTICIPANT_NAME: return decideAdminEntry(ADMIN_OVERRIDE_FACT_POLICIES[each.fact], standing, each.stored, each.entered, null);
    case AdminOverrideFact.PARTICIPANT_NATIONALITY: return decideAdminEntry(ADMIN_OVERRIDE_FACT_POLICIES[each.fact], standing, each.stored, each.entered, null);
    case AdminOverrideFact.PARTICIPANT_STATUS: return decideAdminEntry(ADMIN_OVERRIDE_FACT_POLICIES[each.fact], standing, each.stored, each.entered, null);
  }
}

/** The participant's columns one entered fact writes. */
function columnsOf(each: Entered): ParticipantFactValues {
  switch (each.fact) {
    case AdminOverrideFact.PARTICIPANT_NAME: return { name: each.entered.name, firstName: each.entered.firstName, lastName: each.entered.lastName };
    case AdminOverrideFact.PARTICIPANT_NATIONALITY: return { nationality: each.entered };
    case AdminOverrideFact.PARTICIPANT_STATUS: return { status: each.entered };
  }
}

/** Why an entry of a participant's facts is refused. */
export class ParticipantFactEntryError extends Error {
  constructor(message: string, readonly code: ApiErrorCode, readonly statusCode: number) {
    super(message);
    this.name = 'ParticipantFactEntryError';
  }
}

