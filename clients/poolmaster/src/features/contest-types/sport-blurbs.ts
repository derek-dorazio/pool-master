import { displayString } from '@poolmaster/shared/display-strings';
import type { Sport } from '@poolmaster/shared/domain';

/**
 * Each sport's one line on the How to Play page (#803): what its pools are like. A 'Record' over
 * the sports, so a new sport gains its line with its definition.
 */
export const SPORT_BLURBS: Record<Sport, string> = {
  get GOLF() {
    return displayString('page.contestTypes.blurbGolf');
  },
  get HORSE_RACING() {
    return displayString('page.contestTypes.blurbHorseRacing');
  },
  get AUTO_RACING() {
    return displayString('page.contestTypes.blurbAutoRacing');
  },
  get CYCLING() {
    return displayString('page.contestTypes.blurbCycling');
  },
  get RUNNING() {
    return displayString('page.contestTypes.blurbRunning');
  },
  get BASKETBALL() {
    return displayString('page.contestTypes.blurbBasketball');
  },
  get FOOTBALL() {
    return displayString('page.contestTypes.blurbFootball');
  },
  get HOCKEY() {
    return displayString('page.contestTypes.blurbHockey');
  },
  get BASEBALL() {
    return displayString('page.contestTypes.blurbBaseball');
  },
  get SOCCER() {
    return displayString('page.contestTypes.blurbSoccer');
  },
  get TENNIS() {
    return displayString('page.contestTypes.blurbTennis');
  },
};
