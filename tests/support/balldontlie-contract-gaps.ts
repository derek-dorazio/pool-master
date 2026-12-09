import type { VendorSpec } from './balldontlie-vendor-spec';

/**
 * Every way an adapter schema (as `z.toJSONSchema` writes it) and the vendor's documented schema
 * disagree, as readable lines. The adapter must accept everything the vendor documents for the
 * fields it reads; fields it does not read are not compared. Shared by each league's contract
 * test.
 *
 * `presentByRequest` names the fields (`Component.field`) read as always present although the
 * vendor does not list them as required, each with why that is safe.
 */
export function contractGapsAgainst(spec: VendorSpec, presentByRequest: ReadonlyMap<string, string>) {
  type JsonSchema = Record<string, unknown>;

  /** A vendor schema node with its `$ref` resolved and `anyOf [X, null]` folded into X's types. */
  interface VendorNode {
    schema: JsonSchema;
    types: Set<string>;
  }

  function isSchema(value: unknown): value is JsonSchema {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }

  /** The list at `key`, or undefined when the node has none. */
  function listAt(schema: JsonSchema, key: string): unknown[] | undefined {
    const value = schema[key];
    return Array.isArray(value) ? value : undefined;
  }

  /** The schemas listed at `key` (`anyOf`, `allOf`), or undefined when the node has none. */
  function schemasAt(schema: JsonSchema, key: string): JsonSchema[] | undefined {
    return listAt(schema, key)?.filter(isSchema);
  }

  /** The strings listed at `key` (`type`, `required`). */
  function stringsAt(schema: JsonSchema, key: string): string[] {
    return (listAt(schema, key) ?? []).filter((entry) => typeof entry === 'string');
  }

  function stringAt(schema: JsonSchema, key: string): string | undefined {
    const value = schema[key];
    return typeof value === 'string' ? value : undefined;
  }

  /** The schema at `key` (`items`), or an empty one when the node has none. */
  function schemaAt(schema: JsonSchema, key: string): JsonSchema {
    const value = schema[key];
    return isSchema(value) ? value : {};
  }

  /** The property schemas of an object node. */
  function propertiesOf(schema: JsonSchema): Record<string, JsonSchema> {
    const properties = schemaAt(schema, 'properties');
    return Object.fromEntries(Object.entries(properties).filter((entry): entry is [string, JsonSchema] => isSchema(entry[1])));
  }

  function typesOf(schema: JsonSchema): Set<string> {
    const type = stringAt(schema, 'type');
    return new Set(type === undefined ? stringsAt(schema, 'type') : [type]);
  }

  function resolveVendor(node: JsonSchema): VendorNode {
    if (typeof node['$ref'] === 'string') {
      return resolveVendor(spec.resolveRef(node['$ref']));
    }
    // The vendor wraps a described `$ref` as `allOf: [{ $ref }]`; one branch is that branch.
    const allOf = schemasAt(node, 'allOf');
    if (allOf) {
      const branches = allOf;
      if (branches.length !== 1) throw new Error(`Unsupported vendor allOf: ${JSON.stringify(node)}`);
      return resolveVendor(branches[0]);
    }
    const vendorAnyOf = schemasAt(node, 'anyOf');
    if (vendorAnyOf) {
      const branches = vendorAnyOf.map(resolveVendor);
      const nonNull = branches.filter((branch) => !(branch.types.size === 1 && branch.types.has('null')));
      if (nonNull.length !== 1) throw new Error(`Unsupported vendor anyOf: ${JSON.stringify(node)}`);
      const types = new Set(nonNull[0].types);
      if (nonNull.length !== branches.length) types.add('null');
      return { schema: nonNull[0].schema, types };
    }
    return { schema: node, types: typesOf(node) };
  }

  /**
   * Our node, likewise: zod writes `.nullable()` as `anyOf [X, { type: 'null' }]`, and a nullable
   * union as `anyOf [anyOf [X, Y], { type: 'null' }]`, so a nested `anyOf` is folded into the
   * union of its branches' types.
   */
  function resolveOurs(node: JsonSchema): VendorNode {
    const ourAnyOf = schemasAt(node, 'anyOf');
    if (ourAnyOf) {
      const branches = ourAnyOf.map(resolveOurs);
      const types = new Set(branches.flatMap((branch) => [...branch.types]));
      const nonNull = branches.filter((branch) => !(branch.types.size === 1 && branch.types.has('null')));
      return { schema: nonNull[0]?.schema ?? node, types };
    }
    return { schema: node, types: typesOf(node) };
  }


  /**
   * Every way our schema and the vendor's disagree, as readable lines. Our schema must accept
   * everything the vendor documents for the fields we read; fields we do not read are not
   * compared.
   */
  function contractGaps(ours: JsonSchema, vendor: JsonSchema, at: string): string[] {
    const our = resolveOurs(ours);
    const theirs = resolveVendor(vendor);
    const gaps: string[] = [];

    for (const type of theirs.types) {
      const accepted = our.types.has(type) || (type === 'integer' && our.types.has('number'));
      if (!accepted) gaps.push(`${at}: the vendor documents type ${type}; the adapter accepts ${[...our.types].join('|')}`);
    }
    if (our.types.size === 0 || theirs.types.size === 0) {
      gaps.push(`${at}: a side states no type (ours ${[...our.types].join('|')}, vendor ${[...theirs.types].join('|')})`);
    }

    const ourEnum = listAt(our.schema, 'enum');
    const theirEnum = listAt(theirs.schema, 'enum');
    if (ourEnum && !theirEnum) {
      gaps.push(`${at}: the adapter accepts only [${ourEnum.join(', ')}], but the vendor documents no fixed set`);
    }
    if (ourEnum && theirEnum) {
      for (const value of theirEnum.filter((entry) => entry !== null)) {
        if (!ourEnum.includes(value)) gaps.push(`${at}: the vendor documents ${JSON.stringify(value)}, which the adapter does not handle`);
      }
    }
    const ourFormat = stringAt(our.schema, 'format');
    const theirFormat = stringAt(theirs.schema, 'format');
    if (ourFormat && ourFormat !== theirFormat) {
      gaps.push(`${at}: the adapter reads format ${ourFormat}; the vendor documents ${theirFormat ?? 'none'}`);
    }

    if (our.types.has('object')) {
      const ourProperties = propertiesOf(our.schema);
      const theirProperties = propertiesOf(theirs.schema);
      const ourRequired = new Set(stringsAt(our.schema, 'required'));
      // No `required` list means the vendor requires nothing on that component.
      const theirRequired = new Set(stringsAt(theirs.schema, 'required'));
      for (const [name, property] of Object.entries(ourProperties)) {
        const field = `${at}.${name}`;
        if (!(name in theirProperties)) {
          gaps.push(`${field}: the adapter reads it, but the vendor documents no such field`);
          continue;
        }
        if (ourRequired.has(name) && !theirRequired.has(name) && !presentByRequest.has(field)) {
          gaps.push(`${field}: the adapter reads it as always present, but the vendor does not list it as required`);
        }
        gaps.push(...contractGaps(property, theirProperties[name], field));
      }
    }

    if (our.types.has('array')) {
      gaps.push(...contractGaps(schemaAt(our.schema, 'items'), schemaAt(theirs.schema, 'items'), `${at}[]`));
    }
    return gaps;
  }

  return contractGaps;
}
