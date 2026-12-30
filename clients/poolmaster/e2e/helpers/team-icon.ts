import type { Page } from '@playwright/test';
import type { TeamIconKey } from '@poolmaster/contract';

/** Picks a team icon on Join league, Create team or Edit team: Change opens the icons, and choosing one closes them. */
export async function chooseTeamIcon(page: Page, iconKey: TeamIconKey): Promise<void> {
  await page.getByTestId('team-icon-field-toggle').click();
  await page.getByTestId(`team-icon-${iconKey}`).click();
}
