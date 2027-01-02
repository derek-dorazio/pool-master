import { z } from 'zod';
import { ProviderCode, SyncRowFailureReason, SyncWriteDisposition, SyncWriteSubject } from '@poolmaster/shared/domain';
import type { BalldontlieClient } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-client';
import { readRoster, type VendorRosterRow } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/roster-read';
import { expectDefined } from '../../../support/expect-defined';

/**
 * The one roster mapping every league's roster read goes through (#2777): a vendor player, in the
 * fields its league's endpoint states, as a roster row.
 */

const PATH = '/nba/v1/players/active';

const row = (overrides: Partial<VendorRosterRow> = {}): VendorRosterRow => ({
  id: 175,
  firstName: 'Shai',
  lastName: 'Gilgeous-Alexander',
  positionCode: 'G',
  team: { id: 21, name: 'Oklahoma City Thunder' },
  ...overrides,
});

/** One vendor player already in the shared row's fields, read as a one-player page. */
const pageSchema = z.object({ data: z.array(z.custom<VendorRosterRow>()) });
const readOne = async (player: VendorRosterRow, path: string) => {
  const client = { getAllRows: async () => ({ rows: [player], unread: [] }) } as Pick<BalldontlieClient, 'getAllRows'>;
  return readRoster(client as BalldontlieClient, path, {}, pageSchema, (each) => each);
};
const toProviderRosterPlayer = async (player: VendorRosterRow, path: string) => expectDefined((await readOne(player, path)).rows[0]);

describe('the shared roster read', () => {
  it('maps a player to their feed id, full name, team feed id and name, and position code', async () => {
    expect(await toProviderRosterPlayer(row(), PATH)).toEqual({
      externalId: '175',
      name: 'Shai Gilgeous-Alexander',
      teamExternalId: '21',
      teamName: 'Oklahoma City Thunder',
      positionCode: 'G',
    });
  });

  it('names a player by the one name the vendor gives when the other is missing or blank', async () => {
    expect((await toProviderRosterPlayer(row({ firstName: undefined, lastName: 'Nene' }), PATH)).name).toBe('Nene');
    expect((await toProviderRosterPlayer(row({ firstName: 'Nene', lastName: '' }), PATH)).name).toBe('Nene');
  });

  it('gives a player on no team no team, and a player with a missing or blank position code no code', async () => {
    expect(await toProviderRosterPlayer(row({ team: undefined }), PATH)).toMatchObject({ teamExternalId: null, teamName: null });
    expect(await toProviderRosterPlayer(row({ team: { id: 21, name: undefined } }), PATH)).toMatchObject({ teamExternalId: '21', teamName: null });
    expect((await toProviderRosterPlayer(row({ positionCode: undefined }), PATH)).positionCode).toBeNull();
    expect((await toProviderRosterPlayer(row({ positionCode: '' }), PATH)).positionCode).toBeNull();
  });

  it('says a player listed on several teams with none stated has no team stated, and says nothing of it for any other player', async () => {
    expect(await toProviderRosterPlayer(row({ team: undefined, teamsUnstated: true }), PATH)).toMatchObject({ teamExternalId: null, teamName: null, teamsUnstated: true });
    expect(await toProviderRosterPlayer(row(), PATH)).not.toHaveProperty('teamsUnstated');
  });

  it('answers a player with no id, or no name, as a failed row saying which, and no roster player (#4494)', async () => {
    const failed = { entityType: SyncWriteSubject.SPORT_LEAGUE_SEASON_TEAM_ROSTER_PLAYER, disposition: SyncWriteDisposition.FAILED, failureReason: SyncRowFailureReason.UNREADABLE, providerCode: ProviderCode.BALLDONTLIE };

    await expect(readOne(row({ id: undefined }), PATH)).resolves.toEqual({ rows: [], failedRows: [{ ...failed, error: 'a player has no id' }] });
    await expect(readOne(row({ firstName: '', lastName: undefined }), PATH)).resolves.toEqual({ rows: [], failedRows: [{ ...failed, externalId: '175', error: 'a player has no name' }] });
  });
});
