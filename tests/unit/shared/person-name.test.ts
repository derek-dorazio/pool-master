/**
 * How a person is named everywhere (#2413): first and last name, else the username, else the email,
 * else "Unknown User". The API, every email and the default team name all read this one rule.
 */
import { expect } from '@jest/globals';
import { formatPersonName } from '@poolmaster/shared/domain';

describe('formatPersonName', () => {
  it('joins the trimmed first and last names with one space', () => {
    expect(formatPersonName({ firstName: '  Riley ', lastName: ' Quinn  ', username: 'rq', email: 'riley@example.com' })).toBe('Riley Quinn');
  });

  it('uses whichever name is there when the other is missing or blank', () => {
    expect(formatPersonName({ firstName: 'Riley', lastName: null })).toBe('Riley');
    expect(formatPersonName({ firstName: '   ', lastName: 'Quinn' })).toBe('Quinn');
  });

  it('falls back to the username, then the email, when there is no name', () => {
    expect(formatPersonName({ firstName: '', lastName: ' ', username: 'rq', email: 'riley@example.com' })).toBe('rq');
    expect(formatPersonName({ firstName: '', lastName: '', username: ' ', email: 'riley@example.com' })).toBe('riley@example.com');
  });

  it('answers "Unknown User" when there is nothing to go by', () => {
    expect(formatPersonName({})).toBe('Unknown User');
    expect(formatPersonName({ firstName: ' ', lastName: '', username: null, email: '' })).toBe('Unknown User');
  });
});
