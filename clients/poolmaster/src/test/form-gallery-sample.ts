import { apiWrite } from '@/lib/api-writes';
import { answerAfter } from '@/test/gallery-sends';
import { refusedByTheApi } from '@/test/refused-by-the-api';

/** For the form's gallery stories. The gallery has no API, so these writes answer by a timer. */
export type GalleryTeamAnswer = { team: { id: string } };
type Request = { path: { id: string }; body: unknown };

const log = { feature: 'gallery', action: 'gallery.save' };
const after = (milliseconds: number, lands: boolean) => () => ({
  mutationFn: () => new Promise<GalleryTeamAnswer>((resolve, reject) => {
    setTimeout(() => (lands ? resolve({ team: { id: 'team-1' } }) : reject(refusedByTheApi())), milliseconds);
  }),
});

/** Lands after a moment and confirms. */
export const gallerySaves = apiWrite<GalleryTeamAnswer, Request>(after(1500, true), { invalidates: () => [], saved: () => ({ title: 'Team saved', tone: 'success' }), log });
/** For a form that stays on its page: it answers what was sent, as an API answers a save, or refuses it. */
export const galleryAnswersWhatItSaved = <Body>(lands: boolean) => apiWrite<Body, { path: { id: string }; body: Body }>(() => ({
  mutationFn: answerAfter(1500, ({ body }) => {
    if (!lands) throw refusedByTheApi();
    return body;
  }),
}), { invalidates: () => [], saved: () => ({ title: 'Saved', tone: 'success' }), refused: { fallback: 'Another team in this league has that name.' }, log });
/** Is refused after a moment. */
export const galleryIsRefused = apiWrite<GalleryTeamAnswer, Request>(after(600, false), { invalidates: () => [], refused: { fallback: 'Another team in this league has that name.' }, log });

export const GALLERY_ICONS = [{ key: 'STAR', label: 'Star' }, { key: 'FLAG', label: 'Flag' }, { key: 'BOLT', label: 'Bolt' }] as const;
export const GALLERY_GLYPHS = { STAR: '★', FLAG: '⚑', BOLT: '⚡' } as const;
