import type { LeagueIconKey } from '@poolmaster/shared/domain';
import { LeagueIconKey as LeagueIconKeyEnum } from '@poolmaster/shared/domain';
import { enumLabel } from '@poolmaster/shared/display-strings';

export const leagueIconSpriteHref = new URL(
  '../../assets/images/league-icons.svg',
  import.meta.url,
).href;

export const LEAGUE_ICON_OPTIONS: Array<{
  key: LeagueIconKey;
  label: string;
  symbolId: string;
}> = [
  { key: LeagueIconKeyEnum.GOLF_FLAG, get label() { return enumLabel('LeagueIconKey', LeagueIconKeyEnum.GOLF_FLAG); }, symbolId: 'league-icon-golf-flag' },
  { key: LeagueIconKeyEnum.GOLF_BALL, get label() { return enumLabel('LeagueIconKey', LeagueIconKeyEnum.GOLF_BALL); }, symbolId: 'league-icon-golf-ball' },
  { key: LeagueIconKeyEnum.FOOTBALL, get label() { return enumLabel('LeagueIconKey', LeagueIconKeyEnum.FOOTBALL); }, symbolId: 'league-icon-football' },
  { key: LeagueIconKeyEnum.FOOTBALL_HELMET, get label() { return enumLabel('LeagueIconKey', LeagueIconKeyEnum.FOOTBALL_HELMET); }, symbolId: 'league-icon-football-helmet' },
  { key: LeagueIconKeyEnum.BASKETBALL, get label() { return enumLabel('LeagueIconKey', LeagueIconKeyEnum.BASKETBALL); }, symbolId: 'league-icon-basketball' },
  { key: LeagueIconKeyEnum.BASKETBALL_HOOP, get label() { return enumLabel('LeagueIconKey', LeagueIconKeyEnum.BASKETBALL_HOOP); }, symbolId: 'league-icon-basketball-hoop' },
  { key: LeagueIconKeyEnum.CHECKERED_FLAG, get label() { return enumLabel('LeagueIconKey', LeagueIconKeyEnum.CHECKERED_FLAG); }, symbolId: 'league-icon-checkered-flag' },
  { key: LeagueIconKeyEnum.RACING_WHEEL, get label() { return enumLabel('LeagueIconKey', LeagueIconKeyEnum.RACING_WHEEL); }, symbolId: 'league-icon-racing-wheel' },
  { key: LeagueIconKeyEnum.TENNIS_BALL, get label() { return enumLabel('LeagueIconKey', LeagueIconKeyEnum.TENNIS_BALL); }, symbolId: 'league-icon-tennis-ball' },
  { key: LeagueIconKeyEnum.TENNIS_RACKET, get label() { return enumLabel('LeagueIconKey', LeagueIconKeyEnum.TENNIS_RACKET); }, symbolId: 'league-icon-tennis-racket' },
  { key: LeagueIconKeyEnum.HORSESHOE, get label() { return enumLabel('LeagueIconKey', LeagueIconKeyEnum.HORSESHOE); }, symbolId: 'league-icon-horseshoe' },
  { key: LeagueIconKeyEnum.SOCCER_BALL, get label() { return enumLabel('LeagueIconKey', LeagueIconKeyEnum.SOCCER_BALL); }, symbolId: 'league-icon-soccer-ball' },
  { key: LeagueIconKeyEnum.HOCKEY_STICK, get label() { return enumLabel('LeagueIconKey', LeagueIconKeyEnum.HOCKEY_STICK); }, symbolId: 'league-icon-hockey-stick' },
  { key: LeagueIconKeyEnum.HOCKEY_PUCK, get label() { return enumLabel('LeagueIconKey', LeagueIconKeyEnum.HOCKEY_PUCK); }, symbolId: 'league-icon-hockey-puck' },
  { key: LeagueIconKeyEnum.BASEBALL, get label() { return enumLabel('LeagueIconKey', LeagueIconKeyEnum.BASEBALL); }, symbolId: 'league-icon-baseball' },
  { key: LeagueIconKeyEnum.BASEBALL_BAT, get label() { return enumLabel('LeagueIconKey', LeagueIconKeyEnum.BASEBALL_BAT); }, symbolId: 'league-icon-baseball-bat' },
  { key: LeagueIconKeyEnum.FIGHT_GLOVE, get label() { return enumLabel('LeagueIconKey', LeagueIconKeyEnum.FIGHT_GLOVE); }, symbolId: 'league-icon-fight-glove' },
  { key: LeagueIconKeyEnum.TROPHY, get label() { return enumLabel('LeagueIconKey', LeagueIconKeyEnum.TROPHY); }, symbolId: 'league-icon-trophy' },
  { key: LeagueIconKeyEnum.WHISTLE, get label() { return enumLabel('LeagueIconKey', LeagueIconKeyEnum.WHISTLE); }, symbolId: 'league-icon-whistle' },
  { key: LeagueIconKeyEnum.STOPWATCH, get label() { return enumLabel('LeagueIconKey', LeagueIconKeyEnum.STOPWATCH); }, symbolId: 'league-icon-stopwatch' },
];

const leagueIconByKey = new Map(LEAGUE_ICON_OPTIONS.map((icon) => [icon.key, icon]));
const DEFAULT_LEAGUE_ICON = requireIcon(LeagueIconKeyEnum.TROPHY);

function requireIcon(key: LeagueIconKey) {
  const icon = leagueIconByKey.get(key);
  if (!icon) {
    throw new Error(`League icon catalog is missing ${key}`);
  }
  return icon;
}

export function getLeagueIconOption(iconKey: LeagueIconKey | undefined) {
  return (iconKey ? leagueIconByKey.get(iconKey) : undefined) ?? DEFAULT_LEAGUE_ICON;
}
