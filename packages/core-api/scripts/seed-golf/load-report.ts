/**
 * What a test data load did, or in a dry run would do: one row per sport league, player,
 * event, event field and bracket (and, with test participants, per test player, league,
 * membership, contest and entry), and the markdown the workflow summary shows. No I/O.
 */

import { isTestSlate, type SportDataFile } from './sport-data-file';

export const LoadMode = {
  /** Reads the site and reports what applying would change; writes nothing. */
  DRY_RUN: 'DRY_RUN',
  APPLY: 'APPLY',
} as const;
export type LoadMode = (typeof LoadMode)[keyof typeof LoadMode];

export const LoadSubject = {
  SPORT_LEAGUE: 'SPORT_LEAGUE',
  PLAYER: 'PLAYER',
  /** One row per league: its test data roster (`testDataRoster`), the provider league it comes through and the roster's load. */
  ROSTER: 'ROSTER',
  EVENT: 'EVENT',
  /** One row per event: its field as a whole. */
  FIELD: 'FIELD',
  /** One row per event: its bracket as a whole. */
  BRACKET: 'BRACKET',
  /** One row per event: its Games' box scores as a whole (BOX_SCORES). */
  BOX_SCORE: 'BOX_SCORE',
  /** A test player's sign-up (test participants only, as are the rows below). */
  TEST_PLAYER: 'TEST_PLAYER',
  /** A sport league's test pool: the league the test players play in. */
  TEST_LEAGUE: 'TEST_LEAGUE',
  /** One test player's membership of one test pool, with their squad. */
  TEST_MEMBER: 'TEST_MEMBER',
  CONTEST: 'CONTEST',
  /** One test player's entry in one contest. */
  ENTRY: 'ENTRY',
} as const;
export type LoadSubject = (typeof LoadSubject)[keyof typeof LoadSubject];

export const LoadAction = {
  ADD: 'ADD',
  UPDATE: 'UPDATE',
  /** Already as the file has it. */
  SKIP: 'SKIP',
  /** The file differs, and the loader may not change it (the event has started, say). */
  CONFLICT: 'CONFLICT',
} as const;
export type LoadAction = (typeof LoadAction)[keyof typeof LoadAction];

export interface LoadRow {
  sportLeague: string;
  subject: LoadSubject;
  action: LoadAction;
  name: string;
  /** What changes, or why it cannot; null when there is nothing to say. */
  detail: string | null;
}

const SUBJECT_LABEL: Record<LoadSubject, string> = {
  SPORT_LEAGUE: 'Sport league',
  PLAYER: 'Player',
  ROSTER: 'Roster',
  EVENT: 'Event',
  FIELD: 'Field',
  BRACKET: 'Bracket',
  BOX_SCORE: 'Box scores',
  TEST_PLAYER: 'Test player',
  TEST_LEAGUE: 'Test league',
  TEST_MEMBER: 'League member',
  CONTEST: 'Contest',
  ENTRY: 'Entry',
};

/** Shown only in a run that loads test participants; every other run leaves them out. */
const TEST_PARTICIPANT_SUBJECTS: ReadonlySet<LoadSubject> = new Set([
  LoadSubject.TEST_PLAYER, LoadSubject.TEST_LEAGUE, LoadSubject.TEST_MEMBER, LoadSubject.CONTEST, LoadSubject.ENTRY,
]);

const ACTION_ORDER: readonly LoadAction[] = [LoadAction.ADD, LoadAction.UPDATE, LoadAction.SKIP, LoadAction.CONFLICT];

function cell(text: string): string {
  return text.replace(/\|/g, '\\|');
}

/**
 * The run as markdown: the file's scope and provenance, a count per subject and action, then
 * every row that is not a skip. Skips are only counted; a second run of the same file is all
 * skips and reads as one table of counts.
 */
export function formatLoadReport(file: SportDataFile, mode: LoadMode, rows: readonly LoadRow[]): string {
  const lines = [
    `### Load test data (${mode === LoadMode.APPLY ? 'apply' : 'dry run, nothing written'})`,
    '',
    `${file.scope.sport} ${file.scope.season}: ${file.scope.sportLeagues.join(', ')}. Contents: ${file.scope.contents.join(', ')}.${isTestSlate(file) ? ' Test slate.' : ' Test seed.'}`,
    `Gathered ${file.provenance.gatheredAt} by ${file.provenance.gatheredBy} from ${file.provenance.sources.map((source) => `[${source.name}](${source.url})`).join(', ')}.`,
    '',
    `| | ${ACTION_ORDER.join(' | ')} |`,
    `|---|${ACTION_ORDER.map(() => '---:').join('|')}|`,
  ];
  for (const subject of Object.values(LoadSubject)) {
    if (TEST_PARTICIPANT_SUBJECTS.has(subject) && !rows.some((row) => row.subject === subject)) continue;
    const counts = ACTION_ORDER.map((action) => rows.filter((row) => row.subject === subject && row.action === action).length);
    lines.push(`| ${SUBJECT_LABEL[subject]} | ${counts.join(' | ')} |`);
  }
  const changes = rows.filter((row) => row.action !== LoadAction.SKIP);
  if (changes.length > 0) {
    lines.push('', '| Sport league | What | Action | Name | Detail |', '|---|---|---|---|---|');
    for (const row of changes) {
      lines.push(`| ${cell(row.sportLeague)} | ${SUBJECT_LABEL[row.subject]} | ${row.action} | ${cell(row.name)} | ${cell(row.detail ?? '')} |`);
    }
  } else {
    lines.push('', 'Nothing to change: the site already matches the file.');
  }
  return `${lines.join('\n')}\n`;
}

/**
 * The rows with each repeat of a sport league or player row dropped. A test seed loads one
 * event at a time (#1524), and every load reports its league and players again; the report
 * counts each once.
 */
export function withoutRepeatedRows(rows: readonly LoadRow[]): LoadRow[] {
  const seen = new Set<string>();
  return rows.filter((row) => {
    if (row.subject !== LoadSubject.SPORT_LEAGUE && row.subject !== LoadSubject.PLAYER) return true;
    const key = `${row.subject}|${row.sportLeague}|${row.name}|${row.action}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
