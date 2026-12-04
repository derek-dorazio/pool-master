import { z } from 'zod';

/** One sport league's re-map onto a provider league it is mapped to (#2032). */
export const RemapProviderJobPayloadSchema = z.object({
  sportLeagueId: z.string().min(1),
  /** The SportLeagueProviderMapping the league will switch to. */
  sportLeagueProviderMappingId: z.string().min(1),
});
export type RemapProviderJobPayload = z.infer<typeof RemapProviderJobPayloadSchema>;
