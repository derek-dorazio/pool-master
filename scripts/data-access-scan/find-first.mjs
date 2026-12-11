/**
 * `findFirst` calls with no `orderBy`: when more than one row matches, which one answers is up to
 * Postgres. A read by a unique key is a `findUnique` (`poolmaster/no-find-first-by-unique-key`);
 * an "is there any" read is fine; anything else that uses the row it gets back is a finding.
 *
 * Usage: `node scripts/data-access-scan/find-first.mjs`
 */
import { pathToFileURL } from 'node:url';

import ts from 'typescript';

import { createProgram, findQueryCallSites } from '../query-call-sites.mjs';

/** The query call sites that are a `findFirst` / `findFirstOrThrow` with no `orderBy` argument. */
export function findFirstWithoutOrder(sites) {
  return sites.filter((site) => {
    if (site.operation !== 'findFirst' && site.operation !== 'findFirstOrThrow') return false;
    const argument = site.call.arguments[0];
    return !(argument && ts.isObjectLiteralExpression(argument) && argument.properties.some((property) => property.name?.getText() === 'orderBy'));
  });
}

export function findFirstReport(sites) {
  const lines = ['## findFirst with no orderBy', '', `${sites.length} call(s). Read each: an "any row" read is fine; a read that uses the row it gets back is a finding.`, ''];
  for (const site of sites) {
    const argument = site.call.arguments[0];
    const where = argument && ts.isObjectLiteralExpression(argument) ? argument.properties.find((property) => property.name?.getText() === 'where') : null;
    lines.push(`- ${site.file}:${site.line} \`${site.enclosing}\` ${site.model}: \`${(where ?? argument)?.getText().replace(/\s+/g, ' ').slice(0, 120) ?? ''}\``);
  }
  return lines.join('\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  console.log(findFirstReport(findFirstWithoutOrder(findQueryCallSites(createProgram()))));
}
