import type { Page } from '@playwright/test';
import type { TeamIconKey } from '@poolmaster/contract';

/**
 * Picks a team icon: Change opens the icons, and choosing one closes them. On Create team and
 * Edit team the icon is a field of the shared form, named by the form (`create-team`,
 * `edit-team`); Join league still draws its own.
 */
export async function chooseTeamIcon(page: Page, iconKey: TeamIconKey, form?: 'create-team' | 'edit-team'): Promise<void> {
  const field = form === undefined ? 'team-icon' : `${form}-iconKey`;
  await page.getByTestId(form === undefined ? 'team-icon-field-toggle' : `${field}-toggle`).click();
  await page.getByTestId(`${field}-${iconKey}`).click();
}
