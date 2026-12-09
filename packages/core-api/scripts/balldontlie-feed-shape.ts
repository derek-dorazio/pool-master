/**
 * The shape of a recorded BALLDONTLIE response, with its values left out (#2797): which fields it
 * has, what JSON types each one comes as (null among them), and, for the few fields a recording
 * names, which values were seen. The weekly drift check compares a fresh recording's shape with
 * the committed one's, so a vendor change to a field's name, type, nullability or set of codes is
 * raised while a changed score or timestamp is not.
 */

/** A JSON value's type as the shape records it; integers apart from other numbers, since the schemas read them apart. */
export type FeedValueType = 'null' | 'boolean' | 'integer' | 'number' | 'string' | 'array' | 'object';

/** One field's shape: every type it came as, and the values seen where the recording asks for them. */
export interface FeedFieldShape {
  types: FeedValueType[];
  values?: string[];
}

/** A response's shape: each field by its path (`data[].home_team.id`), sorted by path. */
export type FeedShape = Partial<Record<string, FeedFieldShape>>;

/** A JSON value's type. */
export function feedValueTypeOf(value: unknown): FeedValueType {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'string') return 'string';
  return 'object';
}

/**
 * A response's shape. `valueFields` names the fields, by the last step of their path (`status_state`),
 * whose values are part of the shape: the vendor's codes, where a new one is a change the adapter
 * must read. Every other value is left out.
 */
export function feedShapeOf(response: unknown, valueFields: readonly string[] = []): FeedShape {
  const types = new Map<string, Set<FeedValueType>>();
  const values = new Map<string, Set<string>>();
  const visit = (value: unknown, path: string, key: string) => {
    const type = feedValueTypeOf(value);
    if (path !== '') {
      const seen = types.get(path) ?? new Set<FeedValueType>();
      seen.add(type);
      types.set(path, seen);
      if (valueFields.includes(key) && type !== 'object' && type !== 'array') {
        const codes = values.get(path) ?? new Set<string>();
        codes.add(JSON.stringify(value));
        values.set(path, codes);
      }
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item, `${path}[]`, key);
    } else if (value !== null && typeof value === 'object') {
      for (const [child, childValue] of Object.entries(value)) visit(childValue, path === '' ? child : `${path}.${child}`, child);
    }
  };
  visit(response, '', '');
  const shape: FeedShape = {};
  for (const path of [...types.keys()].sort()) {
    const codes = values.get(path);
    shape[path] = { types: [...(types.get(path) ?? [])].sort(), ...(codes === undefined ? {} : { values: [...codes].sort() }) };
  }
  return shape;
}

/** How a fresh shape differs from the committed one, one line per field, empty when they are the same. */
export function feedShapeDifferences(committed: FeedShape, fresh: FeedShape): string[] {
  const lines: string[] = [];
  for (const path of [...new Set([...Object.keys(committed), ...Object.keys(fresh)])].sort()) {
    const before = committed[path];
    const after = fresh[path];
    if (before !== undefined && after === undefined) {
      lines.push(`${path}: no longer sent (was ${before.types.join(' | ')})`);
    } else if (after !== undefined && before === undefined) {
      lines.push(`${path}: new field (${after.types.join(' | ')})`);
    } else if (before !== undefined && after !== undefined) {
      const typesBefore = before.types.join(' | ');
      const typesAfter = after.types.join(' | ');
      if (typesBefore !== typesAfter) lines.push(`${path}: was ${typesBefore}, now ${typesAfter}`);
      const newValues = (after.values ?? []).filter((value) => !(before.values ?? []).includes(value));
      const goneValues = (before.values ?? []).filter((value) => !(after.values ?? []).includes(value));
      if (newValues.length > 0) lines.push(`${path}: new value ${newValues.join(', ')}`);
      if (goneValues.length > 0) lines.push(`${path}: value no longer sent ${goneValues.join(', ')}`);
    }
  }
  return lines;
}

/**
 * The newer versions a vendor document lists of a path the adapter calls (`/nfl/v1/games`): each
 * documented path that is the same but for a higher `v<n>` step. The vendor versions by path and
 * publishes no deprecation notice, so a newer version listed is the warning that the old may go.
 */
export function newerVersionsOf(calledPath: string, documentedPaths: readonly string[]): string[] {
  const versioned = /\/v(\d+)\//.exec(calledPath);
  if (versioned === null) return [];
  const called = Number(versioned[1]);
  const before = calledPath.slice(0, versioned.index);
  const after = calledPath.slice(versioned.index + versioned[0].length);
  return documentedPaths.filter((documented) => {
    const match = /\/v(\d+)\//.exec(documented);
    return match !== null
      && Number(match[1]) > called
      && documented.slice(0, match.index) === before
      && documented.slice(match.index + match[0].length) === after;
  });
}

/** The paths a vendor OpenAPI document lists: its `paths:` block's keys, read without a YAML parser. */
export function documentedPathsOf(document: string): string[] {
  return [...document.matchAll(/^ {2}(\/[^:\s]+):\s*$/gm)].map((match) => match[1]);
}
