/**
 * How many integration test files run at once, each in its own Jest worker on its own databases
 * (`worker-database.cjs`). The one place the count is said.
 *
 * Two, and not more without measuring: a worker grows to about 4.4 GB while it collects coverage,
 * and CI's runner has 16 GB that Postgres shares. Measured on one shard on that size of machine
 * (2027-01-02): one worker 13.0 min, two 6.6, three 5.1 with about 13.5 GB in use, and at four a
 * worker was killed for memory and its file never ran.
 */
module.exports = { INTEGRATION_WORKERS: 2 };
