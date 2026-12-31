# PoolMaster Shared UI: the pattern catalog

This file is the one catalog of the web app's shared pieces: what each one is for, when to use
it, when to reach for something else, and the props that matter. `rules/ux-rules.md` says which
pattern a situation calls for and links here; `rules/react-ui-rules.md` holds the rules that
enforce them. Each entry links to its gallery story, which shows every variant in light and dark
at phone and desktop widths: run `npm run gallery` in `clients/poolmaster`, or open the copy
published from `main` on the repository's GitHub Pages site (`.github/workflows/gallery.yml`).

The shared layer has three levels:

1. **Primitives** own one control or visual pattern, such as `Button`, `Tile` or `Heading`.
2. **Templates and sections** compose primitives into a repeated shape, such as `PageHeader`,
   `SectionCard`, `FormDialog` or `ConfirmDialog`.
3. **Feature pages** own data fetching, mutations, copy and business rules. They compose the
   first two levels and never repeat page chrome, section frames or dialog footers.

**The section is the unit.** A page is a `PageHeader` and a stack of sections, each section in a
file of its own (`rules/react-ui-rules.md` §5 *Page Decomposition Threshold*). A section reads its
own data, owns its states and draws itself from the pieces below, so it is also the unit that
will port to the React Native app: a section rebuilt there keeps its props and its data, and only
its drawing changes.

Pieces are listed under their gallery heading. A product piece, one that knows a product concept,
lives in its feature folder (*Product pieces*, near the end).

## Which piece for which job

| The job | The piece |
|---|---|
| A page made of a header and sections | `Page` |
| The top of a page not yet on `Page` | `PageHeader` |
| One part of a page | `SectionCard`, or `LockedSection` when the plan leaves it out |
| A group of settings | A tab with one form page and one Save (`rules/react-ui-rules.md` §5 *A Page Is Made Of Shared Pieces; A Gap Is Raised, Never Built In Place*); a setting that saves on its flip is a `Switch` in a `SectionRow` |
| A quick edit or create started from a list or a button | `FormDialog`: the form in a dialog. `FormModal` is the old frame, leaving as its callers move |
| A form that is the page: a create, or an edit that needs room | `FormPage`: the form as a page. `HandWiredFormPage` is the old page frame, leaving as its callers move |
| One action that saves at once (Start entry, Send reminder, Activate league) | `Button` with `action={{ write, request }}` |
| An action that cannot be undone, which must ask first (Withdraw, Inactivate, Delete, Remove) | The same `Button`: the question is `asks` on the write's definition. Never a `ConfirmDialog` drawn by the page |
| A button that cannot be pressed now | `Button` with `unavailable="why"` |
| Save and Cancel of a form or dialog | Nothing: `FormPage`, `FormDialog` and `ConfirmDialog` place them |
| A question inside a shared piece | `ConfirmDialog` (shared pieces only; a page states `asks`) |
| How something works | `HelpTip` (?) |
| Who or what one thing is | `DetailsPeek` (i) |
| Who a count counts | `CountPeek` |
| A row's breakdown | `ExpandableRow` |
| What the reader must know now | `Notice` |
| A save went through | the toast its write's `saved` answers (`apiWrite` in `@/lib/api-writes`) |
| A section's read is loading, failed or empty | Nothing: `SectionCard` given `reads` draws it |
| A read in a dialog, a peek or a piece of a section is loading, failed or empty | `QueryState` |
| A page that is only a status | `StatusPage` |
| A table with search, sort or filters | `DataGrid` |
| A small table | `SimpleTable` |
| Labels beside values | `FactList` |
| A status the API sent | `EnumBadge`; a yes or no is `OnOffBadge` |
| Space between things one under another | `Stack` |
| Chips or buttons side by side that wrap | `Row` |
| Tiles or cards in equal columns | `Grid` |
| An icon or marker beside its words | `InlinePair` |
| A card that opens a page | `LinkTile` |
| A few plain lines: rules, findings, consequences | `PlainList` |
| Any text that is not a title | `Text` |
| Words that open a page: a name in a list, a link in a sentence | `TextLink` |
| Any number, date or count on screen | the `format.ts` formatters |

## Page

### `Page`
An ordinary page: its header, then its sections, one gap between them all.
- **Use when:** the page is a header and sections.
- **Don't use when:** it is one form (`FormPage`), only a status (`StatusPage`) or a public invite
  page (`PublicInviteJoinPage`). A layout it has no option for is raised, never a `div` around it.
  Tabs are not a page's: moving between pages is the app shell's navigation.
- **Props that matter:** `header`, `PageHeader`'s props as data, its fact line as `facts` (each by
  kind); `reads`, what the header needs, one read's query options or several by name, which the
  page runs, and then `header` and `children` are functions of the data; `wayBack`, where the page
  leads when a read answers that its thing is not there or not this viewer's to see, with
  `notFound` words where the shared ones are too little. A read only one section needs is that
  section's own `reads`. A notice about the whole page is its first section.
- **Story:** [page.stories.tsx](./page.stories.tsx)

### `PageHeader`
The one header at the top of a page.
- **Use when:** the page is not on `Page` yet; `Page` and `FormPage` bring their own.
- **Don't use when:** you want a title inside a card or a section; that is a `SectionCard` title.
- **Props that matter:** `title` (straight on the page, never in a card); `titleAside` for a
  `HelpTip`; `breadcrumbs`; `icon` or `avatar`; `meta`, one fact line ("12 members · 2 active
  contests"); `actions`, at most two small buttons, or `search`, the page's search box (a
  full-width line on a phone, feeding a `DataGrid` through its `searchTerm`); `status`, one
  compact chip (Live, Final, "12 entries") at the far right of the first line, which stays there
  on a phone; `tabs`, the page's `PageTabs`; `tabsEnd`, a filter that changes every tab, such as
  a `FilterPicker` or `YearPicker`. `description` is only for a rule the reader needs or the
  entity's own words, never a sentence saying what the page is. Title, facts and tabs fit in
  about 100px on a desktop and 120px on a phone. `Breadcrumbs` is exported for a header-like
  line elsewhere.
- **Story:** [page-header.stories.tsx](./page-header.stories.tsx)

### `PendingPage`
Holds the header's place while a page whose header names the thing being read loads or fails.
- **Use when:** the page is not on `Page` yet and its `PageHeader` shows the team, contest or league
  being read. It leaves with its last caller.
- **Don't use when:** the header is fixed text; draw the real header and put `QueryState`
  (`size="tile"`) in the body.
- **Props that matter:** `hasTabs` draws a placeholder tab row too, for a header with tabs;
  `spacing` matches the loaded page's gap between header and body, so the body does not shift.
- **Story:** [pending-page.stories.tsx](./pending-page.stories.tsx)

