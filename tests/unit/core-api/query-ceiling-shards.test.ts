import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REQUEST_QUERY_BUDGET } from '../../../packages/core-api/src/core/request-query-usage';
import { describeUnneededCeilings, type UnneededCeiling } from '../../support/query-budget';
import { queryCeilingShardFile, queryCeilingShardsFailure } from '../../functional/query-ceiling-shards';

// The sharded functional run's query ceiling check (#3830): the aggregate job combines each
// shard's recorder answer, a ceiling one shard needed is needed, and a missing or unreadable shard
// file fails the check rather than passing on part of the run.

const ROUTE = 'PATCH /api/v1/events/:eventId/participants';
const CEILING = REQUEST_QUERY_BUDGET + 10;

let folder: string;
beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'query-ceilings-'));
});
afterEach(() => {
  fs.rmSync(folder, { recursive: true, force: true });
});

/** Writes shard `shard`'s answer as its teardown does, listing `unneeded`. */
function writeShard(shard: number, unneeded: UnneededCeiling[], shardCount = 3): void {
  fs.writeFileSync(queryCeilingShardFile(folder, shard), JSON.stringify({ unneeded, message: describeUnneededCeilings(unneeded), shardCount }));
}

describe('the sharded functional run\'s query ceiling check (#3830)', () => {
  it('passes a ceiling that one shard needed, though the other shards never called its route', () => {
    writeShard(1, [{ route: ROUTE, statements: CEILING, mostQueries: null }]);
    writeShard(2, []);
    writeShard(3, [{ route: ROUTE, statements: CEILING, mostQueries: 4 }]);

    expect(queryCeilingShardsFailure(folder)).toBeNull();
  });

  it('fails a ceiling no shard needed, with the recorder\'s message and the most queries any shard saw it run', () => {
    writeShard(1, [{ route: ROUTE, statements: CEILING, mostQueries: 7 }]);
    writeShard(2, [{ route: ROUTE, statements: CEILING, mostQueries: null }]);
    writeShard(3, [{ route: ROUTE, statements: CEILING, mostQueries: 12 }]);

    expect(queryCeilingShardsFailure(folder)).toBe(describeUnneededCeilings([{ route: ROUTE, statements: CEILING, mostQueries: 12 }]));
  });

  it('fails, naming the shard, when a shard wrote no file or one it cannot read', () => {
    writeShard(1, []);
    fs.writeFileSync(queryCeilingShardFile(folder, 3), '{"unneeded":');

    const failure = queryCeilingShardsFailure(folder);

    expect(failure).toContain('shard 2 of 3');
    expect(failure).toContain('shard 3 of 3');
    expect(failure).not.toContain('shard 1 of 3');
  });

  it('fails when no shard wrote an answer, or the answers disagree on how many shards the run has', () => {
    expect(queryCeilingShardsFailure(folder)).toContain('no readable shard answer');

    writeShard(1, [], 3);
    writeShard(2, [], 2);
    expect(queryCeilingShardsFailure(folder)).toContain('disagree');
  });
});
