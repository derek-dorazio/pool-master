import { ProviderSyncKind } from '@poolmaster/contract';
import { enumLabel } from '@poolmaster/contract/display-strings';
import { zProviderDocumentWritable } from '@poolmaster/contract/sdk/schemas';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { z } from 'zod';
import { Button, FormField, Input, LinkButton, Notice, SectionCard } from '@/features/shared/ui';
import type { LoadProviderDocumentData, ProviderDocumentLoadResponse } from '@/lib/api';
import { loadProviderDocument } from '@/lib/api';
import { errorIssuePaths, extractErrorMessage } from '@/lib/errors';
import { getLogger } from '@/lib/logger';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import {
  ACTIVITY_PATH,
  LOAD_DOCUMENT_EVENT_PARAM,
  LOAD_DOCUMENT_KIND_PARAM,
  LOAD_DOCUMENT_LEAGUE_PARAM,
} from './manage-navigation';
import { ManagePageHeader } from './manage-page-header';
import { syncFindingReads } from './sync-finding-reads';
import { activityReads } from './use-activity';
import { LAST_LOADED_DOCUMENT_HELP, LAST_LOADED_DOCUMENT_LABEL, useLastLoadedDocumentDownload } from './use-last-loaded-document';
import { leagueSyncReads } from './use-sport-league-page';

const logger = getLogger().child({ feature: 'root-admin-load-document' });

const SyncKindSchema = z.enum(ProviderSyncKind);

type DocumentBody = LoadProviderDocumentData['body'];

/** Where one problem is in the document, as a person would look for it: `games › 3 › homeTeamCode`. */
type ProblemPath = (string | number)[];

/** A chosen file, read: the document it holds, or where it does not have a document's shape. */
type ChosenFile =
  | { fileName: string; document: DocumentBody; problems: null }
  | { fileName: string; document: null; problems: ProblemPath[] | typeof NOT_JSON };

const NOT_JSON = 'NOT_JSON';

type Issue = z.core.$ZodIssue;

/**
 * Where each issue is. A document is one of several shapes, told apart by its `kind`, so a
 * document that fits none is reported once per shape: only the problems of the shape its own
 * kind names are listed, and a document with no such kind has one problem, its kind.
 */
function problemPathsOf(issues: readonly Issue[]): ProblemPath[] {
  return issues.flatMap((issue) => {
    const path = issue.path.filter((part) => typeof part !== 'symbol');
    if (issue.code !== 'invalid_union') return [path];
    const ofItsKind = issue.errors.find((shape) => !shape.some((inner) => inner.path.length === 1 && inner.path[0] === 'kind'));
    return ofItsKind === undefined ? [[...path, 'kind']] : problemPathsOf(ofItsKind).map((inner) => [...path, ...inner]);
  });
}

/** Reads a chosen file as a document. */
async function readChosenFile(file: File): Promise<ChosenFile> {
  let content: unknown;
  try {
    content = JSON.parse(await file.text());
  } catch {
    return { fileName: file.name, document: null, problems: NOT_JSON };
  }
  const parsed = zProviderDocumentWritable.safeParse(content);
  if (parsed.success) return { fileName: file.name, document: parsed.data, problems: null };
  return { fileName: file.name, document: null, problems: problemPathsOf(parsed.error.issues) };
}

function ProblemList({ problems }: { problems: ProblemPath[] | typeof NOT_JSON }) {
  if (problems === NOT_JSON) {
    return (
      <Notice data-testid="root-admin-load-document-problems" title="This document was not loaded" tone="danger">
        <p>The file is not a JSON document. Nothing was changed.</p>
      </Notice>
    );
  }
  return (
    <Notice data-testid="root-admin-load-document-problems" title="This document was not loaded" tone="danger">
      <p>Nothing was changed. Fix these places in the file and choose it again.</p>
      <ul className="list-disc pl-5">
        {problems.map((path) => {
          const place = path.length === 0 ? 'The document as a whole' : path.map(String).join(' › ');
          return <li key={place}>{place}</li>;
        })}
      </ul>
    </Notice>
  );
}

/** The download of the last document loaded for the sync the screen was opened from. */
function LastLoadedDocument({ asked }: { asked: { sportLeagueId: string; kind: ProviderSyncKind; sportEventId?: string } }) {
  const download = useLastLoadedDocumentDownload(asked);
  return (
    <div className="space-y-2">
      <p className="text-sm text-muted-foreground">
        Start from the last {enumLabel('ProviderSyncKind', asked.kind)} document. {LAST_LOADED_DOCUMENT_HELP}
      </p>
      <Button data-testid="root-admin-load-document-download" disabled={download.isPending} onClick={() => download.mutate()} size="sm" variant="secondary">
        {LAST_LOADED_DOCUMENT_LABEL}
      </Button>
    </div>
  );
}

