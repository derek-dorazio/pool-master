/**
 * Which committed sets a run sends, and what it reports (#3290): the parts of the "Load test data"
 * run that make no call. A set is chosen by its folder under `sets/`; a folder that is not a set
 * stands for every set beneath it, so `golf-2026` is both of its leagues' sets and `.` is all of
 * them. Nothing here names a league: each set names its own in its manifest.
 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { DocumentSet } from './document-set';
import type { SendRow } from './sender';

/** A set chosen for a run: its folder, as a path under the sets folder, and the set read from it. */
export type ChosenSet = { readonly path: string; readonly set: DocumentSet };

/**
 * The set folders `path` names under `root`, sorted: the folder itself when it holds a
 * `manifest.json`, otherwise every set folder beneath it. A path outside `root`, or one with no set
 * beneath it, is refused.
 */
export function setFoldersAt(root: string, path: string): string[] {
  const folder = resolve(root, path);
  const under = relative(resolve(root), folder);
  if (under === '..' || under.startsWith(`..${sep}`) || isAbsolute(under)) {
    throw new Error(`${path} is not a folder under the sets folder`);
  }
  if (!existsSync(folder) || !statSync(folder).isDirectory()) throw new Error(`${path} is not a folder under the sets folder`);
  const found = setFoldersBeneath(folder);
  if (found.length === 0) throw new Error(`${path} holds no document set (no manifest.json beneath it)`);
  return found.map((each) => relative(resolve(root), each) || '.');
}

function setFoldersBeneath(folder: string): string[] {
  if (existsSync(join(folder, 'manifest.json'))) return [folder];
  return readdirSync(folder)
    .sort()
    .map((name) => join(folder, name))
    .filter((each) => statSync(each).isDirectory())
    .flatMap(setFoldersBeneath);
}

/**
 * Refuses a run that would send two sets to one sport league. A league holds one set's events at a
 * time: each set's EVENTS document states the league's whole schedule for its Season, so a second
 * set would replace the first's events, and the next run would put the first's back.
 */
export function refuseTwoSetsOfOneLeague(chosen: readonly ChosenSet[]): void {
  const byLeague = new Map<string, string[]>();
  for (const { path, set } of chosen) {
    const segment = set.manifest.sportLeagueUrlSegment;
    byLeague.set(segment, [...(byLeague.get(segment) ?? []), path]);
  }
  const twice = [...byLeague].filter(([, paths]) => paths.length > 1);
  if (twice.length > 0) {
    throw new Error(`A sport league takes one set at a time: ${twice.map(([segment, paths]) => `${segment} is named by ${paths.join(' and ')}`).join('; ')}. Choose one set for each.`);
  }
}

/** What one set's run came to: the sender's rows, or the error that stopped it. */
export type SetResult =
  | { readonly path: string; readonly rows: readonly SendRow[] }
  | { readonly path: string; readonly failed: string };

/** The run's report, in Markdown: a table per set, or what stopped it. */
export function reportOf(heading: string, results: readonly SetResult[]): string {
  const lines = [`### ${heading}`, ''];
  for (const result of results) {
    lines.push(`#### ${result.path}`, '');
    if ('failed' in result) {
      lines.push(`Stopped: ${cell(result.failed)}`, '');
      continue;
    }
    lines.push('| Document | Kind | Outcome | Detail |', '|---|---|---|---|');
    for (const row of result.rows) lines.push(`| ${cell(row.file)} | ${row.kind} | ${row.outcome} | ${cell(row.detail)} |`);
    lines.push('');
  }
  return lines.join('\n');
}

/** A check's report: each chosen set's league and documents, read and checked against the contract, with nothing sent. */
export function checkReportOf(chosen: readonly ChosenSet[]): string {
  const lines = ['### Load test data: check (nothing sent)', ''];
  for (const { path, set } of chosen) {
    lines.push(`#### ${path}`, '', `Sport league \`${set.manifest.sportLeagueUrlSegment}\`, provider league \`${set.manifest.providerLeague.code}\`. ${cell(set.manifest.provenance)}`, '');
    lines.push('| Document | Kind | Due (last season) |', '|---|---|---|');
    for (const { file, dueAt, document } of set.documents) lines.push(`| ${cell(file)} | ${document.kind} | ${dueAt ?? 'on load'} |`);
    lines.push('');
  }
  return lines.join('\n');
}

/** Text that sits in one table cell: a backslash and a pipe are escaped, so neither ends the cell or escapes what follows. */
function cell(text: string): string {
  return text.replace(/[\\|]/g, '\\$&').replace(/\r?\n/g, ' ');
}
