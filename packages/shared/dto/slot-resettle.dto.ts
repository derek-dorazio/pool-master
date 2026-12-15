/**
 * A root admin's Re-settle of a Season slot (18.B, domain-model-concepts §4 *Not in the model*): the contests it reaches, as its
 * confirm lists them and its answer reports them.
 */
import { z } from 'zod';
import { registerSchema } from './schema-registry';
import { ContestType } from '@poolmaster/contract';

const SlotResettleContestDtoSchema = z.object({
  contestId: z.uuid(),
  contestName: z.string(),
  contestType: z.enum(ContestType),
  leagueId: z.uuid(),
  leagueName: z.string(),
  championshipYear: z.number().int().describe('The league championship year the contest counts toward.'),
  yearClosed: z.boolean().describe('Whether its league has closed that championship year: its results stand, and Re-settle skips it.'),
  resettledAt: z.iso.datetime().nullable().describe('When a Re-settle last settled the contest again; null for one never re-settled.'),
}).describe('A contest covering the slot, as Re-settle reaches it.');

export const SlotResettleResponseSchema = z.object({
  seasonSlotId: z.uuid(),
  contests: z.array(SlotResettleContestDtoSchema).describe('Every contest covering the slot but a draft, by contest id; each with yearClosed false is settled again.'),
  contestsReached: z.number().int().min(0).describe('How many of the contests are settled again: those whose year is still open.'),
  canResettle: z.boolean().describe('Whether the slot can be re-settled: false when contests cover it and every one is in a closed year, which a Re-settle refuses with 409 CHAMPIONSHIP_YEAR_CLOSED. A slot no contest covers can be re-settled, which resolves its findings.'),
}).describe('What a Re-settle of a Season slot reaches.');
export type SlotResettleResponse = z.infer<typeof SlotResettleResponseSchema>;

registerSchema('SlotResettleResponse', SlotResettleResponseSchema);
