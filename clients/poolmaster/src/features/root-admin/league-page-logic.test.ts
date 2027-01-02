import { describe, expect, it } from 'vitest';
import type { SportLeagueParticipantOverviewDto, SportLeagueSyncDto } from '@/lib/api';
import { defaultSeasonId } from './league-event-columns';
import { isSyncedLeague } from './league-page-context';
import { leagueParticipantColumnIds } from './league-participant-columns';
import { syncRowWords } from './league-syncs-text';
import { syncProvidersFixture } from './sport-test-fixtures';

// The League page's rules (#1866) that need no screen: its tabs, its grids' columns and defaults,
// and what its dialogs send.

function participant(overrides: Partial<SportLeagueParticipantOverviewDto> = {}): SportLeagueParticipantOverviewDto {
  return {
    id: 'p-1',
    name: 'Scottie Scheffler',
    participantType: 'INDIVIDUAL',
    shortName: null,
    nationality: null,
    abbreviation: null,
    ranking: null,
    feedId: null,
    lastInFeedAt: null,
    addedBy: 'ADMIN',
    correctionTakesNote: false,
    createdAt: '2027-01-01T00:00:00.000Z',
    roster: null,
    ...overrides,
  };
}

describe('isSyncedLeague', () => {
  it('takes the overview\'s provider once read, and the league\'s own setting before', () => {
    expect(isSyncedLeague({ syncProviders: [] }, { providerCode: 'BALLDONTLIE' })).toBe(true);
    expect(isSyncedLeague({ syncProviders: syncProvidersFixture() }, { providerCode: null })).toBe(false);
    expect(isSyncedLeague({ syncProviders: syncProvidersFixture() }, undefined)).toBe(true);
    expect(isSyncedLeague({ syncProviders: [] }, undefined)).toBe(false);
  });
});

describe('defaultSeasonId', () => {
  it('opens on the league\'s current Season when an event is in it', () => {
    expect(defaultSeasonId([{ sportLeagueSeasonId: 's2026' }, { sportLeagueSeasonId: 's2027' }], 's2026')).toBe('s2026');
  });

  it('opens on no Season when the league has no current Season or no event is in it, so the grid never opens empty', () => {
    expect(defaultSeasonId([{ sportLeagueSeasonId: 's2026' }], null)).toBeNull();
    expect(defaultSeasonId([{ sportLeagueSeasonId: 's2025' }], 's2026')).toBeNull();
  });
});

describe('leagueParticipantColumnIds', () => {
  it('gives individual players Country and teams Short name', () => {
    const golfers = [participant({ nationality: 'USA', ranking: 1, feedId: 'bdl-1', lastInFeedAt: '2027-01-02T00:00:00.000Z' })];
    expect(leagueParticipantColumnIds(golfers)).toEqual(['ranking', 'nationality', 'feedId', 'lastInFeedAt']);

    const teams = [participant({ participantType: 'TEAM', name: 'Boston Celtics', shortName: 'BOS', nationality: 'USA' })];
    expect(leagueParticipantColumnIds(teams)).toEqual(['shortName']);
  });

  it('gives teams with an abbreviation the Abbreviation column, and never a player', () => {
    const teams = [participant({ participantType: 'TEAM', name: 'Boston Celtics', abbreviation: 'BOS' })];
    expect(leagueParticipantColumnIds(teams)).toEqual(['abbreviation']);
    expect(leagueParticipantColumnIds([participant({ abbreviation: 'SS' })])).toEqual([]);
  });

  it('leaves out a column no participant has a value for, so none is blank for the whole league', () => {
    expect(leagueParticipantColumnIds([participant(), participant({ id: 'p-2' })])).toEqual([]);
    expect(leagueParticipantColumnIds([participant(), participant({ id: 'p-2', ranking: 4 })])).toEqual(['ranking']);
  });

  it('gives a league with rostered players Team and Position columns, and leaves them off where no player is on a roster', () => {
    const roster = { teamId: 't-kc', teamName: 'Kansas City Chiefs', positionCode: 'QB', lastSeenAt: '2027-01-02T00:00:00.000Z', rating: null, ratingAsOf: null };
    expect(leagueParticipantColumnIds([participant({ name: 'Patrick Mahomes', roster }), participant({ id: 'p-2' })])).toEqual(['team', 'position']);
    expect(leagueParticipantColumnIds([participant({ participantType: 'TEAM', name: 'Kansas City Chiefs' })])).toEqual([]);
  });
});

