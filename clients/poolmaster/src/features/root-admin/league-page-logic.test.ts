import { describe, expect, it } from 'vitest';
import type { DisplayPreferences } from '@/features/shared/ui';
import type { SportLeagueParticipantOverviewDto, SportLeagueSyncDto } from '@/lib/api';
import { contestTemplateUpdateBody, contestTemplateValuesOf } from './league-contest-template-form';
import { defaultSeasonId } from './league-event-columns';
import { isSyncedLeague, LEAGUE_PAGE_TABS } from './league-page-context';
import { failedJobCount } from './use-activity';
import { leagueParticipantColumnIds } from './league-participant-columns';
import { editableParticipantFields, participantSaveCorrects, participantUpdateBody, participantValuesOf } from './league-participant-form';
import { lastRunText, syncModeText } from './league-syncs-text';
import { syncProvidersFixture } from './sport-test-fixtures';

// The League page's rules (#1866) that need no screen: its tabs, its grids' columns and defaults,
// and what its dialogs send.

const PREFERENCES: DisplayPreferences = { timeZone: 'UTC', locale: 'en-US', hour12: true };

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
    createdAt: '2027-01-01T00:00:00.000Z',
    roster: null,
    ...overrides,
  };
}

describe('LEAGUE_PAGE_TABS', () => {
  it('lists Events, Participants, Activity, Contest templates and Structure, with no Tools tab on any league', () => {
    expect(LEAGUE_PAGE_TABS.map((tab) => tab.label)).toEqual(['Events', 'Participants', 'Activity', 'Contest templates', 'Structure']);
  });
});

describe('failedJobCount', () => {
  it('counts only the failed jobs', () => {
    expect(failedJobCount([{ status: 'FAILED' }, { status: 'SUCCEEDED' }, { status: 'FAILED' }, { status: 'RUNNING' }])).toBe(2);
    expect(failedJobCount([])).toBe(0);
  });
});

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

describe('participant dialog form', () => {
  it('lets a feed participant\'s short name, country and rank change, and a hand-added one\'s name too, never a team or position', () => {
    expect(editableParticipantFields({ addedBy: 'FEED' })).toEqual(['shortName', 'nationality', 'ranking']);
    expect(editableParticipantFields({ addedBy: 'ADMIN' })).toEqual(['name', 'shortName', 'nationality', 'ranking']);
  });

  it('sends only the changed fields, an emptied rank as unranked', () => {
    const current = participantValuesOf(participant({ shortName: 'Scottie', ranking: 1 }));

    expect(participantUpdateBody(participant(), current, { ...current, shortName: 'S. Scheffler' })).toEqual({ shortName: 'S. Scheffler' });
    expect(participantUpdateBody(participant(), current, { ...current, ranking: '' })).toEqual({ ranking: null });
    expect(participantUpdateBody(participant(), current, { ...current, ranking: '3' })).toEqual({ ranking: 3 });
    expect(participantUpdateBody(participant(), current, current)).toEqual({});
  });

  it('sends the note with a changed country of a participant a feed added, a correction of the feed\'s value, and none with a short name or rank alone, or for a participant added by hand', () => {
    const fed = participant({ nationality: 'USA', addedBy: 'FEED' });
    const byHand = participant({ nationality: 'USA', addedBy: 'ADMIN' });
    const current = participantValuesOf(fed);

    expect(participantSaveCorrects(fed, current, { ...current, nationality: 'CAN' })).toBe(true);
    expect(participantUpdateBody(fed, current, { ...current, nationality: 'CAN', note: 'Plays for Canada.' })).toEqual({ nationality: 'CAN', note: 'Plays for Canada.' });
    expect(participantSaveCorrects(fed, current, { ...current, ranking: '4', note: 'Ignored.' })).toBe(false);
    expect(participantUpdateBody(fed, current, { ...current, ranking: '4', note: 'Ignored.' })).toEqual({ ranking: 4 });
    expect(participantSaveCorrects(byHand, current, { ...current, name: 'S. Scheffler', nationality: 'CAN' })).toBe(false);
    expect(participantUpdateBody(byHand, current, { ...current, nationality: 'CAN', note: 'Ignored.' })).toEqual({ nationality: 'CAN' });
  });
});

describe('contest template dialog form', () => {
  it('sends only a changed Status or Default', () => {
    const current = contestTemplateValuesOf({ active: true, isDefault: false });

    expect(contestTemplateUpdateBody(current, { active: 'off', isDefault: 'no' })).toEqual({ active: false });
    expect(contestTemplateUpdateBody(current, { active: 'on', isDefault: 'yes' })).toEqual({ isDefault: true });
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

  it('says how the last run went from its codes and counts: what it changed, why it read nothing, its error, or that none ran', () => {
    expect(lastRunText({ lastRun: run }, PREFERENCES)).toMatch(/^Last run .* · done · 3 changed$/);
    expect(lastRunText({ lastRun: { ...run, outcomeCode: 'NOTHING_MAPPED', changedCount: 0 } }, PREFERENCES)).toMatch(/· done · nothing mapped to read · 0 changed$/);
    expect(lastRunText({ lastRun: { ...run, status: 'FAILED', changedCount: null, errorMessage: '429 rate limit' } }, PREFERENCES)).toMatch(/· failed · 429 rate limit$/);
    expect(lastRunText({ lastRun: { ...run, status: 'FAILED', changedCount: null, outcomeCode: 'INTERRUPTED' } }, PREFERENCES)).toMatch(/· failed · stopped before it finished$/);
    expect(lastRunText({ lastRun: null }, PREFERENCES)).toBe('Never run');
  });

  const sync = { offReason: null, providerName: 'BALLDONTLIE', expectedGapMinutes: null } as const;

  it('names a sync\'s provider and says whether the webhook or the ingestion schedule drives it', () => {
    expect(syncModeText({ ...sync, mode: 'SCHEDULE' })).toBe('BALLDONTLIE · Runs on the ingestion schedule');
    expect(syncModeText({ ...sync, mode: 'WEBHOOK' })).toBe('BALLDONTLIE · Follows the webhook, with a poll while an event is live');
  });

  it('says a sync of a provider of loaded documents runs when a document is loaded, with the gap expected between loads where one is set', () => {
    expect(syncModeText({ ...sync, providerName: 'Poolmaster documents', mode: 'ON_LOAD' })).toBe('Poolmaster documents · Runs when a document is loaded');
    expect(syncModeText({ ...sync, providerName: 'Poolmaster documents', mode: 'ON_LOAD', expectedGapMinutes: 30 }))
      .toBe('Poolmaster documents · Runs when a document is loaded · Expected every 30 min while an event is in play');
  });

  it('says an off sync is off and why, as the API answers it, never that a schedule runs it', () => {
    expect(syncModeText({ ...sync, providerName: null, mode: 'SCHEDULE', offReason: 'NO_PROVIDER' })).toBe('Off: no provider');
    expect(syncModeText({ ...sync, mode: 'SCHEDULE', offReason: 'LEAGUE_OFF' })).toBe('Off: the sport league is off');
  });
});