### `PublicInviteJoinPage`
The frame of a public invitation or join page.
- **Use when:** someone arrives from an invite link and is asked to join.
- **Props that matter:** `primaryAction` is data, a `PrimaryAction` or a link (`label`, `to`,
  `testId`), because the template draws it twice: in its row, and in the phone's
  `StickyActionBar` while that row is out of view (the row's test id with `-sticky`). `refusal` is
  the `Notice` saying why the join was refused: drawn above the row, scrolled into view and focused
  when it appears, as a refused save is on `FormPage`.
- **Story:** [page-templates.stories.tsx](./page-templates.stories.tsx)

### `StatusPage`
A page that is only a status.
- **Use when:** not found, a crash, a dead or expired link, or the done or confirm step after a
  link from an email.
- **Don't use when:** the page has content that failed to load; that is `QueryState`.
- **Props that matter:** `kind` picks the symbol; a title, one plain line and one primary action,
  centred in the 8px card; a failed try's `Notice` goes in as children above the action.
- **Story:** [status-page.stories.tsx](./status-page.stories.tsx)

## Sections

### `SectionCard` and its parts
The one section look: a title bar with a rule, a body, and an optional footer link.
- **Use when:** any part of a page with a title, on any page.
- **Don't use when:** a page's headline numbers stand alone (`MetricGrid`), or the plan leaves
  the section out (`LockedSection`). Never hand-build a heading inside a `Tile`.
- **Props that matter:**
  - `SectionTitle` in the ruled bar: house uppercase italic, `help` for a `HelpTip` holding how
    the section works, `trailing` for one badge, count or filter.
  - `reads` for a section that reads its own data: one read's query options, or several by name
    (`{ entries, contests }`). The card runs them and draws loading, failed (with one Try again
    for whatever failed) and `empty` itself, under a title that stays; `children` is a function
    of the data and runs only once it is all there. The section holds no `isLoading` or `isError`.
    `loading` and `failed` name what it is; `rows` sets the placeholder rows. As a
    function of the data, `trailing` answers a `FilterPicker`'s props (`yearPickerProps(...)` for a
    season picker) and
    `footer` a link, or nothing: data, never a drawn element. A read that needs a value from another's data is its own piece inside the body,
    with a `QueryState`; so is one the body can draw without.
  - `views` puts the list switch in the title bar (see *The list switch*).
  - `edit` puts one Edit in the title; with `reads` it is held until the data is there. In
    transition: it served the settings card, which is retired, and leaves with its last caller;
    nothing new uses it.
  - `padded` gives forms, charts or metric grids the card's padding; `bare` keeps the title and
    rule without the box (a section whose body is a `DataGrid`); `tone="danger"` is a danger zone,
    whose rows are `SectionRow`s with `layout="action"`.
  - The body is `SectionRows` of `SectionRow`s, or one `SectionEmpty` italic line. A
    `SectionRow` has a name, a muted fact line and note, one figure as `value`, and one badge,
    action or `Switch` as `aside`; `to` makes the whole row a link, `control` puts a checkbox at
    its start with the row as its label, `picture` a small 16:10 drawing, `layout="setting"`
    sets name left and value right, and `layout="action"` is one action of a danger zone: its
    name and what it does, never truncated, with its button beside them (under them on a phone).
  - `SectionBody` is the padded block on its own beside rows, `SectionNote` a muted line about
    the data, `SectionStack` divides a section's row lists from a form or notice between them,
    and `SectionFooterLink` is the blue small-caps footer link with an arrow.
  - A section inside another's padded body titles itself one level down (`headingLevel={4}`
    under a level 3).
- **Rules:** data is never a raw `ul`/`li`; rows are `SectionRow`s, and a list that is not rows
  is a named composite in its feature folder (`FeatureList`). The parts own their type and
  colours: pass content, never text classes, and a new look is a gap, raised as an enhancement.
- **Story:** [section-card.stories.tsx](./section-card.stories.tsx)

### The settings card ("see it, then Edit"): retired
A group of settings is a tab with one form page and one Save (owner 2026-12-30;
`rules/react-ui-rules.md` §5 *A Page Is Made Of Shared Pieces; A Gap Is Raised, Never Built In
Place*). The cards of today leave as their pages are rebuilt, and no new one is built. A setting
that saves the moment it is flipped is still a `Switch` in a `SectionRow`'s `aside`. A root
admin settings group's form of today is built on `useSettingsGroupForm` and `SettingsSaveError`
in `features/root-admin`, which send the version the draft came from and offer the newer one on a
conflict.

### `LockedSection`
A section the league's plan doesn't include.
- **Use when:** a commissioner should see what the plan leaves out: same title, same place, a
  lock, one line naming the plan that includes it, and a "See plans" footer link.
- **Don't use when:** never hide the section or show it dead instead. For one setting, row or
  picker choice the plan leaves out, keep the usual control or row, disabled, with the plan note
  (`rules/ux-rules.md` §12 item 13).
- **Story:** [locked-section.stories.tsx](./locked-section.stories.tsx)

## Content

### `Text`
Every piece of text that is not a title (`Heading`) or the line over one (`Eyebrow`).
- **Props that matter:** `variant` (`body`, `meta`, `caption`, `label`, `value`, `strong`,
  `numeral` for a big place figure in the display face); `tone`, `weight`, `size`
  (`size="inherit"` for a name inside a larger line); `truncate`, with the whole text on hover;
  `align`; `numeric` for figures that line up; `measure="reading"` for an intro paragraph; `as`
  (`span` by default, `p`, `div`); `asChild` styles a `dt` in place. The header's brand type is a `Text` too:
  `wordmark`, `nav`, `displayLabel`, `display`, with the dark band's tones `onInverse` and
  `onInverseLabel`; `hoverTone` sets a link's hover colour.
- **Don't:** type font size, weight, case or text colour classes on a page
  (`rules:check:text-styles`). It takes no `className` or `style`, and it is words only: the
  space around it is a `Stack`'s, a `Row`'s or an `InlinePair`'s. Words that open a page are a
  `TextLink`.
- **Story:** [text.stories.tsx](./text.stories.tsx)

### `TextLink`
Words that open a page: an entry's or a team's name in a list, a link inside a sentence.
- **Props that matter:** `to`; `underline` (`hover` for a name where names open, `always` inside a
  sentence or on a line of its own); `truncate`; and `Text`'s `variant`, `tone`, `size`, `weight`.
  It takes the size and colour of the text around it unless told otherwise, and owns its focus
  ring and phone tap target, which reaches 44px without taking room from its neighbours.
- **Don't:** use it for a step the page offers beside its content, such as "See plans" under a
  setting (a `LinkButton`), or for a card or picture that opens a page as a whole (a `LinkTile`).
- **Story:** [text-link.stories.tsx](./text-link.stories.tsx)

### `Heading`
The type scale for titles.
- **Props that matter:** `level` is the HTML tag and `variant` the look (`hero`, `display`,
  `page`, `section`, `subtitle`, `label`, `eyebrow`, or `card` with a `size`), so the outline
  stays correct without changing how a title looks.
- **Story:** [heading.stories.tsx](./heading.stories.tsx)

### `Eyebrow`
The small uppercase line over a title: a card's kind, an admin area's name, a menu group.
- **Don't:** hand-type `tracking-[…]`; letter spacing is the theme's `tracking-eyebrow` and
  `tracking-label`.
- **Story:** [eyebrow.stories.tsx](./eyebrow.stories.tsx)

### `Icon`
A decorative icon in one of the theme's text colours, hidden from screen readers.
- **Props that matter:** `icon={Award}`, `tone="muted"`. Name the control around it.
- **Story:** [icon.stories.tsx](./icon.stories.tsx)

