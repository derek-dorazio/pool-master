# PoolMaster Web App

This is the single active React web application for PoolMaster.

## Direction

- Build all new web functionality here.
- Use the generated `hey-api` client and exported shared types.
- Do not mirror backend DTOs locally.
- Do not add mock or fake runtime data to application code.

## Commands

```bash
npm run dev --workspace=@poolmaster/poolmaster
npm run build --workspace=@poolmaster/poolmaster
npm run test --workspace=@poolmaster/poolmaster
npm run test:coverage --workspace=@poolmaster/poolmaster
npm run gallery --workspace=@poolmaster/poolmaster        # component gallery on :6006
npm run gallery:build --workspace=@poolmaster/poolmaster  # static copy in storybook-static/
npm run gallery:inventory                                 # every shared and product piece as text: job, use when, not when
npm run pages:inventory                                   # every page as text: registry row, template, components, reads, menus
```

## Component Gallery

- Every shared UI component has a Storybook story beside it (`button.stories.tsx` next to
  `button.tsx` and `button.test.tsx`). The toolbar switches Light and Dark and the viewport
  menu Phone 390 and Desktop 1280. The rule is `rules/react-ui-rules.md` *Component Gallery*.
- **The inventory.** Each story file's `meta` carries an inventory entry for every piece it shows
  (`satisfies GalleryMeta<...>`, `.storybook/inventory.ts`): its kind, its job, when to use it,
  and when not to with the piece to use instead, named as `{ Tile }` so a renamed or deleted
  piece stops the file compiling. The gallery's first page is the table built from those
  entries, each piece's page shows its entry and its options from the comments on its props,
  and `npm run gallery:inventory` prints the same rows as text (add `-- composite`, or a word to
  search for). Nothing built from the entries is committed. `gallery:build` refuses when a
  shared piece has no entry, when a product piece (a component in a feature's `components/`
  folder) has no entry or is missing from the folder's `index.ts`, or when an entry points at a
  piece with none.
- **The page inventory.** `npm run pages:inventory` prints one entry per page in the page
  registry: its row (key, address, who may open it, title, description, purpose), then the
  template, shared components and generated reads and writes it imports, and the menus that
  name it (add a word to search for). Built by `scripts/print-page-inventory.mjs` from the
  registry, `routes/page-modules.tsx`, the menus and the component inventory; nothing it
  prints is committed and no check reads it.
- Dev only: `src` never imports a story, so the app bundle carries none, and stories are left
  out of coverage.
- CI builds the gallery in `poolmaster-build`, so a story that no longer fits its component
  fails there, and keeps the build as the run's `component-gallery` artifact.
- The published copy is on the repository's GitHub Pages site, public as the repository is and
  marked `noindex`. `.github/workflows/gallery.yml` rebuilds and publishes it after each merge to
  `main` that touches the web app or the contract package; it gates nothing
  (`docs/CI-AND-QUALITY-GATES.md`, *The component gallery on GitHub Pages*).

## Build Metadata

- Production builds emit `dist/version-info.json`.
- The file records the deployed webapp version, generated client SDK version, service version, git SHAs, build number, build time, and release-prefix context.
- App code reads the same metadata, compiled in at build time, through `getEmbeddedVersionInfo()` in [src/lib/version-info.ts](./src/lib/version-info.ts); the client logger stamps every entry with its webapp version.

## Event Page Link Previews

- With `POOLMASTER_WEBAPP_URL` set (the QA deploy sets it), the build also writes `dist/play/<sport>/<league>/<slug>/index.html` for each event page with copy (and one at `dist/play/<sport>/<slug>/`, its address before #2466): the app's `index.html` with that page's Open Graph tags. CloudFront serves these only to link-preview crawlers.
- Each event page needs a preview image in `public/og/`. After adding or changing a page's copy, run `node scripts/render-link-preview-images.mjs` here and commit the image; a unit test fails while one is missing.

## Important

- `clients/admin` has been retired and removed.
