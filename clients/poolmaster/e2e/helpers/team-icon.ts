import type { Page } from '@playwright/test';
import type { TeamIconKey } from '@poolmaster/contract';

/**
 * Picks a team icon: Change opens the icons, and choosing one closes them. The icon is a field
 * of the shared form, named by the field: the form's name, then the request's.
 */
export async function chooseTeamIcon(page: Page, iconKey: TeamIconKey, field: 'edit-team-iconKey' | 'join-league-team-teamIconKey'): Promise<void> {
  await page.getByTestId(`${field}-toggle`).click();
  await page.getByTestId(`${field}-${iconKey}`).click();
}
