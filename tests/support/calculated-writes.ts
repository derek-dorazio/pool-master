/**
 * The write the tier set's calculation makes (#3287), for tests that seed tiers or prices through
 * the valuation port: calculated by the event's tiering or pricing, meeting no admin override.
 */
import { FactCalculation, type CalculatedFactsWrite } from '@poolmaster/shared/domain';

const CALCULATED_AT = new Date('2026-12-01T12:00:00.000Z');

/** Placed in tiers by the event's automatic tiering. */
export const CALCULATED_TIERS: CalculatedFactsWrite = { source: { kind: 'SYSTEM', calculation: FactCalculation.FIELD_TIERING }, at: CALCULATED_AT, overrideEffects: [] };

/** Priced by the event's automatic pricing. */
export const CALCULATED_PRICES: CalculatedFactsWrite = { source: { kind: 'SYSTEM', calculation: FactCalculation.FIELD_PRICING }, at: CALCULATED_AT, overrideEffects: [] };
