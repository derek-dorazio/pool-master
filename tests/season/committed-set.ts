/**
 * A committed test data set on a fresh site (test code, #3290 slice H): what a row that tests a real
 * league's own reference rows against played data loads and plays its set with. The set is sent by
 * the package's sender and played by its `playedThrough`; nothing here writes a fact of its own.
 */
import { listEvents, listSportLeagues, type Client } from '@poolmaster/contract/sdk';
import { loadedOffsetOf, playedThrough, readCommittedSet, sendDocumentSet, SendOutcome, WEEK_MS, type DocumentSet } from '@poolmaster/test-data-documents';
import { zProviderDocument } from '@poolmaster/contract/sdk/schemas';
import { PrismaClient } from '@prisma/client';
import { awaitJobsIdle, must, SEASON_DATABASE_URL } from './harness';
import { openFindings, SCHEDULE_AHEAD_MS } from './journey';

/** What a document may answer once its moment is played: taken, the same as one taken, or not due yet. */
const TAKEN = new Set<string>([SendOutcome.LOADED, SendOutcome.UNCHANGED, SendOutcome.SUPERSEDED, SendOutcome.RELEASED, SendOutcome.NOT_DUE]);

/**
 * Sends the committed set in `folder` as the QA load sends it, its events starting ahead: each is a
 * draft with its field. Answers the set, its sport league's id, the ids of the league's events and
 * the id of each event by the id its documents name it.
 */
export async function loadCommittedSet(admin: Client, folder: string): Promise<{ committed: DocumentSet; sportLeagueId: string; eventIds: string[]; eventIdOf: (externalId: string) => string }> {
  const committed = readCommittedSet(folder);
  await sendDocumentSet(committed, { client: admin, now: () => new Date(), firstStartAfterMs: SCHEDULE_AHEAD_MS });
  const { sportLeagues } = await must(listSportLeagues({ client: admin }), 'List the sport leagues');
  const league = sportLeagues.find((each) => each.urlSegment === committed.manifest.sportLeagueUrlSegment);
  if (league === undefined) throw new Error(`The reference data has no league at ${committed.manifest.sportLeagueUrlSegment}`);
  const { events } = await must(listEvents({ client: admin, query: { sportLeagueId: league.id } }), 'List the league\'s events');
  return {
    committed,
    sportLeagueId: league.id,
    eventIds: events.map((each) => each.id),
    eventIdOf: (externalId) => {
      const event = events.find((each) => each.providerMappings.some((mapping) => mapping.externalId === externalId));
      if (event === undefined) throw new Error(`The set made no event ${externalId}`);
      return event.id;
    },
  };
}

/** Each moment a document of the set is due, in order. */
export function dueMomentsOf(committed: DocumentSet): string[] {
  return [...new Set(committed.documents.flatMap(({ dueAt }) => (dueAt === null ? [] : [dueAt])))].sort();
}

/**
 * Plays the loaded set through `moments` (by default every moment a document of it is due), one
 * moment at a time, as a site is sent the set again while its games come due: a reseeded round's
 * pairings are known only once the round before is final, and one send of the whole played set
 * does not place them (#3715). Every game that has started by a moment is stated as started at
 * `startedAt`, never earlier than the load before the play (`playedThrough`'s floor). Refuses a
 * document the API did not take.
 */
export async function playCommittedSet(admin: Client, committed: DocumentSet, startedAt: Date, moments: readonly string[] = dueMomentsOf(committed)): Promise<void> {
  const loadedAt = new Date();
  const offset = await loadedOffsetOf(admin, committed);
  const since = new Date();
  for (const due of moments) {
    const rows = await sendDocumentSet(playedThrough(committed, { through: due, offset, startedAt, loadedAt }), { client: admin, now: () => new Date(Date.parse(due) + offset.weeks * WEEK_MS), firstStartAfterMs: 0 });
    const refused = rows.filter((row) => !TAKEN.has(row.outcome)).map((row) => `${row.file} ${row.kind} ${row.outcome} ${row.detail}`);
    if (refused.length > 0) throw new Error(`Playing the set through ${due} left documents untaken: ${refused.join('; ')}`);
  }
  await awaitJobsIdle(admin, since);
}

/**
 * A set's box scores as its BOX_SCORES documents state them, one text per stat: the Game's id, the
 * player's id and the stat with its value, a later document's statement of a player's Game
 * standing over an earlier one's. Sorted; empty for a set that carries none.
 */
export function statedBoxScoreLines(committed: DocumentSet): string[] {
  const stated = new Map<string, string[]>();
  for (const { document } of committed.documents) {
    if (document.kind !== 'BOX_SCORES') continue;
    // Read through the contract's own schema: the generated type of a load's body leaves a line's `stats` out.
    const parsed = zProviderDocument.parse(document);
    if (parsed.kind !== 'BOX_SCORES') continue;
    for (const line of parsed.lines) {
      stated.set(`${line.providerGameId} ${line.playerExternalId}`, line.stats.map(({ stat, value }) => `${line.providerGameId} ${line.playerExternalId} ${stat}=${String(value)}`));
    }
  }
  return [...stated.values()].flat().sort();
}

/**
 * The box scores a league's Games hold, in `statedBoxScoreLines`' form: each line's Game and
 * player by the id the set's documents name them. No route reads a Game's stat lines, so they are
 * read from the run's own database; nothing is written.
 */
export async function loadedBoxScoreLines(sportLeagueId: string): Promise<string[]> {
  const prisma = new PrismaClient({ datasourceUrl: SEASON_DATABASE_URL });
  try {
    const lines = await prisma.sportEventRoundMatchGamePlayerStat.findMany({
      where: { sportLeagueId },
      select: { stat: true, value: true, game: { select: { providerMappings: { select: { externalId: true } } } }, player: { select: { providerMappings: { select: { externalId: true } } } } },
    });
    return lines.map((line) => `${line.game.providerMappings.map((mapping) => mapping.externalId).join('|')} ${line.player.providerMappings.map((mapping) => mapping.externalId).join('|')} ${line.stat}=${String(line.value)}`).sort();
  } finally {
    await prisma.$disconnect();
  }
}

/** Every finding still open on the site, as its kind and its league's name: a set played to its end leaves none. */
export async function openFindingsLeft(admin: Client): Promise<string[]> {
  return (await openFindings(admin)).map((finding) => `${finding.kind} ${finding.sportLeague.name}`);
}
