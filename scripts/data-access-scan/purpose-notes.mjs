/**
 * Every repository port method and public service method with no doc comment, and every group of
 * port methods on one port that answer the same row type where a member carries no
 * `Don't use for:` line (`rules/architecture-rules.md` §5 *Every data call says what it is for*).
 *
 * It lists where a note is absent. Whether a note that is present states the call's real purpose
 * is read by a person, beside what the call's callers read of it (`answer-uses.mjs`): a comment
 * naming one purpose over callers that use it for three is the fault this cannot see.
 *
 * A tool of the `wide-scan` skill and nothing else. It is no check and must not become one: it
 * is in no gate, it exits zero whatever it finds, and its output is never committed or compared
 * with an earlier run. A presence check would be passed by a sentence that restates the name.
 *
 * Usage: `node scripts/data-access-scan/purpose-notes.mjs`
 */
import { pathToFileURL } from 'node:url';

import ts from 'typescript';

import { createScanProgram, isPortPath, isTestPath, repoPath } from './program.mjs';

const isServicePath = (path) => /(?:^|\/)packages\/core-api\/src\/modules\/.*service[\w.-]*\.ts$/.test(path) && !isTestPath(path);
const docOf = (node) => (ts.getJSDocCommentsAndTags(node) ?? []).map((doc) => doc.getText()).join('\n');
const isRead = (name) => /^(find|list|read|load|get|count|has|is|exists)/.test(name);

/** The row type a method answers, without `Promise`, `null` or the list around it. */
function rowTypeOf(checker, method) {
  const signature = checker.getSignatureFromDeclaration(method);
  if (!signature) return '?';
  let type = checker.getReturnTypeOfSignature(signature);
  type = checker.getAwaitedType(type) ?? type;
  if (type.isUnion()) type = type.types.find((part) => !(part.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined))) ?? type;
  if (checker.isArrayType(type)) type = checker.getTypeArguments(type)[0] ?? type;
  return checker.typeToString(type);
}

/** Port and service methods with their doc comment's presence and its `Don't use for:` line. */
export function collectPurposeNotes(program, { root } = {}) {
  const checker = program.getTypeChecker();
  const path = (fileName) => (root ? repoPath(fileName, root) : repoPath(fileName));
  const methods = [];
  for (const source of program.getSourceFiles()) {
    const file = path(source.fileName);
    const port = isPortPath(file);
    if (source.isDeclarationFile || (!port && !isServicePath(file))) continue;
    ts.forEachChild(source, (node) => {
      const owner = port ? ts.isInterfaceDeclaration(node) : ts.isClassDeclaration(node);
      if (!owner || !node.name) return;
      for (const member of node.members) {
        if (!(port ? ts.isMethodSignature(member) : ts.isMethodDeclaration(member)) || !member.name) continue;
        if (!port && (ts.getCombinedModifierFlags(member) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected) || ts.isPrivateIdentifier(member.name))) continue;
        const doc = docOf(member);
        methods.push({
          key: `${node.name.text}.${member.name.getText()}`,
          owner: node.name.text,
          kind: port ? 'port' : 'service',
          file,
          line: source.getLineAndCharacterOfPosition(member.getStart()).line + 1,
          hasDoc: doc.trim().length > 0,
          hasDontUseFor: /Don't use for:/.test(doc),
          rowType: port && isRead(member.name.getText()) ? rowTypeOf(checker, member) : null,
        });
      }
    });
  }
  return methods;
}

/** Reads of one port that answer the same row type, where at least one carries no `Don't use for:`. */
export function sameAnswerGroups(methods) {
  const groups = new Map();
  for (const method of methods) {
    if (!method.rowType || /^(string|number|boolean|void|Date|\?)$/.test(method.rowType)) continue;
    const id = `${method.owner} -> ${method.rowType}`;
    groups.set(id, [...(groups.get(id) ?? []), method]);
  }
  return [...groups].filter(([, members]) => members.length > 1 && members.some((member) => !member.hasDontUseFor)).map(([id, members]) => ({ id, members }));
}

/** The scan's markdown. */
export function purposeNotesReport(methods) {
  const lines = ['## Purpose and `Don\'t use for:` notes', '', 'Where a note is absent. A note that is present is still read against the call\'s callers.', ''];
  for (const kind of ['port', 'service']) {
    const bare = methods.filter((method) => method.kind === kind && !method.hasDoc);
    lines.push(`### ${kind === 'port' ? 'Port' : 'Public service'} methods with no doc comment (${bare.length})`, '');
    for (const method of bare) lines.push(`- \`${method.key}\` (${method.file}:${method.line})`);
    lines.push('');
  }
  const groups = sameAnswerGroups(methods);
  lines.push(`### Reads of one port answering the same rows, a member with no \`Don't use for:\` (${groups.length})`, '');
  for (const group of groups) lines.push(`- ${group.id}: ${group.members.map((member) => `\`${member.key.split('.')[1]}\`${member.hasDontUseFor ? '' : ' (none)'}`).join(', ')}`);
  return lines.join('\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) console.log(purposeNotesReport(collectPurposeNotes(createScanProgram())));