describe('sync row text', () => {
  const run: NonNullable<SportLeagueSyncDto['lastRun']> = {
    id: 'run-1',
    status: 'COMPLETED',
    createdAt: '2027-03-01T12:00:00.000Z',
    startedAt: '2027-03-01T12:00:05.000Z',
    outcomeCode: null,
    errorMessage: null,
    changedCount: 3,
  };

  it('says when the last run was and how it went from its codes and counts: what it changed, why it read nothing, its error, or that none ran', () => {
    const row = (lastRun: Partial<typeof run> | null) => syncRowWords({
      kind: 'EVENTS', health: 'OK', mode: 'SCHEDULE', offReason: null, providerName: 'BALLDONTLIE', action: null, expectedGapMinutes: null, documentDownload: null,
      lastRun: lastRun === null ? null : { ...run, ...lastRun },
    });
    expect(row({})).toMatchObject({ value: { kind: 'labelledDate', label: 'Last run', value: run.createdAt }, note: 'done · 3 changed' });
    expect(row({ outcomeCode: 'NOTHING_MAPPED', changedCount: 0 })).toMatchObject({ note: 'done · nothing mapped to read · 0 changed' });
    expect(row({ status: 'FAILED', changedCount: null, errorMessage: '429 rate limit' })).toMatchObject({ note: 'failed · 429 rate limit' });
    expect(row({ status: 'FAILED', changedCount: null, outcomeCode: 'INTERRUPTED' })).toMatchObject({ note: 'failed · stopped before it finished' });
    expect(row(null)).toMatchObject({ valueNone: 'Never run' });
  });

  const sync = {
    kind: 'EVENTS', health: 'OK', offReason: null, providerName: 'BALLDONTLIE', action: null, expectedGapMinutes: null, documentDownload: null, lastRun: null,
  } satisfies Partial<SportLeagueSyncDto>;

  it('names a sync\'s provider and says whether the webhook or the ingestion schedule drives it', () => {
    expect(syncRowWords({ ...sync, mode: 'SCHEDULE' }).facts).toBe('BALLDONTLIE · Runs on the ingestion schedule');
    expect(syncRowWords({ ...sync, mode: 'WEBHOOK' }).facts).toBe('BALLDONTLIE · Follows the webhook, with a poll while an event is live');
  });

  it('says a sync of a provider of loaded documents runs when a document is loaded, with the gap expected between loads where one is set', () => {
    expect(syncRowWords({ ...sync, providerName: 'Poolmaster documents', mode: 'ON_LOAD' }).facts).toBe('Poolmaster documents · Runs when a document is loaded');
    expect(syncRowWords({ ...sync, providerName: 'Poolmaster documents', mode: 'ON_LOAD', expectedGapMinutes: 30 }).facts)
      .toBe('Poolmaster documents · Runs when a document is loaded · Expected every 30 min while an event is in play');
  });

  it('says an off sync is off and why, as the API answers it, never that a schedule runs it', () => {
    expect(syncRowWords({ ...sync, providerName: null, mode: 'SCHEDULE', offReason: 'NO_PROVIDER' }).facts).toBe('Off: no provider');
    expect(syncRowWords({ ...sync, mode: 'SCHEDULE', offReason: 'LEAGUE_OFF' }).facts).toBe('Off: the sport league is off');
  });
});
