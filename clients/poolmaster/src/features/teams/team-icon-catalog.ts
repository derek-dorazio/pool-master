import type { TeamIconKey } from '@poolmaster/shared/domain';
import { TeamIconKey as TeamIconKeyEnum } from '@poolmaster/shared/domain';
import { enumLabel } from '@poolmaster/shared/display-strings';

export const teamIconSpriteHref = new URL(
  '../../assets/images/team-icons.svg',
  import.meta.url,
).href;

const TEAM_ICON_BASES = [
  { key: 'CAPTAIN_SMILE', symbolId: 'team-icon-captain-smile' },
  { key: 'CAPTAIN_WINK', symbolId: 'team-icon-captain-wink' },
  { key: 'CHAMPION_BEARD', symbolId: 'team-icon-champion-beard' },
  { key: 'MAVERICK_MASK', symbolId: 'team-icon-maverick-mask' },
  { key: 'STARFACE', symbolId: 'team-icon-starface' },
  { key: 'HELMET_STRIPE', symbolId: 'team-icon-helmet-stripe' },
  { key: 'HELMET_BOLT', symbolId: 'team-icon-helmet-bolt' },
  { key: 'HELMET_HORN', symbolId: 'team-icon-helmet-horn' },
  { key: 'HELMET_WING', symbolId: 'team-icon-helmet-wing' },
  { key: 'HELMET_GRID', symbolId: 'team-icon-helmet-grid' },
  { key: 'GOLF_BAG', symbolId: 'team-icon-golf-bag' },
  { key: 'WHISTLE_BADGE', symbolId: 'team-icon-whistle-badge' },
  { key: 'STOPWATCH_BADGE', symbolId: 'team-icon-stopwatch-badge' },
  { key: 'MEGAPHONE', symbolId: 'team-icon-megaphone' },
  { key: 'FOAM_FINGER', symbolId: 'team-icon-foam-finger' },
  { key: 'BULL_HEAD', symbolId: 'team-icon-bull-head' },
  { key: 'LUCKY_DUCK', symbolId: 'team-icon-lucky-duck' },
  { key: 'TURBO_TURTLE', symbolId: 'team-icon-turbo-turtle' },
  { key: 'FIRE_PIZZA', symbolId: 'team-icon-fire-pizza' },
  { key: 'BANANA_BAT', symbolId: 'team-icon-banana-bat' },
] as const;

const TEAM_ICON_THEMES = [
  {
    key: 'SUNSET',
    themeClass: 'team-icon-theme-sunset',
  },
  {
    key: 'FIELD',
    themeClass: 'team-icon-theme-field',
  },
  {
    key: 'OCEAN',
    themeClass: 'team-icon-theme-ocean',
  },
  {
    key: 'MIDNIGHT',
    themeClass: 'team-icon-theme-midnight',
  },
  {
    key: 'CANDY',
    themeClass: 'team-icon-theme-candy',
  },
] as const;

export const TEAM_ICON_OPTIONS: Array<{
  key: TeamIconKey;
  label: string;
  symbolId: string;
  themeClass: string;
}> = TEAM_ICON_BASES.flatMap((base) =>
  TEAM_ICON_THEMES.map((theme) => ({
    key: TeamIconKeyEnum[`${base.key}_${theme.key}`],
    /** The icon's name, from the display strings when it is read. */
    get label() {
      return enumLabel('TeamIconKey', this.key);
    },
    symbolId: base.symbolId,
    themeClass: theme.themeClass,
  })),
);

const teamIconByKey = new Map(TEAM_ICON_OPTIONS.map((icon) => [icon.key, icon]));
const DEFAULT_TEAM_ICON = requireIcon(TeamIconKeyEnum.CAPTAIN_SMILE_FIELD);

function requireIcon(key: TeamIconKey) {
  const icon = teamIconByKey.get(key);
  if (!icon) {
    throw new Error(`Team icon catalog is missing ${key}`);
  }
  return icon;
}

export function getTeamIconOption(iconKey: TeamIconKey | undefined) {
  return (iconKey ? teamIconByKey.get(iconKey) : undefined) ?? DEFAULT_TEAM_ICON;
}
