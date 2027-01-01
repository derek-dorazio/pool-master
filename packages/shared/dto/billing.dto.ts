/**
 * Billing DTOs (#987): a contest's entry cap and the expansions its commissioners can choose,
 * and the requests that expand it (the #931 plan §4, §5). Commissioners and root admins
 * only: members never see prices.
 */
import { z } from 'zod';
import { ContestStatus, EXPANSION_ENTRIES_MAX } from '@poolmaster/shared/domain';
import { registerSchema } from './schema-registry';

const EntriesPerContestSchema = z.number().int().min(1).max(EXPANSION_ENTRIES_MAX);

export const ContestExpansionOfferSchema = z.object({
  entriesPerContest: EntriesPerContestSchema.describe('The band: the most entries the contest takes once expanded to it.'),
  priceCents: z.number().int().min(0).describe(
    'What it costs, in US cents: the band\'s price on the league\'s plan, less the price of the band the contest already bought. Charged only while payments are on.',
  ),
}).describe('One band a contest can be expanded to.');
export type ContestExpansionOffer = z.infer<typeof ContestExpansionOfferSchema>;

export const ContestExpansionResponseSchema = z.object({
  entriesPerContest: EntriesPerContestSchema.nullable().describe(
    'The most entries the contest takes now, drafts included: the higher of its plan\'s cap and its expansion. Null for no limit.',
  ),
  entryCount: z.number().int().min(0).describe('Entries the contest holds now, drafts included: what the cap counts.'),
  expandedTo: EntriesPerContestSchema.nullable().describe('The band the contest was expanded to, or null when it never was.'),
  expandable: z.boolean().describe('Whether the contest can be expanded: from its creation, a draft included, until it stops taking entries.'),
  paymentsEnabled: z.boolean().describe('Whether expansions are charged. While off, expanding is free.'),
  offers: z.array(ContestExpansionOfferSchema).describe(
    'The bands above the contest\'s cap on its league\'s plan, smallest first. Empty once it can no longer be expanded.',
  ),
}).describe('A contest\'s entry cap, and the expansions its commissioners can choose.');
export type ContestExpansionResponse = z.infer<typeof ContestExpansionResponseSchema>;

export const ExpandContestRequestSchema = z.object({
  entriesPerContest: EntriesPerContestSchema.describe('One of the offered bands.'),
}).describe('Expand a contest to one of its offered bands.');
export type ExpandContestRequest = z.infer<typeof ExpandContestRequestSchema>;

export const GrantContestExpansionRequestSchema = z.object({
  entriesPerContest: EntriesPerContestSchema.describe('Any number of entries above the contest\'s cap.'),
  reason: z.string().trim().min(1).max(200).describe('Why it is given free; shown in the league\'s payment history.'),
}).describe('A root admin gives a contest an expansion free, with a reason.');
export type GrantContestExpansionRequest = z.infer<typeof GrantContestExpansionRequestSchema>;

const PaidAtSchema = z.iso.datetime().describe('When it was paid, or given.');
const AmountCentsSchema = z.number().int().min(0).describe('In US cents; 0 for an expansion that was free.');
const PaymentDescriptionSchema = z.string().describe('What it was for, as written when it was paid: "Masters Pool: up to 200 entries, free while payments are off".');

export const LeaguePaymentSchema = z.object({
  id: z.uuid(),
  paidAt: PaidAtSchema,
  amountCents: AmountCentsSchema,
  description: PaymentDescriptionSchema,
  grantReason: z.string().nullable().describe(
    'Why a root admin gave it free, for a grant: shown after the description as "given free by" the product. Null for anything else, and for a grant whose description already says so.',
  ),
  contest: z.object({
    id: z.uuid(),
    status: z.enum(ContestStatus).describe('Where the line links: an open contest to its Entries, a live or final one to its Leaderboard.'),
  }).nullable().describe('The contest it was for; null when that contest was deleted.'),
  payer: z.object({
    id: z.uuid(),
    name: z.string().describe('Their name, for display.'),
  }).nullable().describe('Who paid; null for a Poolmaster grant or when that account was deleted.'),
}).describe('One line of a league\'s payment history. No card data is ever kept.');
export type LeaguePayment = z.infer<typeof LeaguePaymentSchema>;

export const LeaguePaymentListResponseSchema = z.object({
  payments: z.array(LeaguePaymentSchema).describe('Newest first.'),
}).describe('A league\'s payment history.');
export type LeaguePaymentListResponse = z.infer<typeof LeaguePaymentListResponseSchema>;

export const UserPaymentSchema = z.object({
  id: z.uuid(),
  paidAt: PaidAtSchema,
  amountCents: AmountCentsSchema,
  description: PaymentDescriptionSchema,
  league: z.object({
    id: z.uuid(),
    name: z.string(),
    leagueCode: z.string(),
  }).describe('The league it was paid in.'),
}).describe('One payment a user made, in one of their leagues. No card data is ever kept.');
export type UserPayment = z.infer<typeof UserPaymentSchema>;

export const UserPaymentListResponseSchema = z.object({
  payments: z.array(UserPaymentSchema).describe('Newest first.'),
}).describe('Every payment a user made, in any league.');
export type UserPaymentListResponse = z.infer<typeof UserPaymentListResponseSchema>;

registerSchema('ContestExpansionOffer', ContestExpansionOfferSchema);
registerSchema('ContestExpansionResponse', ContestExpansionResponseSchema);
registerSchema('ExpandContestRequest', ExpandContestRequestSchema);
registerSchema('GrantContestExpansionRequest', GrantContestExpansionRequestSchema);
registerSchema('LeaguePayment', LeaguePaymentSchema);
registerSchema('LeaguePaymentListResponse', LeaguePaymentListResponseSchema);
registerSchema('UserPayment', UserPaymentSchema);
registerSchema('UserPaymentListResponse', UserPaymentListResponseSchema);
