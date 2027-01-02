import { describe, expect, it } from 'vitest';
import { ProviderDocumentDownload, ProviderSyncKind } from '@poolmaster/contract';
import { MANAGE_LANDING_PATH, buildLoadDocumentPath, buildManageUserPath, buildSportEventPath } from './manage-navigation';

describe('Manage paths', () => {
  it('names a sport\'s pages by the URL segment the API gives it, never by the enum spelling', () => {
    expect(buildSportEventPath('horse-racing', 'evt-1')).toBe('/manage/sports/horse-racing/events/evt-1');
  });

  it('lands /manage on Findings, what needs the root admin now', () => {
    expect(MANAGE_LANDING_PATH).toBe('/manage/findings');
  });

  it('names one user by a link to their dialog on Customers\' Users page', () => {
    expect(buildManageUserPath('user-1')).toBe('/manage/customers/users?users-row=user-1');
  });

  it('opens the load screen naming the sync and the download its row offers, with its event when the row is an event\'s, and naming none when it offers no download', () => {
    const fetchable = { kind: ProviderSyncKind.FIELD, documentDownloads: [ProviderDocumentDownload.LAST_LOADED] };

    expect(buildLoadDocumentPath(fetchable, { sportLeagueId: 'nba' })).toBe('/manage/providers/load-document?sportLeagueId=nba&kind=FIELD&download=LAST_LOADED');
    expect(buildLoadDocumentPath(fetchable, { sportLeagueId: 'nba', sportEventId: 'e1' })).toBe('/manage/providers/load-document?sportLeagueId=nba&kind=FIELD&download=LAST_LOADED&sportEventId=e1');
    expect(buildLoadDocumentPath({ kind: ProviderSyncKind.EVENTS, documentDownloads: [ProviderDocumentDownload.SAMPLE] }, { sportLeagueId: 'nba' })).toBe('/manage/providers/load-document?sportLeagueId=nba&kind=EVENTS&download=SAMPLE');
    expect(buildLoadDocumentPath({ kind: ProviderSyncKind.FIELD, documentDownloads: [] }, { sportLeagueId: 'nba' })).toBe('/manage/providers/load-document');
  });
});
