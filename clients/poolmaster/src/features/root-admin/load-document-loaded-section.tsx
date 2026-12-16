import { Button, LinkButton, SectionCard } from '@/features/shared/ui';
import type { ProviderDocumentLoadResponse } from '@/lib/api';
import { ACTIVITY_PATH } from './manage-navigation';

/** The load screen once a document is stored: how many syncs it queued, any game it names that no event has, and the way to the runs. */
export function LoadDocumentLoadedSection({ fileName, loaded, onAgain }: {
  fileName: string;
  loaded: ProviderDocumentLoadResponse;
  onAgain: () => void;
}) {
  return (
    <SectionCard padded testId="root-admin-load-document-loaded" title="Loaded">
      <div className="space-y-4">
        <p>
          {fileName} was stored and {String(loaded.syncsQueued)} {loaded.syncsQueued === 1 ? 'sync was' : 'syncs were'} queued. Each run shows on Activity as it finishes.
        </p>
        {loaded.gamesNotHeld.length > 0 && (
          <p data-testid="root-admin-load-document-games-not-held">
            {String(loaded.gamesNotHeld.length)} {loaded.gamesNotHeld.length === 1 ? 'game in the document is' : 'games in the document are'} not a game of any event, so no scores were taken for {loaded.gamesNotHeld.length === 1 ? 'it' : 'them'}: {loaded.gamesNotHeld.join(', ')}.
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <LinkButton data-testid="root-admin-load-document-activity" to={ACTIVITY_PATH} variant="secondary">
            See the runs on Activity
          </LinkButton>
          <Button data-testid="root-admin-load-document-again" onClick={onAgain} variant="secondary">
            Load another document
          </Button>
        </div>
      </div>
    </SectionCard>
  );
}
