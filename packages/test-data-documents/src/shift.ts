/**
 * Moving a document's dates (#3290). Test data is last season as played, committed with its own
 * dates; the sender moves every instant of a document by one offset before it loads it, so the
 * events start soon. Which values are instants is read from the document's schema in the API
 * contract, never from a list of field names: a field the contract adds is moved the day it is
 * added. The move adds no fact and decides nothing.
 *
 * The offset is a whole number of weeks, so every game keeps its weekday. A day-only value
 * (stated at 00:00 UTC) stays at 00:00 UTC. Across a clock change a local kickoff drifts by an
 * hour; test data accepts that.
 */
import { zProviderDocument } from '@poolmaster/contract/sdk/schemas';
import type { z } from 'zod';
import type { DocumentOf, TestDataDocument } from './documents';

export const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** A whole number of weeks, the only offset a document is moved by. */
export type WeekOffset = { readonly weeks: number };

/** The document with every instant its schema states moved by the offset. */
export function shiftedDocument(document: TestDataDocument, offset: WeekOffset): TestDataDocument {
  if (!Number.isInteger(offset.weeks)) throw new Error(`A document moves by whole weeks, not ${String(offset.weeks)}`);
  return shiftedValue(zProviderDocument, document, offset.weeks * WEEK_MS) as TestDataDocument;
}

/**
 * The first moment anything in an EVENTS document starts, which the move is measured from. An
 * event's `startDate` is its day where it is played, so a slot or session far enough east starts
 * before it (#4028).
 */
export function firstStartOf(document: DocumentOf<'EVENTS'>): Date {
  const starts = document.events.flatMap((event) => [
    event.startDate,
    ...event.providerSlots.map((slot) => slot.startsAt),
    ...(event.sessions ?? []).map((session) => session.startsAt),
  ]);
  return new Date(Math.min(...starts.flatMap((start) => (start === null ? [] : [Date.parse(start)]))));
}

/** The weeks that move `from` to the first week boundary on or after `to`. */
export function weeksFrom(from: Date, to: Date): WeekOffset {
  return { weeks: Math.ceil((to.getTime() - from.getTime()) / WEEK_MS) };
}

/** The offset that moved `committed` to `loaded`: how a later run reads back the first run's choice. */
export function offsetBetween(committed: string, loaded: string): WeekOffset {
  const moved = Date.parse(loaded) - Date.parse(committed);
  if (Number.isNaN(moved) || moved % WEEK_MS !== 0) {
    throw new Error(`The loaded ${loaded} is not a whole number of weeks from the committed ${committed}: the documents were loaded by something else`);
  }
  return { weeks: moved / WEEK_MS };
}

type AnySchema = z.ZodType;

/** The parts of a zod schema's definition the walk reads. */
type SchemaDef = {
  type: string;
  format?: string;
  innerType?: AnySchema;
  in?: AnySchema;
  getter?: () => AnySchema;
  element?: AnySchema;
  shape?: Record<string, AnySchema>;
  options?: AnySchema[];
  valueType?: AnySchema;
  items?: AnySchema[];
  rest?: AnySchema | null;
};

/** Walks the schema beside the value, moving each value the schema types as an ISO datetime. */
function shiftedValue(schema: AnySchema, value: unknown, byMs: number): unknown {
  const def: SchemaDef = schema._zod.def;
  switch (def.type) {
    case 'string':
      return def.format === 'datetime' && typeof value === 'string' ? new Date(Date.parse(value) + byMs).toISOString() : value;
    case 'optional':
    case 'nullable':
    case 'readonly':
    case 'default':
    case 'nonoptional':
    case 'catch':
    case 'prefault':
      return value === undefined || value === null ? value : shiftedValue(def.innerType as AnySchema, value, byMs);
    case 'pipe':
      return shiftedValue(def.in as AnySchema, value, byMs);
    case 'lazy':
      return shiftedValue((def.getter as () => AnySchema)(), value, byMs);
    case 'array':
      return Array.isArray(value) ? value.map((each) => shiftedValue(def.element as AnySchema, each, byMs)) : value;
    case 'object': {
      if (typeof value !== 'object' || value === null) return value;
      const shape = def.shape as Record<string, AnySchema>;
      return Object.fromEntries(Object.entries(value).map(([key, each]) => [key, key in shape ? shiftedValue(shape[key] as AnySchema, each, byMs) : each]));
    }
    case 'union': {
      const member = (def.options as z.ZodType[]).find((option) => option.safeParse(value).success);
      if (member === undefined) throw new Error(`A value matches none of its schema's members: ${JSON.stringify(value).slice(0, 200)}`);
      return shiftedValue(member, value, byMs);
    }
    case 'record': {
      if (typeof value !== 'object' || value === null) return value;
      return Object.fromEntries(Object.entries(value).map(([key, each]) => [key, shiftedValue(def.valueType as AnySchema, each, byMs)]));
    }
    case 'tuple': {
      if (!Array.isArray(value)) return value;
      const items = def.items ?? [];
      return (value as unknown[]).map((each, index) => {
        const item = items[index] ?? def.rest;
        return item === undefined || item === null ? each : shiftedValue(item, each, byMs);
      });
    }
    default:
      return value;
  }
}
