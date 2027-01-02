# PoolMaster — UX Rules

These rules guide first-draft UX decisions for the PoolMaster web app.

They exist so frontend implementation uses standard, conventional UX patterns by
default instead of improvising layout, control hierarchy, state communication,
or status treatments slice by slice.

This file should evolve as PoolMaster-specific product decisions are reviewed
and refined.

This file says which pattern a situation calls for. What each shared piece is for, when to use
it and when not are in its inventory entry, and the props that matter in the comments on the
component (`rules/react-ui-rules.md` §5 *The Shared Layer: Where A Piece Is Described*;
`npm run gallery:inventory` prints the entries); the rules here name a piece and leave its
details there (#1615, #4253).

## Source Bias

PoolMaster should prioritize consumer-product UX conventions over enterprise
business-app defaults.

Reference influences for these rules:

- shadcn/ui composition patterns
- Radix primitives interaction and accessibility conventions
- Material UI / Material Design control hierarchy and state conventions

Use those conventions as the starting point, but bias toward a consumer app:

- identity-rich surfaces
- clear empty states
- lighter, more welcoming navigation
- less dense enterprise-style controls
- cards, sections, and guided flows before admin-style tables where possible

## 1. Default UX Behavior For First Drafts

- Use standard web UX conventions unless an active plan says otherwise.
- UX proposals must be grounded in current product truth before they are
  grounded in visual precedent.
- Do not treat archived screens, old wireframes, or broad API capability as
  proof that a field or control belongs in the current feature.
- Prefer familiar layout, button placement, navigation, and state treatments
  over clever or novel interaction patterns.
- When product intent is clear but micro-UX details are not, choose the most
  conventional first draft and surface the assumption in the implementation
  summary.
- Ask follow-up questions only when the UX choice would materially affect
  architecture, data model, or the user journey.

## 2. Action Hierarchy

- Each surface should have one clear primary action.
- On a phone the one primary action is always in reach: where it can scroll out of view, the
  page's template shows it in the sticky bar, and a page never adds the bar itself.
- Secondary actions should be visually quieter than the primary action.
- Destructive actions must be visually distinct from ordinary secondary actions.
- Follow a conventional hierarchy similar to Material-style button treatment:
  - primary action = strongest emphasis
  - secondary supporting action = outline/subtle emphasis
  - tertiary action = text-style or quiet action
- Button labels should use clear verbs:
  - `Create league`
  - `Join league`
  - `Log out`
- Avoid ambiguous labels like:
  - `Continue`
  - `Submit`
  - `Save changes`
  unless the surrounding context makes the action completely obvious.

## 3. Placement And Layout Conventions

- Keep header controls concise and scannable.
- Compact header controls should prioritize identity first:
  - league avatar/icon
  - league name
- Menus should contain quick actions or quick switching, not miniature pages.
- Dialogs should stay focused on a single task with clear primary and secondary
  actions.
- **Save, Submit and Cancel** (#3452, owner 2026-12-16 and 2026-12-30). One
  behaviour on every member and commissioner screen, for a button on a page
  as for a dialog. It is the shared write action's, never wired by a screen
  (`react-ui-rules.md` §4 *Writes*).
  - **Save saves and says so.** No "are you sure?" first. A short toast
    confirms it. A page that stays open turns its Save off until something
    changes again; a dialog closes; a form page goes back to where it was
    opened from.
  - **A failure shows in place**: in the dialog, or above the page's buttons.
    Nothing closes and nothing typed is lost.
  - **Submit asks "are you sure?" only when the action is hard to reverse**.
    The action asks: the question is `asks` on its write's definition and the
    button draws it, never a dialog the page opens. Mostly commissioner and root admin actions that
    commit something for others (opening a contest to the league). Never for
    what a person can change or take back later, so not for a member's entry.
  - **Cancel leaves without writing.**
  - **A pick that saves as it is tapped** shows a quiet "Saved" line beside the
    picks, not a toast for each tap. A toast comes on Submit, and when a change
    turns a submitted entry back into a draft. The line is the shared `SavedLine`
    (`PicksSavedLine` where the picks are `PickChoice`s), in the picks section's title row.
    A refused pick goes back, and the app-level message names the pick and why. A tiebreaker or name saved with the
    card's Save button on an entry that stays submitted is a Save, and shows
    its toast.
- **Dialogs and save feedback** (#1599). Every dialog is one of three shared
  types, never a hand-built `Modal`:
  - **`FormDialog`** for a quick edit or create started from a list or a button
    (when a form is a dialog and when a page is `react-ui-rules.md` §5 *A Page Is Made Of
    Shared Pieces; A Gap Is Raised, Never Built In Place*; `FormModal` is the frame before
    it, leaving as its callers move, #4236, and nothing new uses it); **the question an
    action asks**, which the button draws from `asks` on the write's definition, danger toned
    when the action destroys or removes, and a page opens no confirm dialog of its own;
    **`ReadOnlyDetailModal`** to look only. Choosing from a list is an
    approved picker pattern too: its shared template returns with its first
    caller (it left with its last one, the field's add-participants dialog,
    #3290).
  - A successful save closes the dialog, the page shows the new value (the
    reads it changed are filled from the save's answer or read again, no
    reload), and a short toast confirms it ("Profile saved"). No green success
    box on the page or in the dialog.
  - The exception is a result the person must use next, such as an invite whose
    email could not be sent: it stays on the page as a `Notice` (info or
    warning) or a row with a `CopyButton`, never a green box.
  - A failure stays inside the dialog as a red `Notice` at the top of the form,
    which takes the keyboard and comes into view, and the dialog stays open.
    (A `FormModal` not yet moved still shows it above the buttons.)
  - **Save is off until something has changed** on a form that edits, so the
    button says whether there is anything to save; any change turns it on,
    right or wrong, and the check is on the press. A form that creates has its
    button on from the start. Cancel, the X and Escape are never off. Leaving
    with changes asks first (owner, 2026-12-30, #3260). The shared form does
    all of it; a screen wires none.
  - No description line under a dialog's title unless it says what will happen
    ("Sam Lee will no longer be an owner of Incubus").
  - The dialog frame is private to `shared/ui`'s dialog types (#3163): feature
    code has no raw `Modal` to import, and does not draw Radix's dialog itself.
- **Settings sections** (#1597; owner 2026-12-30, #3260). A group of settings is a tab with
  one form page and one Save, not a card whose Edit opens a dialog (`react-ui-rules.md` §5 *A Page Is Made Of Shared Pieces; A Gap Is Raised, Never Built In Place*).
  What stays: a setting that takes effect the moment it is flipped, such as an email
  notification, is a `Switch` in a `SectionRow`, with no Save. The `Switch` saves the flip,
  says a quiet "Saved" beside itself and, refused, goes back and says why in the app-level
  message (#4254). How a group or a row works sits behind a (?) `HelpTip`, never as a
  sentence. Destructive rows go in a `SectionCard` with `tone="danger"`, last, each asking
  first.
- Do not overload compact selector rows with extra icons or multiple competing
  status indicators when space is tight.
- In constrained navigation components, use subtle visual treatment for status:
  - muted tone
  - background shading
  - text treatment
  - small status copy only when space allows
- Richer status presentation belongs on larger surfaces such as:
  - grid cards
  - list tiles
  - settings/manage pages
  - full league detail/home panels
- Labels beside values, facts, checks and tables each have one shared part:
  - **`FactList`** for label/value pairs about one thing: an entry's status
    facts, a peek card, a plan's usage, a pick's breakdown. `inline` (label
    left, value right) by default, `inset` under a row that opened it,
    `columns` for a few side-by-side facts that stack on a phone.
  - **`MetricGrid`** for a page's few headline numbers as big-figure tiles.
  - **`StatStrip`** for a pick screen's progress: one line of two or three
    labelled numbers under the entry header, never tiles or helper text.
  - **`SimpleTable`** (or `DataGrid` with search or sorting) when each row is
    a thing of its own with several columns, such as an entry's picks.
  - **`CheckList`** for requirements met or not: what is missing first at
    full contrast, then what is done, dimmed.
  - **`StageTrack`** for where something is in a fixed run of stages, such as
    a contest's Set up › Open › Live › Final: done stages green with a check,
    the current one gold and numbered. A status badge for the same thing names
    the same stage.
  Never a hand-built `<dl>`, a check/cross `<ul>` or a `grid-cols-[…]` table.
- Prefer card/list/tile layouts for consumer league browsing before reaching
  for tables. A list that can run to hundreds of rows (teams, owners, standings)
  is the exception: §12 rule 7.
- A page opens at the top: the app shell does it (`useOpenAtTop`), so a page
  never resets the scroll itself. Back returns to where the person was, which is
  the browser's own work. A filter, sort or opened row that only changes the
  address's search params stays put.
- Every page works in a phone's browser at 320px wide (iOS Safari and Android
  Chrome; there is no native app yet). No page may be wider than the screen:
  a row of controls wraps or scrolls inside its own box, and a wide table
  scrolls inside its own box rather than widening the page. Shared pieces carry
  the phone sizing, so a feature rarely needs its own: form fields are 16px on
  phones (iOS Safari zooms in on anything smaller), cards and the page shell
  use less padding below `sm`, and dialogs size to `dvh`, not `vh`. Text
  links (the `link` button, breadcrumbs, section footer links, the footer,
  sortable column headers) are 44px tall below `sm` and checkboxes 24px; a
  `Switch` is drawn 24px tall and takes a press within 44px; a board's cells (`BoardCell`)
  are smaller, so the whole board fits a phone; words that
  open a page are a `TextLink`, which takes a press within 44px without
  spreading the rows around it (#930, #4251). A checkbox sits
  inside its `<label>` with its text, so the whole label carries the tap (a
  checkbox input can draw no larger hit area of its own).
  `phone-layout.e2e.ts` checks the main commissioner path at 390px, and the
  league home and Create contest at 320px.

## 4. Active And Inactive State Rules

- Distinguish clearly between:
  - inaccessible
  - inactive
  - empty
  - loading
  - error
- If an entity still exists and the user can access it, prefer rendering the
  real page in read-only mode over redirecting to a different page.
- Inactive state should be communicated first at the page level:
  - banner
  - status panel
  - disabled action explanation
- Do not rely on disabled controls alone to communicate inactive state.
- Do not rely on color alone to communicate active/inactive state.
- A control a state rules out is drawn held with the API's reason in view beside it, never
  hidden and never in the page's own words (`react-ui-rules.md` §5 *A Page Is Made Of Shared
  Pieces; A Gap Is Raised, Never Built In Place*).

## 5. Menus, Selectors, And Navigation

- Dropdowns and selectors should optimize for fast recognition and low visual
  noise.
- Compact selector rows should generally show only the minimum identity data:
  - icon/avatar
  - name
- Follow Radix/shadcn menu conventions:
  - grouped actions when categories differ
  - separators when action meaning changes
  - submenus only when clearly necessary
- If a status marker is needed in a compact selector, prefer subtle row-level
  treatment over adding another icon unless the reviewed design explicitly
  chooses otherwise.
- Navigation items should remain stable across states when possible; avoid
  moving controls around between active and inactive pages unless the page model
  truly changes.

### Moving around: one bar, three levels (owner 2026-12-30)

The pieces that draw this are in transition; see `architecture-principles.md` §5 row M.
A page chooses none of it and passes none of it: a new page is one row in the page registry
(`react-ui-rules.md` §3 *Route Constants Clarification*), its mode's menu names it by key, and
the app shell draws the bar and rows from the menu and the page on screen. A menu holds no
page's name and no address; it owns its order, its grouping and its own headings.
Where §12 still describes a tab strip inside a page, that is what stands until its page moves,
and nothing new copies it. At phone width a side column of sports and leagues is a grouped
filter picker (`FilterPicker`).

1. **The app bar is on every screen and does not change**: the mark, the league picker and
   the account menu. The league picker is a chooser, not a menu; it is hidden only for a root
   admin in Manage. The account menu is the app's one small menu and shows a down arrow.
2. **Level 1 is one bar in one place, in three modes.** Light, for the league and a
   member's own account (white, navy words),
   Commissioner tools (deep navy, a wrench and the area's name, the way back to the league at
   its start) and Manage (black, a shield and the area's name). The modes look alike in shape
   and lettering and differ in colour, so a person always knows which area they are in. A root
   admin sees only Manage.
3. **Level 2 is the row attached under the bar.** No gap, a lighter shade of the bar's own
   colour, a small pointer under the chosen bar item, and gold under the chosen item of the
   row; a bar item with no row under it carries the gold itself. There is one second level: an area's tools and a page's views are the same thing.
4. **Level 3 is rare.** A slim row attached under level 2 the same way, smaller and plainer.
   Only where a level 2 page has parts of its own, and on a member page only after a UX
   review. Three rows is the limit.
5. **The way back.** A page for one record (an event, a contest, a team) shows the way back
   to its list at the start of its level 2 row, where the way back to the league sits on the
   Commissioner tools bar.
6. **A list of records is never tabs.** Records are data and the list grows: one is chosen
   with the filter picker or opened from its list.
7. **Showing part of one list is a switch, not navigation.** Two to four views of one list or
   of one card's subject, drawn inside
   the list's own title bar, never looking like tabs; the choice is kept in the address and a
   count is given in words.
8. **What is not navigation never looks like it.** No tab look inside a section of a page,
   and chips do not move a person between pages or views. A choice inside a form is a choice
   list.
9. **Each item is a link** inside a navigation landmark with the current page marked, at
   least 44px tall, its words at 4.5:1 on their background. At phone width each row is one
   scrolling row with the way back first; nothing folds into a menu.

## 6. Page-Level State Communication

- Use a page-level message when a whole surface is inactive or read-only: a `Notice`, always the
  page's first section, under its header.
- Use inline helper text when only one section or action group is affected.
- Preserve the main structure of the page when the page is still meaningful in
  read-only mode.
- Read-only state should preserve understanding first, then explain why actions
  are unavailable.
- Error states should explain recovery actions:
  - return to welcome
  - use league selector
  - try again
- A read's loading, error and empty states have one look everywhere: a spinner line (with
  faint placeholder rows for a list), a red line with Try again, and an italic empty line. A
  section's card draws all three from the reads it is given, under a title that stays. A header
  that doesn't depend on the read stays put; a page whose header names the thing being loaded
  is a `Page` given that read, which holds the header's place with a faint placeholder, so only
  the body swaps (#1607, #4242). Every failed read offers Try again, except a failure reading
  again cannot fix, which the shared parts tell by the API's answer: a thing that is not there, is
  not this viewer's to see, or was refused for a reason of its own. The line then says why. A rate
  limit is "not now", so it keeps Try again (`isRefusal`, the same rule a save's "Try again."
  follows). A page about a thing that is not there is a `StatusPage` with one way on. A refresh
  that goes wrong keeps what is on screen, and anything typed in it, under a notice with Try
  again; a refusal takes it away (#4338). A
  button's pending label ("Saving...") is not a page state. The shared parts are `QueryState` and
  the states beside it in `features/shared/ui/read-states.tsx` and `state.tsx`, and
  `poolmaster/no-hand-written-query-states` fails a hand-drawn state in feature code, root
  admin included.

## 7. Forms And Validation

- Show validation close to the field that needs attention.
- Prefer inline validation and clear helper text over vague banner-only errors.
- Pending states must be visible:
  - disabled submit
  - loading text
  - spinner only when it adds value
- Preserve consistent button ordering within the same modal or form pattern.
- For modal tasks, keep the primary action in the predictable confirmation
  position and keep cancellation visually quieter.

Form rules (#1598), for every member and signed-out form:

- Helper text (`FormField helperText`) is one short line about format or
  result ("They get their own link by email."). How a field works goes behind
  a (?) on its label (`FormField help`), never as a sentence on the form.
- An optional field says "(optional)" in its label (`FormField optional`); a
  required field carries no mark.
- Field errors go under the field, including a server refusal that is about
  one field (a taken league web address). A save error is a red `Notice`
  at the top of the form, and the dialog stays open.
- Buttons are the shared `DialogActions` (in `FormDialog`, `ConfirmDialog`) or
  the `FormPage` footer: Cancel, then the action named for what it does
  ("Create league", "Send reset link"). Its pending label reads "Creating...".
- A `FormPage` the API refuses for now says why at the top and again beside its button, in the
  footer and in the phone's bottom bar. A short form (one section of a
  page, `inSection`, with no sections of its own) does not repeat it in its footer, since its top is
  already beside the button; a form with sections does. The frame does it; a page never repeats the reason.
- A placeholder is an example value only ("you@example.com"), never an
  instruction ("Enter your password").
- A page that is only a status (not found, a crash, a dead or expired link,
  the done or confirm step after a link from an email) is the shared
  `StatusPage` (#1600): a symbol, a title, one plain line and one action.
  Not found offers "Go to my leagues" when signed in and "Sign in" when not.
- A league's code is called "League web address" on screen and shows in the
  shared `WebAddressBox`: the full address from the site's own origin, bold
  and underlined, opening in a new tab once the league exists, with Copy.

## 8. Accessibility Expectations

- Do not rely on color alone to signal status or interactivity.
- Keep semantic controls and keyboard accessibility intact.
- The focus ring is one drawing everywhere (#4712): the theme's gold with a thin edge of the surface's
  text colour, for the keyboard only. It is a class in `globals.css` (`focus-ring`, with a form for a
  clipped piece, a gap and a frame) that every shared piece which can take the keyboard carries; a page
  and a piece draw no focus of their own. Its two colours are set for each surface beside its others.
- Icon-only actions require an accessible name.
- Disabled or read-only states should still remain understandable to assistive
  technology users through visible copy and control semantics.

## 9. PoolMaster-Specific UX Guidance So Far

- The product's name on screen, in the browser tab, in every email and in link previews is
  `PRODUCT_NAME` ("Primetime Commissioner"), with `PRODUCT_TAGLINE` under it, both in
  `packages/contract/brand.ts`. Copy reads them rather than typing the name, so a rename
  is one edit; that covers code comments too, which say "the product". `rules:check:brand-copy`
  fails when either string is typed out in tracked source outside `brand.ts`; tests and
  markdown are exempt. A link preview image draws the name into a committed picture, so a rename
  re-renders those (the `update-pictures` skill). `poolmaster` stays the name of code, packages,
  infrastructure and the repository.
- **Repeated words come from one place.** A button or call to action that reads the same on
  several screens comes from its feature's copy file (the event pages' `EVENT_PAGE_ACTIONS`),
  and a loading spot with nothing specific to say uses `LOADING_TEXT` or `LoadingState`'s
  default. Loading text ends in three dots, "Loading members...", never the single "…"
  character. Other screen text stays inline in its component; the site is English only and
  has no translation layer.
- The header league switcher is the only way to move between leagues — there
  is no separate "My Leagues" grid/list page. Keep the switcher compact:
  - league avatar/icon
  - league name
- If commissioner-visible inactive leagues need special treatment in the
  compact selector, start with subtle row styling rather than another status
  icon.
- Richer per-league status (an active/inactive indicator) belongs on
  **League Home** (`/league/:leagueCode`), the league's landing page; the
  league's settings and lifecycle actions belong in Commissioner tools. See §12
  and `requirements/product-requirements/navigation-and-entry-points.md`.
- Member inactive-league experience should emphasize, on League Home itself:
  - same league home
  - read-only state
  - clear explanation
  - `Message commissioner` as the future-oriented next step

## 10. Frontend Persona Requirement

Apply these rules by default when preparing the first implementation draft.

That means:

- make conventional UX choices proactively
- explain important UX assumptions after implementation
- suggest best-practice options when a design detail is still open
- avoid punting ordinary layout and control decisions back to the user unless
  the tradeoff is genuinely product-shaping

For product-manager and UX-design work before implementation:

- verify the active domain/contract inputs first
- prefer current source-of-truth fields over archived design precedent
- if a design review uncovers a stale contract or model signal, surface it as a
  cleanup issue instead of normalizing it into the proposed UX

## 11. What To Avoid By Default

Unless a reviewed product requirement calls for it, avoid these enterprise-leaning
defaults in first drafts:

- dense admin tables as the first representation of consumer-facing content
- icon overload in compact navigation surfaces
- multiple competing primary actions in one panel
- status communicated only through tiny badges with no surrounding explanation
- hiding useful read-only information just because editing is unavailable

## 12. League Pages and Commissioner Tools

Every league-scoped page follows these rules, and so does any later
administration area (root admin included), reusing the same shared components.

1. **Two areas.** The member area is what everyone in a league uses.
   Commissioner tools is a separate area that only commissioners, and root
   admins looking at the league, can open. No commissioner-only control appears
   in the member area: a commissioner acts as a member most of the time.
2. **One league menu.** Member pages share one menu under the app bar (Home,
   Championships, the viewer's own squad by its
   name — **Yours** until they have one — and Members). The app shell draws it
   from the league's menu as the shared `NavigationBar`, and a page
   with views of its own (Championships) shows them as the bar's attached second
   row, never as tabs in the page (#4309). There is
   no Contests item: Home is the league's one list of current contests (up to
   three hero tiles, then More contests, where a contest gone final stays for
   three days) and a contest's pages keep Home lit; finished contests are My
   team's Past contests (#1763). Home lists contests and next steps, and no cup,
   trophy or championship content: those are on the Championships pages.
   A live entry's place comes only from its contest's own leaderboard (a live hero
   shows the top of it): a list of contests or entries says Live and the week to
   pick, never a place (#4166).
   Commissioners also see a
   Commissioner tools button at its right end. The league selector stays in the
   app bar. An administration area replaces the league menu with its own frame.
   How the areas and their levels are drawn is §5 *Moving around: one bar, three levels*;
   all three are drawn that way, by the app shell from one menu per mode.
   Commissioner tools is the bar in its navy mode: the way back to the league
   first, then Settings, Members, Invites and Contests; Settings opens its own
   pages (General, Championships, Event emails, Plan, League status) as the second row, and a
   managed team or contest has its way back to its list there. Manage, the
   root admin area, is the bar in its black mode, with no way out: Findings ·
   Sports · Customers · Settings, with Findings its landing page, the root
   admin's start (#3308). Sports opens Sport leagues, Profiles and Championship
   years as its second row; Customers opens Leagues and Users; Settings opens
   Providers, Notifications, Plans, Pricing and Activity, each at its own
   address. A Manage page draws no breadcrumb trail: the lit items say where
   it is, and a record page's way back is first in the second row. The Findings item
   carries the API's count of findings that need an action
   (`countProviderSyncFindings`), never a count the web works out. Findings'
   second row is Open, the findings that need an action as the API marks them,
   errors first in the API's order, Severity and Kind as two columns, the
   information-only ones shown only once asked, and each row closed in the row
   with the actions the API offers, opening the same confirm its dialog does;
   and Starting soon, the start watch (`listUpcomingStarts`) for the next 2 or
   7 days as the API reads them. Its overrides tab joins them with the
   override work.
   A sport league's page under Sports is a record page: its second row is the
   way back to Sports, then its views (Events, Participants, Season,
   Definitions, Contest templates, Activity). An event's page is the same, with its way back to
   its sport league's Events (#1866, #1890). A view carries no count of failed
   jobs: the Activity grid under it shows them.
   Each page in an area opens with one `PageHeader`
   (a `FormPage` brings its own); an entity's landing page shows the entity's
   icon in it. A page never adds a second header or "Back to" link of its own;
   the trail leads back up.
3. **Compact identity, once.** An entity's icon, name and facts appear once, in
   its landing page's `PageHeader`. No page repeats them as an editable detail
   panel, and a code the viewer cannot use (a league code, which members never
   need: they join by invite link) is not shown. Every page opens with the same
   `PageHeader`: an optional breadcrumb line, the title straight on the page with no card, an optional icon, one short fact line, and at most
   two small actions or the page's search at the right. Its status slot holds one
   compact chip (a contest's Live or Final; a count only on the page that lists
   those rows, §15 item 8) at the far
   right of the header's first line, beside the breadcrumb or at the end of the
   title row, and stays on that line on a phone, so it adds no height. No sentence says what
   the page is; a helper line stays only when it states a rule the reader needs.
   A page's views are level 2 of the navigation (§5 *Moving around: one bar, three levels*);
   until that is built they are underlined `PageTabs` on the header's bottom line, with a
   filter that applies to every tab alone at the row's right end. Title, facts
   and tabs fit in about 100px on a desktop and 120px on a phone.
4. **A form is a page or a dialog, by what the person came to do.** Which one is
   `react-ui-rules.md` §5 *A Page Is Made Of Shared Pieces; A Gap Is Raised, Never Built In Place*: a dialog (`FormDialog`) for a quick edit or create started from a list or
   a button, a form page (`FormPage`) for a form the person came to the page to fill in. A
   dialog is opened by a query parameter so Back and links still work; a save closes it and
   confirms with a toast, never a success box. The only other dialogs are the question a
   destructive or irreversible action asks: inactivate, delete, leave, remove.
   A form page's parts are `FormSection`s (`field.section` in a `FormPage`), numbered in
   a filled circle only when the form is a sequence (Create contest), each with its
   how-it-works behind the title's (?). A setup form whose result members see shows it as they will,
   in `HandWiredFormPage`'s `preview` slot under the fields (`MemberPreview` for a
   contest); a pick from a list is selectable `SectionRow`s with "N chosen" in
   the `SectionCard` title's trailing slot, never a raw checkbox list.
5. **One edit for all properties.** An entity's editable properties are edited
   together on one form with one Save, never a dialog per property. That Save is
   one request, so it cannot half apply. **And each setting is changed in one
   place.** One page holds the control, and one group of settings has one such
   page (the championship and the cups are configured on the Championship
   settings page and nowhere else, #4123). Everywhere else that needs it links
   there: a settings row, a setup guide step, a "switched off" note. A second
   switch, or a second form that writes the same setting, is not added for
   convenience. The one exception is an email's "Stop these emails" link, which
   mail clients require.
6. **Danger zone.** Destructive actions sit in their own marked section at the
   bottom of the page that owns them, or on a page of their own (League status) (a `SectionCard` with `tone="danger"` whose
   `SectionRow`s name each action, say what it does in `facts` and hold its
   button in `aside`), each with a confirm step, never beside everyday
   actions. Settings themselves are a tab with one form page and one Save for the
   group (§3 *Settings sections*). There is one
   row list: a settings row is a `SectionRow` too, never a component of its own.
7. **Lists scale.** Member, owner and leaderboard lists have search and filters,
   assuming thousands of rows, and never page: every row shows, and search and filters
   narrow them (the owner, 2026-11-18). A grid's filters and sort live in the page link, so a
   filtered list can be bookmarked or shared (`DataGrid`'s `urlKey`). A list that would be too long to load is bounded by
   what it is for, such as one event or one league, never by a page. A contest leaderboard stays sorted by place, with the viewer's
   entries marked where they fall, and offers a **My entries** switch while the viewer
   has an entry on it: on, the board lists only theirs, each at its real place, with
   search within them, kept in the address as `?mine=1` (a grid's `onlyMine`,
   and `OnlyMineSwitch` where rows open in place). The API answers the switch on every board
   (`mine` on each leaderboard read, #3173); a board whose rows open in place (`EntryRows`) is not a
   `DataGrid`, so the API answers its search too (`search`), while a bracket board's
   search is `DataGrid`'s own; the browser never filters the board's rows otherwise
   (`rules/react-ui-rules.md` §3 *The web never reworks an API answer*). `?entry=<id>` is the
   leaderboard's own state for the entry it has open: the page opens on it (a lineup row expands,
   a squares entry's boxes light up as the viewer's own do, a standings row is highlighted) and
   scrolls to it, and closing it drops `?entry=` from the address by replace. An opened row ends in
   a link to the entry's own page, on every board whose rows open. A bracket is too
   large for a row, so its icon and its `?entry=` go on to the entry's page. Nothing outside the
   board builds `?entry=`: a link to an entry is the entry's own page (the entry page, below in this item). An entry the board doesn't show (unknown, or hidden by `?mine=1`) is ignored;
   before the contest locks only the viewer's own entries open. Any other long ranked list offers a
   way to jump to the viewer's own row (`DataGrid`'s `jumpToRow`). Summary cards show a few rows and link to the full page.
   In a manage list, the row opens the item (`DataGrid`'s `getRowLink`: the whole row
   clicks, its first cell is the link a keyboard reaches, and a › at its right end says so),
   with no per-row Manage or View details button. A row that opens a detail dialog instead
   uses `openRowDialog`, which draws a ⤢ button there; a row never does both. A grid column
   whose meaning isn't plain from its name explains itself in `meta.info`, which the header
   shows behind an (i) after the name, never as text on the page; root admin grids explain
   every column. Quick actions that need no page of their own sit in a `RowActionsMenu`
   ("⋯") in `DataGrid`'s `rowActions` column, pinned to the right edge so a phone
   reaches it without scrolling sideways; its rows are `actionOf` data, and one that saves (`runs`, `remove`, `delete`) takes
   the write a `Button` takes and asks, runs and reports the same way; a destructive one asks
   first (`asks` on its write's definition) and ends with a toast. A row with no quick actions shows no "⋯". An
   action that cannot be used now stays in the menu, muted and never faded, with its reason; the
   keyboard reaches it and it shows the same highlight. When a row's own action takes the row off
   the list, the keyboard goes to the next row's "⋯", else to the one before, else to the list's
   empty words. A row that leaves a section card or an
   `ExpandableRows` list, or by a dialog the page draws, hands it to the
   next or previous row the same way. A button whose own action takes it away (a plan card's
   "Move to Free" becomes "Your plan"), or one gone by the time the dialog it opened closes, hands
   the keyboard to the card or section it stood in, never to another action. The shared pieces do all of this; a page does none. A manage list's
   views (Active / History, Pending / Expired) are the list switch: two to four fixed
   views of one list or one card's subject, drawn with the
   search in one header inside the grid's card (`DataGrid`'s `views`) or in a section's title
   bar (`SectionCard`'s `views`), each with its count where the grid holds every row or
   the API sends one; a longer set, or one that comes from data, is a `FilterPicker`; a filter of
   one view (History's season) sits beside it (`viewFilter`); the page's
   main action stays in its `PageHeader`, and the views are never a second row of
   `PageTabs` under the area's own. A `DataGrid` sorts and filters from its column headers,
   never from boxes under them: the name sorts (ascending, descending, off; one column at a
   time; blanks last), and a funnel opens the column's filter in a popup over the rows with
   Clear, Cancel and Apply. Every column declares what it holds (`meta.type`: text, enum,
   yes/no, number, date, date and time, date range, or the row's name, a status, a figure, a count that opens what it counts or a picked team),
   and the grid supplies the filter, the sort and the cell for that type; a column with no type
   neither sorts nor filters. A column list names kinds and draws nothing: a `cell` of its own on
   a member or commissioner grid is a review finding, and a cell no kind draws is raised as a
   new kind.
   The value is the real one (a number, a stored date), never a string the page formatted. An
   enum column takes its shared enum's order (`meta.type.order`, `domain-model-conventions-rules.md`
   §2): its filter ticks values, matching exactly, and it sorts in that order. Numbers sit
   right-aligned in even-width figures. A date column states its direction (past, future or
   both), which decides its quick list, and its format (month as a word, the default, or as a
   number); dates follow the member's locale, zone and clock, and a date range shows both ends
   with both years. Only a grid pads a date's parts ("Jan 09, 2027"), so its rows line up.
   Anywhere else a date reads as words do, "Jan 9, 2027", and a time names its zone,
   "Jan 9, 2027, 8:00 PM EST". The shared pieces write both; a page formats neither. A line above the grid names each filter in force
   with Clear all filters.
8. **Summary first.** A landing page leads with what needs the member now (the
   next contest to enter, with its cutoff), then live standings, then their own
   squad.
9. **One header per entity's pages.** Pages that show one entity from
   different angles share one header and link `PageTabs` between them,
   not "Back to" and "View" links on each page. A contest's pages share
   `ContestPageFrame`, a `Page` whose title is the contest's name, with the contest's
   status badge in the status slot. It draws no trail: the way back is the
   navigation's second row (#4309), to Home on that contest, scrolled to it and
   tinted (`?focus=`), or to My team's Past contests once it is final, and from
   an entry's page to its contest by name. **A contest has one page, at one address, with no tabs; its view
   follows the stage** (`ContestPage`). While entries are open it is the entry
   list, laid out like the leaderboard: names only, other teams' entries once
   submitted (a draft shows only to its own team), the viewer's own first,
   highlighted, with whether their picks are in, Edit to the pick screen and Withdraw
   (`EntryList`, on the row the leaderboard has); the header counts down to the
   lock. A lineup entry opens
   to its picks on the leaderboard's pick-row grid with the value it was picked
   by beside each, the field's own: its tier, its price (and a line above them says
   what the picks cost of the cap), or nothing for a random draw. Once live or final it
   is the leaderboard: the counting rule ("Best 4 of 6 golfers count") shows once
   in the header, never on each entry, and an opened entry lists every pick, the
   ones outside the count struck through and in italics. A team-picks board's Status
   is a chip, "In" or "Out · <round>" with the round's full name; Wins is a `DetailsPeek` on every
   game played and, for a team still in, its next one; the Upset column shows only
   when the contest has the bonus on, as "+3". Rows open and close with the shared `ExpandableRow`. **On every
   leaderboard each row starts closed, the viewer's own too, and opening one makes the one read
   of that entry's picks** (#4097): the list carries each entry's place and total, a pick'em's
   picks right and a survivor's status and shown pick, so no control opens every row. A contest
   of several events leads an opened row with the entry's place and total in the event shown,
   and a pick'em's or survivor's opens on the week shown, the latest under way until the viewer
   turns to an earlier one. In the entry list too every row starts closed (#4593): the list says whether each
   of the viewer's own entries is submitted, and opening one reads its picks. The old `/leaderboard`
   address redirects to it. **Buttons never land on the contest page**: Make
   your picks, Create another entry (the header's action while more entries are
   allowed, a full-contest notice in its place otherwise), Edit picks and Edit open
   the pick screen, a new entry being created on the way; submitting there
   returns to the contest page. An entry's name changes on its pick screen,
   never by a Rename on the contest page. A contest page shows its way to play
   in words in its fact line with a (?) linking to How to Play opened on it,
   never the raw format codes. A contest page under a league that is not
   the contest's own is replaced with the same page under its own league. Every ranked contest leaderboard is
   one piece, `Leaderboard` in `features/contests/components`: the page makes the
   board's reads and passes them with the contest, the board kind the API sends
   decides the rows, and the page builds no column or note. A new board kind or
   scoring family is a change to that piece; the viewer's own rows, here and in
   cup tables and league home, carry the one `MineMarker` ("Yours"). A squad
   standings table (a cup's, a championship's finish matrix) is a
   `SquadStandingsGrid` in `features/championships` that starts from the shared
   Place, Squad and Points columns. A cup's Points race opens on its standings
   alone, under a picker that changes cup; while the API offers a projection
   (`isProjectionOffered`), the card's switch, "Standings / If it ended now", works
   it out each time the second is chosen and adds that column with the time it was
   worked out. It is read only while the second is chosen, which the address keeps,
   so a reload reads it again; never on a timer. **A team's
   history has one home, under Championships** (#4122): one year of it at
   `/championships/{year}/teams/{teamId}` (its championship and cup places, and its
   contests), and All time at `/history/teams/{teamId}` (trophy case, recurring contests,
   the records it holds, its years). The Teams tab opens on the viewer's own team, and a
   team picker changes the address. Each page makes one read of its own; the picker reads the
   teams' names (`listLeagueSquadNames`), and the year page reads the contests of a place
   once one is picked. Every section always
   shows: one the league's plan or a switch keeps off shows the locked or switched-off
   note its read names (`lockedBy`). A team's own page and My team carry none of it, only
   the "Trophies and history" row that opens All time (`TeamHistoryLink`).

   **An entry has one page, at one address in every state**
   (`/league/{code}/contests/{contest}/entries/{entry}`, `buildLeagueContestEntryPath`), and every
   link to an entry (a row, a receipt, an email, Your entries) is that address, so no sender
   needs to know how far the contest has got. For the slot shown, the page is the pick screen while
   the API says the viewer can still change that slot's picks (`editRefusal` null on the entry's
   slot), else the read-only result: the entry's place and total, then its picks there, live and
   settled (`EntryResultPage`, whose body is `EntryStandingBody` for every contest type). It opens on
   the slot the API names (`shownSlotId`), and the week or event switcher reads another only when it
   is picked. A slot the API lists no results for (`resultSlotIds`) reads no standing: the page says
   why its picks cannot change, in the words of `editRefusal`, and works out neither from a lock or
   a status. Until a slot's picks are revealed another member sees the entry's name and team alone.
   A squares contest has no entry page: its address lands on the contest page's board.

   The pick screen opens on its picks: the entry's status
   is an icon beside its name (`ContestEntryFrame` draws it with
   `EntryStatusPeek`, a `DetailsPeek` whose card holds the status, the contest's
   phase and the entry's dates, §15 *Showing More*), not badges and a details panel above
   the picks, and the entry's name, its tiebreaker and the one Submit for the
   whole entry come after the picks. A game to pick in a pick'em or survivor
   week is a `GameCard`, given what the API says of the game: whether it takes a
   pick, why a side cannot be picked ("Used · Week 11" for a spent survivor team),
   and the outcome once its pick has locked. Each side is the shared `PickChoice`,
   and a read-only line once picks lock. A confidence pool's number stands at the
   end of the picked team's row and saves with the pick; the API gives a game's first
   pick the highest number still free, and exchanges a number chosen with the pick
   that holds it. An
   event's page in Manage is one `EventPageLayout` whatever its sport, laid out as
   a league's: its header (status, dates, venue, sync health, and Release while it
   is a draft), then an Issues section while the API lists an issue, each row
   leading to where it is put right, over the views Field, Slots, Rounds and
   matches, Contests, Activity and Settings. Settings holds its release and ready
   checks, its details with one Edit, and its automatic lifecycle. Its scoring
   family's results panel sits on Rounds and matches.
10. **Actions are named for what they do, never "draft".** "Draft" is a contest
    status and also the snake-draft contest type, so no button or link uses
    it as a verb or noun: **Create contest**, **Save**, **Delete contest**,
    **Open to league**, **Finish setup**. The status label itself stays as
    `enumLabel` gives it. A list row has one action naming the next
    step (Finish setup before a contest opens, Manage after).
11. **Formats and tiers in plain words.** A contest's format is its name
    ("Tiered", from `formatContestTypeName`) and its rules one sentence
    (`formatContestRules`), never raw enums such as `TIERED · STROKE_PLAY`. An
    event's tiers read **Tier 1**, **Tier 2**, … from `tierNumber`, one per
    row with Tier 1 on top.
12. **Contest templates name and sell each contest.** Create contest offers a
    league's contest templates as choices by their own `name` and
    `description`, so both are product copy. A name reads
    `<Format>: <how you pick>, <how it scores>`, the format named as
    `formatContestTypeName` names it ("Tiered: 1 golfer per tier, best 4
    count", "Bracket: full bracket, doubling + upset bonus"), with digits, the
    sport's own noun, under 60 characters and no full stop; a template whose
    coverage is narrower than its format suggests puts its scope after the
    format ("Survivor, playoffs: …").
    The description is one or two plain sentences of at most 220 characters,
    how an entry picks and then how it scores, with no setup words (template,
    preset, config). A template lists the slots of its league's Season shape it
    covers (`ContestConfigTemplateSlot`) and how a contest covers them
    (`coverageMode`: one listed slot, all listed slots of one event, every
    listed slot from a chosen one on, or every listed slot of the whole
    Season), and Create contest offers the templates
    covering a slot the chosen event plays. Every sport league has exactly one
    default for each format (contest type), so setup never starts blank; a
    variation is added only where there is something to vary (an upset bonus,
    where the field has seeds), never for its own sake. Which formats and
    variations to offer a league is guidance, not a rule: the recommendations
    and their reasons are `docs/CONTEST-TEMPLATE-GUIDELINES.md`. A chosen format
    starts on its default (item 19 for how Create contest is laid out). The seeded-template integration test
    checks all of it. The same names and descriptions are the contest types
    menu (#803): the public How to Play page shows each way to play once, as an
    illustrated card, on the first screen (#1701). On a computer the cards sit
    beside a column listing every sport with its count of the contest types the
    page lists with it chosen (ways to play here; #1716), the chosen
    sport opened to its leagues; on a phone the column is one grouped drop-down
    above the cards (`FilterPicker`): every sport, then each sport's leagues under
    its name after a line for the whole sport. Choosing narrows the
    cards to a sport or a league; the heading counts them ("6 ways to play hockey"), the sport's line
    sits behind its (?), and the chosen league's default templates lead the
    cards (#878). How a pool runs is one slim strip of three steps, and Coming
    up follows the cards. A card's line fits two lines on a phone card; its
    sport icons keep to one line and end with "+N"; a commissioner of an active
    league gets "+ Create" on its own row at the card's bottom right. The
    Contest types page switches sport with the same column and drop-down, and has a
    section per active sport league listing every contest type a contest in it
    can start from: its own templates, each format led by its default, and no
    "every event" section, since a contest is always created in a sport league;
    Create from a section starts on that league (#1716). It shows a league's
    full set of contest types all year, whatever events are open now, says so
    in one line ("This is the full set of contests available throughout the
    year."), and every tile links to Create contest on that setup; Create
    contest says which events can take it. Each page has its own read
    (`getHowToPlayCatalog`, `getContestTypesCatalog`), both built by one grouping
    in the API, and shows it as sent (#3977). Every template is one
    sport league's (#1825), seeded by migration: a setup two leagues share, such
    as golf's on the PGA TOUR and the LPGA Tour, is a copy per league, and there
    is no create or copy-from in the UI. An open card
    offers Create contest to a signed-in viewer who runs an active league, on
    the shown league's default (with every sport shown, the most popular sport's
    first league's), asking which league when they run several (#1104). Sports run in the sport
    row's `displayOrder` (`SportDto.displayOrder`, carried on each sport league as
    `sportDisplayOrder`: the major team sports first, cycling and running last), and each sport's leagues
    by their `displayOrder`: major professional leagues first, then the NCAA's.
    A league is named for what it is, the sport included ("NCAA Men's Basketball", never
    "NCAA Division I Men" or the name of its postseason), and that name is the only one screens
    show, so it must say the sport by itself; every seeded league gets a
    `displayOrder` there (the seeded-template integration test checks it); a league's Contest
    types page shows every sport league's tiles, with "Create this contest"
    links for its commissioners. Both read the templates, so a new template or
    sport shows up there with no copy change. The hand-written parts are
    records the typecheck enforces: each sport's picture in
    `illustrations.tsx`, each way to play's picture there and its guide in
    `FORMAT_GUIDES`, and one line per sport (`SPORT_BLURBS`), whose words are
    display strings under `page.contestTypes`. That
    line names the sport's leagues and formats, and nothing fails when it falls
    behind, so a slice that adds a sport, a sport league or a contest template
    rewrites its sport's line in the same PR and reads both pages for that
    sport before review: every league and format it added appears, and the
    line still describes what the sport offers.
13. **One section look.** A section of a page is a `SectionCard`: its title in
    a ruled bar, then rows, padded content or one empty line, then an optional
    footer link (#1561). Four rules hold everywhere:
    - Every section has a title. No untitled cards, and no `Tile` with a
      heading the page wrote.
    - No explanatory sentences in a section's body. An explanation goes in the
      title's `HelpTip` (?), or is removed (§15 *Showing More*).
    - Going to another page is the footer link (blue small caps, an arrow,
      right-aligned), never a button. Buttons only do things: make picks,
      create, save.
    - An empty section shows one short italic line and, if useful, the footer
      link. No button and no second sentence.

    A card in a `Grid` with an action of its own is a `Tile` or a `PanelCard`
    with a `foot` and a `title`, which the card draws; everything else with a
    title is a `SectionCard`. A title without a `foot` does not compile.

    Rows are `SectionRow`s: every row's name and fact line use the same type,
    rows alternate a very light shade and tint on hover. The parts own their
    fonts and colours: a page passes content only, never text size, weight or
    colour classes, and a new look is a variant of the shared part. Long page
    content such as Owners uses the same title as a `bare` section, and a
    danger zone is the same card with `tone="danger"`.

    A section the league's plan doesn't include stays in its place with its
    own title, as a `LockedSection`: a lock, one line naming the lowest plan
    that includes it ("Included with Premium."), and a "See plans" footer link
    to the league's plan page. It is never hidden, and never a sentence on why
    the plan leaves it out.

    The same holds for anything smaller (the owner, 2026-12-28 and 12-29):
    **what the plan leaves out is shown greyed with the plan note, never
    hidden.** One setting inside a form is its usual control, disabled, with the
    note beside it (`PlanNote`). One row stays in its list with the note as its fact. One
    choice in a picker stays in the picker, and choosing it shows the note in
    place of the content: a year picker lists every year of the league's, the
    ones the plan can't show included (#4114). A commissioner's note names the
    lowest plan that includes the thing and links to the plan page; a member's
    says only that it isn't available. The page reads what is locked from the
    API (the league's plan entitlements, or the read's own answer), holds no
    rule of its own about which plan has what, and never asks for the locked
    content. The API still refuses the locked read or write; the greying is not
    the guard. Create contest is the one screen that greys nothing up front and
    answers with the upgrade prompt instead (item 19).

    Data is never a raw `ul`/`li`/`ol` (#1590). Anything that is a row (a
    name, maybe a fact line, a figure or an action: a contest's events, a
    setting with its checkbox, a contest over a limit) is a `SectionRow` in a
    titled `SectionCard`, with `SectionEmpty` when there is none. A few plain lines that are
    not data (rules, consequences, findings) are a `PlainList`. When no slot
    fits, add one to `SectionRow` rather than hand-building a row. A list that
    is not data rows gets a named composite in the feature folder that owns
    the concept, which owns its markup and styles: a plan's features are a
    `FeatureList` (`features/plans`), and one-of-a-kind blocks such as
    the contest type tile and the squares winners are their own
    components. A page never styles around them.

    `npm run rules:check:titled-tiles` finds every `Tile` outside
    `features/shared/ui` that holds its own `Heading`, `Eyebrow`, `SectionTitle`
    or `<h1>`–`<h6>`, except the photo hero: a `PanelCard` with `photo` whose
    content holds the page's level 1 title. Its baseline,
    `scripts/titled-tile-baseline.json`, lists the member and event pages still waiting for their cleanup and only ever
    shrinks; a new titled tile fails. Billing and site admin are not in it.
    Commissioner tools has one exception, `contests/components/lifecycle-panel.tsx`,
    the panel at the top of Manage contest; no other Commissioner
    tools file may be added.

    Pages never draw their own rounded box (#1591). A box that holds content
    is a `SectionCard` (titled) or a `Tile` (untitled), both with the one 8px
    content corner. The only other corner is `PanelCard` (and
    `PanelTabbedCard`), for a panel that stands apart from the content: a navy hero (the league home's `HeroTile`
    and the contest lifecycle panel's), the signed-out home's sign-in card,
    the invite join card (`PublicInviteJoinPage`) and the event pages' own
    panels: the photo hero (a `PanelCard` with `photo`, its title below the
    picture, which `LandingPage` draws) and an event page's offer cards (#1638). The Coming up cards are content, on member pages
    too, and keep the content corner. `Tile` has no corner prop (#3163), so a
    panel is one a reviewer sees by name; a new panel is added to this list in
    the same PR. A box telling the user something
    they must know is a `Notice`, and a clickable box is a `LinkTile`, a `Button`
    or a link row; a yes or no before an action is the question that action asks
    (`asks` on its write's definition), with Cancel and its one action. `npm run rules:check:card-corners` counts `rounded-2xl`,
    `rounded-3xl` and `rounded-4xl` outside `features/shared/ui` and fails on
    any; no list lets a page keep one.

14. **Root admin speaks the domain model.** Manage names things by the model's
    words (Sport league, Event, Field, Participant, Round, Match, Contest
    template), never a sport's member words such as Tournament or Golfer, so one
    page reads the same for every sport. A settings dialog in Manage opens in view
    mode, its settings as facts with Close and Edit, and Edit swaps in the form
    with Cancel and Save (`DetailEditModal`). Every Manage dialog of today does this,
    not only settings: a participant, a contest template, a profile. It is in transition:
    root admin moves onto the form's two frames (`react-ui-rules.md` §5 *A Page Is Made Of Shared Pieces; A Gap Is Raised, Never Built In Place*; `architecture-principles.md`
    §5 row K), so no new `DetailEditModal` is built. The Edit
    button is named for what its form changes ("Change tiebreaker game",
    "Correct seed and rank"), never a bare "Edit": `DetailEditModal` requires
    `editLabel`. Every Manage page explains itself the same way, with the (?)
    after its title: every Manage page uses `ManagePageHeader`, which requires
    `help`, never a plain `PageHeader` with a hand-placed `HelpTip`. The type
    holds the (?) once a page uses it; review holds that every page does. Grid columns
    keep their (i), and a page title names its own tab, never its parent
    menu's. On a grid with an Issues column, Issues comes straight after the
    name, and the name column is pinned so the reference columns are the ones
    that scroll at 1280 wide. What the
    thing itself can do, such as an email's Preview and Send me this email, sits
    between Close and Edit (`viewActions`), never in the form. A thing with
    nothing to change has no Edit. A dialog whose actions each need a line of
    explanation, such as a user's Reset password, Status and Delete, passes
    them as `actions` instead: its view splits into a Details section (the
    facts) and an Actions section, one row per action with a one-line
    description and its button, and a destructive action keeps its own
    `ConfirmDialog` on top. Manage is desktop only for now.
15. **› navigates, ⤢ opens a dialog.** A Manage grid row ends in › when it
    leads to a page of its own (a sport league, an event), and in ⤢ when its
    details open in a dialog over the grid (a participant, a contest template,
    a job). A row never does both.
16. **Results and fields come from the feed; an admin corrects one in place.**
    Every active league gets its data through a provider (a licensed feed, or
    the push provider of loaded documents), so the League and Event pages show
    the fed results, participants and odds. A root admin who fills or corrects a
    fed value on a real event does it where the value is shown, with the shared
    override control, under `domain-model-conventions-rules.md` §17 *A fed value
    and an admin's override*: a round's results as one grid on the event's
    Rounds and results tab, a match's periods and final in its dialog, and a
    participant's results this Season in their dialog, each linking to its
    event. There is no separate result-entry screen and no Tools tab. A
    correction asks for its note and confirms its consequence (item 17); a
    correction on a settled slot settles it again and emails as #3060 does. A
    push league's data arrives as a loaded document, never a roster or result
    paste. A dialog still edits what the feed never sends, such as a
    participant's short name, or a value the platform sets (tier and price). A
    test event takes its results as loaded documents of the test data provider,
    as a push league does.
17. **A root admin confirm says what will happen.** Before an action that changes
    state for others, the `ConfirmDialog` shows the consequence the API sends
    (`service-rules.md` §4 *A root admin action answers its consequence before
    it is taken*), one sentence per action family worded from display strings: "3
    contests go live and 41 members are emailed", never "This will change the
    status". A consequence that depends on what the admin entered is fetched from
    its preview when they reach the confirm step. The screen counts nothing and
    adds no clause of its own; a fact the sentence needs and the answer lacks is
    asked of the API. An action with no consequence yet keeps its current text
    until its family gains one.
18. **Where a value came from has three words.** The API sends three codes per
    value and the screen words each from display strings: its source
    (`FactSource`, which lands with #3281: FEED is **Feed**, SYSTEM is **Calculated**, ADMIN is
    **Admin**), the kind of an admin value (FILL is **Fill**, CORRECTION is
    **Correction**), and the override's status (a kept override shows **Kept**, a
    badge of its own). A screen never folds two codes into one word, and never
    invents another source word: "Set by: Auto", "Status set: By its games" and
    "Chosen: By the rule" give way to these words as each screen gets the shared
    override control. "Release: Auto / Manual" is a setting, not a source, and
    stays.
19. **Create contest is a list, then one event's Set up page.** The list
    (`contests/new`) is for browsing; most set-ups start from an event email or
    event page, which link straight to Set up. It uses How to Play's picker: the
    sport column opened to its leagues on a computer, the grouped drop-down on a
    phone, with no "every sport" or whole-sport line. Above every
    sport it lists **Your leagues**: the sports leagues the league already has a
    contest in for an open championship year, then its favorites, in the API's
    order; on a phone they are the drop-down's first group. It opens on the league a
    link names, else the group's first, chosen there in that group. A sport or league in
    use carries a small check (named "Has a contest counted by your plan"; the
    drop-down writes "in use" after a league's name), and
    a plan with a cap shows one line per open year, "Sports leagues in YYYY: n
    of m.", counting exactly the leagues marked. All of it comes from one API
    read (`getCreateContestMenu`); the page sorts and filters nothing. A league's
    events come in the API's two groups, **Ready for contests** and **Coming
    soon**, and a tile shows only the event's name, its start date with "in N
    days", and at its far right its contest types as small How to Play pictures.
    The tile opens Set up with no format chosen; a picture opens it on that
    format, or, marked with a check, the league's contest already running it
    (the Contests list when it runs more than one). Every league sees every
    sport, league and event: nothing is hidden or locked for its plan. A league
    with no event in either group says so with the window, "No <league> events
    are ready for contests or start in the next N weeks.", and, when the API
    names one, "The next <league> event is scheduled for <date>.", both from
    the list's own answer, never a second read. Set up
    (`contests/new/<event>`, taking `?format`, `?template` and `?slot`) is a
    `HandWiredFormPage` titled with the event's name, a breadcrumb back to Contests and
    Create contest, and one fact line (date, how soon or "Under way · <slot>
    next", the year it counts toward). Format comes first; a format the event
    cannot open yet shows disabled with the API's reason, and the presets, rules,
    name, Preview and Create wait for a format. What the contest covers names its
    slots and says how many it covers ("32 teams"), the API's count; the names
    are behind it in a `CountPeek`, read when it is opened. A create the plan refuses
    (`PLAN_SPORTS_LEAGUE_LIMIT_REACHED`) is answered with the upgrade prompt,
    "I'm sorry, you've used your [n] sports leagues with your Pro tier, you can
    create this contest by upgrading to Premium", linking the Plan page, and on
    the top plan stops at the cap.
20. **Cups, trophies and championships appear only on the Championships pages**
    (the owner, 2026-12-29): the pages under the league menu's Championships
    (Championship, Trophy case, Points race, a team's history there) and All
    years. League Home, My team, a team's page, Members, the contest pages and
    lists, and the entry pages show no cup, trophy, medal, record or
    championship standing, and make no read for one. Outside those pages only
    these stay:
    - the menu item itself, and one row on My team and on a team's page that
      opens that team's history;
    - for commissioners, the one Championships page in League settings
      (Championship settings), and the setup guide's step that opens
      the same page;
    - the names of these features in a plan's feature list;
    - the Year in review email;
    - for commissioners, the line naming the championship year a contest counts
      toward, on Create contest's Set up page alone (item 19).

    A contest's own places, winners and picks are that contest's result and not
    one of these: the medals for 1st to 3rd or for a week's best, the trophy
    beside a winner or a bracket's champion pick, the final results email's
    trophy band. Any other place needs the owner's yes, asked for by naming the
    page and what it would show, before it is built.

## 13. Event Pages

An event page (`/play/<sport URL segment>/<sport league URL segment>/<page URL segment>`, #2466) is the public page for one event a fan would name
(Championship Weekend, the Super Bowl), whatever sport leagues run it. It is the
landing page that ads, emails and shared links point at.

`/play/clutch-card` (item 7 kept its address) is a contest-type page, not an event page (#2507).
It is fed by the event pages read filtered to Clutch Card offers: its card types are the scoring
profiles those offers carry, grouped by profile code rather than by sport, each formula spelled
from the API's weights in their order; its calendar is those pages, soonest first, each with its
state and cutoff. Its words live in the web app; its numbers, lists and dates come from the API.
With no Clutch Card coming it still renders its story and points to How to Play. It has its own
link preview and shell (item 5).

1. **Hand-picked, not generated.** A page exists because someone chose it: its row and its
   offers are reference data in a migration (`rules/architecture-rules.md` §6 *Reference data
   goes in a migration*). Each offer is one contest setup (a template, found by its key in its
   own sport league) on one slot of that league's Season shape (a slot definition), with an
   optional bracket starting round. One offer is the primary, whose edition dates the page.
2. **Each offer opens on its own.** An offer shows open, or "opens soon" with when, from Create
   contest's own checks on the event that plays the definition's next Season slot not yet over;
   one with no such slot left is left out. A
   page's words never claim an offer is open.
3. **Words live in the web app.** A page's name, eyebrow, hook line, when picks close, the
   league named in its "not affiliated" footer, and each offer's card (contest type, one line,
   two facts, when it opens) are display strings under `page.eventPages`, read through
   `EVENT_PAGE_COPY`, which is keyed by the sport's, the sport league's and the page's stored URL
   segments, as the address spells them. An offer covering several
   slots of one event shows "picks close" from its first covered slot's cutoff, which the API
   gives as the offer's `closesAt`; the page never works a cutoff out. A page without copy still renders, its name from its URL segment, its hook from its sport's
   How to Play line and each card from the contest type's name and the template's
   description, but a page ships with copy.
4. **Real names on our pages, generic names in ads.** Our pages name the real event. Copy
   anywhere, ads included, never says "fantasy", "bet", "odds", "props", "win cash" or "prizes",
   and never shows league or team logos or player photos.
5. **Every page with copy has its link preview.** Its 1200 by 630 image is committed in the web
   app's `public/og/`, drawn from the tile layout by `scripts/render-link-preview-images.mjs`
   and kept small enough for WhatsApp (about 300 KB); a unit test fails while one is missing.
   The deploy writes the page's shell with its Open Graph tags, and CloudFront serves it only
   to link-preview crawlers. Search crawlers and people get the app.
6. **The hero shows the sport's photo.** A page opens with its sport's 1200 by 480 header
   image, the same file the email about its events uses (`sportHeaderImagePath`), so one photo
   per sport serves both and a new sport's photo arrives with its email header. No other
   in-app page carries these photos: setup and league pages stay compact.
7. **Addresses are forever.** A sport's, a sport league's or a page's URL segment is never changed or reused, because it lives in emails,
   ads and other people's chats. A page that ends is made inactive, and may redirect to the
   page that replaces it. A page's URL segment is unique site-wide, so an address from before
   the league was in the path (`/play/<sport>/<page>`) still finds its page and moves to the
   page's own path; its link preview shell is written too.

## 14. System Email

The emails the app sends are typed renderers in `system-email-templates.ts`, built from shared
pieces so every email draws the same thing the same way. What each one *is* (its category, plan
feature, scope, and numbers of its own such as how many days ahead it goes) is its
`EmailTemplateDefinition`; a new email adds a definition and a renderer, per the `add-email` skill. How they are sent, previewed and
tested is `docs/EMAIL-DELIVERY.md`; this section is what an email looks like and may say.

1. **The brand bar opens every email.** `PRODUCT_NAME` with `PRODUCT_TAGLINE` under it on the
   left (§9), and the league's name on the right whenever the email comes from a league. There
   is no other masthead, so the email's own subject is the first thing read.
2. **One header for what the email is about.** An email about one event opens with its event:
   the full header (the sport's picture, then a navy band with the sport league, the email's
   title, the event's name and its day) on the emails that start something (coming up soon,
   ready for contests, new contest, contest is live), and a strip (a small crop beside the band)
   on the ones that follow up (picks close soon, standings, receipts, event changed). Final
   results open with a trophy band naming the winner, or every winner on a tie. The weekly
   digest has the brand bar only, with a small crop of each event's sport picture beside its
   row. Every other email has the brand bar only. The event's name sits in the band, never in
   the picture, so the email still reads when a mail client blocks images.
3. **One gold button per email**, for the one thing it wants done. Other links are plain text.
   A contest's leaderboard link goes to the contest page; each of the
   reader's own entries an email names, the entry receipt's included, links to that entry's page
   (§12 *League Pages and Commissioner Tools* item 7), which is the pick screen
   while its owner can still change it and its results after.
4. **Shared pieces, not one-offs.** A default contest setup offered to a commissioner is a tile
   (its way to play's How to Play picture, the format, the setup and its description, the whole
   tile one link, one tile per row). On the email the commissioner acts on (the event notice when its event is ready for contests)
   a tile prefills Create contest with the setup and event and never creates anything; before
   the event is released (the same email while the event is only coming up) it links to the event's page, else the league's
   contest types page. One contest is a contest card (its format's picture, name, rules,
   entry limit). In any leaderboard the reader's rows are tinted gold and marked "YOU", and the
   reader's best place sits in a callout above the table ("3rd", "T2" on a tie). A new email
   reuses these; a new piece is a renderer beside them, not markup inside one template.
5. **Pictures are ours or generic.** Every picture is a JPG or PNG under the web app's
   `public/email/` linked by absolute URL; never SVG, which Gmail and Outlook do not show. A
   sport's picture is one generic licensed photo for every event of that sport, checked before
   use for logos, sponsor decals, slogans, named venues, readable numbers and recognisable
   faces, with its source and licence noted beside the file. Contest type pictures are drawn
   from the How to Play illustrations, so the two never drift. No league, event or team logo,
   no event slogan and no player photo appears in any email. The trademark check before the
   first paid ad or production launch covers these emails too.
6. **Real event names, and the disclaimer.** Emails name the real event, as our event pages do
   (§13 item 4). Every email that names a sport league says in its footer "Not affiliated with
   {league} or any sports league."
7. **Built for mail clients.** Tables with inline styles, no flex, grid or media queries; every
   image has a fixed size, `display:block` and empty alt text. The plain-text twin carries the
   same facts and every link, one line each.
8. **Dates, rarely times.** An email sent days ahead shows only the day. A time, with its zone
   named, appears only when it matters that day: the entry reminder sent less than a day before
   picks close, the commissioner's "contest isn't open yet" email, an event moved within its own
   day, when picks close in "New contest open" (an entry made late is
   still in time), when entries now close in
   "Entries close at a new time" (the deadline is the news), and an email recording when something happened (account emails, entry receipts). It is
   always in the reader's time zone, locale and clock.
9. **The site's type, without its fonts.** The brand bar's `PRODUCT_NAME` is italic caps, as
   the site's wordmark is. Small uppercase labels are label blue on white and navy haze on a
   navy band, as the site's eyebrows are. Email keeps to Archivo and Inter with Arial behind
   them; the site's condensed number face is not used, since most mail clients would fall back.
10. **Codes in, words out.** A notification puts codes and numbers in a template's data (a
   trophy, a digest event's state), never finished words; the renderer reads the words with
   `enumLabel` and `displayString` in the recipient's language (`EmailRenderContext.language`,
   their account locale), per §16 *Display Strings*. The email's own sentences are display
   strings too, under `email.<template>.*` (§16 item 3); the renderer types none, apart from
   the emails only root admins get.

## 15. Showing More

Every "there's more to say here" moment uses one of four patterns, each with one
icon, one trigger and one component from `features/shared/ui` (#1585, design
`designs/more-info-patterns.html` in the project files). Pick by the question the
extra text answers:

| Question | Component | Icon and place | Opens on |
|---|---|---|---|
| "How does this work?" | `HelpTip` | **?** right after a page title, section title or form label | Mouse hover, or Enter on its button; tap on a phone |
| "Who or what is this?" | `DetailsPeek` | **i** right after one thing's name (entry, event, golfer, team, contest), or its status glyph; or a value itself, dotted underneath, such as a game's score opening that game's stats; or a board's cell itself, such as a squares box opening its holder | Mouse hover after a short delay, Enter on its button, or a tap |
| "Show me the breakdown." | `ExpandableRow` (in `ExpandableRows` when rows can come and go) | Chevron at the row's right end | Click or tap only; stays open |
| "You must know this now." | `Notice` | Its tone's mark (**i** for info, a warning triangle, a cross in a circle for danger, a tick for success), right above what it affects | Always visible |

1. **No inline explainer text.** No sentence in a page, section or form body says
   what the page, section or setting is or how it works. It goes in a `HelpTip`
   (1 to 3 plain sentences, at most one link on), or it is removed. A section
   takes it as `SectionCard`'s `help`, a form page as `FormPage`'s `help` (a form's part
   as `FormSection`'s), and a
   page header in its `titleAside`.
2. **Facts stay when they serve the page.** A fact line, a row's fact or a value
   that the page exists to show stays inline; secondary facts about one thing go in
   its `DetailsPeek`, so the page is not distracted from its job.
3. **A `Notice` is for now.** A deadline, a draft, a lock, an error, a plan limit:
   one sentence plus at most one action, gone when it no longer applies. It never
   explains a page.
4. **`ExpandableRow` never opens on hover**, and several rows may be open at once
   so they can be compared. One-line facts are a `DetailsPeek`, not a row to open.
5. **No reading modals, no hover-only content, no native `title=` tooltips.** Every
   callout also opens by tap and keyboard and closes on Escape or a tap elsewhere;
   a dialog only confirms an action.
6. **`InfoPopover` is internal.** It is the base `HelpTip` and `DetailsPeek` are
   built on; feature code never uses it. A product's own peek is a wrapper over
   `DetailsPeek` in the feature folder that owns the thing (`EntryDetailsPeek`,
   `EntryStatusPeek`).

7. **Detail a viewer opens is loaded when it is opened.** A list, board or grid row shows a
   summary from the list's own answer. What a `DetailsPeek` or an `ExpandableRow` adds about
   one thing (one game's score, one entry's picks) is read by that thing's id when it opens,
   never sent ahead for every row (`architecture-rules.md` §2 *A list answers summaries; an id
   answers the detail*).
8. **A count shows where its list shows.** "14 entries" is printed above the entries, by the grid
   itself ("5 of 14 entries" while a filter or its search narrows it) or, for a list not on a
   grid, by the list's heading, and not on a card, row or menu that leads there
   (`architecture-rules.md` §5 *Every data call says what it is for*, **A list's count belongs to
   the page that lists it**). A place in a contest or championship still running follows it: a page
   that does not list the entries says "3rd", never "3rd of 12".
9. **A contest over several weeks or slots opens on its totals and one week.** The page shows
   each entry's running total and the current week or slot; an earlier one is loaded by the click
   that opens it (a tab, a switcher, an expand), one at a time. The API holds the same line: the
   answer carries the totals and the one slot asked for by id, never an array of weeks on each
   entry (`architecture-rules.md` §2 *A list answers summaries; an id answers the detail*). A
   board's read loads no earlier settled slot's picks or games, other than those of the slot
   asked for: the total comes from the results saved for settled slots, plus any slot still being played. A pick screen reads what its rules
   need from earlier slots, such as the teams a survivor entry has used. It is one rule for every
   contest type and every league. The boards that still send every week move with #4098; nothing new is built that way.

The `poolmaster/no-ad-hoc-more-info` ESLint rule fails feature code that imports
`InfoPopover` or sets a `title=` attribute on a DOM element.

## 16. Display Strings

Every word the app shows for a **code** comes from one display-string module per language,
`packages/contract/display-strings/en-US.ts` first. The web app and the emails read it
through the same two functions, so a word is written once and can be translated once. The API
sends codes and numbers, never these words.

1. **What goes in the module.** Every value of every shared enum (`enum.<Enum>.<CODE>`), one
   message per API error code (`error.<CODE>`), generic words with numbers or plurals in them
   (`word.<key>`: "Week {{n}}", `round_one` / `round_other`), and the words that differ by
   sport, keyed by sport code and role (`sport.<SPORT>.<role>`: `sport.GOLF.participant_one` is
   golfer), and what commissioners and members read about a platform profile, keyed by the
   profile's code (`tierProfile.<CODE>.name` and `.description`,
   read through `profileWords`, which falls back to the row's name for a code with no entry; see
   `domain-model-conventions-rules.md` §10 *Naming Disambiguation*, the bullet *A profile or definition row describes itself*). Keys
   are codes, never names; nothing is keyed by a league.
2. **What never goes in it.** Proper names: teams, players, tournaments and named slots (Super
   Bowl, The Masters). They are name columns on the model and are never translated.
3. **Page sentences go in it too, under `page.<feature>.*`.** Every sentence a member, a
   commissioner or a visitor reads on a page (headings, button text, dialog text, empty and
   loading states, help, How to Play, event page copy) is an entry under `page.<feature>.<key>`
   (`page.contests.makeYourPicks`), shown through `displayString`; `<feature>` is the page's folder
   under `features/`. Every sentence of an email to a member or commissioner (subject, heading,
   body, button and label) is an entry under `email.<template>.<key>`, `<template>` being its
   `EmailTemplateKey` in camel case (`email.leagueMemberInvite.subject`), and what every email
   shares (the footer, "Hi {{name}},", possessives) is under `email.common`; a list is joined with `Intl.ListFormat` in the reader's language. Emails only root
   admins get (the email test, an event still in draft) are not localized. A sentence the shared
   domain builds for both a page and an email (a contest's rules, `contest-rules-text.ts`) is one
   entry under `word.<key>` (`word.rulesPickEm`), read with the caller's locale. Placeholders and plurals
   work as for `word.`. Brand strings stay in `brand.ts`. Root admin pages
   (`features/root-admin/**`) are not localized, since only the owner uses them (Derek,
   2026-12-04), and type their English in the page. The `poolmaster/no-inline-page-text` ESLint
   rule fails English typed in a page's JSX: a text node with a word in it, a string a child
   expression shows, and a string given to a user-facing attribute (`aria-label`, `alt`,
   `placeholder`, `title`, `label` and the other names the rule lists, and any name ending in
   `Label`, `Message`, `Text`, `Title`, `Body`, `Note`, `Heading`, `Hint`, `Caption` or
   `Fallback`). No list lets a page keep one. The rule reads only a page's JSX, so it does not see a
   string reached through a variable or one in a `.ts` file. That is not leave to type one there: a
   new copy module, or a `.ts` helper that returns a sentence, is not allowed, and today's
   (`*-copy.ts`, `format-guides.ts`) move with their area's PR.
4. **How to read it.** `enumLabel('ContestStatus', status, { locale })` for an enum value;
   `sportWord(sport, role, { count, locale })` for a sport word; `displayString(key, values,
   locale)` for anything else. A key's placeholder values are typed from its `en-US` words, so
   a missing or misspelt value fails the type check. The language part of the
   reader's locale picks the module and anything missing falls back to `en-US`. Placeholders
   are `{{name}}`; plurals are `_one` / `_other` forms chosen by the language's rules
   (i18next).
5. **Error messages.** A screen shows an API error through `extractErrorMessage`, which reads
   the code, never the API's own message (that is for logs). A screen that words some codes
   its own way names its context: `extractErrorMessage(error, { context: 'pickEm', values })`
   reads `error.<CODE>.pickEm` (the module's `errorContext` section) when it exists, else
   `error.<CODE>`, and an error with no known code shows the screen's `fallback` or the generic
   `error.INTERNAL_ERROR`. Several contexts are tried in order. The sport's words a context
   sentence needs go in as `values`. A screen keeps no map of codes to sentences.
6. **One entry per code, with an optional short form.** An entry is a string or
   `{ name, short }`. A tight space (a grid column, a chip) asks for `form: 'short'`, which
   falls back to the name. A screen never shortens or re-words a label itself.
7. **No word maps anywhere else.** No `Record<SharedEnum | ApiErrorCode, string>` is declared
   outside `display-strings/`. `rules:check:display-strings` enforces it, together with an
   entry for every enum value and error code, no unused `word.` or `sport.` key or error context, and every
   other language having exactly the `en-US` keys. There is no allowlist: every map fails.
   A sentence about each value of an enum, apart from its name (who a plan is for, what a
   sign-in method reads as), goes in the module's `enumLine` section, one sentence for every
   value, and is read with `enumLine('<Enum>', code)`.
8. **Sport words are read by role.** The roles are one typed list, `SportWordRole`
   (`sport-word-roles.ts`). A sport has an entry for every role it uses; a role it leaves out
   reads the generic `word.<role>` (a sport that plays no bracket says "match"), and an
   optional role with no generic word (`rider`, `topPlaces`, `shootout`) reads as absent, so
   the screen leaves the thing out. A call site passes the sport (or a sport league definition)
   and never builds a key.
   `sportVocabulary(source, locale)` gives every role at once for a screen that reads many.
   A new role goes in `SportWordRole` and, unless optional, in `word.` too.
9. **Sorting follows the words.** An enum with `alphabeticalOrder` sorts by its display
   strings in the reader's language (`compareByEnumOrder(order, undefined, locale)`).
10. **A function that words a value decides nothing.** A formatter or a sentence builder
   (`formatContestRules`, `describeSurvivorRules`, `sportWord`) takes codes and numbers the API
   sent and reads display strings. It applies no default, derives no value and tests no type: a
   `??` fallback, a sum or product of two fields, or an "is it this kind of contest" check inside
   one is a decision, and a decision is the API's. The API sends that value resolved, as a
   required response field computed by the fact's owner, and the formatter's parameter type
   requires it (a survivor's `lives` and `reuseTeamsOnceAllUsed` are always in a response's
   rules, and `describeSurvivorRules` takes both). A form's preview words the draft the form
   holds, which starts from the chosen setup's own values and reads the API's bounds and
   choices; the API is not asked for sentences and sends none (the opening paragraph above).
