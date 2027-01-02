import { displayString } from '@poolmaster/contract/display-strings';
import { formatContestTypeName } from '@poolmaster/contract';
import { contestTypeRow } from '@/features/contests/contest-type-table';
import { actionOf, Eyebrow, SectionRow, SectionRows, Stack, Text, Tile } from '@/features/shared/ui';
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
    <Tile
      data-testid={`${testId}-${featured.templateKey}`}
      eyebrow={{ icon: contestTypeRow(tile.contestType).icon, words: formatContestTypeName(tile.contestType) }}
      foot={actionOf.create({ label: displayString('page.contestTypes.tileCreateThisContest'), testId: `${testId}-create-${featured.templateKey}`, to: createPathFor(featured) })}
      padding="sm"
      title={featured.name}
      titleIn="group"
    >
      <Stack>
        <Text as="p" variant="meta">{featured.description}</Text>
        {variations.length ? (
          <Stack gap="tight" testId={`${testId}-${featured.templateKey}-variations`}>
            <Eyebrow tone="muted">{displayString('page.contestTypes.tileAlsoTry')}</Eyebrow>
            <SectionRows>
              {variations.map((variation) => (
                <SectionRow
                  actions={actionOf.create({ label: displayString('page.contestTypes.tileCreate'), testId: `${testId}-create-${variation.templateKey}`, to: createPathFor(variation) })}
                  help={{ label: displayString('page.contestTypes.tileHowItWorks', { name: variation.name }), testId: `${testId}-${variation.templateKey}-help`, text: variation.description }}
                  key={variation.id}
                  name={variation.name}
                />
              ))}
            </SectionRows>
          </Stack>
        ) : null}
      </Stack>
    </Tile>
  );
}
