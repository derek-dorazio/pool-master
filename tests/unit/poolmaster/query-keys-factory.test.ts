import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { QueryKeys } from '../../../clients/poolmaster/src/lib/query-keys';
import { z } from 'zod';

describe('pool-master-rop.78.9: PoolMaster query key factory', () => {
  it('pool-master-rop.78.9: preserves representative TanStack Query key shapes', () => {
    expect(QueryKeys.sports.list).toEqual(['poolmaster', 'sports', 'list']);
    expect(QueryKeys.sportEvents.offerable('GOLF')).toEqual([
      'poolmaster',
      'sport-events',
      'offerable',
      'GOLF',
    ]);
    expect(QueryKeys.sportEvents.detail('event-1')).toEqual([
      'poolmaster',
      'sport-events',
      'event-1',
    ]);
    expect(QueryKeys.rootAdmin.users).toEqual(['poolmaster', 'root-admin', 'users']);
  });

  it('#134: the inline-queryKey rule is on for feature code and off for the factory itself', () => {
    // The rule's own logic is covered by RuleTester in eslint-rules/__tests__/.
    // What only the config can express is the scope: lib/query-keys.ts is where
    // key arrays are supposed to live, so the rule must be off exactly there.
    const repoRoot = join(__dirname, '../../..');

    function severityFor(relativePath: string): unknown {
      const result = spawnSync(
        'npx',
        ['eslint', '--print-config', relativePath],
        { cwd: repoRoot, encoding: 'utf8' },
      );
      expect(result.status).toBe(0);
      const config = z.object({ rules: z.record(z.string(), z.unknown()) }).parse(JSON.parse(result.stdout));
      return config.rules['poolmaster/no-inline-query-keys'];
    }

    expect(severityFor('clients/poolmaster/src/lib/query-keys.ts')).toBeUndefined();
    expect(severityFor('clients/poolmaster/src/lib/api.ts')).toEqual([2]);
  });
});
