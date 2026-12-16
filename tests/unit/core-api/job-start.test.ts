import { JobTrigger } from '@poolmaster/shared/domain';
import { JobStartMissingError, JobStarts } from '../../../packages/core-api/src/core/job-start';

// The job start scope (#1861, #3152): each entry point says what started the work, and a job
// queued where none did throws rather than guessing. The scope is an instance the composition
// root hands only to the entry points.

describe('job start scope', () => {
  it('throws JobStartMissingError when no entry point opened a scope', () => {
    expect(() => new JobStarts().current()).toThrow(JobStartMissingError);
  });

  it('answers SCHEDULE in a sweep and SYSTEM in a job handler under it, carried across awaits, and the sweep\'s start again once the handler ends', async () => {
    const starts = new JobStarts();
    await starts.runSweep(async () => {
      await Promise.resolve();
      expect(starts.current()).toEqual({ trigger: JobTrigger.SCHEDULE });
      await starts.runJobHandler(async () => {
        await Promise.resolve();
        expect(starts.current()).toEqual({ trigger: JobTrigger.SYSTEM });
      });
      expect(starts.current()).toEqual({ trigger: JobTrigger.SCHEDULE });
    });
  });

  it('reads a request\'s source when the job is queued, and throws while it says nothing', () => {
    const starts = new JobStarts();
    let start: { trigger: typeof JobTrigger.ADMIN; startedByUserId: string } | undefined;
    starts.runRequest(() => start, () => {
      expect(() => starts.current()).toThrow(JobStartMissingError);
      start = { trigger: JobTrigger.ADMIN, startedByUserId: 'admin-1' };
      expect(starts.current()).toEqual({ trigger: JobTrigger.ADMIN, startedByUserId: 'admin-1' });
    });
  });

  it('never reads a scope another JobStarts opened, so code not given the app\'s scope cannot change what its jobs record', () => {
    const app = new JobStarts();
    const other = new JobStarts();
    app.runSweep(() => {
      other.runRequest(() => ({ trigger: JobTrigger.ADMIN, startedByUserId: 'someone' }), () => {
        expect(app.current()).toEqual({ trigger: JobTrigger.SCHEDULE });
      });
    });
    other.runJobHandler(() => {
      expect(() => app.current()).toThrow(JobStartMissingError);
    });
  });

  it('loses the scope in a timer started outside it, so work handed to one throws rather than recording a start that did not queue it', async () => {
    const starts = new JobStarts();
    let fire: (() => void) | undefined;
    const fired = new Promise<void>((resolve) => { fire = resolve; });
    let seen: unknown;
    // The timer is set up before the scope opens: its callback belongs to the outer context.
    const pending: Array<() => void> = [];
    const timer = setInterval(() => {
      for (const work of pending.splice(0)) work();
    }, 1);
    try {
      starts.runSweep(() => {
        pending.push(() => {
          try { starts.current(); } catch (error) { seen = error; }
          fire?.();
        });
      });
      await fired;
    } finally {
      clearInterval(timer);
    }
    expect(seen).toBeInstanceOf(JobStartMissingError);
  });
});
