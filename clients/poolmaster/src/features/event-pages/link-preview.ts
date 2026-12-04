import { buildEventPagePath, PRODUCT_NAME, type EventPageAddress } from '@poolmaster/shared/domain';
import { EVENT_PAGE_COPY, type EventPageCopy } from './event-page-copy';

/** Where the preview images sit in `public/`, and so in each release. */
export const LINK_PREVIEW_IMAGE_DIR = 'og';

/** What a chat app or social site draws when an event page's link is pasted (#1010). */
export interface LinkPreview {
  /** The page's path, `/play/football/nfl/championship-weekend`. */
  path: string;
  /**
   * The page's address from before its league was in it (#2466), `/play/football/championship-weekend`.
   * Links already shared carry it, so its shell is written too, naming the page's own path.
   */
  sportAddressPath: string;
  title: string;
  description: string;
  /** The image's file name in `public/og/`. */
  imageFile: string;
  /** Over the name on the image, as on the page: "NFL conference championships". */
  eyebrow: string;
  /** The image's row of ways to play, in the page's order: "Bracket", "Squares". */
  contestTypes: readonly string[];
}

/**
 * `football-nfl-championship-weekend.jpg`: one 1200 by 630 JPEG per event page, kept small
 * because WhatsApp drops a preview image over about 300 KB.
 */
export function linkPreviewImageFile(path: string): string {
  return `${path.replace(/^\/play\//, '').replaceAll('/', '-')}.jpg`;
}

function linkPreview(address: Pick<EventPageAddress, 'sportUrlSegment' | 'sportLeagueUrlSegment' | 'urlSegment'>, copy: EventPageCopy): LinkPreview {
  const path = buildEventPagePath(address);
  return {
    path,
    sportAddressPath: `/play/${address.sportUrlSegment}/${address.urlSegment}`,
    title: copy.name,
    description: copy.hook,
    imageFile: linkPreviewImageFile(path),
    eyebrow: copy.eyebrow,
    contestTypes: Object.values(copy.offers).map((offer) => offer.contestTypeName),
  };
}

/**
 * Every event page with its own copy gets a preview. A page without copy shares as the app does:
 * its link still opens, with no card.
 */
export function eventPageLinkPreviews(): LinkPreview[] {
  return Object.entries(EVENT_PAGE_COPY).flatMap(([sportUrlSegment, leagues]) =>
    Object.entries(leagues).flatMap(([sportLeagueUrlSegment, pages]) =>
      Object.entries(pages).map(([urlSegment, copy]) => linkPreview({ sportUrlSegment, sportLeagueUrlSegment, urlSegment }, copy))));
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

/**
 * The app's built `index.html` with the page's Open Graph and Twitter tags: what a link-preview
 * crawler reads, since it runs no script. `appUrl` is the site's origin and `assetBase` the
 * release's path, as the build was given them; both make the tags' addresses absolute.
 */
export function withLinkPreview(indexHtml: string, preview: LinkPreview, appUrl: string, assetBase: string): string {
  const origin = appUrl.replace(/\/+$/, '');
  const base = assetBase.endsWith('/') ? assetBase : `${assetBase}/`;
  const title = `${preview.title} | ${PRODUCT_NAME}`;
  const tags: [string, string, string][] = [
    ['name', 'description', preview.description],
    ['property', 'og:type', 'website'],
    ['property', 'og:site_name', PRODUCT_NAME],
    ['property', 'og:title', preview.title],
    ['property', 'og:description', preview.description],
    ['property', 'og:url', `${origin}${preview.path}`],
    ['property', 'og:image', `${origin}${base}${LINK_PREVIEW_IMAGE_DIR}/${preview.imageFile}`],
    ['property', 'og:image:width', '1200'],
    ['property', 'og:image:height', '630'],
    ['property', 'og:image:alt', `${preview.title}: ${preview.description}`],
    ['name', 'twitter:card', 'summary_large_image'],
  ];
  const meta = tags.map(([key, name, value]) => `    <meta ${key}="${name}" content="${escapeHtml(value)}" />`).join('\n');
  if (!/<title>[^<]*<\/title>/.test(indexHtml) || !indexHtml.includes('</head>')) {
    throw new Error('index.html has no <title> or </head> to add link preview tags to');
  }
  return indexHtml
    .replace(/<title>[^<]*<\/title>/, `<title>${escapeHtml(title)}</title>`)
    .replace('</head>', `${meta}\n  </head>`);
}
