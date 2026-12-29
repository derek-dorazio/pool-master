/**
 * Which statements read an entry's rows by anything but that entry (#4096): how a test says that a
 * read of one entry reads no other entry's rows.
 */
import { getPrisma } from './helpers';
import { StatementVerb, statementParams, statementsOn, type RecordedStatement } from './statement-log';

/** The tables that hold an entry, its picks and its saved results. */
const ENTRY_TABLES = [
  'contest_entries', 'contest_entry_slots', 'contest_entry_picks', 'contest_entry_season_team_picks', 'contest_entry_round_match_predictions', 'contest_entry_standings', 'contest_entry_slot_standings',
  'contest_entry_pick_results', 'contest_entry_season_team_pick_results', 'contest_entry_slot_survivor_standings', 'contest_entry_bracket_standings', 'contest_entry_survivor_standings',
];

/** The recorded reads of those tables that name neither the entry nor a row of its own, so read more than its rows; and how many reads there were. */
export async function readsBeyondEntry(statements: readonly RecordedStatement[], entryId: string): Promise<{ reads: number; beyond: RecordedStatement[] }> {
  const entry = await getPrisma().contestEntry.findUniqueOrThrow({
    where: { id: entryId },
    select: { slots: { select: { id: true } }, picks: { select: { id: true } }, seasonTeamPicks: { select: { id: true } }, predictions: { select: { id: true } }, standing: { select: { id: true } }, slotStandings: { select: { id: true } } },
  });
  const own = new Set<unknown>([entryId, ...Object.values(entry).flat().flatMap((row) => (row === null ? [] : [row.id]))]);
  const reads = ENTRY_TABLES.flatMap((table) => statementsOn(statements, StatementVerb.SELECT, table));
  return { reads: reads.length, beyond: reads.filter((statement) => !statementParams(statement).flat().some((param) => own.has(param))) };
}
