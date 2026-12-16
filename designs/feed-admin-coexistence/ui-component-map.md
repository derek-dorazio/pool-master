# Mock element to existing UI piece

Derek, 2026-12-16 02:15Z (decisions log #3260): the real build uses the existing shared UI pieces and page template structures. Nothing new is invented unless a new paradigm is decided by him. The mocks are static pictures drawn to look like the app; they are not the components. This table is the mapping every UI ticket of epic #3280 builds to. The catalog is `clients/poolmaster/src/features/shared/ui/README.md`; where it and this table differ, the catalog wins and the builder says so on the ticket. Where neither has a fit, the builder stops and raises it as a new paradigm; it is not built quietly.

| In the mocks | Existing piece |
|---|---|
| Top of a page: title, breadcrumb, status chip, meta line, at most two actions | `ManagePageHeader` (root admin wrapper of `PageHeader`) |
| Tabs under a page title (league, event, Findings) | `PageTabs` (Findings: the existing `findings-page-tabs.tsx`) |
| The top menu and its Settings item | the one menu definition in `manage-navigation.ts`, drawn by `nav-menus.tsx` / `DropdownMenu` |
| A card on a page (Setup checks, Syncs, Events, Field, Seasons, slots) | `SectionCard`, one file per section |
| Any grid with sort, filter or search (Findings, Overrides, Starting soon, Sports, Events, Field, Rounds and results) | `DataGrid` with its column filters; state in the address as today |
| A small table inside a dialog or card | `SimpleTable` |
| Filter and view choices above a grid, zoom choices | `FilterPicker`, `ViewFilter`, `ChoiceChips` |
| Every badge: Feed, Worked out, Admin (Fill, Correction, Kept), severity, flags, counts | `StatusBadge` |
| Setup checks list | `CheckList` |
| Syncs card on a league and on an event | the existing `league-syncs-card.tsx` and `event-syncs-card.tsx` |
| Load a document screen | the existing `root-admin-load-document-page.tsx` and its sections; steps by `StepStrip` or `NumberedSteps`; problems and results by `Notice` |
| A row's dialog with one line per value | a modal from `modal-templates.tsx` holding `FactList` rows in the "setting" layout, each with its own buttons |
| Editing one value or one line | `FormModal` with `FormField` (up to three fields); bigger is a `FormPage` |
| Any confirm with a consequence sentence | `ConfirmDialog` with the existing `admin-override-confirm.tsx` pattern; the sentence comes from the API (#3300) |
| "What happens" and warning boxes | `Notice` |
| Row buttons and overflow | `Button`, `RowActionsMenu` |
| Help marks | `HelpTip` (?), `DetailsPeek` (i) |
| Dates, counts, numbers | `DateTime` and the `format.ts` formatters |
| Loading, failed, empty | `QueryState` |
| Bracket for setting seats | the members' bracket tree made shared (#3407), with `SeedChip` and `TeamLine` |
| The slot line on Rounds and results (status, settled, moves) | one `SectionCard` per slot with its status chip and actions, holding that slot's `DataGrid`. If `DataGrid` gains group headers later that is a catalog change, reviewed as one |
| Orange outlines, "Step n" labels, captions in the mocks | annotation only; not built |

## New paradigms, for Derek to decide

| # | Element | Why it is new | Where |
|---|---|---|---|
| 1 | A dated track: phase bands, slot blocks and event bars laid on a calendar | No existing piece draws things on dates (`StageTrack` shows stages, not dates) | Season timeline, option A (`mockups/season-timeline.html`) |
| 2 | A side bracket marking the rows one event covers | Small new drawing on a `DataGrid` | Season timeline, option B |

Everything else in the mocks maps to a piece above.