### `IconAvatar`
An icon in a rounded square, such as a league's icon.
- **Props that matter:** `size` (`sm`, `md`, `lg`), `tone` (`custom` when the caller's
  `className` brings a team's colours), `selected`.
- **Don't use when:** it is a team; that is `TeamAvatar` in `features/teams`.
- **Story:** [icon-avatar.stories.tsx](./icon-avatar.stories.tsx)

### `Tile`
A bordered box.
- **Use when:** a card that is not a page section: a landing tile, a panel, a frame for a list.
- **Don't use when:** the box has a title; that is a `SectionCard`.
- **Props that matter:** `variant` (`subtle`; `inverse` or `inverseDeep` for a navy panel);
  `padding` (`sm`, or `none` plus your own). A `Tile` always has the one 8px content corner; the
  larger corner is `PanelCard` (the same props), only for the panels `rules/ux-rules.md` §12
  item 13 names. A page never types `rounded-2xl`, `rounded-3xl` or `rounded-4xl`.
- **`PanelCard` with `photo`:** a sport's photo across the top of the one panel that opens a page,
  one to a page, with the title below it. The photo is decoration; the card owns its crop, corner
  and padding, so it takes no `padding` or `className`. Don't use it for a card in the page's
  content (`SectionCard`, `Tile`), a picture that carries information (its own named picture with
  alt text), a logo or an avatar (`Icon`, `TrophyMark`), or text over a picture.
- **Story:** [tile.stories.tsx](./tile.stories.tsx)

### `EnumBadge`
A status the API sent, as a small pill: the page names the enum and passes the value, and the
words (`enumLabel`) and the colour (`enum-tones.ts`) come with it.
- **Use when:** showing any enum status: a contest, entry, event, match, sync, finding, user or email.
- **Don't use when:** the words are free text or a name (`Chip`, `StatusBadge`); it needs a
  sentence, a time or an action beside it (`Notice`, or a `SectionRow` with the badge as its value);
  it is a yes or no (`OnOffBadge`); the page would have to work the status out, which the API must
  send instead.
- **Props that matter:** `enum` and `value`; `short` for the value's short words; `detail` for one
  figure the API sent, formatted, after them ("Correct · 4 pts"), never one the page worked out, a
  second status or a sentence. An enum it refuses has no colours yet: add its
  table to `enum-tones.ts`, never a colour on a page.
- **Story:** [enum-badge.stories.tsx](./enum-badge.stories.tsx)

### `OnOffBadge`
A yes or no the API sent, as a small pill.
- **Use when:** it can only be read here, such as a grid cell or a page header.
- **Don't use when:** the person can flip it here (`Switch`).
- **Props that matter:** `on`; `words` for another pair of display strings.
- **Story:** [on-off-badge.stories.tsx](./on-off-badge.stories.tsx)

### `LinkTile`
A tile the whole of which is one link. It owns its hover, press and focus looks and fills its
`Grid` cell.
- **Use when:** a whole card goes to one place: a coming-up event, a contest format, a calendar
  entry.
- **Don't use when:** it is a line in a list (`SectionRow` with `to`), the screen's call to action
  (`LinkButton`), a tile that opens in place (`ExpandableTile`), one of several options to pick
  (`ChoiceCard`), or it holds a button or a second link (a `Tile` with a `LinkButton` in it).
- **Props that matter:** `to`; `emphasis="featured"`, the gold edge on the one tile to look at
  first; `label`, the spoken name when its own words do not make a good one; `padding`.
- **Don't:** wrap a `Tile` in a `Link`, or put a class on a `Link`.
- **Story:** [link-tile.stories.tsx](./link-tile.stories.tsx)

### `StatusBadge` and `Chip`
Small pills for words that are not an enum's; an enum status is an `EnumBadge`.
- **Use when:** `Chip` for a sentence-case pill: `tone="brand"` is the gold one,
  `tone="brandTint"` something open or on offer, `tone="placeholder"` something not here yet, and
  `asChild` puts it on a `Link`. `StatusBadge` for a small-caps one, and `tone="brandOutline"` for the
  outlined uppercase tagline pill.
- **Story:** [status-badge.stories.tsx](./status-badge.stories.tsx)

### `FactList`
Labels beside their values.
- **Use when:** a few facts about one thing.
- **Don't use when:** headline numbers (`MetricGrid`) or rows with columns (`SimpleTable`). Never
  a hand-built `<dl>`.
- **Props that matter:** `layout` (`inline` by default, `inset` under a row that opened it,
  `columns` for a few facts side by side, stacking on a phone); `density="compact"` in a popover
  or peek card.
- **Story:** [fact-list.stories.tsx](./fact-list.stories.tsx)

### `MetricGrid` and `MetricTile`
A page's headline numbers, each a figure over its label.
- **Props that matter:** `MetricTile` takes `label`, `value` and an optional `helperText`.
- **Story:** [metric-grid.stories.tsx](./metric-grid.stories.tsx)

### `StatStrip`
A pick screen's progress in one line: two or three labelled numbers, no helper text.
- **Use when:** how far an entry is on its pick screen ("Picked 9 of 14 · Points 0 · Max 14").
- **Don't use when:** a page's headline numbers that stand alone (`MetricGrid`).
- **Props that matter:** `items` (`label`, `value`, optional `testId` for the value).
- **Story:** [stat-strip.stories.tsx](./stat-strip.stories.tsx)

### `CheckList`
Requirements, each met or not, missing ones first.
- **Use when:** a readiness check, such as a contest's setup.
- **Props that matter:** `items` (`label`, `isMet`); `surface="inverse"` on a navy panel.
- **Story:** [check-list.stories.tsx](./check-list.stories.tsx)

### `PlainList`
A short list of plain lines, in the colour of the text around it.
- **Use when:** two to about eight lines: rules, what a change will do, findings in a dialog.
- **Don't use when:** each line has a label and a value (`FactList`), is met or not met
  (`CheckList`), or opens or acts (`SectionRows`); the steps are what the page is about
  (`NumberedSteps`); the lines are records that can grow without limit (`SimpleTable`,
  `DataGrid`); or there is one line (`Text`).
- **Props that matter:** `items`, one line each, never holding a button; `marker` (`bullet`,
  `number`, `none`); `dense` for lines 4px apart instead of 8px. No lines draws nothing.
- **Story:** [plain-list.stories.tsx](./plain-list.stories.tsx)

### `StageTrack`
A fixed run of stages with the current one marked.
- **Props that matter:** `stages`, `currentIndex`, `surface="inverse"` on a navy panel.
- **Story:** [stage-track.stories.tsx](./stage-track.stories.tsx)

### `NumberedSteps` and `StepStrip`
Steps in order under the gold numeral.
- **Use when:** `NumberedSteps` when the steps are the page's subject (tiles with an optional
  body and picture; `density="compact"` for three side by side beside a form or on a phone);
  `StepStrip` when they are a reminder (slim tiles, title and picture only).
- **Story:** [numbered-steps.stories.tsx](./numbered-steps.stories.tsx),
  [step-strip.stories.tsx](./step-strip.stories.tsx)

### `FaqList`
Questions as `ExpandableRow` rows that open to their answers.
- **Use when:** a Questions section, inside a `SectionCard` titled "Questions" or a `Tile` on a
  landing page. It draws no frame of its own.
- **Story:** [faq-list.stories.tsx](./faq-list.stories.tsx)

### `Countdown`
Days, hours and minutes to a time, heard as one timer.
- **Props that matter:** `until`, `now`, `label` ("Entries close in"), `tone="inverse"` on navy.
- **Story:** [countdown.stories.tsx](./countdown.stories.tsx)

### `OneLineRow`
Small icons capped at one line, with "+N" for the rest.
- **Props that matter:** `items`, `itemPx` (each item's width), `label`.
- **Story:** [one-line-row.stories.tsx](./one-line-row.stories.tsx)

### `CopyButton`
Copy to clipboard. It says Copied, shows an inline error when the browser refuses, and logs it.
- **Props that matter:** `text`, `label`, `iconOnly` in a tight spot.
- **Don't:** call `navigator.clipboard` in feature code.
- **Story:** [copy-button.stories.tsx](./copy-button.stories.tsx)

### `SavedLine`
The quiet "Saved" beside choices that save on a press. A `Switch` shows its own, and pick choices show `PicksSavedLine`.
- **Use when:** the write is an `apiSaveOnPress` (`rules/react-ui-rules.md` §4 *Writes*); put it in the section's `trailing` slot.
- **Props that matter:** `savedInPlace`, which only `useWrite` gives, for that kind of write alone.
- **Don't:** show a toast for each press, or build the value from a page's own state.
- **Story:** [saved-line.stories.tsx](./saved-line.stories.tsx)

### `WebAddressBox`
A web address as people read it (no `https://`), with Copy.
- **Use when:** a league's or contest's address to share.
- **Props that matter:** `url` (the full address, which Copy puts on the clipboard), `isLive`,
  `notLiveHint` for why it doesn't open yet.
- **Story:** [web-address-box.stories.tsx](./web-address-box.stories.tsx)

### `DateDisplay`
A date in the viewer's zone and format.
- **Props that matter:** `tone="inherit"` takes the colour of the line around it, so pages never
  pass a colour class.
- **Story:** [date-time.stories.tsx](./date-time.stories.tsx)

## More info

Extra information is one of four pieces, chosen by the question it answers
(`rules/ux-rules.md` §15 *Showing More*). `InfoPopover` is their internal base and is not
exported ([info-popover.stories.tsx](./info-popover.stories.tsx)).

### `HelpTip`
"How does this work?": a (?) after a page title, section title or form label opening a small
navy tooltip of one to three plain sentences and at most one link.
- **Use when:** what used to be a grey sentence under a title.
- **Don't use when:** it is about one thing on screen (`DetailsPeek`) or urgent (`Notice`).
- **Props that matter:** `label`, `learnMore` for the one link, `surface="inverse"` on navy.
- **Story:** [help-tip.stories.tsx](./help-tip.stories.tsx)

### `DetailsPeek` and `PeekCard`
"Who or what is this?": an (i) after the name of one entry, event, golfer or team opens a peek.
- **Use when:** facts about one thing in a list.
- **Props that matter:** `label`; `onHoverStart` to start a read as the mouse arrives. It opens
  after a short hover delay, so scanning a list does not flash every row, and mounts its card
  only when it opens. `trigger="text"` makes a value itself the way in instead of the (i),
  dotted underneath, such as a game's score opening that game's stats; `icon` is then the
  value. `trigger="cell"` makes a whole board cell the way in, such as a squares box opening
  its holder; the cell's content is the `icon` and draws its own look. `PeekCard` takes `title`,
  `subtitle`, `facts` and one `link`.
  `EntryDetailsPeek` in `features/contests` is the product peek for an entry.
- **Story:** [details-peek.stories.tsx](./details-peek.stories.tsx)

### `CountPeek`
"Who are they?": a count with its noun ("32 teams") that opens the names it counts.
- **Use when:** the names behind a count on screen answer "who?", such as the teams a contest
  covers, and the API bounds the list by what it is.
- **Don't use when:** three names or fewer (write them); each name has facts of its own, the list
  is worked with, or it grows with a league (a dialog with a `SimpleTable` or `DataGrid`); the
  count goes to a page (`LinkButton`); it is about one thing (`DetailsPeek` with `PeekCard`). It
  is a button, so it sits beside a card that is one, never inside it.
- **Props that matter:** `count`, the API's number from the shared formatter (`null` draws
  nothing); `title`; `names`, the read's generated query options with a `select` that takes out the
  list, and `nameOf`. The peek runs the read when it opens (a mouse reaching the count starts it),
  once however often it is opened, and shows the names in the API's order.
