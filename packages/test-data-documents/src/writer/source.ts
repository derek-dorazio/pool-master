/** Who a written document is from: the provider and its league, named once on every document. */
export type DocumentSource = {
  readonly providerCode: 'POOLMASTER' | 'TEST_DATA';
  readonly providerLeagueCode: string;
};

/** A written document and, for one whose scores stand only once its games are played, when that is. */
export type WrittenDocument<Document> = { readonly document: Document; readonly dueAt: string | null };

export const DAY_MS = 24 * 60 * 60 * 1000;

/** A YYYY-MM-DD day as the instant a document states a day-only date at: 00:00 UTC. */
export function dayInstant(day: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error(`"${day}" is not a YYYY-MM-DD day`);
  return `${day}T00:00:00.000Z`;
}

/** The instant `days` whole days after a YYYY-MM-DD day's start. */
export function daysAfter(day: string, days: number): string {
  return new Date(Date.parse(dayInstant(day)) + days * DAY_MS).toISOString();
}
