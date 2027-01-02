import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { contestFormPart, joinFormParts } from './contest-form-part';

// The parts a contest's form is made of: how each reads what is typed, and how two are joined.

const limit = contestFormPart({
  shape: { limit: z.int().min(1).nullable() },
  values: { limit: '' },
  fields: (field) => [field.number('limit', { label: 'Limit' })],
  said: ({ limit: entries }) => ({ entries }),
});
const name = contestFormPart({
  shape: { name: z.string().min(1) },
  values: { name: 'Masters' },
  fields: (field) => [field.text('name', { label: 'Name' })],
  said: (checked) => checked,
});

describe('a part of a contest form', () => {
  it('reads an empty box as no value, and a value its check refuses as nothing to say yet', () => {
    expect(limit.read({ limit: '' })).toEqual({ entries: null });
    expect(limit.read({ limit: 3 })).toEqual({ entries: 3 });
    expect(limit.read({ limit: 0 })).toBeNull();
    expect(() => limit.said({ limit: 0 })).toThrow();
  });

  it('joins with another into one shape, one set of values and one piece of the request, which waits for both', () => {
    const both = joinFormParts(limit, name);

    expect(Object.keys(both.shape)).toEqual(['limit', 'name']);
    expect(both.values).toEqual({ limit: '', name: 'Masters' });
    expect(both.read({ limit: 2, name: 'Derby' })).toEqual({ entries: 2, name: 'Derby' });
    expect(both.said({ limit: null, name: 'Derby' })).toEqual({ entries: null, name: 'Derby' });
    expect(both.read({ limit: 2, name: '' })).toBeNull();
    expect(both.read({ limit: 0, name: 'Derby' })).toBeNull();
  });

  it('does not compile with a field or a start its shape does not have', () => {
    const shape = { limit: z.int() };
    const said = () => ({});
    // @ts-expect-error a field for a key outside the shape
    contestFormPart({ shape, values: { limit: 1 }, fields: (field) => [field.number('other', { label: 'Other' })], said });
    // @ts-expect-error no start for a key of the shape
    contestFormPart({ shape, values: {}, fields: () => [], said });
    // @ts-expect-error an empty box for a value the API requires
    expect(contestFormPart({ shape, values: { limit: '' }, fields: () => [], said }).read({ limit: '' })).toBeNull();
  });
});