- **Story:** [count-peek.stories.tsx](./count-peek.stories.tsx)

### `ExpandableRow`
"Show me the breakdown": a row with a chevron that opens in place beneath it on a click, and
stays open so several rows can be compared. It never opens on hover.
- **Props that matter:** `summary`, `label`, `defaultOpen`, or `isOpen` with `onToggle` when the
  caller owns it. The summary can hold its own button or link, such as a peek.
- **Story:** [expandable-row.stories.tsx](./expandable-row.stories.tsx)

### `ExpandableTile`
A tile whose face opens it across its grid row.
- **Props that matter:** `face`, `isOpen` and `onToggle` (the caller owns which tile is open),
  `actions` on their own row so each stays a control of its own.
- **Story:** [expandable-tile.stories.tsx](./expandable-tile.stories.tsx)

### `Notice`
"You need to know this now": always visible, right above what it affects (a deadline, a draft,
a lock, an error, a plan limit). One sentence, plus one action if there is one.
- **Don't use when:** a page explaining itself (`HelpTip`), or a save that went through (a toast).
- **Props that matter:** `tone` (`info` by default, `warning`, `danger`, `success`), `title`,
  `action`.
- **Story:** [notice.stories.tsx](./notice.stories.tsx)

## Navigation

### `PageTabs`
A page's views as underlined tabs on the header's bottom line.
- **Props that matter:** `variant="link"` for views with their own address, `variant="state"`
  inside the page's own `Tabs` root; a tab's `count`. On a phone they scroll sideways through
  `useScrollRow`, keeping the selected tab in view.
- **Don't use when:** the views are of one card (`TabbedCard`) or of one list (`views`).
- **Story:** [page-tabs.stories.tsx](./page-tabs.stories.tsx)

### `TabbedCard`
A card whose views switch by quiet tabs along its top, such as Sign in / Create account.
- **Props that matter:** `tabs`, `value`, `onValueChange`. `PanelTabbedCard` is the same card
  as a panel that stands apart from the page.
- **Story:** [tabbed-card.stories.tsx](./tabbed-card.stories.tsx)

### `Tabs` and `SegmentedControl`
The tab root `PageTabs` `variant="state"` sits in, and a segmented choice of one value.
- **Use when:** `SegmentedControl` only for choosing a value inside a form or panel.
- **Don't use when:** switching a page's views; that is `PageTabs`.
- **Story:** [tabs.stories.tsx](./tabs.stories.tsx)

