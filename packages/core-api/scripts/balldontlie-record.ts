/**
 * Records real BALLDONTLIE responses as the adapter's test inputs, and checks the feed for drift (#2797).
 *
 *   npm run balldontlie:record -- [--only <file,...>] [--requests-per-minute <n>]
 *   npm run balldontlie:drift-check -- [--report <file>] [--requests-per-minute <n>]
 *
 * Recording fetches every response in balldontlie-recordings.ts with BALLDONTLIE_API_KEY, paced to
 * the key's plan (5 a minute on the free plan), and writes each one verbatim under
 * tests/fixtures/balldontlie with the request that fetched it. A response a sync's schema does not
 * parse is still written, since it is what the feed sends, and the run ends failed: a mapping test
 * that reads it is the failing test of the defect.
 *
 * The drift check fetches the same responses and writes nothing to the fixtures. It reports:
 * a recording whose shape (field names, JSON types, nullability, the codes seen) differs from the
 * committed file's; a response the sync's schema no longer parses, or an endpoint that stopped
 * answering; and a path the adapter calls that a vendor document now lists a newer version of. It
 * writes the report as Markdown to `--report` and ends failed when there is anything in it. The
 * vendor documents themselves are diffed by `npm run balldontlie:contract-check`.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { BALLDONTLIE_PATHS } from '../src/modules/ingestion/adapters/balldontlie/balldontlie-endpoints';
import { BALLDONTLIE_RECORDINGS, recordingQueryString, type BalldontlieRecording, type RecordedFile } from './balldontlie-recordings';
import { documentedPathsOf, feedShapeDifferences, feedShapeOf, newerVersionsOf } from './balldontlie-feed-shape';

const API = 'https://api.balldontlie.io';
/** The vendor documents, by the name each is published under. */
const DOCUMENTS = ['pga', 'nfl', 'ncaaf', 'ncaab', 'ncaaw', 'nba', 'nhl', 'mlb', 'wnba', 'epl', 'mls', 'fifa', 'f1'] as const;
const FIXTURE_DIR = resolve(import.meta.dirname, '../../../tests/fixtures/balldontlie');

const { values } = parseArgs({
  options: {
    only: { type: 'string' },
    'drift-check': { type: 'boolean', default: false },
    report: { type: 'string' },
    'requests-per-minute': { type: 'string', default: '5' },
  },
});

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Fetches one recording's response, waiting out a 429 once. */
async function fetchRecording(apiKey: string, recording: BalldontlieRecording, spacingMs: number): Promise<{ status: number; body: unknown }> {
  const query = recordingQueryString(recording.query);
  const url = `${API}${recording.path}${query === '' ? '' : `?${query}`}`;
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch(url, { headers: { Authorization: apiKey } });
    if (response.status === 429 && attempt === 0) {
      await sleep(spacingMs * 2);
      continue;
    }
    const text = await response.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      // Not JSON: kept as the text the vendor sent, for the report.
    }
    return { status: response.status, body };
  }
}

function recordedFile(recording: BalldontlieRecording, response: unknown): RecordedFile {
  return {
    recording: {
      endpoint: recording.path,
      query: decodeURIComponent(recordingQueryString(recording.query)),
      recordedOn: new Date().toISOString().slice(0, 10),
      covers: recording.covers,
    },
    response,
  };
}

/** Why a sync's schema refuses a response, or null when it parses. */
function schemaRefusal(recording: BalldontlieRecording, response: unknown): string | null {
  const parsed = recording.schema.safeParse(response);
  if (parsed.success) return null;
  return parsed.error.issues.slice(0, 10).map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ');
}

/** Each path the adapter calls that a vendor document lists a newer version of. */
async function newerVersionLines(): Promise<string[]> {
  const documented: string[] = [];
  for (const name of DOCUMENTS) {
    const response = await fetch(`https://www.balldontlie.io/openapi/${name}.yml`);
    if (!response.ok) return [`The ${name} vendor document answered ${String(response.status)}: the version check could not run.`];
    documented.push(...documentedPathsOf(await response.text()));
  }
  const called = Object.values(BALLDONTLIE_PATHS).flatMap((paths) => Object.values(paths) as string[]);
  return called.flatMap((path) => newerVersionsOf(path, documented).map((newer) => `\`${path}\` is called; the vendor document also lists \`${newer}\`.`));
}

async function main(): Promise<void> {
  const apiKey = process.env['BALLDONTLIE_API_KEY']?.trim();
  if (!apiKey) {
    console.error('BALLDONTLIE_API_KEY is not set.');
    process.exitCode = 1;
    return;
  }
  const only = values.only?.split(',');
  const recordings = BALLDONTLIE_RECORDINGS.filter((recording) => only === undefined || only.includes(recording.file));
  const spacingMs = Math.ceil(60_000 / Number(values['requests-per-minute'])) + 1_000;
  const drift = values['drift-check'];
  const report: string[] = [];

  for (const [index, recording] of recordings.entries()) {
    if (index > 0) await sleep(spacingMs);
    const { status, body } = await fetchRecording(apiKey, recording, spacingMs);
    const name = `${recording.file} (${recording.path})`;
    if (status !== 200) {
      report.push(`- **${name}**: answered ${String(status)}: ${JSON.stringify(body).slice(0, 200)}`);
      console.log(`FAIL ${name}: answered ${String(status)}`);
      continue;
    }
    const refusal = schemaRefusal(recording, body);
    if (refusal !== null) report.push(`- **${name}**: the sync's schema refuses it: ${refusal}`);
    if (drift) {
      const committed = JSON.parse(readFileSync(resolve(FIXTURE_DIR, recording.file), 'utf8')) as RecordedFile;
      const differences = feedShapeDifferences(feedShapeOf(committed.response, recording.codes), feedShapeOf(body, recording.codes));
      if (differences.length > 0) report.push(`- **${name}**: its shape changed since it was recorded on ${committed.recording.recordedOn}:\n${differences.map((line) => `  - ${line}`).join('\n')}`);
      console.log(`${differences.length === 0 && refusal === null ? 'SAME' : 'DRIFT'} ${name}`);
    } else {
      writeFileSync(resolve(FIXTURE_DIR, recording.file), `${JSON.stringify(recordedFile(recording, body), null, 2)}\n`);
      console.log(`${refusal === null ? 'WROTE' : 'WROTE (schema refuses it)'} ${name}`);
    }
  }

  if (drift) {
    const newer = await newerVersionLines();
    report.push(...newer.map((line) => `- ${line}`));
  }

  if (report.length > 0) {
    const text = report.join('\n');
    console.log(`\n${text}`);
    if (values.report !== undefined) writeFileSync(values.report, `${text}\n`);
    process.exitCode = 1;
  }
}

void main();
