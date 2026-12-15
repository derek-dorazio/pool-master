import { displayString } from '@poolmaster/contract/display-strings';
import type { PerpetualTrophyDto, PerpetualTrophyPlateDto, SquadPerpetualPlateDto } from '@/lib/api';
import { joinNames } from './cup-view';

/** A trophy's key on screen, from its typed ids (#2024): its template and, for a ONE_SLOT trophy, its slots. */
export function perpetualTrophyKey(trophy: Pick<PerpetualTrophyDto, 'templateId' | 'slotDefinitionIds'>): string {
  return [trophy.templateId, ...trophy.slotDefinitionIds].join('-');
}

/**
 * A plate's line on a squad's trophy case, with the sports league so the men's and women's
 * trophies of a shared name tell apart: "2026 US Open Bracket (ATP)".
 */
export function describeWonPlate({ trophy, plate }: SquadPerpetualPlateDto): string {
  return `${plate.seasonName} ${trophy.name} (${trophy.sportLeagueName})`;
}

/** Who a plate names: "Gimme Putts", "Gimme Putts and Fore Play", or "No result" when nobody placed. */
export function describePlateWinners(plate: PerpetualTrophyPlateDto): string {
  return plate.winners.length ? joinNames(plate.winners.map((squad) => squad.squadName)) : displayString('page.championships.perpetualTrophyNoResult');
}
