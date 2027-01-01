import type { LeagueIconKey } from '@poolmaster/contract';
import { getLeagueIconOption, leagueIconSpriteHref } from './league-icon-catalog';

type LeagueIconProps = {
  /** The league's icon as the API names it; left out, the catalog's first. */
  iconKey?: LeagueIconKey;
  size?: 'sm' | 'md' | 'lg';
};

function sizeClass(size: LeagueIconProps['size']) {
  switch (size) {
    case 'sm':
      return 'h-5 w-5';
    case 'lg':
      return 'h-8 w-8';
    case 'md':
    case undefined:
      return 'h-6 w-6';
  }
}

/**
 * A league's own picture, looked up in the icon sprite by the key the API sends. It knows nothing
 * else about a league. Decorative: the league's name is always beside it.
 *
 * - Props that matter: `iconKey`, and `size` (`sm` in a menu row, `md` in a line, `lg` in a header).
 */
export function LeagueIcon({ iconKey, size = 'md' }: LeagueIconProps) {
  const icon = getLeagueIconOption(iconKey);

  return (
    <svg
      aria-hidden="true"
      className={sizeClass(size)}
      fill="none"
      viewBox="0 0 64 64"
    >
      <use href={`${leagueIconSpriteHref}#${icon.symbolId}`} />
    </svg>
  );
}
