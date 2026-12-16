import { z } from 'zod';

/**
 * What a re-map found of one standing kickoff override (#3288): whether the new provider's kickoff
 * for its Game, once matched there, is the one the override holds.
 */
export interface RemapKickoffAgreement {
  adminOverrideId: string;
  agrees: boolean;
}

/**
 * The part of a REMAP_PROVIDER job's answer a provider change's preview reads back (#3288): the
 * typed codec of the job's `result`, which is kept as JSON for Activity. Counts the preview does
 * not read are left to the job's own report.
 */
export const RemapProviderJobKickoffsSchema = z.object({
  kickoffOverrides: z.array(z.object({ adminOverrideId: z.uuid(), agrees: z.boolean() })),
});
