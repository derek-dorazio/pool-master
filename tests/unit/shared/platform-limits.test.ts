import {
  BillingConfigSchema,
  EmailConfigSchema,
  GrantContestExpansionRequestSchema,
  IngestionScheduleConfigPatchSchema,
  PlanConfigSchema,
} from '@poolmaster/shared/dto';

describe('the limits a root admin\'s settings and grants take', () => {
  const email = EmailConfigSchema.shape;
  const plan = PlanConfigSchema.shape.caps.shape.ENTRIES_PER_CONTEST.shape.FREE;
  const bands = BillingConfigSchema.shape.expansionPrices.shape.FREE;
  const band = (entriesPerContest: number, priceCents: number) => ({ entriesPerContest, priceCents });

  it.each([
    ['a season lead of 60 days', IngestionScheduleConfigPatchSchema.shape.seasonLeadDays, 60, 61],
    ['a next season lead of 365 days', IngestionScheduleConfigPatchSchema.shape.nextSeasonLeadDays, 365, 366],
    ['an entry reminder 168 hours ahead', email.entryReminderHours, [168], [169]],
    ['five entry reminders', email.entryReminderHours, [1, 2, 3, 4, 5], [1, 2, 3, 4, 5, 6]],
    ['a hand reminder wait of 168 hours', email.manualEntryReminderWaitHours, 168, 169],
    ['a standings wait of 240 minutes', email.standingsBufferMinutes, 240, 241],
    ['a reschedule notice gap of 168 hours', email.rescheduleNoticeGapHours, 168, 169],
    ['100 allowed recipients', email.allowedRecipients, Array(100).fill('@example.test'), Array(101).fill('@example.test')],
    ['a granted expansion of 100000 entries', GrantContestExpansionRequestSchema.shape.entriesPerContest, 100_000, 100_001],
    ['a plan cap of 100000', plan, 100_000, 100_001],
    ['a band of 100000 entries', bands, [band(100_000, 0)], [band(100_001, 0)]],
    ['a band price of 1000000 cents', bands, [band(1, 1_000_000)], [band(1, 1_000_001)]],
    ['ten expansion bands', bands, Array(10).fill(band(1, 0)), Array(11).fill(band(1, 0))],
    ['a subscription of 1000000 cents', BillingConfigSchema.shape.planPrices.shape.FREE.shape.yearlyCents, 1_000_000, 1_000_001],
  ])('takes %s and refuses one past it', (_what, schema, most, past) => {
    expect([schema.safeParse(most).success, schema.safeParse(past).success]).toEqual([true, false]);
  });
});
