import { EventWrite } from '../../../packages/core-api/src/modules/events/event-derivations';
import { recordingDerivations } from '../../support/event-derivations';
import { expect } from '@jest/globals';
import type { SeasonSlotWindowTarget } from '@poolmaster/shared/db';
import { BackgroundJobType, SeasonSlotStatus, SlotWindowStatus, type BackgroundJobRequest, type SlotWindow } from '@poolmaster/shared/domain';
import { DomainEventType } from '../../../packages/core-api/src/modules/domain-events';
import { RecordingDomainEvents } from '../../support/recording-domain-events';
import { calledVia, viaAdmin } from '../../support/in-memory-background-jobs';
import { SeasonSlotWindowService } from '../../../packages/core-api/src/modules/events/season-slot-window-service';
import type { ChampionshipYearFrozenRead } from '../../../packages/core-api/src/modules/championship/year-open';
import { OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';

// A root admin's date window on a Season slot, with the slot as a test fake: what is refused, and
// what is written.

const WINDOW: SlotWindow = { startsAt: new Date('2027-12-18T10:00:00Z'), endsAt: new Date('2027-12-21T12:00:00Z'), status: SlotWindowStatus.CONFIRMED };

const targetOf = (overrides: Partial<SeasonSlotWindowTarget> = {}): SeasonSlotWindowTarget => ({
  seasonSlotId: 'first-round', slotDefinitionId: 'first-round-definition', status: SeasonSlotStatus.SCHEDULED, eventsMappingId: 'mapping', otherWindows: [], ...overrides,
});

/** The slot definitions the provider places by date window: every one but a bowl's, which it places by confirmed games. */
const notByWindow = new Set(['bowl-definition']);

function serviceOver(target: SeasonSlotWindowTarget | null, sportEventId: string | null = null, years: ChampionshipYearFrozenRead = OPEN_CHAMPIONSHIP_YEARS) {
  const writes: Array<[string, SlotWindow]> = [];
  const derivations = recordingDerivations();
  const domainEvents = new RecordingDomainEvents();
  const jobs: BackgroundJobRequest[][] = [];
  // A root admin's request sets a window in the app (#3152).
  const service = calledVia(new SeasonSlotWindowService({
    years,
    derivations,
    domainEvents,
    placements: { findPlacedByWindow: async (_mappingId, slotDefinitionIds) => new Set(slotDefinitionIds.filter((id) => !notByWindow.has(id))) },
    slotPlays: { findEventIdOnSlot: async () => sportEventId },
    seasons: {
      findSlotWindowTarget: async () => target,
      setSlotWindow: async (seasonSlotId, window, written) => {
        writes.push([seasonSlotId, window]);
        jobs.push([...written]);
      },
    },
  }), viaAdmin());
  return { service, writes, derivations, domainEvents, jobs };
}

describe('SeasonSlotWindowService', () => {
  it('writes all three parts of the window on a slot placed by date window and answers it', async () => {
    const { service, writes } = serviceOver(targetOf());

    await expect(service.setWindow('first-round', WINDOW, 'admin')).resolves.toEqual(WINDOW);
    expect(writes).toEqual([['first-round', WINDOW]]);
  });

  it('derives the slot\'s event after the window is written, reporting the window set, since a slot with no Game lock or start locks by its window, and nothing for a slot no event plays yet (#3111)', async () => {
    const played = serviceOver(targetOf(), 'cfp-2027');
    await played.service.setWindow('first-round', WINDOW, 'admin');
    expect(played.derivations.calls).toEqual([{ sportEventId: 'cfp-2027', wrote: [EventWrite.SLOT_WINDOW_SET] }]);

    const unplayed = serviceOver(targetOf());
    await unplayed.service.setWindow('first-round', WINDOW, 'admin');
    expect(unplayed.derivations.calls).toEqual([]);
  });

  it('says the slot\'s dates moved with the window\'s write, which clears the event pages once it commits, and says nothing for a refused window (#3884)', async () => {
    const { service, domainEvents, jobs } = serviceOver(targetOf());
    await service.setWindow('first-round', WINDOW, 'admin');
    expect(domainEvents.committed).toEqual([{ type: DomainEventType.SEASON_SLOT_DATES_MOVED, seasonSlotIds: ['first-round'] }]);
    expect(jobs.map((written) => written.map((job) => job.type))).toEqual([[BackgroundJobType.CLEAR_EVENT_PAGES]]);

    const refused = serviceOver(targetOf({ seasonSlotId: 'bowl', slotDefinitionId: 'bowl-definition' }));
    await expect(refused.service.setWindow('bowl', WINDOW, 'admin')).rejects.toMatchObject({ code: 'SEASON_SLOT_TAKES_NO_WINDOW' });
    expect(refused.domainEvents.collected).toEqual([]);
  });

  it('refuses a window in a closed championship year, before anything else about the slot, and writes nothing (#4017)', async () => {
    const { service, writes } = serviceOver(targetOf({ status: SeasonSlotStatus.COMPLETED }), null, { isFrozen: async () => true });

    await expect(service.setWindow('first-round', WINDOW, 'admin')).rejects.toMatchObject({ code: 'CHAMPIONSHIP_YEAR_CLOSED' });
    expect(writes).toEqual([]);
  });

  it('refuses a window on a slot its provider does not place by date window with 409 and writes nothing', async () => {
    const { service, writes } = serviceOver(targetOf({ seasonSlotId: 'bowl', slotDefinitionId: 'bowl-definition' }));

    await expect(service.setWindow('bowl', WINDOW, 'admin')).rejects.toMatchObject({ code: 'SEASON_SLOT_TAKES_NO_WINDOW' });
    expect(writes).toEqual([]);
  });

  it('refuses a window on a slot of a league with no events sync with 409, since no provider places its games', async () => {
    const { service, writes } = serviceOver(targetOf({ eventsMappingId: null }));

    await expect(service.setWindow('first-round', WINDOW, 'admin')).rejects.toMatchObject({ code: 'SEASON_SLOT_TAKES_NO_WINDOW' });
    expect(writes).toEqual([]);
  });

  it('takes a window over that of another slot its provider places another way, which the sync places no game by', async () => {
    const bowl = { seasonSlotId: 'bowl', slotDefinitionId: 'bowl-definition', key: 'BOWL', startsAt: WINDOW.startsAt, endsAt: WINDOW.endsAt };
    const { service, writes } = serviceOver(targetOf({ otherWindows: [bowl] }));

    await service.setWindow('first-round', WINDOW, 'admin');

    expect(writes).toHaveLength(1);
  });

  it('refuses a window that ends at or before its start with 422 before reading the slot', async () => {
    const { service, writes } = serviceOver(null);

    await expect(service.setWindow('first-round', { ...WINDOW, endsAt: WINDOW.startsAt }, 'admin')).rejects.toMatchObject({ code: 'SEASON_SLOT_WINDOW_INVALID' });
    await expect(service.setWindow('first-round', { ...WINDOW, endsAt: new Date('2027-12-17T00:00:00Z') }, 'admin')).rejects.toMatchObject({ code: 'SEASON_SLOT_WINDOW_INVALID' });
    expect(writes).toEqual([]);
  });

  it('answers 404 for an unknown slot', async () => {
    const { service } = serviceOver(null);

    await expect(service.setWindow('missing', WINDOW, 'admin')).rejects.toMatchObject({ code: 'SEASON_SLOT_NOT_FOUND' });
  });

  it('refuses a window overlapping another window of the competition with 422, and accepts one that ends as the next starts', async () => {
    const quarterfinal = { seasonSlotId: 'quarterfinal', slotDefinitionId: 'quarterfinal-definition', key: 'QUARTERFINAL', startsAt: new Date('2027-12-30T00:00:00Z'), endsAt: new Date('2028-01-02T00:00:00Z') };
    const { service, writes } = serviceOver(targetOf({ otherWindows: [quarterfinal] }));

    await expect(service.setWindow('first-round', { ...WINDOW, endsAt: new Date('2027-12-31T00:00:00Z') }, 'admin'))
      .rejects.toMatchObject({ code: 'SEASON_SLOT_WINDOW_OVERLAPS', message: expect.stringContaining('QUARTERFINAL') });
    expect(writes).toEqual([]);

    // The window's end is exclusive, so one ending as the next begins holds no game of both.
    await service.setWindow('first-round', { ...WINDOW, endsAt: quarterfinal.startsAt }, 'admin');
    expect(writes).toHaveLength(1);
  });

  it('refuses a window on a completed slot with 409, since the sync would re-place its played games', async () => {
    const { service, writes } = serviceOver(targetOf({ status: SeasonSlotStatus.COMPLETED }));

    await expect(service.setWindow('first-round', WINDOW, 'admin')).rejects.toMatchObject({ code: 'SEASON_SLOT_WINDOW_LOCKED' });
    expect(writes).toEqual([]);
  });
});
