/** What a release's ready checks read of one event, joined from its owners (#3993). */
import { describe, expect, it, jest } from '@jest/globals';
import { CompetitionFormat } from '@poolmaster/shared/domain';
import { EventReleaseFactsReader, type EventReleaseFactsReaderDeps } from '../../../packages/core-api/src/modules/events/event-release-facts-reader';

const EVENT = { id: 'event-1', sportLeagueId: 'league-1', slotDefinitionIds: ['week-1'] };

function readerOver() {
  const countSetups = jest.fn<EventReleaseFactsReaderDeps['contests']['countSetups']>().mockResolvedValue({ contestSetupCount: 3, rosterSetupCount: 1 });
  const findSeating = jest.fn<EventReleaseFactsReaderDeps['seasons']['findSeating']>().mockResolvedValue({ emptySeatCount: 2, unnamedSeedGroups: [] });
  const scoresFormat = jest.fn<EventReleaseFactsReaderDeps['seasons']['scoresFormat']>().mockResolvedValue(false);
  return { countSetups, scoresFormat, reader: new EventReleaseFactsReader({ contests: { countSetups }, seasons: { findSeating, scoresFormat } }) };
}

describe('EventReleaseFactsReader.read', () => {
  it('answers the setups, the seating and whether the event\'s format is scored, as their owners say', async () => {
    const { reader, countSetups, scoresFormat } = readerOver();

    await expect(reader.read({ ...EVENT, format: CompetitionFormat.INDIVIDUAL_SCORE })).resolves.toEqual({
      contestSetupCount: 3, rosterSetupCount: 1, emptySeatCount: 2, unnamedSeedGroups: [], formatScored: false,
    });
    expect(countSetups).toHaveBeenCalledWith({ sportLeagueId: 'league-1', slotDefinitionIds: ['week-1'] });
    expect(scoresFormat).toHaveBeenCalledWith('league-1', CompetitionFormat.INDIVIDUAL_SCORE);
  });

  it('answers no verdict on the format, and asks for none, for an event the feed names no format for', async () => {
    const { reader, scoresFormat } = readerOver();

    await expect(reader.read({ ...EVENT, format: null })).resolves.toMatchObject({ formatScored: null });
    expect(scoresFormat).not.toHaveBeenCalled();
  });
});
