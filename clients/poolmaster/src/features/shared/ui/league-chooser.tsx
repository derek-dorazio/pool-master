import * as RadixMenu from "@radix-ui/react-dropdown-menu";
import type { LeagueIconKey } from "@poolmaster/contract";
import { displayString } from "@poolmaster/contract/display-strings";
import { Check, ChevronDown, LogIn, Plus, type LucideIcon } from "lucide-react";
import { Link, type LinkProps } from "react-router";
import { ActionData } from "./action-data";
import { cn } from "./class-names";
import { DropdownMenu } from "./dropdown-menu";
import { LeagueIcon } from "./league-icon";
import { Text } from "./text";

/** One league the viewer can go to, as the API offers it. */
export type LeagueChooserRow = {
  /** Names the row's test id; the league's code. */
  id: string;
  name: string;
  /** The league's home. Choosing a league is a link, so a new tab and the keyboard work as for any other. */
  to: LinkProps["to"];
  /** The league the address names. */
  isCurrent: boolean;
  /** The fact the API gives: the viewer runs this league. */
  isCommissioner: boolean;
  /** Words for a league that is not active, as the caller reads its status. Such a row reads quieter and is still a real choice. */
  quietNote: string | null;
  iconKey?: LeagueIconKey;
};

export type LeagueChooserProps = {
  /** The league the screen is about, which the control names. It need not be among the rows: a league no longer offered still opens. Null where the address names none. */
  current: { name: string; iconKey?: LeagueIconKey } | null;
  rows: readonly LeagueChooserRow[];
  /** Join another league, made with `actionOf`: a place to go, or a dialog the shell opens. */
  join: ActionData;
  /** Create league, made with `actionOf`. */
  create: ActionData;
  testId: string;
};

const ROW = "flex min-h-11 min-w-0 cursor-pointer select-none items-center gap-2.5 rounded-md px-2.5 py-2 text-sm text-foreground outline-none transition-colors data-[highlighted]:bg-muted";
const ICON_SQUARE = "flex h-8 w-8 flex-none items-center justify-center rounded-md";

/** The line under a league's name. Never its code (rules/ux-rules.md §12). */
function detailOf(row: LeagueChooserRow): string | null {
  if (row.quietNote !== null) return row.quietNote;
  return row.isCommissioner ? displayString("page.appShell.leagueSelectorCommissioner") : null;
}

/**
 * The league chooser in the app bar: which league the whole screen is about, and the way to
 * another of the viewer's. A squared control whose width never follows the league's name (a long
 * name ends in an ellipsis on the control and is read out whole), opening the viewer's leagues
 * with the current one checked, then Join another league and Create league.
 *
 * Use it for: the app bar's one chooser, drawn by the app frame (`AppFrame`'s `chooser`).
 *
 * Do not use it for: choosing which record a page or a list shows (`FilterPicker`), a short list
 * of actions (`DropdownMenu`), or moving between a league's pages (`NavigationBar`).
 *
 * - Props that matter: `rows`, each a link to its league with `isCurrent` on the one the address
 *   names; `join` and `create`, made with `actionOf`. It takes data only: no handler for a
 *   choice, no class.
 * - In the list a name wraps and is never cut short; a long list scrolls inside itself and the
 *   two actions stay in view under it.
 */
