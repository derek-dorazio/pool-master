import { displayString } from '@poolmaster/contract/display-strings';
import { formatContestTypeName } from '@poolmaster/contract';
import { CONTEST_TYPE_ICONS } from '@/features/contests/contest-type-icons';
import { Eyebrow, Heading, HelpTip, Icon, LinkButton, Text, Tile } from '@/features/shared/ui';
import type { ContestCatalogSetup, ContestTypeTile } from './contest-catalog';

interface ContestTypeTileCardProps {
  tile: ContestTypeTile;
  /** Names the sport league whose section holds it, so a sport-wide type under two leagues has two ids. */
  testId: string;
  /**
   * Where each setup's "Create this contest" link goes: every setup links, all year (#3977), and
   * Create contest says when its next event is.
   */
  createPathFor: (setup: ContestCatalogSetup) => string;
}

/** A contest type: its format, its default template by name and description, and its variations. */
export function ContestTypeTileCard({ tile, createPathFor, testId }: ContestTypeTileCardProps) {
  const { featured, variations } = tile;
  return (
    <Tile data-testid={`${testId}-${featured.templateKey}`} padding="sm">
      <div className="flex h-full flex-col gap-3">
        <Eyebrow className="flex items-center gap-2" tone="muted">
          <Icon icon={CONTEST_TYPE_ICONS[tile.contestType]} size={16} />
          {formatContestTypeName(tile.contestType)}
        </Eyebrow>
        <div className="space-y-1">
          <Heading level={4} variant="subtitle">{featured.name}</Heading>
          <Text as="p" variant="meta">{featured.description}</Text>
        </div>
        {variations.length ? (
          <div className="space-y-2 border-t border-border pt-3" data-testid={`${testId}-${featured.templateKey}-variations`}>
            <Eyebrow tone="muted">{displayString('page.contestTypes.tileAlsoTry')}</Eyebrow>
            <ul className="space-y-2">
              {variations.map((variation) => {
                return (
                  <li className="flex flex-wrap items-center justify-between gap-2" key={variation.id}>
                    <span className="flex items-center">
                      <Text>{variation.name}</Text>
                      <HelpTip label={displayString('page.contestTypes.tileHowItWorks', { name: variation.name })} testId={`${testId}-${variation.templateKey}-help`}>
                        {variation.description}
                      </HelpTip>
                    </span>
                    <LinkButton
                      data-testid={`${testId}-create-${variation.templateKey}`}
                      size="sm"
                      to={createPathFor(variation)}
                      variant="subtle"
                    >
                      {displayString('page.contestTypes.tileCreate')}
                    </LinkButton>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}
        <div className="mt-auto pt-1">
          <LinkButton data-testid={`${testId}-create-${featured.templateKey}`} size="sm" to={createPathFor(featured)}>
            {displayString('page.contestTypes.tileCreateThisContest')}
          </LinkButton>
        </div>
      </div>
    </Tile>
  );
}
