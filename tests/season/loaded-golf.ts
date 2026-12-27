/**
 * A golf league fed by loaded documents, with no vendor (test code, #3282): the LPGA Tour, which no
 * licensed feed serves, switched on and synced from a league of the provider that takes documents.
 * The root admin makes the provider league, switches the league on synced from it, writes the
 * identity mappings and adds the Season; a row then loads its tournaments' EVENTS, FIELD and SCORES
 * documents through the API. Shared by the rows that play golf on loaded documents.
 */
import { StartPrecision } from '@poolmaster/shared/domain';
import { PROVIDER_DOCUMENT_SHAPE_VERSIONS } from '@poolmaster/shared/dto';
import {
  createProviderLeague,
  listProviders,
  listSportLeagues,
  loadProviderDocument,
  selectSyncProviders,
  type LoadProviderDocumentData,
  updateSportLeague,
  writeSportLeagueProviderIdentityMappings,
} from '@poolmaster/contract/sdk';
import { awaitJobsIdle, must } from './harness';
import { addSeasonSyncedFrom, championshipYearOfItsOwn, type SyncedLeague } from './journey';
import type { SeasonRun } from './run';

export type DocumentBody = LoadProviderDocumentData['body'];

const HOUR_MS = 60 * 60 * 1000;
export const PAR = 72;
/** The field in finishing order: the first is ranked first and scores best in every round. */
export const GOLFERS = Array.from({ length: 30 }, (_unused, index) => ({ externalId: `golfer-${String(index + 1)}`, firstName: 'Golfer', lastName: `Number ${String(index + 1)}`, ranking: index + 1 }));
/** Each golfer's score in every round: four under par for the first, a stroke more for each after. */
export const strokesOf = (index: number) => PAR - 4 + index;

/** One tournament as the documents state it: its provider id, name and the Season slot it is played in. */
export interface LoadedTournament {
  externalId: string;
  name: string;
  slotKey: string;
}

export interface LoadedGolfLeague {
  league: SyncedLeague;
  year: number;
  /** The provider the league's documents are loaded through, whose ids name its events. */
  providerCode: DocumentBody['providerCode'];
  /** Loads the document as the root admin and waits for every job it queues. */
  load: (document: DocumentBody, what: string) => Promise<void>;
  /** The Season's EVENTS document: each tournament starting at its start, of the rounds stated. */
  eventsDocument: (tournaments: ReadonlyArray<LoadedTournament & { start: Date; rounds: number }>) => DocumentBody;
  /** The tournament's FIELD document: every golfer of `GOLFERS`. */
  fieldDocument: (tournament: LoadedTournament & { start: Date; rounds: number }) => DocumentBody;
  /** The tournament's SCORES document: every golfer's score in each round played, final where the feed says so. */
  scoresDocument: (tournament: LoadedTournament, roundsPlayed: readonly number[], options: { final: boolean }) => DocumentBody;
}

/** The league set up through the API on `providerLeagueCode`, its Season added for a year of its own. */
export async function loadedGolfLeague(run: SeasonRun, providerLeagueCode: string): Promise<LoadedGolfLeague> {
  const admin = run.admin;
  // The provider that takes documents is the one the API never calls and that names our own keys.
  const provider = (await must(listProviders({ client: admin }), 'List the providers')).providers.map((each) => each.settings).find((settings) => settings.connection === null && settings.namesOurKeys);
  if (!provider) throw new Error('The reference data has no provider that takes documents');
  const { league: providerLeague } = await must(createProviderLeague({
    client: admin, path: { providerId: provider.id },
    body: { code: providerLeagueCode, name: 'Season suite tour', sport: 'GOLF', quietAfterMinutes: 240, typicalGameMinutes: 300, statCorrectionHours: 1 },
  }), 'Make the provider league');

  // The league is off for want of a feed: the root admin switches it on and syncs it from the provider league.
  const { sportLeagues } = await must(listSportLeagues({ client: admin }), 'List the sport leagues');
  const lpga = sportLeagues.find((each) => each.urlSegment === 'lpga');
  if (!lpga) throw new Error('No sport league at lpga');
  await must(selectSyncProviders({ client: admin, path: { sportLeagueId: lpga.id }, body: { providerLeagueId: providerLeague.id } }), 'Sync the league from the provider league');
  await must(updateSportLeague({ client: admin, path: { sportLeagueId: lpga.id }, body: { isActive: true } }), 'Switch the league on');
  const { added } = await must(writeSportLeagueProviderIdentityMappings({ client: admin, path: { sportLeagueId: lpga.id } }), 'Write the identity mappings');
  expect(added.slots).toBeGreaterThan(0);
  const year = await championshipYearOfItsOwn(admin);
  const league = await addSeasonSyncedFrom(run, 'lpga', { id: providerLeague.id, code: providerLeagueCode }, year);

  const source = { providerCode: provider.code, providerLeagueCode } as const;
  const tournamentAt = ({ externalId, name, slotKey, start, rounds }: LoadedTournament & { start: Date; rounds: number }) => {
    const startDate = start.toISOString();
    const endDate = new Date(start.getTime() + 2 * HOUR_MS).toISOString();
    return { idKind: 'EVENT' as const, externalId, name, startDate, end: { at: endDate, precision: StartPrecision.DATE_TIME }, rounds, providerSlots: [{ place: { matchType: 'PROVIDER_CODE' as const, code: slotKey }, startsAt: startDate, startsAtPrecision: StartPrecision.DATE_TIME, endsAt: endDate, endsAtPrecision: StartPrecision.DATE_TIME }] };
  };
  return {
    league,
    year,
    providerCode: source.providerCode,
    load: async (document, what) => {
      const since = new Date();
      await must(loadProviderDocument({ client: admin, body: document }), what);
      await awaitJobsIdle(admin, since);
    },
    // The league publishes these tournaments as the Season's whole schedule (#2644): the document
    // states it, so the Season's cup needs no root admin to state it.
    eventsDocument: (tournaments) => ({ ...source, shapeVersion: PROVIDER_DOCUMENT_SHAPE_VERSIONS.EVENTS, kind: 'EVENTS', providerSeasonId: String(year), events: tournaments.map(tournamentAt), scheduleState: 'COMPLETE' }),
    fieldDocument: (tournament) => ({ ...source, shapeVersion: PROVIDER_DOCUMENT_SHAPE_VERSIONS.FIELD, kind: 'FIELD', eventReadId: tournament.externalId, event: { ...tournamentAt(tournament), participants: GOLFERS.map((golfer) => ({ ...golfer, name: `${golfer.firstName} ${golfer.lastName}` })) } }),
    scoresDocument: ({ externalId }, roundsPlayed, { final }) => ({
      ...source, shapeVersion: PROVIDER_DOCUMENT_SHAPE_VERSIONS.SCORES, kind: 'SCORES', eventReadId: externalId,
      scores: {
        category: 'GOLF', externalEventId: externalId, ...(final && { final: true }),
        rounds: GOLFERS.flatMap((golfer, index) => roundsPlayed.map((round) => ({ participantExternalId: golfer.externalId, round, strokes: strokesOf(index), scoreToPar: strokesOf(index) - PAR, thru: 18, status: 'FINISHED' as const }))),
      },
    }),
  };
}
