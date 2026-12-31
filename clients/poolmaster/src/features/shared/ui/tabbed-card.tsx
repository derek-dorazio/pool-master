import type { ReactNode } from "react";
import { PageTabs } from "./page-tabs";
import { Tabs, TabsContentFrame } from "./tabs";
import { PanelCard, Tile } from "./tile";

export type TabbedCardTab = {
  label: string;
  value: string;
  testId?: string;
  /** The view's body, drawn with the card's padding. */
  content: ReactNode;
};

/**
 * A card whose views switch by quiet underlined `PageTabs` along its top, such as Sign in /
 * Create account. Only the open view is drawn. It has the one 8px content corner;
 * `PanelTabbedCard` is the same card as a panel that stands apart from the page.
 *
 * - Props that matter: `tabs`, `value`, `onValueChange`. `PanelTabbedCard` is the same card as a
 *   panel that stands apart from the page.
 */
export function TabbedCard(props: TabbedCardProps) {
  return (
    <Tile data-testid={props.testId} padding="none">
      <TabbedCardViews {...props} />
    </Tile>
  );
}

/** A `TabbedCard` drawn as a `PanelCard`, with the panel corner (rules/ux-rules.md names where). */
export function PanelTabbedCard(props: TabbedCardProps) {
  return (
    <PanelCard data-testid={props.testId} padding="none">
      <TabbedCardViews {...props} />
    </PanelCard>
  );
}

type TabbedCardProps = {
  "aria-label": string;
  onValueChange: (value: string) => void;
  tabs: readonly TabbedCardTab[];
  testId?: string;
  value: string;
};

function TabbedCardViews({ "aria-label": ariaLabel, onValueChange, tabs, value }: TabbedCardProps) {
  return (
    <Tabs onValueChange={onValueChange} value={value}>
      <div className="border-b border-border px-4 sm:px-6">
        <PageTabs
          aria-label={ariaLabel}
          items={tabs.map(({ label, testId: tabTestId, value: tabValue }) => ({ label, testId: tabTestId, value: tabValue }))}
          variant="state"
        />
      </div>
      {tabs.map((tab) => (
        <TabsContentFrame className="p-4 focus-visible:outline-none sm:p-6" key={tab.value} value={tab.value}>
          {tab.content}
        </TabsContentFrame>
      ))}
    </Tabs>
  );
}
