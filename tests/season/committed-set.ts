/**
 * A committed test data set on a fresh site (test code, #3290 slice H): what a row that tests a real
 * league's own reference rows against played data loads and plays its set with. The set is sent by
 * the package's sender and played by its `playedThrough`; nothing here writes a fact of its own.
 */
import { listSportLeagues, type Client } from '@poolmaster/contract/sdk';
import { loadedOffsetOf, playedThrough, readCommittedSet, sendDocumentSet, SendOutcome, WEEK_MS, type DocumentSet, type PlayStep } from '@poolmaster/test-data-documents';
import { oneEventOfSet } from '@poolmaster/test-data-documents/part-of-set';
import { SportEventStatus, type Sport } from '@poolmaster/contract';
import { zProviderDocument } from '@poolmaster/contract/sdk/schemas';
import { PrismaClient } from '@prisma/client';
import { awaitJobsIdle, must, SEASON_DATABASE_URL } from './harness';
import { leftOpenBy, notePlayedToEnd } from './declared-setups';
import { openFindings, SCHEDULE_AHEAD_MS } from './journey';
import { leagueEventAtProviderId, leagueEventsListed } from '../support/league-event-reads';

/** What a document may answer once its moment is played: taken, the same as one taken, or not due yet. */
const TAKEN = new Set<string>([SendOutcome.LOADED, SendOutcome.UNCHANGED, SendOutcome.SUPERSEDED, SendOutcome.RELEASED, SendOutcome.NOT_DUE]);

/**
 * Sends the committed set in `folder` as the QA load sends it, its events starting ahead: each is a
 * draft with its field. Answers the set, its sport league's id and sport, the ids of the league's events and
 * the id of each event by the id its documents name it. With `onlyEvent`, the set narrowed to that
 * one event (`oneEventOfSet`) is sent instead: a part of a set, which another row plays to its end,
 * so playing it is not checked as the set's end.
 */
export async function loadCommittedSet(admin: Client, folder: string, { onlyEvent }: { onlyEvent?: string } = {}): Promise<{ committed: DocumentSet; sportLeagueId: string; sport: Sport; eventIds: string[]; eventIdOf: (externalId: string) => string }> {
  const whole = readCommittedSet(folder);
  const committed = onlyEvent === undefined ? whole : oneEventOfSet(whole, onlyEvent);
  const { sportLeagues } = await must(listSportLeagues({ client: admin }), 'List the sport leagues');
  const league = sportLeagues.find((each) => each.urlSegment === committed.manifest.sportLeagueUrlSegment);
  if (league === undefined) throw new Error(`The reference data has no league at ${committed.manifest.sportLeagueUrlSegment}`);
  if (onlyEvent === undefined) loaded.set(committed, { folder, sportLeagueId: league.id });
  await sendDocumentSet(committed, { client: admin, now: () => new Date(), firstStartAfterMs: SCHEDULE_AHEAD_MS });
  const events = await leagueEventsListed(admin, league.id);
  // Each of the set's events by the set's provider's id for it.
  const externalIds = [...new Set(committed.documents.flatMap(({ document }) => (document.kind === 'EVENTS' ? document.events.map((event) => event.externalId) : [])))];
  const idOf = new Map<string, string>();
  for (const externalId of externalIds) {
    const event = await leagueEventAtProviderId(admin, league.id, committed.provider, externalId);
    if (event !== undefined) idOf.set(externalId, event.id);
  }
  return {
    committed,
    sportLeagueId: league.id,
    sport: league.sport,
    eventIds: events.map((each) => each.id),
    eventIdOf: (externalId) => {
      const id = idOf.get(externalId);
      if (id === undefined) throw new Error(`The set made no event ${externalId}`);
      return id;
    },
  };
}

/** The folder and league of each set `loadCommittedSet` loaded, so a play to its end is checked and noted against it. */
const loaded = new WeakMap<DocumentSet, { folder: string; sportLeagueId: string }>();

/** Each moment a document of the set is due, in order. */
export function dueMomentsOf(committed: DocumentSet): string[] {
  return [...new Set(committed.documents.flatMap(({ dueAt }) => (dueAt === null ? [] : [dueAt])))].sort();
}

/**
 * Plays the loaded set through `moments` (by default every moment a document of it is due), one
 * moment at a time, as a site is sent the set again while its games come due: a reseeded round's
 * pairings are known only once the round before is final, and one send of the whole played set
 * does not place them (#3715). Each moment is a step of `playedThrough`, taken after the load
 * before it, so a game starts after the load that set its teams and a game an earlier moment
 * started keeps its start (#3755). `played` is the steps an earlier call played, for a caller that
 * plays a set in parts; answers them with this call's added. Refuses a document the API did not take.
 */
export async function playCommittedSet(admin: Client, committed: DocumentSet, moments: readonly string[] = dueMomentsOf(committed), played: readonly PlayStep[] = []): Promise<PlayStep[]> {
  const offset = await loadedOffsetOf(admin, committed);
  const since = new Date();
  const steps = [...played];
  for (const due of moments) {
    steps.push({ through: due, startedAt: new Date() });
    const rows = await sendDocumentSet(playedThrough(committed, { offset, steps }), { client: admin, now: () => new Date(Date.parse(due) + offset.weeks * WEEK_MS), firstStartAfterMs: 0 });
    const refused = rows.filter((row) => !TAKEN.has(row.outcome)).map((row) => `${row.file} ${row.kind} ${row.outcome} ${row.detail}`);
    if (refused.length > 0) throw new Error(`Playing the set through ${due} left documents untaken: ${refused.join('; ')}`);
  }
  await awaitJobsIdle(admin, since);
  const set = loaded.get(committed);
  if (set !== undefined && moments.length > 0 && moments.at(-1) === dueMomentsOf(committed).at(-1)) {
    // Played to its end: every event of its league is final, and no finding of its league is
    // left open but the one kind its row declares.
    const events = await leagueEventsListed(admin, set.sportLeagueId);
    const unfinished = events.filter((event) => event.status !== SportEventStatus.COMPLETED);
    if (unfinished.length > 0) throw new Error(`Playing ${set.folder} to its end left events unfinished: ${unfinished.map((event) => `${event.name ?? event.id} ${event.status}`).join(', ')}`);
    const allowed = leftOpenBy(set.folder);
    const left = (await openFindings(admin)).filter((finding) => finding.sportLeague.id === set.sportLeagueId && finding.kind !== allowed);
    if (left.length > 0) throw new Error(`Playing ${set.folder} to its end left findings open: ${left.map((finding) => `${finding.kind} (${finding.providerValue ?? finding.sportEvent?.name ?? 'league'})`).join(', ')}`);
    notePlayedToEnd(set.folder);
  }
  return steps;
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

/** How many of an event's teams auto-tiering placed in each tier: `[tier, teams]`, in tier order. No route counts a tier's teams, so they are read from the run's own database. */
export async function fieldTierCounts(sportEventId: string): Promise<Array<[number, number]>> {
  const prisma = new PrismaClient({ datasourceUrl: SEASON_DATABASE_URL });
  try {
    const tiers = await prisma.sportEventSlotTier.findMany({
      // The field's tiers, which a team roster picks from; the event also holds its players' tier sets.
      where: { slot: { sportEventId }, setKind: 'FIELD' },
      orderBy: { tierNumber: 'asc' },
      select: { tierNumber: true, _count: { select: { valuations: true } } },
    });
    return tiers.map((tier) => [tier.tierNumber, tier._count.valuations]);
  } finally {
    await prisma.$disconnect();
  }
}
