import { PRODUCT_NAME, PRODUCT_TAGLINE } from "@poolmaster/contract";
import { displayString } from "@poolmaster/contract/display-strings";
import type { ReactNode } from "react";
import { Link, type LinkProps } from "react-router";
import { LeagueChooser, type LeagueChooserProps } from "./league-chooser";
import { StatusBadge } from "./status-badge";
import { Text } from "./text";
import { TextLink } from "./text-link";

/** A link the frame draws: its words, where it goes, and its test id. */
export type AppFrameLink = { label: string; to: LinkProps["to"]; testId: string };

export type AppFrameProps = {
  /** Where the brand goes: the landing address. */
  home: LinkProps["to"];
  /** The league chooser's data. Left out where there is no league to choose: a signed-out visitor, a root admin in Manage. */
  chooser?: LeagueChooserProps;
  /** The end of the bar: a signed-out visitor's links, or the account menu of someone signed in. Never both. */
  end: { links: readonly AppFrameLink[]; account?: undefined } | { account: ReactNode; links?: undefined };
  /** The navigation under the bar, drawn by the shell. */
  navigation: ReactNode;
  /** The links at the foot of every page. */
  footerLinks: readonly AppFrameLink[];
  /** The page. */
  children: ReactNode;
};

/** The page's content, which the skip link moves to. */
const CONTENT_ID = "app-frame-content";

/**
 * The frame every screen sits in: the navy app bar (the brand, the league chooser, the account
 * menu or a signed-out visitor's links), the navigation under it, the page, and the footer.
 *
 * Use it for: the app shell, once.
 *
 * Do not use it for: a page's own layout (`Page` and its templates), or a public page whose
 * built shell is its own.
 *
 * - Props that matter: `home`, `chooser` (the `LeagueChooser`'s data, or left out), `end`
 *   (`links` or `account`), `footerLinks`, and three regions as nodes: `account` inside `end`,
 *   `navigation`, and `children` for the page. Everything else is words and addresses.
 * - It owns the landmarks (one `header`, one `main`, one `footer`), the "Skip to content" link a
 *   keyboard user meets first, and the phone arrangement: the brand and the end of the bar share
 *   the first row, and the chooser takes a full row of its own under them. With no chooser there
 *   is no second row.
 */
export function AppFrame({ home, chooser, end, navigation, footerLinks, children }: AppFrameProps) {
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground" data-testid="app-frame">
      {/* The press moves the keyboard to the page itself. It does not follow the link, so the address, Back and a form's unsaved-changes guard are left alone. */}
      <a
        className="sr-only rounded-md bg-primary text-sm font-semibold text-primary-foreground focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:px-4 focus:py-2 focus-ring"
        data-testid="app-frame-skip"
        href={`#${CONTENT_ID}`}
        onClick={(event) => {
          event.preventDefault();
          document.getElementById(CONTENT_ID)?.focus();
        }}
      >
        {displayString("page.appShell.appFrameSkipToContent")}
      </a>
      <header className="border-b-4 border-primary bg-surface-inverse text-on-inverse shadow-lg" data-surface="inverse">
        <div className="mx-auto grid max-w-6xl grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-3 px-4 py-4 sm:px-6 sm:py-5 lg:flex lg:justify-between">
          <div className="flex min-w-0 flex-1 items-center gap-5 max-lg:contents">
            {/* The brand goes home (#1395), so every page has a way back there. */}
            <Link aria-label={displayString("page.appShell.appShellHome")} className="group block min-w-0 space-y-1 rounded-sm focus-ring" data-testid="app-shell-home" to={home}>
              <span className="hidden sm:inline">
                <StatusBadge tone="brandTagline">{PRODUCT_TAGLINE}</StatusBadge>
              </span>
              <Text as="div" hoverTone="accent" variant="wordmark">{PRODUCT_NAME}</Text>
            </Link>
            {chooser ? (
              // Its own full-width row on a phone, so the bar never runs wider than the screen.
              <div className="col-span-2 w-full min-w-0 lg:max-w-[34rem] lg:flex-1" data-testid="app-frame-chooser">
                <LeagueChooser {...chooser} />
              </div>
            ) : null}
          </div>
          <div className="col-start-2 row-start-1 flex items-center justify-end gap-3" data-testid="app-frame-end">
            {end.links !== undefined
              ? end.links.map((link) => (
                <Text asChild hoverTone="accent" key={link.testId} variant="nav">
                  <Link className="rounded-sm focus-ring" data-testid={link.testId} to={link.to}>{link.label}</Link>
                </Text>
              ))
              : end.account}
          </div>
        </div>
      </header>

      {navigation}

      <div className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6 sm:py-10" data-testid="app-frame-page">
        <main className="outline-none" id={CONTENT_ID} tabIndex={-1}>{children}</main>
      </div>

      <footer className="border-t border-border">
        <Text as="div" variant="meta">
          <div className="mx-auto flex max-w-6xl flex-wrap gap-4 px-4 py-6 sm:px-6">
            {footerLinks.map((link) => <TextLink key={link.testId} testId={link.testId} to={link.to}>{link.label}</TextLink>)}
          </div>
        </Text>
      </footer>
    </div>
  );
}
