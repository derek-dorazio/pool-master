import { describe, expect, it } from 'vitest';
import { MANAGE_LANDING_PATH, buildManageUserPath, buildSportEventPath } from './manage-navigation';

describe('Manage paths', () => {
  it('names a sport\'s pages by the URL segment the API gives it, never by the enum spelling', () => {
    expect(buildSportEventPath('horse-racing', 'evt-1')).toBe('/manage/sports/horse-racing/events/evt-1');
  });

  it('lands /manage on Findings, what needs the root admin now', () => {
    expect(MANAGE_LANDING_PATH).toBe('/manage/findings');
  });

  it('names one user by a link to their dialog on Customers\' Users page', () => {
    expect(buildManageUserPath('user-1')).toBe('/manage/customers/users?user=user-1');
  });
});
