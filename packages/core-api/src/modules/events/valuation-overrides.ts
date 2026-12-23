/**
 * What the tiering and pricing calculation writes on a slot's tier set against the root admin
 * overrides that stand on it (#3287; rules/domain-model-conventions-rules.md §17 *A fed value and
 * an admin's override*): each row's tier and price is decided by `decideAutoWrite`, the one
 * decision of every automatic write of an enterable fact, as a feed's write is. A row a hand
 * placement holds keeps its tier and its place; every other row is placed by the calculation.
 * The standing overrides are read once per write, under the event's lock; this collects what the
 * write does to them, which the write's own command carries (`CalculatedFactsWrite`), and the
 * flags the findings list hears about after it.
 */
import type { PriceAssignment, TierAssignment } from '@poolmaster/shared/db';
import {
  AdminOverrideFact,
  type FactCalculation,
  type AdminOverrideSyncEffect,
  type CalculatedFactsWrite,
  type SportEventSlotParticipantValuation,
  type SportEventSlotTier,
  type StandingAdminOverride,
} from '@poolmaster/shared/domain';
import { ADMIN_OVERRIDE_FACT_POLICIES } from '../admin-overrides/fact-policies';
import { AutoWriteDecision, decideAutoWrite, type AdminOverrideFlagRaise } from '../admin-overrides/decide-auto-write';

/** The facts of a slot's tier set a root admin may override: what the calculation reads standing before it writes. */
export const VALUATION_FACTS = [AdminOverrideFact.SLOT_VALUATION_TIER, AdminOverrideFact.SLOT_VALUATION_PRICE] as const;

const TIER = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.SLOT_VALUATION_TIER];
const PRICE = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.SLOT_VALUATION_PRICE];

/** The standing overrides of one slot set's rows, and what one calculated write does to them. */
export class ValuationOverrides {
  readonly effects: AdminOverrideSyncEffect[] = [];
  readonly flags: AdminOverrideFlagRaise[] = [];
  private readonly valuationOf: ReadonlyMap<string, SportEventSlotParticipantValuation>;
  private readonly tierKeyOf: ReadonlyMap<string, string>;

  /**
   * `standing`: the standing tier and price overrides of the event, read once under its lock
   * (`standingOverridesToWrite`). `valuations`: the slot set's rows as they stand. `tiers`: the
   * set's tiers, whose keys a tier is compared by.
   */
  constructor(
    private readonly standing: readonly StandingAdminOverride[],
    valuations: readonly SportEventSlotParticipantValuation[],
    tiers: readonly Pick<SportEventSlotTier, 'id' | 'tierKey'>[],
  ) {
    this.valuationOf = new Map(valuations.map((valuation) => [valuation.sportEventParticipantId, valuation]));
    this.tierKeyOf = new Map(tiers.map((tier) => [tier.id, tier.tierKey]));
  }

  /** The calculation's placements this write makes: every row but one a hand placement holds. */
  tierPlacements(placements: readonly TierAssignment[]): TierAssignment[] {
    return placements.filter((placement) => {
      const stored = this.valuationOf.get(placement.sportEventParticipantId);
      if (stored === undefined) return true;
      const incoming = placement.sportEventSlotTierId === null ? null : this.tierKeyOf.get(placement.sportEventSlotTierId) ?? null;
      const current = stored.sportEventSlotTierId === null ? null : this.tierKeyOf.get(stored.sportEventSlotTierId) ?? null;
      return this.writes(AdminOverrideFact.SLOT_VALUATION_TIER, stored.id, decideAutoWrite(TIER, this.standingOf(AdminOverrideFact.SLOT_VALUATION_TIER, stored.id), current, incoming));
    });
  }

  /** The calculation's prices this write makes: every row but one a hand-set price holds. */
  pricePlacements(assignments: readonly PriceAssignment[]): PriceAssignment[] {
    return assignments.filter((assignment) => {
      const stored = this.valuationOf.get(assignment.sportEventParticipantId);
      if (stored === undefined) return true;
      return this.writes(AdminOverrideFact.SLOT_VALUATION_PRICE, stored.id, decideAutoWrite(PRICE, this.standingOf(AdminOverrideFact.SLOT_VALUATION_PRICE, stored.id), stored.price, assignment.price));
    });
  }

  /** The command the calculation writes with: its source, when, and what it does to the overrides it met. */
  writeOf(calculation: FactCalculation, at: Date): CalculatedFactsWrite {
    return { source: { kind: 'SYSTEM', calculation }, at, overrideEffects: this.effects };
  }

  /** The overrides the write closed: their open disagreement findings resolve. */
  closedOverrideIds(): string[] {
    return this.effects.flatMap((effect) => (effect.effect === 'CLOSE' ? [effect.overrideId] : []));
  }

  private standingOf(fact: AdminOverrideFact, valuationId: string): StandingAdminOverride | null {
    return this.standing.find((override) => override.fact === fact && override.subjectId === valuationId) ?? null;
  }

  /** Keeps the decision's effect and flag; a row is written unless its override holds it. */
  private writes(fact: AdminOverrideFact, valuationId: string, outcome: ReturnType<typeof decideAutoWrite>): boolean {
    if (outcome.effect !== null) this.effects.push(outcome.effect);
    const standing = this.standingOf(fact, valuationId);
    if (standing !== null && outcome.flag !== null) this.flags.push({ overrideId: standing.id, flag: outcome.flag });
    return outcome.decision !== AutoWriteDecision.KEEP_ENTRY;
  }
}
