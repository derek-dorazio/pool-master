/**
 * A document set (#3290): one test data file's documents, committed in load order with last
 * season's dates, and the set-up a league needs before the first of them loads. A set is data: it
 * names its sport league by URL segment and its provider league by code, and the sender reads both
 * from it, so no code names a league.
 *
 * A set's documents all name one provider, its `provider`. Test data names the test data provider
 * and is moved to start soon, each event on a test slot of its own. A set of real events as played
 * names the PoolMaster provider (ADR 0016's push provider for real data): it loads with its own
 * dates onto the Season's real slots, so its kickoffs and locks are the real ones.
 */
import { z } from 'zod';
import { zProviderDocument } from '@poolmaster/contract/sdk/schemas';
import type { TestDataDocument } from './documents';
import { EventSeatsSchema, type EventSeats } from './set-seats';

const IsoInstant = z.iso.datetime();

const ManifestSchema = z.object({
  /** Where the data came from and what window of the season it covers. */
  provenance: z.string().min(1),
  /** The sport league the set feeds, by its URL segment. */
  sportLeagueUrlSegment: z.string().min(1),
  /** The provider league the documents name, under the set's provider. */
  providerLeague: z.object({
    code: z.string().min(1),
    name: z.string().min(1),
    quietAfterMinutes: z.number().int().min(1),
    typicalGameMinutes: z.number().int().min(1),
    statCorrectionHours: z.number().int().min(0),
    /** How many teams the league's weekly poll ranks, for a set whose EVENTS documents state weekly polls (#2165); left out for a league that sends none. */
    pollRankCount: z.number().int().min(1).optional(),
  }),
  /** The documents in load order, each by its file name in the set's folder. */
  documents: z.array(z.object({
    file: z.string().min(1),
    /**
     * For a SCORES or BOX_SCORES document, the moment (in the set's own dates) after which its
     * scores stand: the sender loads it once that moment, moved for test data, has passed.
     */
    dueAt: IsoInstant.optional(),
  })).min(1),
});
export type DocumentSetManifest = z.output<typeof ManifestSchema>;

/** The push providers a set's documents can name: test data, or real events as played. */
export const SetProvider = { TEST_DATA: 'TEST_DATA', POOLMASTER: 'POOLMASTER' } as const;
export type SetProvider = (typeof SetProvider)[keyof typeof SetProvider];
const SetProviderSchema = z.enum([SetProvider.TEST_DATA, SetProvider.POOLMASTER]);

export type DocumentSet = {
  readonly manifest: DocumentSetManifest;
  /** The provider every document of the set names. */
  readonly provider: SetProvider;
  /** In the manifest's order. */
  readonly documents: ReadonlyArray<{ readonly file: string; readonly dueAt: string | null; readonly document: TestDataDocument }>;
  /** A seated postseason's seats, from the set's `seats.json`; none for a set without one. */
  readonly seats: readonly EventSeats[];
};

/** A set read from its parsed manifest and its documents by file name; any document the contract would refuse fails here, before anything is sent. */
export function documentSetOf(manifest: unknown, documentsByFile: ReadonlyMap<string, unknown>, seats: unknown = []): DocumentSet {
  const parsed = ManifestSchema.parse(manifest);
  const documents = parsed.documents.map(({ file, dueAt }) => {
    const raw = documentsByFile.get(file);
    if (raw === undefined) throw new Error(`The set's manifest names ${file}, which is not in the set`);
    const checked = zProviderDocument.safeParse(raw);
    if (!checked.success) throw new Error(`${file} is not a document the API takes: ${checked.error.message}`);
    return { file, dueAt: dueAt ?? null, document: raw as TestDataDocument };
  });
  return { manifest: parsed, provider: providerOfDocuments(documents), seats: z.array(EventSeatsSchema).parse(seats), documents };
}

/** The one provider a set's documents name: a set naming two, or a provider that takes no documents, is refused. */
function providerOfDocuments(documents: DocumentSet['documents']): SetProvider {
  const named = [...new Set(documents.map(({ document }) => document.providerCode))];
  const [only] = named;
  if (named.length !== 1 || only === undefined) throw new Error(`A set's documents name one provider; these name ${named.join(' and ')}`);
  const provider = SetProviderSchema.safeParse(only);
  if (!provider.success) throw new Error(`A set's documents name the test data provider or the PoolMaster provider, not ${only}`);
  return provider.data;
}

/**
 * Refuses a provider league already made with another weekly poll size than the set states (#2165):
 * the size is written once, when the league is made, so loading into it would store no week's poll
 * and leave the week's ranked pick'em waiting with no error.
 */
export function refuseOtherPollSize(existing: { readonly pollRankCount: number | null }, stated: DocumentSetManifest['providerLeague']): void {
  const size = stated.pollRankCount ?? null;
  if (existing.pollRankCount === size) return;
  throw new Error(`The provider league ${stated.code} has poll size ${String(existing.pollRankCount)}, but the set states ${String(size)}: a provider league's poll size is set only when it is made, so remove the league and load the set again`);
}
