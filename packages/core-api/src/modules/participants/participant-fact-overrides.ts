/**
 * What a feed's write of participants does against the root admin overrides of their own facts
 * (#3285; rules/domain-model-conventions-rules.md §17 *A fed value and an admin's override*): a
 * participant's name (with its first and last names), its nationality and its status, each decided
 * by `decideAutoWrite`, the one decision of every automatic write of an enterable fact. A value the
 * feed does not state this run changes nothing.
 *
 * Three syncs write participants, each at its own scope (an event's field, a Season's teams, the
 * league's roster), so nothing is common to them but the participants' rows: each writer locks the
 * existing participants it writes, in one statement in id order, reads their standing overrides
 * and their values under that lock (`participantFactsToWrite`), decides, and writes, all in one
 * unit of work. A root admin's entry takes the same row's lock first.
 */
import type { AdminOverrideRepository, ParticipantFactValues, SportLeagueParticipantRepository } from '@poolmaster/shared/db';
import {
  AdminOverrideFact,
  SyncWriteSubject,
  type AdminOverrideSyncEffect,
  type SportLeagueParticipant,
  type ParticipantStatus,
  type ProviderCode,
  type StandingAdminOverride,
} from '@poolmaster/shared/domain';
import { ADMIN_OVERRIDE_FACT_POLICIES, type AdminOverrideFactPolicy, type AdminOverrideFactValues, type ParticipantName } from '../admin-overrides/fact-policies';
import { AutoWriteDecision, decideAutoWrite, type AdminOverrideFlagRaise, type AutoWriteOutcome } from '../admin-overrides/decide-auto-write';
import { standingOverridesToWrite } from '../admin-overrides/scope-locks';
import { OVERRIDE_DISPOSITIONS, type SyncWriteDetailRow } from '../ingestion/core/sync-write-diagnostics';

/** A participant's own facts an override may hold (#3285): the facts every participant writer reads the standing overrides of. */
const PARTICIPANT_FACTS = [AdminOverrideFact.PARTICIPANT_NAME, AdminOverrideFact.PARTICIPANT_NATIONALITY, AdminOverrideFact.PARTICIPANT_STATUS] as const;

/** What a feed states of one participant's own facts this run: null for a fact it does not state. */
export interface FedParticipantFacts {
  name: ParticipantName | null;
  nationality: string | null;
  status: ParticipantStatus | null;
}

/** A participant's own facts as its row holds them. */
type ParticipantFactsHeld = Pick<SportLeagueParticipant, 'id' | 'name' | 'firstName' | 'lastName' | 'nationality' | 'status'>;

/** The participant's name as one value, as the name fact holds it. */
export function participantNameOf(participant: Pick<SportLeagueParticipant, 'name' | 'firstName' | 'lastName'>): ParticipantName {
  return { name: participant.name, firstName: participant.firstName ?? null, lastName: participant.lastName ?? null };
}

/**
 * Locks the existing participants a feed's write step is about to write, in one statement in id
 * order, then reads their standing overrides and their own facts as they stand under that lock
 * (#3285), in the unit of work that then writes: no root admin's entry comes between this read and
 * the write, and a value an entry committed before the lock is the one decided against. With no
 * unit of work open it throws (`RowLocks`). Nothing is read for no participants.
 */
export async function participantFactsToWrite(
  ports: { adminOverrides: Pick<AdminOverrideRepository, 'standingOverridesToWrite'>; participants: Pick<SportLeagueParticipantRepository, 'findByIds'> },
  participantIds: readonly string[],
): Promise<{ standing: StandingAdminOverride[]; current: Map<string, SportLeagueParticipant> }> {
  if (participantIds.length === 0) return { standing: [], current: new Map() };
  const standing = await standingOverridesToWrite(ports.adminOverrides, PARTICIPANT_FACTS, { participantIds });
  const current = await ports.participants.findByIds(participantIds);
  return { standing, current: new Map(current.map((participant) => [participant.id, participant])) };
}

/** The standing overrides of one write's participants, and what the write does to them. */
export class ParticipantOverrides {
  readonly effects: AdminOverrideSyncEffect[] = [];
  readonly flags: AdminOverrideFlagRaise[] = [];
  readonly rows: SyncWriteDetailRow[] = [];

  /** `standing`: the participants' standing overrides, read under their lock (`participantFactsToWrite`). */
  constructor(
    private readonly standing: readonly StandingAdminOverride[],
    private readonly providerCode: ProviderCode,
  ) {}

  /**
   * The participant's own facts the feed writes: each it states that no override holds out and that
   * differs from the row's. The name's three parts are written together.
   */
  valuesOf(held: ParticipantFactsHeld, fed: FedParticipantFacts, externalId: string): ParticipantFactValues {
    const values: ParticipantFactValues = {};
    const name = participantNameOf(held);
    if (fed.name !== null && this.writes(held.id, AdminOverrideFact.PARTICIPANT_NAME, name, fed.name, externalId)) Object.assign(values, fed.name);
    if (fed.nationality !== null && this.writes(held.id, AdminOverrideFact.PARTICIPANT_NATIONALITY, held.nationality ?? null, fed.nationality, externalId)) values.nationality = fed.nationality;
    if (fed.status !== null && this.writes(held.id, AdminOverrideFact.PARTICIPANT_STATUS, held.status, fed.status, externalId)) values.status = fed.status;
    return values;
  }

  /** The overrides the write closed: their open disagreement findings resolve. */
  closedOverrideIds(): string[] {
    return this.effects.flatMap((effect) => (effect.effect === 'CLOSE' ? [effect.overrideId] : []));
  }

  /** Whether one fed fact is written: decided against its standing override, its effect, flag and change row kept. */
  private writes<Fact extends (typeof PARTICIPANT_FACTS)[number]>(participantId: string, fact: Fact, stored: AdminOverrideFactValues[Fact] | null, incoming: AdminOverrideFactValues[Fact], externalId: string): boolean {
    const policy: AdminOverrideFactPolicy<AdminOverrideFactValues[Fact]> = ADMIN_OVERRIDE_FACT_POLICIES[fact];
    const standing = this.standing.find((override) => override.fact === fact && override.subjectId === participantId) ?? null;
    const outcome = decideAutoWrite(policy, standing, stored, incoming);
    this.keep(outcome, standing, participantId, externalId, { [fact]: stored === null ? null : policy.toStored(stored) }, { [fact]: policy.toStored(incoming) });
    if (outcome.decision === AutoWriteDecision.CLOSE_ENTRY_AND_WRITE) return true;
    return outcome.decision === AutoWriteDecision.WRITE && (stored === null || !policy.equal(stored, incoming));
  }

  private keep(outcome: AutoWriteOutcome, standing: StandingAdminOverride | null, participantId: string, externalId: string, before: Record<string, unknown>, after: Record<string, unknown>): void {
    if (outcome.effect !== null) this.effects.push(outcome.effect);
    if (standing === null) return;
    if (outcome.flag !== null) this.flags.push({ overrideId: standing.id, flag: outcome.flag });
    this.rows.push({
      adminOverrideId: standing.id,
      entityType: SyncWriteSubject.ADMIN_OVERRIDE,
      providerCode: this.providerCode,
      externalId,
      internalId: participantId,
      before,
      after,
      disposition: OVERRIDE_DISPOSITIONS[outcome.decision],
    });
  }
}
