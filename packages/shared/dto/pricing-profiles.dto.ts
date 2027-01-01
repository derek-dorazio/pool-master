/**
 * What each pricing profile is, as the API returns it (#4427): the `PricingProfileDefinition`
 * domain object, field for field. No words a root admin picks it by, which are display strings
 * keyed by the profile's code (`enum.PricingProfile.<CODE>`).
 *
 * Declared plainly, as this list was before its profiles moved into code: the row builders
 * (`summary-detail.ts`) declare a list a row holds by the table it is loaded from, and `sources`
 * is part of a definition in code, loaded from none.
 */
import { z } from 'zod';
import { FieldOrderBasis, PricingProfile } from '@poolmaster/contract';
import { registerSchema } from './schema-registry';

const PricingProfileDefinitionDtoSchema = z.object({
  code: z.enum(PricingProfile).describe('Which pricing profile this is: the value a sport league\'s `pricingProfile` holds.'),
  description: z.string().describe('What the profile is and why it exists, in English, for agents and root admins. Screens name a profile by the display string keyed by `code`.'),
  budget: z.number().int().describe('Whole dollars. What a contest on a field it priced may spend, and what its prices are a share of.'),
  sources: z.array(z.enum(FieldOrderBasis)).describe('The values the field is ordered by before it is priced, first deciding.'),
  bandWidthGrowth: z.number().describe('The field is cut into one price band per pick; how many times as wide each band is as the one above it.'),
  bandPriceStep: z.number().describe('Each band\'s middle price, as a share of the middle price of the band above it.'),
}).describe('What a pricing profile is: its code, and every fact that is true of the profile itself for every sport league.');
export type PricingProfileDefinitionDto = z.infer<typeof PricingProfileDefinitionDtoSchema>;

const PricingProfileListResponseSchema = z.object({
  pricingProfiles: z.array(PricingProfileDefinitionDtoSchema).describe('Every pricing profile, the default first.'),
}).describe('Every pricing profile.');
export type PricingProfileListResponse = z.infer<typeof PricingProfileListResponseSchema>;

registerSchema('PricingProfileDefinitionDto', PricingProfileDefinitionDtoSchema);
registerSchema('PricingProfileListResponse', PricingProfileListResponseSchema);
