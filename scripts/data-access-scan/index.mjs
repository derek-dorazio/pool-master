/**
 * The data-access scan's report (the `wide-scan` skill's data-access scan): one markdown report of
 * the port calls, what callers read of each answer, where a purpose note is absent, queries that
 * reach another owner's tables, `findFirst`
 * reads with no order, and functions with several writes, followed by the lists the data-access
 * checks print (`--list`). The checks fail the clear cases at zero; this report is what a person
 * reads for the rest. It is no check itself: it is in no gate and its output is never committed.
 *
 * Usage: `node scripts/data-access-scan/index.mjs > data-access-scan.md`
 */
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

import { createProgram, findQueryCallSites } from '../query-call-sites.mjs';
import { answerUsesReport, collectAnswerUses, summarizeAnswerUses } from './answer-uses.mjs';
import { findFirstReport, findFirstWithoutOrder } from './find-first.mjs';
import { foreignJoinsReport, scanForeignJoins } from './foreign-joins.mjs';
import { findMultiWrites, multiWritesReport } from './multi-writes.mjs';
import { collectPortCalls, portCallsReport, summarize } from './port-calls.mjs';
import { createScanProgram, repoRoot } from './program.mjs';
import { collectPurposeNotes, purposeNotesReport } from './purpose-notes.mjs';

const LISTS = [
  ['Forked query methods and their cases', 'check-query-cases.mjs', '--list'],
  ['Filtered writes', 'check-query-cases.mjs', '--list-writes'],
  ['Optional inputs and their production callers', 'check-query-callers.mjs', '--list'],
  ['Due reads', 'check-due-reads.mjs', '--list'],
];

const coreApi = createProgram();
const scanProgram = createScanProgram();
const sections = [
  `# Data-access scan, ${new Date().toISOString().slice(0, 10)}`,
  portCallsReport(summarize(collectPortCalls(scanProgram))),
  answerUsesReport(summarizeAnswerUses(collectAnswerUses(scanProgram))),
  purposeNotesReport(collectPurposeNotes(scanProgram)),
  foreignJoinsReport(scanForeignJoins(coreApi)),
  findFirstReport(findFirstWithoutOrder(findQueryCallSites(coreApi))),
  multiWritesReport(findMultiWrites(coreApi)),
];
for (const [title, script, flag] of LISTS) {
  const output = execFileSync('node', [join(repoRoot, 'scripts', script), flag], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  sections.push(`## ${title} (\`node scripts/${script} ${flag}\`)\n\n\`\`\`\n${output.trim()}\n\`\`\``);
}
console.log(sections.join('\n\n'));
