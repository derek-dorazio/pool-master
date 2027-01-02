import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProviderDocument } from '@/lib/api';
import { Toaster } from '@/features/shared/ui';
import { bindApiMocks } from '@/test/msw-api';
import { RootAdminLoadDocumentPage } from './root-admin-load-document-page';

// /manage/providers/load-document: the one screen that loads a document, with the download of the
// last one loaded for the sync it was opened from.

const mocks = vi.hoisted(() => ({
  getNewestProviderDocument: vi.fn(),
  getSampleProviderDocument: vi.fn(),
  loadProviderDocument: vi.fn(),
}));

bindApiMocks(mocks);

const DOCUMENT: ProviderDocument = {
  kind: 'EVENTS',
  shapeVersion: 4,
  providerCode: 'POOLMASTER',
  providerLeagueCode: 'tour',
  providerSeasonId: '2026',
  events: [{ idKind: 'EVENT', externalId: 'open-1', name: 'The Open', startDate: '2026-07-16T00:00:00.000Z', end: { at: '2026-07-19T00:00:00.000Z', precision: 'DATE_TIME' }, providerSlots: [] }],
};

function fileOf(content: string) {
  return new File([content], 'events.json', { type: 'application/json' });
}

function renderPage(search = '?sportLeagueId=league-1&kind=EVENTS&download=LAST_LOADED') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`/manage/providers/load-document${search}`]}>
        <RootAdminLoadDocumentPage />
        <Toaster />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Load a document page', () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  it('loads a chosen document as the file holds it, then shows how many syncs were queued and the way to Activity', async () => {
    mocks.loadProviderDocument.mockResolvedValue({ data: { providerDocumentId: 'document-1', syncsQueued: 2, gamesNotHeld: [] }, status: 202 });
    renderPage();

    expect(screen.getByTestId('root-admin-load-document-submit')).toBeDisabled();
    await userEvent.upload(screen.getByTestId('root-admin-load-document-file'), fileOf(JSON.stringify(DOCUMENT)));
    await waitFor(() => expect(screen.getByTestId('root-admin-load-document-submit')).toBeEnabled());
    await userEvent.click(screen.getByTestId('root-admin-load-document-submit'));

    const loaded = await screen.findByTestId('root-admin-load-document-loaded');
    expect(loaded).toHaveTextContent('events.json was stored and 2 syncs were queued');
    expect(mocks.loadProviderDocument).toHaveBeenCalledWith(expect.objectContaining({ body: DOCUMENT }));
    expect(screen.getByTestId('root-admin-load-document-activity')).toHaveAttribute('href', '/manage/activity');
  });

  it('refuses a file that does not have a document\'s shape before any request, and lists where each problem is', async () => {
    renderPage();

    await userEvent.upload(screen.getByTestId('root-admin-load-document-file'), fileOf(JSON.stringify({ ...DOCUMENT, events: [{ idKind: 'EVENT' }] })));

    const problems = await screen.findByTestId('root-admin-load-document-problems');
    expect(problems).toHaveTextContent('Nothing was changed');
    expect(problems).toHaveTextContent('events › 0 › externalId');
    expect(screen.getByTestId('root-admin-load-document-submit')).toBeDisabled();
    expect(mocks.loadProviderDocument).not.toHaveBeenCalled();
  });

  it('says a file that is not JSON is not a document', async () => {
    renderPage();

    await userEvent.upload(screen.getByTestId('root-admin-load-document-file'), fileOf('not json'));

    expect(await screen.findByTestId('root-admin-load-document-problems')).toHaveTextContent('The file is not a JSON document');
  });

  it('lists where the API says a refused document is wrong, and keeps the choose step open', async () => {
    mocks.loadProviderDocument.mockResolvedValue({
      error: { error: { code: 'FST_ERR_VALIDATION', kind: 'INVALID_REQUEST', message: 'events.0.end.at: before its start', details: [{ path: ['events', 0, 'end', 'at'], message: 'before its start' }] } },
      status: 400,
    });
    renderPage();

    await userEvent.upload(screen.getByTestId('root-admin-load-document-file'), fileOf(JSON.stringify(DOCUMENT)));
    await waitFor(() => expect(screen.getByTestId('root-admin-load-document-submit')).toBeEnabled());
    await userEvent.click(screen.getByTestId('root-admin-load-document-submit'));

    expect(await screen.findByTestId('root-admin-load-document-problems')).toHaveTextContent('events › 0 › end › at');
    expect(screen.queryByTestId('root-admin-load-document-loaded')).not.toBeInTheDocument();
  });

  it('shows the words for the API\'s own refusal code when a well-shaped document is refused', async () => {
    mocks.loadProviderDocument.mockResolvedValue({ error: { error: { code: 'PROVIDER_TAKES_NO_DOCUMENTS', kind: 'VALIDATION', message: 'refused' } }, status: 422 });
    renderPage();

    await userEvent.upload(screen.getByTestId('root-admin-load-document-file'), fileOf(JSON.stringify(DOCUMENT)));
    await waitFor(() => expect(screen.getByTestId('root-admin-load-document-submit')).toBeEnabled());
    await userEvent.click(screen.getByTestId('root-admin-load-document-submit'));

    expect(await screen.findByTestId('root-admin-load-document-refused')).toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-load-document-problems')).not.toBeInTheDocument();
  });

  it('downloads the last loaded document of the sync it was opened from, asked by league, kind and event, and says what is not in it', async () => {
    mocks.getNewestProviderDocument.mockResolvedValue({ data: DOCUMENT });
    const saved: Blob[] = [];
    const createObjectURL = vi.fn((blob: Blob) => {
      saved.push(blob);
      return 'blob:document';
    });
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    renderPage('?sportLeagueId=league-1&kind=FIELD&download=LAST_LOADED&sportEventId=event-1');

    expect(screen.getByTestId('root-admin-load-document-page')).toHaveTextContent('An admin\'s corrections and fills since that load are not in it.');
    await userEvent.click(screen.getByTestId('root-admin-load-document-download'));

    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    expect(mocks.getNewestProviderDocument).toHaveBeenCalledWith(expect.objectContaining({ query: { sportLeagueId: 'league-1', kind: 'FIELD', sportEventId: 'event-1' } }));
    expect(saved).toHaveLength(1);
    expect(await Promise.all(saved.map(async (blob) => JSON.parse(await blob.text()) as unknown))).toEqual([DOCUMENT]);
    click.mockRestore();
  });

  it('says one sync was queued in the singular, and "Load another document" returns to the choose step', async () => {
    mocks.loadProviderDocument.mockResolvedValue({ data: { providerDocumentId: 'document-1', syncsQueued: 1, gamesNotHeld: [] }, status: 202 });
    renderPage();

    await userEvent.upload(screen.getByTestId('root-admin-load-document-file'), fileOf(JSON.stringify(DOCUMENT)));
    await waitFor(() => expect(screen.getByTestId('root-admin-load-document-submit')).toBeEnabled());
    await userEvent.click(screen.getByTestId('root-admin-load-document-submit'));

    expect(await screen.findByTestId('root-admin-load-document-loaded')).toHaveTextContent('events.json was stored and 1 sync was queued');
    await userEvent.click(screen.getByTestId('root-admin-load-document-again'));

    expect(screen.queryByTestId('root-admin-load-document-loaded')).not.toBeInTheDocument();
    expect(screen.getByTestId('root-admin-load-document-file')).toBeInTheDocument();
  });

  it('lists each game the document names that the API says no event has, and says nothing of them when there are none', async () => {
    mocks.loadProviderDocument.mockResolvedValue({ data: { providerDocumentId: 'document-1', syncsQueued: 1, gamesNotHeld: ['game-8', 'game-9'] }, status: 202 });
    renderPage();

    await userEvent.upload(screen.getByTestId('root-admin-load-document-file'), fileOf(JSON.stringify(DOCUMENT)));
    await waitFor(() => expect(screen.getByTestId('root-admin-load-document-submit')).toBeEnabled());
    await userEvent.click(screen.getByTestId('root-admin-load-document-submit'));

    expect(await screen.findByTestId('root-admin-load-document-games-not-held'))
      .toHaveTextContent('2 games in the document are not a game of any event, so no scores were taken for them: game-8, game-9.');
  });

  it('names one game the API says no event has in the singular', async () => {
    mocks.loadProviderDocument.mockResolvedValue({ data: { providerDocumentId: 'document-1', syncsQueued: 1, gamesNotHeld: ['game-8'] }, status: 202 });
    renderPage();

    await userEvent.upload(screen.getByTestId('root-admin-load-document-file'), fileOf(JSON.stringify(DOCUMENT)));
    await waitFor(() => expect(screen.getByTestId('root-admin-load-document-submit')).toBeEnabled());
    await userEvent.click(screen.getByTestId('root-admin-load-document-submit'));

    expect(await screen.findByTestId('root-admin-load-document-games-not-held'))
      .toHaveTextContent('1 game in the document is not a game of any event, so no scores were taken for it: game-8.');
  });

  it('shows the API\'s refusal and saves no file when nothing was loaded for the sync', async () => {
    mocks.getNewestProviderDocument.mockResolvedValue({ error: { error: { code: 'PROVIDER_DOCUMENT_NOT_LOADED', kind: 'NOT_FOUND', message: 'No EVENTS document has been loaded.' } }, status: 404 });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    renderPage();

    await userEvent.click(screen.getByTestId('root-admin-load-document-download'));

    expect(await screen.findByText('Nothing has been loaded for this yet.')).toBeInTheDocument();
    expect(click).not.toHaveBeenCalled();
    click.mockRestore();
  });

  it('downloads the sample for a sync nothing is loaded for yet, says what it is for, and never asks for a last loaded document', async () => {
    mocks.getSampleProviderDocument.mockResolvedValue({ data: DOCUMENT });
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:sample'), revokeObjectURL: vi.fn() }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    renderPage('?sportLeagueId=league-1&kind=EVENTS&download=SAMPLE');

    expect(screen.getByTestId('root-admin-load-document-page')).toHaveTextContent('The sample shows the shape a document takes');
    await userEvent.click(screen.getByTestId('root-admin-load-document-download'));

    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    expect(mocks.getSampleProviderDocument).toHaveBeenCalledWith(expect.objectContaining({ query: { sportLeagueId: 'league-1', kind: 'EVENTS' } }));
    expect(mocks.getNewestProviderDocument).not.toHaveBeenCalled();
    click.mockRestore();
  });

  it('offers no download when the address names no sync', () => {
    renderPage('');

    expect(screen.queryByTestId('root-admin-load-document-download')).not.toBeInTheDocument();
    expect(screen.getByTestId('root-admin-load-document-file')).toBeInTheDocument();
  });
});
