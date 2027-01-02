import { toIngestionScheduleDto } from '../../../packages/core-api/src/mappers/ingestion-schedule.mapper';

const intervals = (inSeason: Record<string, number>, offseason: Record<string, number>) => ({ IN_SEASON: inSeason, OFFSEASON: offseason });
const minutes = (every: number) => ({ unit: 'MINUTES', every, everySeconds: every * 60 });
const seconds = (every: number) => ({ unit: 'SECONDS', every, everySeconds: every });

describe('toIngestionScheduleDto', () => {
  it('says a sync with a switch runs only while it is on, and a sync with none (the field and roster syncs) always runs and has no switch, each with its interval per Season state, its unit and its length in seconds, and answers both leads as stored', () => {
    const read = toIngestionScheduleDto({
      EVENTS: { enabled: false, intervals: intervals({ intervalMinutes: 360 }, { intervalMinutes: 1440 }) },
      FIELD: { intervals: intervals({ intervalMinutes: 360 }, { intervalMinutes: 1440 }) },
      SCORES: { enabled: true, intervals: intervals({ intervalSeconds: 300 }, { intervalSeconds: 300 }) },
      ROSTER: { intervals: intervals({ intervalMinutes: 1440 }, { intervalMinutes: 1440 }) },
      BOX_SCORES: { enabled: false, intervals: intervals({ intervalSeconds: 600 }, { intervalSeconds: 600 }) },
      seasonLeadDays: 14,
      nextSeasonLeadDays: 60,
    });

    expect(read).toEqual({
      EVENTS: { enabled: false, intervals: { IN_SEASON: minutes(360), OFFSEASON: minutes(1440) }, runs: false, switchable: true },
      FIELD: { intervals: { IN_SEASON: minutes(360), OFFSEASON: minutes(1440) }, runs: true, switchable: false },
      SCORES: { enabled: true, intervals: { IN_SEASON: seconds(300), OFFSEASON: seconds(300) }, runs: true, switchable: true },
      ROSTER: { intervals: { IN_SEASON: minutes(1440), OFFSEASON: minutes(1440) }, runs: true, switchable: false },
      BOX_SCORES: { enabled: false, intervals: { IN_SEASON: seconds(600), OFFSEASON: seconds(600) }, runs: false, switchable: true },
      seasonLeadDays: 14,
      nextSeasonLeadDays: 60,
    });
  });
});