### The list switch (`views`, drawn by `ViewFilter`)
Two to four fixed views of one list or one card's subject (Active / History, Pending / Expired),
as a small switch in that card's own title bar. Pages do not place `ViewFilter`: they give
`views` to a `DataGrid` or a `SectionCard`, which draw it.
- **Use when:** a fixed, short set of views of the one thing the card shows.
- **Don't use when:** the set comes from data or is longer than four (`FilterPicker`); a choice
  opens another page of the site (navigation: the app bar's rows or `PageTabs`); it chooses a
  value in a form (`SegmentedControl`).
- **What it does for you:** the choice is kept in the page's address under `param`, the first
  view being the default, and replaces the history entry, so Back leaves the page. It is a radio
  group with one Tab stop. In a grid whose `views` say which rows each `shows`, it narrows the
  rows, counts each view and says the view's `empty` line when it holds none.
- **Props that matter:** `label` (its name for a screen reader), `param`, `choices` (`value`,
  `label`, `empty`), and a grid's `shows`, which only compares a field the API sent with the
  view's value. Without `shows` each view is a read of its own. A `SectionCard` takes counts the
  page read (`count`, `countNoun`), or `links` when its views have their own addresses.
- **Declare it once**, outside the component, and give the same object to the grid or card and,
  when the page's read depends on the choice, to `useListView`, which answers the chosen view.
- **Story:** [view-filter.stories.tsx](./view-filter.stories.tsx), and in a grid
  [data-grid.stories.tsx](./data-grid.stories.tsx)

### `NavigationBar` and `ToolsArea`
`NavigationBar` is the bar under the app bar and its attached rows, in the league, Commissioner
tools and Manage. The app shell draws it from the navigation map; a page never renders it.
`ToolsArea` is the old frame of commissioner tools and Manage, which leaves when the shell draws
their navigation (#4309).
- **Story:** [navigation-bar.stories.tsx](./navigation-bar.stories.tsx), [nav-menus.stories.tsx](./nav-menus.stories.tsx)

### `ChoiceList`
A column of indented links in a card, such as every sport and league beside How to Play's cards.
- **Props that matter:** each item's `depth` and `tone` (`heading`, `muted`), and `mark`, a small
  tick named on hover (`ChoiceMark`), such as Create contest's sports leagues used this year.
- **Story:** [choice-list.stories.tsx](./choice-list.stories.tsx)

### `LockedChoice`
A choice that can no longer be changed, such as a pick'em side once picks lock: the line of a
small choice button, not a button, with a check on the chosen one.
- **Props that matter:** `isChosen`, and `chosenLabel` for the check's announced words.
- **Story:** [locked-choice.stories.tsx](./locked-choice.stories.tsx)

### `DropdownMenu`
The one dropdown menu: a button that opens a short list of choices. It never opens on hover.
- **Props that matter:** built from its parts: `DropdownMenuTrigger`, `DropdownMenuContent`,
  `DropdownMenuItem` rows (`isSelected` for the current one), `DropdownMenuLabel`,
  `DropdownMenuSeparator`.
- **Don't use when:** a row's quick actions (`RowActionsMenu`).
- **Story:** [dropdown-menu.stories.tsx](./dropdown-menu.stories.tsx)

### `RowActionsMenu`
A row's quick actions: things done or opened from the list without leaving it first.
- **Props that matter:** `actions` (`tone="danger"` for one that removes or ends something, which
  confirms before it acts), `label` naming the row ("Actions for Masters Pool").
- **Story:** [row-actions-menu.stories.tsx](./row-actions-menu.stories.tsx)

## Forms

### `FormField` and its inputs
A label, its input and its error. `Input`, `Select`, `Textarea`, `Checkbox` and `PasswordInput`
come from the same file.
- **Don't:** use a bare `<input>`, or `type="password"` on an `Input`; `PasswordInput` carries its
  own Show password button.
- **Story:** [form-field.stories.tsx](./form-field.stories.tsx)

### `FormPage` (the one form, as a page)
The same form as `FormDialog`, in the page frame: the page's header, the fields in one tile, and
one Cancel and one Save or Create at the bottom right. A page holds one of these and so one Save.
- **Use when:** creating a thing on its own page, or an edit that needs room or a field that
  needs room (an icon, a long text). A settings tab is one `FormPage`.
- **Don't use when:** a quick edit or create started from a list or a button, where leaving the
  page would lose the person's place (`FormDialog`); a setting that saves the moment it is
  flipped (`Switch`); a pick (`PickChoice`).
- **A screen gives:** the form's five things as for `FormDialog` (`schema`, `fields`, `values`,
  `write`, `request`), `title`, `cancelTo` (where Cancel and a finished discard go),
  `breadcrumbs`, `meta` and `help` for the header, and one `testId` (the page is `-page`, Save is
  `-save`, the message is `-message`, each field is `-<key>`). A create form gives `creates`, its
  button's word ("Create team"): the button is on from the start. `unavailable` is the sentence
  for a form that cannot be saved at all (an inactive league): the frame says it above the
  fields, holds the fields and turns the button off, so the page draws no notice of its own.
  `then` runs after a save, for the page to go where the new or changed thing lives; a form
  with no `then` stays on its page.
  `inSection` makes it one section of a page that has its own header (sign in, a join page, the
  entry box on a pick screen): no page header or trail, `title` is the section's heading, and
  Cancel is drawn only when `cancelTo` is given. Still one form per page.
- **A screen cannot give:** a busy flag, a refusal or where it shows, its own Save, Cancel or
  sticky bar, a "leave without saving?" question, a reset.
- **What it does:** everything `FormDialog` does, and: on an edit, Save is off until something
  has changed; Cancel is never off; leaving with changes by Cancel, a link, or Back asks
  "Discard your changes?", and Keep editing stays put; a link pressed while the save is running
  is held like every other control; a form that stays on its page after a save starts again from
  what was saved, so Save waits for the next change and leaving with it asks; at phone width Save stays in the
  `StickyActionBar` while the footer is out of view; a refused save says why at the top of the
  form, which takes the keyboard.
- **Needs:** a data router (`createBrowserRouter`), which the app has; a test or story wraps the
  page in `DataMemoryRouter` from `@/test/data-memory-router`.
- **An icon field** with `opensWith` shows the chosen icon folded, with Change to open the list.
- **Story:** [form-page.stories.tsx](./form-page.stories.tsx)

### `HandWiredFormPage`
In transition (#4236): the page frame before `FormPage`, where the screen holds the form state
itself. New code uses `FormPage`; each caller moves when its field kinds exist in the form, and
this leaves with the last one. A full-page edit: the page's `PageHeader`, the fields, and one
Cancel/Save footer.
- **Use when:** only where it is used today: an edit bigger than three simple fields, or one with sub-sections
  (`rules/ux-rules.md` §12 *League Pages and Commissioner Tools* item 4).
- **Don't use when:** a new form (`FormPage` or `FormDialog`).
- **Props that matter:** `help` for how the form works; `preview` under the fields. A
  `HandWiredFormPage` saved by one write takes its submit, pending state and error from
  `formPageSave` in `@/lib/form-page-save`.
- **On a phone:** Save stays in the `StickyActionBar` while the footer is out of view, with its
  test id `submitTestId` plus `-sticky`. The page adds no bar or padding of its own. A refused
  save scrolls `errorMessage` into view and focuses it, wherever Save was pressed. A refusal that is
  its own notice (Create contest's full plan) is wrapped in `FormPageRefusal`, which does the same.
- **Story:** [hand-wired-form-page.stories.tsx](./hand-wired-form-page.stories.tsx)

### `FormSection`
One part of a setup form inside its card.
- **Props that matter:** `title`; `step` for the number in a filled circle when the form is a
  sequence (1 Event, 2 Format); how it works goes behind a (?), never a sentence under the title.
- **Story:** [form-section.stories.tsx](./form-section.stories.tsx)

### `ChoiceCard`
A radio choice drawn as a card, for options that need more than a label.
- **Props that matter:** `isSelected`, `onSelect`, `isDisabled` (stays visible so its content can
  say why); `ChoiceCardText` for a label and description. Put the cards in `role="radiogroup"`.
- **Story:** [choice-card.stories.tsx](./choice-card.stories.tsx)

### `FilterPicker` and `YearPicker`
A labelled drop-down filter. `YearPicker` is the one season picker, the `FilterPicker` labelled
"Season".
- **Use when:** a choice from a set that comes from data or is longer than four. A filter that
  changes every tab or the whole page goes in the header's `tabsEnd`; one that narrows a grid's
  chosen view goes in its `viewFilter`; else at the end of its section's title row. On a phone it
  stands in for a side column of sports and leagues (`ChoiceList`).
- **Don't use when:** the set is two to four fixed views of one list or card (`views`).
- **Props that matter:** `label`, `options` (flat, or in named groups), and one of three ways to
  choose: `param`, and the picker keeps the choice in the page's address; options with `to` and
  `isChosen`, and it goes to the choice's link (`onPick` for what else happens then); or `value`
  with `onChange`. An option's `mark` is a fact written as words after its name.
- **Story:** [filter-picker.stories.tsx](./filter-picker.stories.tsx),
  [year-picker.stories.tsx](./year-picker.stories.tsx)

### `Switch`
The switch (a toggle): one setting that is on or off and takes effect the moment it is flipped.
- **Use when:** the setting applies at once and has no Save, such as an email notification. It is
  the `aside` of a `SectionRow` with `layout="setting"`.
- **Don't use when:** the yes or no is inside a form and is saved with it: that is
  `field.yesNo`, a checkbox.
- **What it does for you:** give it `action={{ write, request }}` and it saves the flip itself
  (#4254). It shows where it is going at once, with a spinner in its knob, and takes no second
  press until the save lands. Then it says a quiet "Saved" beside itself. Refused, it goes back
  and says its name and why in the app-level message, which stays until dismissed. Switches given the same
  write are one group: the others wait while one saves, and "Saved" shows beside the latest.
- **Don't use when:** the choice is saved with a form (`Checkbox`); it filters or changes the view
  of what is on the page (a list's `views`); it is one of several choices (`FilterPicker`); it is an
  action, or should ask first (`Button`).
- **Props that matter:** `checked` (what the API last said), `label` for a screen reader, and
  `action`: an `apiSaveOnPress` write and the request for the value flipped to.
- **Don't:** call `useWrite` beside it, hold the flipped value on the page, or draw its "Saved" or
  its refusal. `onCheckedChange`, a switch that saves nothing, is in transition and takes no new
  caller.
- **Story:** [switch.stories.tsx](./switch.stories.tsx)

### `PickChoice`, `PickChoiceSet` and `PicksSavedLine`
The pick choice: one choice among an entry's picks that saves the moment it is pressed (#4252).
It is the one pressable surface of every pick screen. A drawing in `features/contests` (a game's
side, a player's row, a board's box, a bracket game's team) supplies only what is inside it.
- **Use when:** the choice is the person's answer in a contest and saves on the press.
- **What it does for you:** give it `pick={{ write, request, label }}` and it owns the press. It
  shows where it is going at once, with a spinner, and takes no second press until it lands. One
  save of its group is on its way at a time: a press on another choice meanwhile is taken, shown
  at once and sent in turn, in the order pressed (#4299), and the Submit of the same group waits
  until every press has landed. While another write of the group is on its way (the Submit, a
  save from the card) every choice is held (dimmed, no press). Saved, the group's one
  `PicksSavedLine` says "Saved" once the last press has landed, until the next press. Refused, it
  goes back and the app-level message names the pick and why, until dismissed or the next run in
  the group; the presses waiting behind it go back with it, and the one message adds how many
  ("The 2 picks after it were not saved either."). Presses still
  waiting when the person leaves the page inside the app are sent all the same; closing or
  reloading the tab loses the ones not yet sent.
- **The request:** in a set that takes `one` a press only ever chooses, so each choice's
  `request` is always the one that chooses it, also while it is the saved pick (the person may
  press another and come back before either lands). In a set that takes `several` it adds the
  choice or takes it away.
- **The set:** every choice stands in a `PickChoiceSet`, which names what is being chosen and says
  whether it takes `one` (a radio group; the earlier choice gives way as soon as another is
  pressed) or `several` (pressed buttons). Which it is comes from the contest's rules in the API's
  answer. Arrow keys move between a set's choices without choosing, since a choice is a save.
- **The group:** choices given the same write wait for each other. Writes that must also wait (a
  pick and its unpick, the Submit, the card's save) are named once, at module level, with
  `writesThatWait` in `lib/api-writes.ts`.
- **Don't use when:** the value is saved with a form (a radio or checkbox field); it is a setting
  that is on or off (`Switch`); it happens once (`Button` given its action); it changes what the
  page shows (a list's `views`, `FilterPicker`); it can no longer change (`LockedChoice`).
- **Props that matter:** `isChosen` and `unavailable` (why it cannot be pressed, shown at its
  end), both facts from the API's answer; `pick`. `trial` is for the setup preview alone, which
  saves nothing.
- **Don't:** call `useWrite` beside it, hold "which one is saving" or the chosen value on the
  page, draw its refusal, work out `unavailable` from what else is chosen, or give a drawing a
  press of its own. A new drawing is a review question.
- **Story:** [pick-choice.stories.tsx](./pick-choice.stories.tsx)

### `DateTimeField` and `TimeZoneSelect`
A date and time entry box in the member's zone, and the time zone drop-down (US zones first).
- **Props that matter:** convert with `toDateTimeLocalValue` and `dateTimeLocalValueToIso`.
- **Story:** [date-time.stories.tsx](./date-time.stories.tsx),
  [time-zone-select.stories.tsx](./time-zone-select.stories.tsx)

### `IconPalette`
A grid of icons to choose one from, such as a league's icon in its Edit dialog.
- **On a page, not a dialog:** keep it closed behind the chosen icon and Change, in an
  `ExpandableRow`, as `TeamIconField` in `features/teams` does for Create team, Edit team and
  Join league.
- **Story:** [icon-palette.stories.tsx](./icon-palette.stories.tsx)

## Tables

### `DataGrid`
A table that needs search, sorting or filters. It never pages: every row shows, and
filters and search narrow them. Above it the grid prints its row count, "12 entries", or
"5 of 12 entries" while a filter or the search narrows it; no page prints one of its own beside it.
- **Props that matter:** `rowNoun` (required: what one row is, a `page.shared.gridRow…` display
  string with `_one` / `_other` forms; add one there for a new kind of row); `search` (one box over every text column and all of a name's words) or the header's `searchTerm`;
  `views` (the list switch in the card's header, see *The list switch*), `viewFilter` (a
  `FilterPicker`'s props, beside the views, for the chosen one) and `viewStatus` (stands in for
  the table while the chosen view loads or fails); `showColumnFilters` (on by
  default: each filterable header shows a funnel). A list that can grow to hundreds of rows uses
  `search`. Each column states its type in `meta.type` (`DataGridColumnType`):
  `text`, `enum`, `boolean` (`nullable` adds (Blank)), `number`, `date`, `datetime` or
  `dateRange` (`direction` required, `format` words or numeric, `blank` for an empty cell's
  words); or a kind the grid draws whole: `name` (what the row is, with its link, one line under
  it, "Yours" and an (i)), `status` (an enum's badge), `figure` (a place, points or total in
  the API's own text) or `team` (a team picked in a bracket, marked right or wrong). The accessor returns the real value, and the grid writes number and
  date cells itself, and the whole of a `name`, `status`, `figure` or `team` cell, whose column gives no
  `cell`; a column without a type neither sorts nor filters. An `enum` column gives its shared
  enum's `order` and `label`, or `values` in their natural order, plus `initial` for a starting
  filter and `manyPerCell` for a cell holding a list. The list gets a search box above eight
  values: a short list is read at a glance, and a box there is one more thing to skip. Blank
  cells (nothing, null, an empty word or range) sort last both ways. Clear all filters clears
  everything, a column's `initial` selection included. `initial` is read once, when the grid
  first renders.
  `meta.info` gives a column an (i) after its name. `getRowLink` (a › at the row's end) or
  `openRowDialog` (a ⤢ button there) makes the whole row open its page or dialog; the icon
  shares the pinned last column with `rowActions`.
  Inside a router the grid keeps its column filters and sort in the page link (a parameter named
  by `urlKey`, `grid` unless set), so a filtered grid can be bookmarked or shared; a page with
  two grids gives each its own `urlKey`. Apply and sort push a step Back returns from; a link
  the grid can't use is ignored. A date filter keeps its span, so "Past 2 hours" is resolved
  again when the link opens, and each minute while the grid stays open; a picked range is fixed.
- **Story:** [data-grid.stories.tsx](./data-grid.stories.tsx), and every column type's filter in
  [data-grid-date-filter.stories.tsx](./data-grid-date-filter.stories.tsx)

### `SimpleTable`
A small table with no search, sort or paging: a top five, a plan comparison. One wider than its
place scrolls sideways in its own box, which is then a Tab stop the arrow keys scroll.
- **Use when:** a few fixed things are compared feature by feature, or a section holds a small
  read-only table.
- **Don't use when:** the rows are records a person sorts, filters or opens, or there are too many
  columns for a phone even with the first one held (`DataGrid`).
- **Props that matter:** built from `TableHead`, `TableBody`, `TableRow`, `TableHeaderCell` and
  `TableCell`; `density="compact"` inside a padded card, which sets the text size too;
  `surface="inverse"` on navy; `numeric` for figures; `aria-label` names the table, and its scroll
  box while it scrolls.
  - `firstColumn="stays"` holds every row's first cell at the left edge while the rest scroll.
  - `isHighlighted` on a `TableRow` marks the viewer's row; on a column's header cell and each of
    its body cells it tints the one column that is the reader's own or recommended, matched by its
    code, never its place.
  - `TableCheckCell` with `included` is a tick or a dash with its words for a screen reader. More
    than two values is a `StatusBadge` in a `TableCell`.
  - `note` is one short line under a cell's value ("You use 34"), shown when the API says so.
  - `TableGroupRow` heads a group and folds it with the `ExpandableRow` chevron; `summary` is a
    folded group's figure per column, a fact from the API.
- **Story:** [simple-table.stories.tsx](./simple-table.stories.tsx)

### `Board` and `BoardCell`
A game board drawn as a square grid of small cells, such as the 10x10 squares board: navy team
bands on its edges, a number beside each row and column, and cells holding a short code.
- **Use when:** every cell must show at once on a phone, so a cell holds a code (an entry's
  initials from `formatEntryInitials`), never a full name.
- **Don't use when:** the rows are things with names and figures; that is a `SimpleTable` or a
  `DataGrid`.
- **Props that matter:** `Board` takes its two bands, its `rows` and `columns` (the number at the
  head of each, and whether it is live) and `renderCell`. `BoardCell` takes its `state` (the
  viewer's own, or a linked entry's, are shaded blue, winners gold, the live one outlined green),
  `code`, a corner `tag` such as "Q1" or "Now", and the `name` a screen reader says. Give it
  `pick` when a press saves (a `PickChoice` in a `PickChoiceSet`), `peek` when a press opens its
  holder, or neither when it is only looked at.
- **Story:** [board-cell.stories.tsx](./board-cell.stories.tsx)

## Dialogs

Every dialog is one of four types (`rules/ux-rules.md` §3 *Placement And Layout Conventions*).
The dialog frame they share is private to `modal-templates.tsx`, so feature code cannot open a
raw one.

### `FormDialog` (the one form, in a dialog)
The form is one piece with frames around it; `FormDialog` is one of its two frames, and `FormPage`
(a whole page or one section of a page) is the other. Every frame checks, saves, refuses and closes
the same way, so a screen writes none of that.
- **Use when:** an edit of up to three simple fields, opened from an Edit button, or a quick
  create opened from a list or a button: `creates` is the button's word, and the button is on
  from the start.
- **Don't use when:** more than three fields, a field that needs room, or sections (`FormPage`);
  a thing looked at before it is changed (`DetailEditModal`); a one-way action with nothing to
  fill in (a `Button` whose write asks).
- **A screen gives:** `schema` (the generated request schema, or a `pick` of it: every limit is
  read from it, and a hand-written schema is never needed), `fields` (the fields as data, each named by a key of the schema, made with the builder; the
  kinds are listed under *The form's field kinds* below), `values` (what it starts from), `write` and `request`, `title`, `open`,
  `onClose`, and one `testId` (the dialog is `-dialog`, Save is `-save`, the message is
  `-message`, each field is `-<key>`).
- **The form's field kinds** (`field.<kind>(key, { label, ... })`):
  - `text`: one line. `as: "email"` and `as: "code"` set the keyboard and the lettering only.
  - `longText`: a description or a message.
  - `password`: with show and hide. `confirm` adds the box it is typed into again. That the two
    match is the only check the form itself owns; every other check is the API's request schema.
  - `number`: a text box read as a number. Bounds are the schema's; `min` and `max` only for a
    bound an API read gave.
  - `select`: one of a list, as a drop-down.
  - `choice`: one of a few, all on show: segments, or `look: "cards"`. An option may be
    `unavailable` with the API's reason.
  - `checks`: any number of a list, a tick each. An option may be `locked` with the API's reason.
  - `yesNo`: one yes or no saved with the form, as a checkbox. Not when it takes effect at once:
    that is a `Switch`.
  - `emails`: many addresses in one box.
  - `timeZone`: a time zone.
  - `icon`: one icon out of a set.
  - On any kind but the icon: `locked` (the API's reason the value cannot change), `helperText`
    as a function of the form's values (words only, never a worked-out fact), and
    `shownWhen: { field, is }` (shown only for those values of another field; unsent and
    unchecked while hidden). On `select`, `number` and `choice`: `proposes`, which fills another
    field from rows an API read gave until the person sets that field themselves.
- **A refusal's details:** a refusal the API says is about one field the form draws is said
  under that field (the form reads `refusedFieldOf`, never a code); a step the refusal offers
  is the message's one link when the screen gives `offerTo`, its route for the step.
- **A screen cannot give:** a busy flag or busy words, a refusal or where it shows, its own Save
  or Cancel, a reset, a length typed by hand, a field's "required" sentence.
- **What it does:** checks on Save and says what is wrong under the field, in the field's name
  ("League name is required."), with the keyboard on the first one; trims text and sends an
  optional text left empty as null where the schema takes null and as absent where it does not;
  two presses in one instant send once; a check that fails on a value with no field says so at
  the top of the form; Save is off until something has changed, and Cancel, the X
  and Escape are never off; while saving, the button spins and every field, Cancel, the X and
  Escape are held; refused, it stays open and says why at the top of the form, which takes the
  keyboard; leaving with changes asks "Discard your changes?".
- **A field kind that is missing** is raised and added to the builder in `form.tsx` first. It is
  never drawn on the screen beside the form.
- **Story:** [form-dialog.stories.tsx](./form-dialog.stories.tsx)

### `FormModal`
In transition (#4236): the dialog frame before `FormDialog`. New code uses `FormDialog`; each
caller moves in its area's rebuild, and this leaves with the last one.
Edit or create something of up to three simple fields, opened by a query parameter so Back and
links still work. A save closes it and confirms with a toast, never a success box.
- **Props that matter:** `saveLabel`, `onSave`, `isPending` and `pendingLabel`, `canSave`,
  `error`.
- **Story:** [modal-templates.stories.tsx](./modal-templates.stories.tsx)

### `ConfirmDialog`
Yes or no before a destructive or irreversible action: inactivate, delete, leave, remove.
- **Props that matter:** `tone="danger"` when it destroys or removes; `confirmationInput` for
  type-to-confirm; `error` for why the last try failed (a red `Notice` above the buttons, and the
  dialog stays open).
- **Story:** [modal-templates.stories.tsx](./modal-templates.stories.tsx)

### `ReadOnlyDetailModal`
Look only: payloads and metadata, a sentence on why an action
isn't available (`size="sm"`), or a whole page shown unboxed (`size="xl"`,
`isFullScreenOnPhone`), such as a pick screen's preview. A look-only dialog may carry one
`action` that changes nothing, such as a provider's Check now, after Close. Without
`detailContent` its details stand alone, with no box under them.
- **Story:** [modal-templates.stories.tsx](./modal-templates.stories.tsx)

### `DialogActions`
`DialogActions` is the shared footer of `FormModal` and `ConfirmDialog`: Cancel, then the one
action, both held while it runs. The dialog frame the templates are built on is not exported;
a dialog shape none of the templates covers is a gap, raised as a new component or an enhancement.
- **Story:** [dialog-actions.stories.tsx](./dialog-actions.stories.tsx)

## Feedback

### `QueryState`, `LoadingState`, `EmptyState`, `ErrorState`, `InlineError`
A read's loading, error and empty states, one look everywhere (`rules/ux-rules.md` §6
*Page-Level State Communication*).
- **Use when:** `QueryState` for one query outside a section's `reads`: in a dialog, a peek, or a
  piece of a section whose read needs a value from the section's. Its Try again is the query's own
  `refetch`. `ErrorState` hand-drawn takes `onRetry`
  (`refetchFailed(...)` when it waits on several reads, `null` when reading again cannot help).
  `InlineError` for a one-line failure beside what failed, such as a refused save.
- **Props that matter:** `size` (a card of its own by default, `inline` for one line inside a
  card, `tile` for a body under a fixed header, `plain` inside a padded body); `rows` for faint
  placeholder rows in a list.
- **Don't use when:** a section waits on the read; that is `SectionCard` with `reads`. Never
  hand-type a `text-destructive` or "Loading..." paragraph, and never branch on `isLoading` or
  `isError` in new code.
- **Inside a shared piece:** one that takes `reads` runs them with `useReads` and draws the answer
  with `ReadStates` (`use-reads.ts`, `read-states.tsx`), so the order and the look stay one.
- **Story:** [state.stories.tsx](./state.stories.tsx), [read-states.stories.tsx](./read-states.stories.tsx)

### `ServerErrorBar`
A failure bar with an optional Retry, for a form's blocking server error.
- **Props that matter:** `error`, `title`, `onRetry`.
- **Story:** [server-error.stories.tsx](./server-error.stories.tsx)

### `ProgressIndicator`
A bar for a value against a limit.
- **Props that matter:** `value`, `max`, `label`, `tone="danger"` past a limit.
- **Story:** [progress.stories.tsx](./progress.stories.tsx)

### Toasts: `Toaster`, `showToast`, `useMutationActionWorkflow`
A save that went through closes its dialog and confirms with a toast.
- **Use when:** completed create, update, lifecycle, copy, invite and delete outcomes. A write's
  toast is the `saved` of its definition (`apiWrite` in `@/lib/api-writes`,
  `rules/react-ui-rules.md` §4 *Writes*), which also holds its invalidation and log lines.
  `showToast` is for an outcome that is not a write (a copied link), and for a write's refusal
  whose row or dialog is gone by the time it is known. `useMutationActionWorkflow`
  is the old way, going file by file (#3613). The app's one `Toaster` is mounted at the root, so a toast outlives the
  dialog it closed or the page it left.
- **Don't use when:** validation the user must fix before submitting; that is an inline
  `Notice`, `ServerErrorBar` or `FormModal` error. Never `alert()` or a green success box.
- **Tests:** a test that asserts a toast renders `<Toaster />` beside the component; the setup
  clears toasts after each test.
- **Story:** [toast.stories.tsx](./toast.stories.tsx), [toaster.stories.tsx](./toaster.stories.tsx)

## Layout

Four pieces own the space between things, so a page names a gap and never types a `space-y-`,
`gap-`, flex or grid class. None takes `className` or `style`: a gap or column count they don't
offer is raised as a change to the piece, not typed on the page.

### `Stack`
Things one under another with an even gap.
- **Use when:** spacing a page's sections, or the blocks inside a dialog or a tile.
- **Don't use when:** you are inside a `SectionCard` (`SectionRows` or `SectionStack`, whose
  blocks are divided by a line), or spacing a form's fields (the form lays them out).
- **Props that matter:** `gap` (`tight` 8px, `normal` 16px and the default, `section` 24px);
  `as` (`section`, or `ul` / `ol` when the children are list items).
- **Story:** [layout.stories.tsx](./layout.stories.tsx)

### `Row`
Things side by side that wrap when they run out of room.
- **Use when:** a line of chips, or a card's actions.
- **Don't use when:** it is a dialog's or form's Save and Cancel (the frame places them), a field
  beside its button (a field is full width, so the button drops under it: inside a form the form
  lays them out, and anywhere else raise it as a piece of its own), or a label beside its value
  (`FactList`, `SectionRow`).
- **Props that matter:** `gap` (`tight` 8px and the default, `normal` 12px); `align`; `justify`
  (`between` pushes the two ends apart); `onPhone="stack"` puts each child on its own full-width
  line on a phone.
- **Story:** [layout.stories.tsx](./layout.stories.tsx)

### `Grid`
Equal columns that collapse on a phone.
- **Use when:** tiles or cards of equal weight.
- **Don't use when:** they are headline numbers (`MetricGrid`, which keeps its own columns) or a table of data (`SimpleTable`,
  `DataGrid`). Unequal columns, such as a side panel, are the page frame's: raise it.
- **Props that matter:** `columns` (`2`, or `3`, which passes through two); `gap` (`tight` 8px,
  `normal` 16px and the default).
- **Story:** [layout.stories.tsx](./layout.stories.tsx)

### `InlinePair`
A small thing beside the words it belongs to, never parted by a line break.
- **Use when:** an icon and its words, a value and its marker, or a name and its (?), inside a
  line, a cell or a title.
- **Don't use when:** the things may wrap apart (`Row`), or the badge belongs to a row, a header or
  a section title, which have a place for it (`nameAddon`, `status`, `trailing`).
- **Story:** [layout.stories.tsx](./layout.stories.tsx)

### `StickyActionBar`
The slim bar a phone keeps at the bottom while `watch`, the block it stands in for, is out of
view: an event page's hero button, a pick page's submit section, or the action row of a `FormPage`
or `PublicInviteJoinPage`. Wider screens never show it.
- **Don't use when:** the page is on `FormPage` or `PublicInviteJoinPage`; the template brings it.
- **Story:** [sticky-action-bar.stories.tsx](./sticky-action-bar.stories.tsx)

## Primitives

### `Button` and `LinkButton`
Every button and every link drawn as a button.
- **Props that matter:** `variant` (`primary`, `secondary`, `ghost`, `inverse`, `danger`, `icon`,
  `link`, `count` for a count that opens what it counts, `choice` with `isSelected` for a picked
  option row), `size` (`sm`, `smIconOnPhone`, `md`, `lg`, `icon`, `iconSm`), `layout="row"` for a
  button drawn as a line of content (a list row, a card toggle, a pick), and `placement` for where
  it sits (`width`, `spaceAbove`, `spaceAfter`, `atRowEnd`, `noShrink`, `inLine`).
- **What it does for you:** give it `action={{ write, request }}` and it runs the write itself
  (#4236). It holds itself busy (a spinner before the same words) so it cannot be pressed twice,
  asks first when the write's definition has `asks`, and says how it went in the app-level
  message: the write's confirmation, or the refusal in words, which stays until dismissed. A
  refusal shows inside the question while that is open. `then` is where the
  screen goes once it has saved. `unavailable="…"` turns it off and says why in a line under it.
- **Use when:** one action saves at once (Start entry, Send reminder, Activate league), or the
  button does something on the page (`onClick`).
- **Don't use when:** it is a form's or dialog's Save or Cancel: the frame places those
  (`frame-buttons.tsx`, not exported). A link to another page is `LinkButton`. A setting that is
  on or off is `Switch`. One of several choices is `FilterPicker`.
- **Don't:** look for `className`: it has none. A new look is a variant here, a new placement a
  `placement` field. A button `shared/ui` draws itself (a tile's face) uses `buttonVariants`.
  Don't call `useWrite` beside a button, swap its words while it works, or draw its refusal or
  its confirm dialog on the page. `isLoading` and `disabled` are in transition and take no new
  caller (`rules/architecture-principles.md` §5 row J).
- **Story:** [action-button.stories.tsx](./action-button.stories.tsx),
  [button.stories.tsx](./button.stories.tsx), [frame-buttons.stories.tsx](./frame-buttons.stories.tsx)

## Product pieces

These know a product concept, so they live in the feature folder that owns it and other features
import them from there.

- **`TeamAvatar` and `TeamName`** (`features/teams`): a team's icon in its coloured square, and
  the icon beside the name, linked or plain, with the Yours and Inactive markers.
- **`FeatureList`** (`features/plans`): a plan's features one per line behind a tick or a dash,
  under a small-caps label. Features are not data rows, so it is not a `SectionRow` list.
- **`LifecyclePanel`** (`features/contests`): Manage contest's navy panel, the lifecycle
  `StageTrack`, one line on where things stand with the rule behind its (?), up to three
  numbers or the setup `CheckList`, then the stage's actions.
- **`EntryDetailsPeek`** (`features/contests`): the `DetailsPeek` for an entry.
- **The event page kit** (`features/event-pages/components`): `StartButton`, `LandingSection`,
  `NextUpCard`, `LandingDisclaimer`. An event page's hero is a `PanelCard` with `photo`.

## Page shapes

- **An admin list** is no template: a `PageHeader` (with the search box, or one action and the
  grid's own search), then a `DataGrid`, with `QueryState` for its states. Views go in the grid's
  `views`.
- **A page whose header names what is read** is a `Page` with `reads`. A header that is fixed text
  stays put, and the section that waits takes the read.
- **League pages and administration areas** use `NavigationBar` (drawn by the app shell), `ToolsArea`, `PageHeader`,
  settings tabs, a danger-zone `SectionCard` of `layout="action"` rows, and `FormPage` for a full-page edit
  (`rules/ux-rules.md` §12 *League Pages and Commissioner Tools*).
- **Public and landing pages** use `NumberedSteps` or `StepStrip`, `FaqList`, `ExpandableTile`,
  `Countdown`, `StickyActionBar` and the event page kit.

## Formatting Values

A value written on screen goes through `format.ts`, exported from the index:
`formatPlace` / `formatOrdinal` ("T2", "1st"), `formatNumber`, `formatCupPoints`, `formatMoneyCents`, `formatNumberList` and
`formatEntryInitials` (each entry's short code on a board: "BH", "S1", three letters when two
share a code), plus the date formatters from `date-time-format.ts`. A count with its noun ("1,000 entries") is a display string with
`_one` and `_other` forms, given the count as `count` and the formatted number as `n`. A list not on a
`DataGrid` prints its row count with `rowCountText` ("5 of 12 entries"), as the grid does. Numbers take the viewer's
locale from `useDisplayPreferences().locale`, so pass it in rather than fixing
`en-US`. Feature code never calls `toLocaleString`, `toFixed` or `new Intl.*Format`
itself; `poolmaster/no-inline-display-format` enforces it
(`rules/react-ui-rules.md` §5 *Environment And Time Discipline*).

## Where a Reusable Piece Lives

- A **generic** piece, one that knows nothing about the product (a heading, a
  row button, a table, an inline state), goes in `features/shared/ui`, with a story beside it.
- A **product** piece stays in the feature folder that owns its concept, such
  as `features/teams` (a team name), `features/contests` (a leaderboard or a
  contest row), `features/event-pages` or `features/auth`. Other features import
  it from there rather than copying it or moving it into the shared layer.

## The checks that hold the catalog

Each check fails CI. Those with a baseline list today's exceptions, and the list only shrinks
(`rules:check:baseline-ratchet` fails a PR that grows one).

| Check | Fails |
|---|---|
| `rules:check:gallery-stories` | a shared component with no story beside it |
| `rules:check:text-styles` | hand-written font size, weight, case or text colour classes |
| `rules:check:card-corners` | `rounded-2xl`, `rounded-3xl` or `rounded-4xl` outside the shared layer |
| `rules:check:titled-tiles` | a `Tile` with a hand-built title instead of a `SectionCard` |
| `rules:check:page-sections` | a page file drawing more than one section itself |
| `rules:check:duplicates` | a new near-identical block in the web app |
| `poolmaster/no-hand-written-query-states` | a hand-drawn loading, error or empty line |
| `poolmaster/no-inline-display-format` | `toLocaleString`, display `toFixed` or `new Intl.*Format` |
| `poolmaster/no-bare-ui-controls` | a bare `<button>`, `<input>`, `<textarea>` or `<table>` |
| `poolmaster/no-ad-hoc-more-info` | `InfoPopover` or a hand-built tooltip instead of the four more-info pieces |
| `poolmaster/no-raw-theme-colors` | a raw colour-scale class or a literal colour |
| `poolmaster/no-arbitrary-type-sizes` | a hand-typed `tracking-[…]` or `text-[…px]` |

## Theme Rules

Feature code uses semantic shared components and theme tokens, never raw scale colours. A
visual treatment belongs in the shared primitive or template that owns the pattern, not in every
page that uses it (`rules/react-ui-rules.md` §5 *Theme And Styling Discipline*).
