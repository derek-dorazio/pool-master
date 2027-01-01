import { displayString } from '@poolmaster/contract/display-strings';
import { Check, X } from "lucide-react";
import type { ReactNode } from "react";
import type { AsOf } from "@/lib/timed-read";
import { cn } from "./class-names";
import { Text, type TextProps } from "./text";
import { TimeUntil } from "./time-until";

/** One requirement and whether it is met. */
export type CheckItem = {
  id: string;
  label: string;
  isMet: boolean;
  /** A moment the label ends by counting to in days: "Entries close" + "in 6 days". The whole line goes once it has passed. */
  until?: { at: string; asOf: AsOf };
  testId?: string;
};

/** What the list sits on: a normal card, or a navy panel. */
export type CheckListSurface = "default" | "inverse";

export type CheckListProps = {
  items: readonly CheckItem[];
  surface?: CheckListSurface;
  testId?: string;
};

/** A met item's filled check: the brand fill, on a card and on a navy panel alike. */
const MET_MARK = "bg-primary text-primary-foreground";

/** A missing item's outlined cross, in the surface's full-contrast text colour. */
const UNMET_MARK: Record<CheckListSurface, string> = {
  default: "border-[1.5px] border-current text-foreground",
  inverse: "border-[1.5px] border-current text-on-inverse",
};

/** Done items dim; missing ones stay at full contrast. */
const LABEL_TONE: Record<CheckListSurface, { met: TextProps["tone"]; unmet: TextProps["tone"] }> = {
  default: { met: "muted", unmet: "default" },
  inverse: { met: "onInverseMuted", unmet: "onInverse" },
};

/** One line: its mark and its words. */
function CheckLine({ children, item, surface }: { children: ReactNode; item: CheckItem; surface: CheckListSurface }) {
  return (
    <li className="flex items-center gap-2" data-met={item.isMet} data-testid={item.testId}>
      <span
        aria-hidden
        className={cn(
          "inline-grid size-[18px] shrink-0 place-items-center rounded-full",
          item.isMet ? MET_MARK : UNMET_MARK[surface],
        )}
      >
        {item.isMet ? <Check size={12} strokeWidth={3} /> : <X size={11} strokeWidth={3} />}
      </span>
      <Text tone={item.isMet ? LABEL_TONE[surface].met : LABEL_TONE[surface].unmet}>
        <span className="sr-only">{item.isMet ? displayString('page.shared.checkListDone') : displayString('page.shared.checkListMissing')}</span>
        {children}
      </Text>
    </li>
  );
}

/**
 * Requirements, one per line: what is still missing first, at full contrast behind an outlined
 * cross, then what is done, dimmed behind a filled check. A contest's readiness to open, a
 * setup's checks, a plan's limits. Each item keeps its order within its group.
 *
 * - Props that matter: `items` (`label`, `isMet`, `until` for a line that ends with a time); `surface="inverse"` on a navy panel.
 */
export function CheckList({ items, surface = "default", testId }: CheckListProps) {
  const ordered = [...items.filter((item) => !item.isMet), ...items.filter((item) => item.isMet)];
  return (
    <ul className="m-0 grid list-none gap-1.5 p-0" data-testid={testId}>
      {ordered.map((item) => (item.until ? (
        <TimeUntil
          around={(time) => <CheckLine item={item} surface={surface}>{time}</CheckLine>}
          asOf={item.until.asOf}
          form="days"
          key={item.id}
          label={item.label}
          until={item.until.at}
        />
      ) : <CheckLine item={item} key={item.id} surface={surface}>{item.label}</CheckLine>))}
    </ul>
  );
}
