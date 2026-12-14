/**
 * Banned: working out a year from a date, and a table of facts keyed by league, sport or
 * Season in code (#1927; `rules/domain-model-conventions-rules.md` §17 *Rules Live In The Model,
 * Not In Code*).
 *
 * The current year or season is one fact: the league's current Season, its `championshipYear`,
 * or the provider's own season id, read from the model or the API. Every `getFullYear()` that
 * turned today's date into a season (five rollover-month rules, a "years ahead" list, a World
 * Cup edition cycle) had passed review, because each looked like ordinary date code. The same
 * holds for a `Record<Sport, …>` or a `Map<LeagueCode, …>` of numbers, names or months: a fact
 * about particular leagues kept where the next league has to find it.
 *
 * Reported:
 *   - a call to `.getFullYear()` or `.getUTCFullYear()`;
 *   - a `Record<K, V>` type, or a `new Map<K, V>([...])` built from literal entries, whose key
 *     type `K` names a league, sport or Season (`Sport`, `SportLeagueCode`, `ProviderLeagueCode`,
 *     `SeasonKey`…), unless `V` is a function type: a table of behaviour is a dispatch, not a
 *     fact. An empty `new Map<Sport, …>()` filled from API or database rows is an index over
 *     data, not a table in code, and is not reported. A whole `Record<Sport, …>` (not
 *     `Partial`) is not reported either: the compiler asks it for an entry for every sport, so
 *     a new sport cannot be missed (Derek 2026-12-14, a drawing per sport).
 *
 * Date arithmetic that is not a season (the last day of a month, a calendar shown on screen)
 * takes `// poolmaster-allow-clock-year: <reason>` on the line before; a marker never excuses a
 * table. The sport registry, the scoring
 * families and the display strings are exempt in eslint.config.js: a code-to-words map keyed by
 * sport is a display string, and the frozen registry is retired by its own check.
 *
 * Rule: rules/domain-model-conventions-rules.md §17 *Rules Live In The Model, Not In Code*
 * Why lint: `Date` is a global and TypeScript cannot remove `new Date()` or `getFullYear`; the
 * Clock is injected, and lint guards the global.
 */
import { allowMarkers } from './allow-markers.mjs';

const MARKER = 'poolmaster-allow-clock-year';

const YEAR_METHODS = new Set(['getFullYear', 'getUTCFullYear']);
/** A key type that names a sport, a league or a Season: `Sport`, `…League`, `…LeagueCode`, `…SeasonKey`. A status or plan enum (`SportEventStatus`, `LeaguePlan`) is not one. */
const KEYED_BY = /^(?:Sport|\w*League|\w*Season|\w*(?:League|Season|Sport)(?:Code|Key|Id))$/;

/** The name a key type refers to: `Sport`, `X.SportLeagueCode`, or a union of such names. */
function keyNames(type) {
  if (!type) return [];
  switch (type.type) {
    case 'TSTypeReference':
      return [type.typeName.type === 'TSQualifiedName' ? type.typeName.right.name : type.typeName.name];
    case 'TSUnionType':
      return type.types.flatMap(keyNames);
    case 'TSTypeOperator':
    case 'TSIndexedAccessType':
      return keyNames(type.typeAnnotation ?? type.objectType);
    default:
      return [];
  }
}

/** The shared enums a table may be keyed by in full: the compiler then asks for an entry for every value. */
const EXHAUSTIVE_KEYS = new Set(['Sport']);

/**
 * A `Record<Sport, …>` that names every sport (Derek 2026-12-14): the type refuses a missing or
 * extra sport, so a new sport cannot slip past it. `Partial<Record<…>>` leaves sports out, and a
 * league or Season key is open-ended, so both stay findings.
 */
function isExhaustiveEnumRecord(node, params) {
  const names = keyNames(params[0]);
  if (names.length === 0 || !names.every((name) => EXHAUSTIVE_KEYS.has(name))) return false;
  const parent = node.parent?.type === 'TSTypeParameterInstantiation' ? node.parent.parent : undefined;
  return !(parent?.type === 'TSTypeReference' && parent.typeName.type === 'Identifier' && parent.typeName.name === 'Partial');
}

function isKeyedByLeague(params) {
  const [key, value] = params ?? [];
  if (!key || !value || value.type === 'TSFunctionType') return false;
  return keyNames(key).some((name) => typeof name === 'string' && KEYED_BY.test(name));
}

export default {
  meta: {
    // The comment word that excuses a finding; scripts/check-allow-markers.mjs reads it here.
    allowMarker: MARKER,
    type: 'problem',
    docs: {
      description: 'No year worked out from a date, and no table of facts keyed by league, sport or Season, in production source: read the Season or the fact from the model.',
    },
    schema: [],
    messages: {
      clockYear:
        '{{method}}() works a year out of a date. The current year or season is the league\'s Season (its championshipYear or provider season id), read from the model or the API (rules/domain-model-conventions-rules.md §17). Date arithmetic that is not a season takes "// poolmaster-allow-clock-year: <reason>".',
      leagueTable:
        'A table keyed by {{key}} holds facts about particular leagues or sports in code. Put them on the model (a column on the league, slot definition or Season) and read them (rules/domain-model-conventions-rules.md §17).',
      missingReason: 'poolmaster-allow-clock-year needs a reason: "// poolmaster-allow-clock-year: <why this is not a season>".',
      unusedAllow: 'This poolmaster-allow-clock-year marker excuses nothing; delete it.',
    },
  },
  create(context) {
    const allow = allowMarkers(context, MARKER);
    const hits = [];

    return {
      CallExpression(node) {
        const callee = node.callee;
        if (callee.type !== 'MemberExpression' || callee.computed || !YEAR_METHODS.has(callee.property.name)) return;
        if (allow.covers(node)) return;
        hits.push({ node, messageId: 'clockYear', data: { method: callee.property.name }, what: `${callee.property.name}()` });
      },
      TSTypeReference(node) {
        if (node.typeName.type !== 'Identifier' || node.typeName.name !== 'Record') return;
        const params = (node.typeArguments ?? node.typeParameters)?.params;
        if (!isKeyedByLeague(params) || isExhaustiveEnumRecord(node, params)) return;
        const key = keyNames(params[0]).join(' | ');
        hits.push({ node, messageId: 'leagueTable', data: { key }, what: `Record<${key}, …>` });
      },
      NewExpression(node) {
        if (node.callee.type !== 'Identifier' || node.callee.name !== 'Map') return;
        if (node.arguments[0]?.type !== 'ArrayExpression') return;
        const params = (node.typeArguments ?? node.typeParameters)?.params;
        if (!isKeyedByLeague(params)) return;
        const key = keyNames(params[0]).join(' | ');
        hits.push({ node, messageId: 'leagueTable', data: { key }, what: `Map<${key}, …>` });
      },
      'Program:exit'() {
        allow.reportUnused();
        for (const { node, messageId, data, what } of hits) {
          context.report({ node, messageId, data });
        }
      },
    };
  },
};
