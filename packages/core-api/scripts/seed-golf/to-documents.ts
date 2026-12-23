/**
 * One-time converter (#3290): turns a test data file into document sets, one per sport league, in
 * the shapes the load route takes, written by the shared writer
 * (`@poolmaster/test-data-documents`). From then on the committed sets are the source; this
 * converter is deleted with the rest of this folder in #3290's deletion PR.
 *
 * Usage:
 *   node --import tsx packages/core-api/scripts/seed-golf/to-documents.ts <file> <out folder> \
 *     --league "<file league name>=<sport league URL segment>" [--league ...] \
 *     [--from YYYY-MM-DD] [--to YYYY-MM-DD] \
 *     --quiet-after-minutes N --typical-game-minutes N --stat-correction-hours N \
 *     [--holes-per-round N] [--session-type "<type>"]
 *
 * `--holes-per-round` is a stroke-play file's holes in a round (18 for golf).
 *
 * `--session-type` names the session a race is as the league's feed names it, for a
 * finish-position file: a label carried through. Every session a document sends is played as a
 * Round, so a race is sent as its one race session; the file states only race results, so no
 * practice or qualifying session is there to drop, and the provenance says so.
 *
 * `--from` and `--to` keep only the events that start in that window, so the set fits in one
 * Season once moved; the window is written into the set's provenance.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';
import { finishPositionDocuments, headToHeadDocuments, strokePlayDocuments, type FinishPositionEvent, type StrokePlayEvent } from '@poolmaster/test-data-documents';
import { ScoringFamily } from '@poolmaster/shared/domain';
import { parseSportDataFile, type SportDataFile, type SportDataLeague } from './sport-data-file';
import { headToHeadSeasonOf, headToHeadSeatsOf } from './to-documents-head-to-head';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    league: { type: 'string', multiple: true },
    from: { type: 'string' },
    to: { type: 'string' },
    'quiet-after-minutes': { type: 'string' },
    'typical-game-minutes': { type: 'string' },
    'stat-correction-hours': { type: 'string' },
    'holes-per-round': { type: 'string' },
    'session-type': { type: 'string' },
  },
});
if (positionals.length !== 2) throw new Error('Usage: to-documents.ts <file> <out folder> --league "<name>=<url segment>" ...');
const [filePath, outFolder] = positionals as [string, string];
const wholeNumber = (name: string) => {
  const value = Number(values[name as keyof typeof values]);
  if (!Number.isInteger(value)) throw new Error(`--${name} takes a whole number`);
  return value;
};
const leagueSegments = new Map((values.league ?? []).map((pair) => {
  const at = pair.lastIndexOf('=');
  return [pair.slice(0, at), pair.slice(at + 1)] as const;
}));
const file = parseSportDataFile(JSON.parse(readFileSync(filePath, 'utf8')));
const inWindow = (day: string) => (values.from === undefined || day >= values.from) && (values.to === undefined || day <= values.to);

for (const league of file.sportLeagues) {
  const urlSegment = leagueSegments.get(league.name);
  if (urlSegment === undefined) throw new Error(`Name the URL segment of ${league.name} with --league "${league.name}=<segment>"`);
  const source = { providerCode: 'TEST_DATA' as const, providerLeagueCode: `test-${urlSegment}` };
  const written = writtenDocuments(file, league, source);
  const folder = join(outFolder, urlSegment);
  mkdirSync(folder, { recursive: true });
  const width = String(written.length).length;
  const documents = written.map(({ document, dueAt }, index) => {
    const name = `${String(index + 1).padStart(width, '0')}-${document.kind.toLowerCase().replace('_', '-')}.json`;
    // One line: a SCORES document restates every round so far, so the sets stay small on disk.
    writeFileSync(join(folder, name), `${JSON.stringify(document)}\n`);
    return { file: name, ...(dueAt !== null && { dueAt }) };
  });
  const window = values.from === undefined && values.to === undefined ? 'the whole season' : `the events starting ${values.from ?? 'at the season\'s start'} to ${values.to ?? 'its end'}`;
  const manifest = {
    provenance: `${league.name}, ${String(file.scope.season)}: ${window} of ${basename(filePath)}, converted to documents by to-documents.ts.${sessionsSent(file)}${eventsLeftOut(file, league)}${oddsLeftOut(league)} That file's provenance: ${JSON.stringify(file.provenance)}`,
    sportLeagueUrlSegment: urlSegment,
    providerLeague: {
      code: source.providerLeagueCode,
      name: `${league.name} test data`,
      quietAfterMinutes: wholeNumber('quiet-after-minutes'),
      typicalGameMinutes: wholeNumber('typical-game-minutes'),
      statCorrectionHours: wholeNumber('stat-correction-hours'),
    },
    documents,
  };
  writeFileSync(join(folder, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  const seats = file.scope.scoringFamily === ScoringFamily.HEAD_TO_HEAD ? headToHeadSeatsOf(league, inWindow) : [];
  if (seats.length > 0) writeFileSync(join(folder, 'seats.json'), `${JSON.stringify(seats, null, 2)}\n`);
  console.log(`${league.name}: ${String(documents.length)} documents in ${folder}`);
}

/** Why a field event's odds are not sent: a set stands in for the real feed, and none of ours sends odds. A file gathered from a feed has none to leave out. */
function oddsLeftOut(league: SportDataLeague): string {
  const statesOdds = league.events.some((event) => event.field.some((entry) => entry.oddsToWin !== undefined));
  return statesOdds
    ? ' The file\'s odds to win are left out: no feed of ours sends odds, so a field has none until a root admin enters them.'
    : ' The file states no odds, as no feed of ours sends them: a field has none until a root admin enters them.';
}

