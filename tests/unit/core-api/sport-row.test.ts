/**
 * requireSport is the one "no Sport row exists for this sport" failure mode, shared by
 * every sport-catalog and golf service rather than each writing its own lookup.
 */
import { requireSport } from '../../../packages/core-api/src/modules/sport-catalog/sport-row';
import { fakeSportRepo } from '../../support/repo-fakes';

describe('requireSport', () => {
  it('returns the Sport row when one exists for the sport', async () => {
    const sports = fakeSportRepo({ findBySport: jest.fn().mockResolvedValue({ id: 'sport-golf', sport: 'GOLF' }) });

    await expect(requireSport(sports, 'GOLF')).resolves.toMatchObject({ id: 'sport-golf' });
  });

  it('fails as a fault (a 500) when no Sport row exists, as every Sport value is seeded by migration', async () => {
    const attempt = requireSport(fakeSportRepo(), 'GOLF');

    await expect(attempt).rejects.toThrow('No Sport row exists for GOLF.');
  });
});
