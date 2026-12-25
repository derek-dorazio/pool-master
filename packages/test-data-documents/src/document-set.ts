/**
 * A document set (#3290): one test data file's documents, committed in load order with last
 * season's dates, and the set-up a league needs before the first of them loads. A set is data: it
 * names its sport league by URL segment and its provider league by code, and the sender reads both
 * from it, so no code names a league.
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
  /** The test data provider's league the documents name. */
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
     * For a SCORES or BOX_SCORES document, the moment (in last season's dates) after which its
     * scores stand: the sender loads it once that moment, moved, has passed.
     */
    dueAt: IsoInstant.optional(),
  })).min(1),
});
export type DocumentSetManifest = z.output<typeof ManifestSchema>;

export type DocumentSet = {
  readonly manifest: DocumentSetManifest;
  /** In the manifest's order. */
  readonly documents: ReadonlyArray<{ readonly file: string; readonly dueAt: string | null; readonly document: TestDataDocument }>;
  /** A seated postseason's seats, from the set's `seats.json`; none for a set without one. */
  readonly seats: readonly EventSeats[];
};

/** A set read from its parsed manifest and its documents by file name; any document the contract would refuse fails here, before anything is sent. */
export function documentSetOf(manifest: unknown, documentsByFile: ReadonlyMap<string, unknown>, seats: unknown = []): DocumentSet {
  const parsed = ManifestSchema.parse(manifest);
  return {
    manifest: parsed,
    seats: z.array(EventSeatsSchema).parse(seats),
    documents: parsed.documents.map(({ file, dueAt }) => {
      const raw = documentsByFile.get(file);
      if (raw === undefined) throw new Error(`The set's manifest names ${file}, which is not in the set`);
      const checked = zProviderDocument.safeParse(raw);
      if (!checked.success) throw new Error(`${file} is not a document the API takes: ${checked.error.message}`);
      return { file, dueAt: dueAt ?? null, document: raw as TestDataDocument };
    }),
  };
}

/**
 * Refuses a provider league already made with another weekly poll size than the set states (#2165):
 * the size is written once, when the league is made, so loading into it would store no week's poll
 * and leave the week's ranked pick'em waiting with no error.
 */
export function refuseOtherPollSize(existing: { readonly pollRankCount: number | null }, stated: DocumentSetManifest['providerLeague']): void {
  const size = stated.pollRankCount ?? null;
  if (existing.pollRankCount === size) return;
  throw new Error(`The test data provider's league ${stated.code} has poll size ${String(existing.pollRankCount)}, but the set states ${String(size)}: a provider league's poll size is set only when it is made, so remove the league and load the set again`);
}