/** The race events the file gives no slot for, named: no slot of the league's was ever defined for them, so they have no document. */
function eventsLeftOut(whole: SportDataFile, league: SportDataLeague): string {
  if (whole.scope.scoringFamily !== ScoringFamily.FINISH_POSITION) return '';
  const names = league.events.filter((event) => inWindow(event.startDate) && event.slotKey === undefined).map((event) => event.name);
  return names.length === 0 ? '' : ` Left out, with no slot of the league's to be played in: ${names.join('; ')}.`;
}

/** Which of a race's sessions the documents send, for a family whose events list sessions: every one sent is played as a Round. */
function sessionsSent(whole: SportDataFile): string {
  return whole.scope.scoringFamily === ScoringFamily.FINISH_POSITION
    ? ' Each race is sent as one session, its race: the file states only race results, so no practice or qualifying session was dropped.'
    : '';
}

/** The league's documents, written by the writer of its scoring family. */
function writtenDocuments(whole: SportDataFile, league: SportDataLeague, source: { providerCode: 'TEST_DATA'; providerLeagueCode: string }) {
  switch (whole.scope.scoringFamily) {
    case ScoringFamily.STROKE_PLAY:
      return strokePlayDocuments({ source, providerSeasonId: String(whole.scope.season), events: strokePlayEvents(league) });
    case ScoringFamily.FINISH_POSITION: {
      const sessionType = values['session-type'];
      if (sessionType === undefined) throw new Error('A finish-position file needs --session-type, the session a race is as the league\'s feed names it');
      return finishPositionDocuments({ source, providerSeasonId: String(whole.scope.season), sessionType, events: finishPositionEvents(league) });
    }
    case ScoringFamily.HEAD_TO_HEAD:
      return headToHeadDocuments({ source, providerSeasonId: String(whole.scope.season), gameMinutes: wholeNumber('typical-game-minutes'), ...headToHeadSeasonOf(league, inWindow) });
  }
}

function strokePlayEvents(league: SportDataLeague): StrokePlayEvent[] {
  const players = new Map(league.players.map((player) => [player.key, player]));
  return league.events.filter((event) => inWindow(event.startDate)).map((event) => {
    if (event.roundsPar === null) throw new Error(`${event.name} needs its par`);
    if (event.slotKey === undefined) throw new Error(`${event.name} needs the key of the slot it is played in`);
    return {
      externalId: event.key,
      name: event.name,
      slotKey: event.slotKey,
      startDay: event.startDate,
      endDay: event.endDate,
      ...(event.venue != null && { venue: event.venue }),
      ...(event.location != null && { location: event.location }),
      rounds: event.rounds,
      par: event.roundsPar,
      holesPerRound: wholeNumber('holes-per-round'),
      field: event.field.map((entry) => {
        const player = players.get(entry.player);
        if (player === undefined) throw new Error(`${event.name}: no player ${entry.player}`);
        return {
          externalId: player.key,
          name: player.name,
          nationality: player.countryCode,
          ...(entry.ranking !== undefined && { ranking: entry.ranking }),
          rounds: entry.rounds ?? [],
          ...(entry.finish === 'MC' && { finish: { kind: 'MISSED_CUT' as const } }),
          ...(entry.finish === 'WD' && { finish: { kind: 'WITHDREW' as const, thru: entry.withdrawnThru ?? 0 } }),
        };
      }),
    };
  });
}

function finishPositionEvents(league: SportDataLeague): FinishPositionEvent[] {
  const players = new Map(league.players.map((player) => [player.key, player]));
  // An event the league has no slot definition for was never loaded, so it has no document either; the provenance names each one (eventsLeftOut).
  return league.events.filter((event) => inWindow(event.startDate)).flatMap((event) => (event.slotKey === undefined ? [] : [{ event, slotKey: event.slotKey }])).map(({ event, slotKey }) => ({
    externalId: event.key,
    name: event.name,
    slotKey,
    startDay: event.startDate,
    endDay: event.endDate,
    ...(event.startsAt != null && { startsAt: new Date(event.startsAt).toISOString() }),
    ...(event.venue != null && { venue: event.venue }),
    ...(event.location != null && { location: event.location }),
    field: event.field.map((entry) => {
      const player = players.get(entry.player);
      if (player === undefined) throw new Error(`${event.name}: no player ${entry.player}`);
      if (entry.raceResult === undefined) throw new Error(`${event.name}: ${player.name} has no race result`);
      return {
        externalId: player.key,
        name: player.name,
        nationality: player.countryCode,
        ...(entry.ranking !== undefined && { ranking: entry.ranking }),
        result: { status: entry.raceResult.status, position: entry.raceResult.finishPosition },
      };
    }),
  }));
}
