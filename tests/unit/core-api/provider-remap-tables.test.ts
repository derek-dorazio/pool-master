/**
 * The provider switch's table list against the schema (#2032): every model with a Provider key is
 * re-mapped or set aside with a reason, and each re-mapped table's class matches the `Source:` tag
 * on its key column, so a new table or a changed tag can't drift past the re-map.
 *
 * The list is this test's reference, not production code: `ProviderRemapService` re-maps each
 * class with its own queries (`findMissingDataMappings` for migration data, the game, event and
 * player matches for fed keys, `findConfirmedSlotGamesToRemap` for admin-confirmed slot games).
 * A model this test finds keyed to a Provider and missing below is a table the re-map has to be
 * taught, or set aside here with its reason.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** How a switch re-maps a table, by the `Source:` tag on its provider-key column. */
const DATA = 'DATA'; // set by migration: supplied by the migration that adds the provider, checked to exist
const FED = 'FED'; // read from the feed: matched again at the new provider
const ADMIN_CONFIRMED = 'ADMIN_CONFIRMED'; // confirmed by a root admin: found again and confirmed by the system

/** The provider-keyed tables a switch re-maps, the selected mapping first. */
const PROVIDER_REMAP_TABLES: readonly { model: string; keyColumn: string; remapClass: string }[] = [
  { model: 'SportLeagueProviderMapping', keyColumn: 'providerLeagueId', remapClass: DATA },
  { model: 'SportLeagueProviderSessionTypeMapping', keyColumn: 'providerSessionType', remapClass: DATA },
  { model: 'SportLeagueProviderMappingScoredFormat', keyColumn: 'format', remapClass: DATA },
  { model: 'SportLeaguePositionProviderMapping', keyColumn: 'providerCode', remapClass: DATA },
  { model: 'SportLeagueConferenceProviderMapping', keyColumn: 'providerCode', remapClass: DATA },
  { model: 'SportLeagueConferenceDivisionProviderMapping', keyColumn: 'providerCode', remapClass: DATA },
  { model: 'SportLeagueSeasonProviderMapping', keyColumn: 'providerSeasonId', remapClass: DATA },
  { model: 'SportLeagueCompetitionSlotProviderMapping', keyColumn: 'providerValue', remapClass: DATA },
  { model: 'SportLeagueCompetitionSeedGroupProviderMapping', keyColumn: 'providerValue', remapClass: DATA },
  { model: 'SportLeagueSeasonCompetitionSlotProviderMapping', keyColumn: 'providerValue', remapClass: FED },
  { model: 'SportEventProviderMapping', keyColumn: 'externalId', remapClass: FED },
  { model: 'SportEventRoundMatchGameProviderMapping', keyColumn: 'externalId', remapClass: FED },
  { model: 'ParticipantProviderMapping', keyColumn: 'externalId', remapClass: FED },
  { model: 'SportLeagueSeasonCompetitionSlotGameProviderMapping', keyColumn: 'sportLeagueSeasonCompetitionSlotId', remapClass: ADMIN_CONFIRMED },
];

/** Tables that name a Provider but hold no key for one of our rows, so a switch leaves them. */
const PROVIDER_TABLES_NOT_REMAPPED: readonly { model: string; reason: string }[] = [
  { model: 'ProviderLeague', reason: 'the provider\'s own league catalog, which a mapping points at' },
  { model: 'ProviderDocument', reason: 'what was loaded for one provider league, read only by that provider\'s syncs' },
  { model: 'ProviderLeagueSyncExpectation', reason: 'a provider league\'s own expected gap between loads, whichever sport league syncs from it' },
  { model: 'ProviderSyncRun', reason: 'the history of a provider\'s sync runs' },
  { model: 'ProviderSyncFinding', reason: 'findings, which the switch closes or the gate counts' },
  { model: 'BackgroundJob', reason: 'queued work, which names the provider it runs against' },
];

const schema = readFileSync(join(__dirname, '../../../packages/core-api/prisma/schema.prisma'), 'utf8');

/** Each model's fields, each with the `Source:` tag of the doc comment above it. */
function modelsOf(text: string): Map<string, Map<string, string>> {
  const models = new Map<string, Map<string, string>>();
  for (const match of text.matchAll(/\nmodel (\w+) \{([\s\S]*?)\n\}/g)) {
    const fields = new Map<string, string>();
    let source: string | null = null;
    for (const line of match[2].split('\n')) {
      const tag = /^\s*\/\/\/.*Source: (\w+(?: \(\w+\))?)/.exec(line);
      if (tag !== null) { source = tag[1]; continue; }
      const field = /^\s+(\w+)\s+\S/.exec(line);
      if (field !== null && !line.trim().startsWith('//')) {
        if (source !== null) fields.set(field[1], source);
        source = null;
      }
    }
    models.set(match[1], fields);
  }
  return models;
}

const models = modelsOf(schema);
const CLASS_OF_TAG: Record<string, string> = { MIGRATION: DATA, FEED: FED, ADMIN: ADMIN_CONFIRMED };

describe('the provider switch\'s table list', () => {
  it('names every model keyed to a Provider or a provider league mapping, re-mapped or set aside with a reason, and no other', () => {
    const keyed = [...models].filter(([, fields]) => [...fields.values()].some((source) => source === 'FK (Provider)' || source === 'FK (SportLeagueProviderMapping)' || source === 'FK (ProviderLeague)'))
      .map(([name]) => name);
    const listed = [...PROVIDER_REMAP_TABLES.map((table) => table.model), ...PROVIDER_TABLES_NOT_REMAPPED.map((table) => table.model)];
    expect([...listed].sort()).toEqual([...keyed].sort());
    expect(new Set(listed).size).toBe(listed.length);
  });

  it('classes each table by the Source tag on its provider-key column: migration as data, feed as fed, admin as admin-confirmed', () => {
    for (const table of PROVIDER_REMAP_TABLES) {
      const tag = models.get(table.model)?.get(table.keyColumn);
      const expected = tag === 'FK (ProviderLeague)' ? DATA : CLASS_OF_TAG[tag ?? ''];
      expect([table.model, table.remapClass]).toEqual([table.model, expected]);
    }
  });
});