export function LeagueChooser({ current, rows, join, create, testId }: LeagueChooserProps) {
  const checked = rows.find((row) => row.isCurrent) ?? null;
  const league = displayString("page.appShell.leagueSelectorLeague");
  const shownName = current?.name ?? displayString("page.appShell.leagueSelectorSelectLeague");

  return (
    <DropdownMenu>
      <RadixMenu.Trigger
        // The whole name is spoken, however short the bar cuts it.
        aria-label={`${league}: ${shownName}`}
        className="flex h-12 w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-md border border-inverse-border bg-on-inverse-subtle px-3.5 text-left text-on-inverse outline-none transition hover:bg-on-inverse-hover focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-on-inverse-hover"
        data-testid={`${testId}-toggle`}
      >
        <span className="flex h-7 w-7 flex-none items-center justify-center rounded-md bg-primary text-primary-foreground">
          <LeagueIcon iconKey={current?.iconKey} size="sm" />
        </span>
        <Text variant="displayLabel">{league}</Text>
        <span className="flex min-w-0 flex-1">
          <Text size="base" truncate variant="display">{shownName}</Text>
        </span>
        <ChevronDown aria-hidden="true" className="h-4 w-4 flex-none opacity-70" strokeWidth={2.5} />
      </RadixMenu.Trigger>

      <RadixMenu.Portal>
        <RadixMenu.Content
          align="start"
          className="z-50 flex max-h-[min(60dvh,var(--radix-dropdown-menu-content-available-height))] w-72 max-w-[calc(100vw-2rem)] flex-col rounded-lg border border-border bg-popover p-1.5 text-popover-foreground shadow-lg max-sm:w-[calc(100vw-2rem)]"
          collisionPadding={16}
          data-testid={`${testId}-menu`}
          sideOffset={8}
        >
          {rows.length > 0 ? (
            <>
              <RadixMenu.Label className="flex-none px-2.5 pb-1.5 pt-2 font-display text-xs font-bold uppercase tracking-label text-label">
                {displayString("page.appShell.leagueSelectorYourLeagues")}
              </RadixMenu.Label>
              {/* The leagues scroll inside the list; the two actions under them never scroll away. */}
              <RadixMenu.RadioGroup className="grid min-h-0 flex-1 gap-0.5 overflow-y-auto" data-testid={`${testId}-leagues`} value={checked?.id ?? ""}>
                {rows.map((row) => {
                  const detail = detailOf(row);
                  return (
                    <RadixMenu.RadioItem
                      asChild
                      className={cn(ROW, row.isCurrent && "bg-muted shadow-[inset_3px_0_0_var(--surface-selected)]")}
                      data-testid={`${testId}-option-${row.id}`}
                      key={row.id}
                      value={row.id}
                    >
                      <Link to={row.to}>
                        <span className={cn(ICON_SQUARE, row.isCurrent ? "bg-primary text-primary-foreground" : "bg-muted text-foreground")}>
                          <LeagueIcon iconKey={row.iconKey} size="sm" />
                        </span>
                        <span className="block min-w-0 flex-1">
                          {/* Quieter, and still dark enough to read: a league that is not active can be chosen. */}
                          <span className={cn("block break-words font-semibold", row.quietNote !== null && "text-muted-foreground")}>{row.name}</span>
                          {detail ? <span className="block text-xs text-muted-foreground">{detail}</span> : null}
                        </span>
                        {row.isCurrent ? <Check aria-hidden="true" className="ml-auto h-4 w-4 flex-none text-selected" data-testid="league-chooser-check" strokeWidth={3} /> : null}
                      </Link>
                    </RadixMenu.RadioItem>
                  );
                })}
              </RadixMenu.RadioGroup>
              <RadixMenu.Separator className="mx-0.5 my-1 h-px flex-none bg-border" />
            </>
          ) : null}
          <ChooserAction action={join} icon={LogIn} testId={`${testId}-join`} />
          <ChooserAction action={create} icon={Plus} testId={`${testId}-create`} />
        </RadixMenu.Content>
      </RadixMenu.Portal>
    </DropdownMenu>
  );
}

/** One of the two actions under the leagues: a link where the action has a place, a press where the shell opens something. */
function ChooserAction({ action, icon: ActionIcon, testId }: { action: ActionData; icon: LucideIcon; testId: string }) {
  const { label, menu } = ActionData.drawnOf(action);
  const drawn = (
    <>
      <span className={cn(ICON_SQUARE, "border border-dashed border-muted-foreground")}>
        <ActionIcon aria-hidden="true" className="h-4 w-4 text-muted-foreground" />
      </span>
      <span className="block min-w-0 flex-1 font-semibold">{label}</span>
    </>
  );
  if ("to" in menu) {
    return (
      <RadixMenu.Item asChild className={cn(ROW, "flex-none")} data-testid={testId}>
        <Link state={menu.state} to={menu.to}>{drawn}</Link>
      </RadixMenu.Item>
    );
  }
  // An action that writes has no place in a chooser, so nothing is drawn for one.
  if (!("onSelect" in menu)) return null;
  return <RadixMenu.Item className={cn(ROW, "flex-none")} data-testid={testId} onSelect={menu.onSelect}>{drawn}</RadixMenu.Item>;
}