/**
 * The one screen that loads a document for a provider that takes them (#3282), opened from a
 * league's or an event's Syncs row. The address only chooses which last document the download
 * fetches: a document states its own provider league, kind and Season or event, and the API
 * decides what it is for. Three states: choose a file, refused with where each problem is, and
 * loaded with the way to its runs.
 */
export function RootAdminLoadDocumentPage() {
  const [searchParams] = useSearchParams();
  const sportLeagueId = searchParams.get(LOAD_DOCUMENT_LEAGUE_PARAM);
  const kind = SyncKindSchema.safeParse(searchParams.get(LOAD_DOCUMENT_KIND_PARAM));
  const sportEventId = searchParams.get(LOAD_DOCUMENT_EVENT_PARAM);
  const [chosen, setChosen] = useState<ChosenFile | null>(null);
  const [loaded, setLoaded] = useState<ProviderDocumentLoadResponse | null>(null);

  const load = useInvalidatingMutation({
    mutationFn: async (document: DocumentBody) => {
      const response = await loadProviderDocument({ body: document });
      return response.data;
    },
    invalidates: [...activityReads(), ...leagueSyncReads(), ...syncFindingReads()],
    onSuccess: (answer) => setLoaded(answer),
    onError: (error) => {
      logger.warn({ action: 'loadDocument.load.failed', err: error }, 'The document was refused');
    },
  });
  const refusedAt = load.error === null ? [] : errorIssuePaths(load.error);
  const problems = chosen?.problems ?? (refusedAt.length > 0 ? refusedAt : null);

  return (
    <section className="space-y-6" data-testid="root-admin-load-document-page">
      <ManagePageHeader
        help={(
          <>
            A provider that takes documents syncs when one is loaded. Choose a document file and load it: it is checked
            whole first, and a document with a problem changes nothing.
          </>
        )}
        helpLabel="About loading a document"
        testId="root-admin-load-document-header"
        title="Load a document"
      />

      {loaded === null ? (
        <SectionCard padded title="Choose a document">
          <div className="space-y-4">
            {sportLeagueId !== null && kind.success ? (
              <LastLoadedDocument asked={{ sportLeagueId, kind: kind.data, ...(sportEventId !== null && { sportEventId }) }} />
            ) : null}
            <FormField help="A JSON file in the document shape of its kind." label="Document file">
              <Input
                accept="application/json,.json"
                data-testid="root-admin-load-document-file"
                disabled={load.isPending}
                onChange={(event) => {
                  const file = event.target.files?.item(0);
                  load.reset();
                  if (file === null || file === undefined) {
                    setChosen(null);
                    return;
                  }
                  void readChosenFile(file).then(setChosen);
                }}
                type="file"
              />
            </FormField>
            {problems !== null ? <ProblemList problems={problems} /> : null}
            {load.error !== null && refusedAt.length === 0 ? (
              <Notice data-testid="root-admin-load-document-refused" title="This document was not loaded" tone="danger">
                {extractErrorMessage(load.error, { fallback: 'The server did not take the document. Try again.' })}
              </Notice>
            ) : null}
            <Button
              data-testid="root-admin-load-document-submit"
              disabled={load.isPending || chosen === null || chosen.document === null}
              onClick={() => { if (chosen !== null && chosen.document !== null) load.mutate(chosen.document); }}
            >
              {load.isPending ? 'Loading...' : 'Load the document'}
            </Button>
          </div>
        </SectionCard>
      ) : (
        <SectionCard padded testId="root-admin-load-document-loaded" title="Loaded">
          <div className="space-y-4">
            <p>
              {chosen?.fileName ?? 'The document'} was stored and {String(loaded.syncsQueued)} {loaded.syncsQueued === 1 ? 'sync was' : 'syncs were'} queued. Each run shows on Activity as it finishes.
            </p>
            <div className="flex flex-wrap gap-2">
              <LinkButton data-testid="root-admin-load-document-activity" to={ACTIVITY_PATH} variant="secondary">
                See the runs on Activity
              </LinkButton>
              <Button
                data-testid="root-admin-load-document-again"
                onClick={() => {
                  setChosen(null);
                  setLoaded(null);
                  load.reset();
                }}
                variant="secondary"
              >
                Load another document
              </Button>
            </div>
          </div>
        </SectionCard>
      )}
    </section>
  );
}
