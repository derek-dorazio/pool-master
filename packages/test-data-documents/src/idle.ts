/** What the idle rule reads of a job's Activity row. */
interface JobWorkFacts {
  status: string;
  runAt: string;
  waitingUntil: string | null;
}

/**
 * Whether a job has work at `now`: the one rule for waiting until jobs are idle (#4552), asked by
 * the sender and by the season harness. A job queued for later has none, and neither has a running
 * job whose items all wait for later, which the API says by `waitingUntil`.
 */
export function hasWorkNow(job: JobWorkFacts, now: number): boolean {
  if (job.status === 'RUNNING') return job.waitingUntil === null || Date.parse(job.waitingUntil) <= now;
  return job.status === 'QUEUED' && Date.parse(job.runAt) <= now;
}
