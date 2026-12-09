import { BALLDONTLIE_RECORDINGS, recordingQueryString } from '../../../../packages/core-api/scripts/balldontlie-recordings';
import { documentedPathsOf, feedShapeDifferences, feedShapeOf, newerVersionsOf } from '../../../../packages/core-api/scripts/balldontlie-feed-shape';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BALLDONTLIE_FIXTURE_DIR, readBalldontlieFixture, readRecordedResponse } from '../../../support/balldontlie-vendor-spec';
import { z } from 'zod';

// The weekly BALLDONTLIE drift check (#2797) compares a fresh recording's shape with the committed
// one's: a change of field, type, nullability or code is raised, a change of value is not.

const game = (overrides: Record<string, unknown> = {}) => ({ data: [{ id: 1, status_state: 'final', home_score: 3, home_q1: null, team: { id: 9, name: 'A' }, ...overrides }] });

describe('feedShapeOf', () => {
  it('records each field by its path with the JSON types it came as, integers apart from other numbers, and no values', () => {
    expect(feedShapeOf({ data: [{ id: 1, score: 2.5, q1: null, team: { name: 'A' } }, { id: 2, score: 3, q1: 7, team: { name: 'B' } }] })).toEqual({
      data: { types: ['array'] },
      'data[]': { types: ['object'] },
      'data[].id': { types: ['integer'] },
      'data[].score': { types: ['integer', 'number'] },
      'data[].q1': { types: ['integer', 'null'] },
      'data[].team': { types: ['object'] },
      'data[].team.name': { types: ['string'] },
    });
  });

  it('records the values seen of only the fields named as codes', () => {
    const shape = feedShapeOf({ data: [{ status_state: 'final', name: 'A' }, { status_state: 'scheduled', name: 'B' }] }, ['status_state']);
    expect(shape['data[].status_state']).toEqual({ types: ['string'], values: ['"final"', '"scheduled"'] });
    expect(shape['data[].name']).toEqual({ types: ['string'] });
  });
});

describe('feedShapeDifferences', () => {
  const committed = feedShapeOf(game(), ['status_state']);

  it('finds no difference when only values change', () => {
    expect(feedShapeDifferences(committed, feedShapeOf(game({ id: 2, home_score: 40, team: { id: 1, name: 'Z' } }), ['status_state']))).toEqual([]);
  });

  it('raises a renamed field as one gone and one new', () => {
    const renamed = { id: 1, status_state: 'final', home_team_score: 3, home_q1: null, team: { id: 9, name: 'A' } };
    expect(feedShapeDifferences(committed, feedShapeOf({ data: [renamed] }, ['status_state']))).toEqual([
      'data[].home_score: no longer sent (was integer)',
      'data[].home_team_score: new field (integer)',
    ]);
  });

  it('raises a field that changes type or starts coming as null', () => {
    expect(feedShapeDifferences(committed, feedShapeOf(game({ home_score: null, id: '1' }), ['status_state']))).toEqual([
      'data[].home_score: was integer, now null',
      'data[].id: was integer, now string',
    ]);
  });

  it('raises a code the feed had not sent before, and one it stopped sending', () => {
    expect(feedShapeDifferences(committed, feedShapeOf(game({ status_state: 'suspended' }), ['status_state']))).toEqual([
      'data[].status_state: new value "suspended"',
      'data[].status_state: value no longer sent "final"',
    ]);
  });
});

describe('newerVersionsOf', () => {
  const documented = ['/nfl/v1/games', '/nfl/v2/games', '/nfl/v2/teams', '/nba/v3/games', '/pga/v2/tournaments', '/fifa/worldcup/v2/matches'];

  it('finds a documented path that is the called one but for a higher version', () => {
    expect(newerVersionsOf('/nfl/v1/games', documented)).toEqual(['/nfl/v2/games']);
    expect(newerVersionsOf('/fifa/worldcup/v1/matches', documented)).toEqual(['/fifa/worldcup/v2/matches']);
  });

  it('finds none for the newest version, another league\'s path or another endpoint', () => {
    expect(newerVersionsOf('/pga/v2/tournaments', documented)).toEqual([]);
    expect(newerVersionsOf('/nfl/v1/teams', ['/nba/v2/teams', '/nfl/v2/standings'])).toEqual([]);
  });
});

describe('documentedPathsOf', () => {
  it('lists the keys of a vendor document\'s paths block', () => {
    const paths = documentedPathsOf(readFileSync(resolve(BALLDONTLIE_FIXTURE_DIR, 'openapi', 'nfl.yml'), 'utf8'));
    expect(paths).toContain('/nfl/v1/games');
    expect(paths).toContain('/nfl/v1/games/{id}');
  });
});

describe('the recorded BALLDONTLIE responses', () => {
  it.each(BALLDONTLIE_RECORDINGS.map((recording) => [recording.file, recording] as const))('%s is committed under the request that fetched it and parses with the schema its sync reads it with', (file, recording) => {
    const [league, name] = file.split('/');
    const recorded = z.object({ recording: z.object({ endpoint: z.string(), query: z.string() }) }).parse(readBalldontlieFixture(league, name));
    expect(recorded.recording).toMatchObject({ endpoint: recording.path, query: decodeURIComponent(recordingQueryString(recording.query)) });
    expect(recording.schema.safeParse(readRecordedResponse(league, name)).error?.issues ?? []).toEqual([]);
  });
});
