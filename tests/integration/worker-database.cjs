/**
 * Points this Jest worker at its own test database, before any test module loads (a `setupFiles`
 * entry in `jest.config.js`).
 *
 * Integration files used to run one at a time because they shared one database. Each worker now
 * has a copy of its own (`<test database>_w<worker number>`, made by `global-setup.cjs`), so two
 * files run at once and neither sees the other's rows, jobs or advisory locks. Everything that
 * reads `DATABASE_URL` after this (the app's configuration, the tests' own client) gets the
 * worker's database. The database the lane was given stays in `INTEGRATION_BASE_DATABASE_URL`,
 * for the scratch databases that are named after it (`migrated-database.ts`).
 */
const base = process.env.INTEGRATION_BASE_DATABASE_URL ?? process.env.DATABASE_URL;
if (base && process.env.JEST_WORKER_ID) {
  const url = new URL(base);
  url.pathname = `${url.pathname}_w${process.env.JEST_WORKER_ID}`;
  process.env.INTEGRATION_BASE_DATABASE_URL = base;
  process.env.DATABASE_URL = url.toString();
}
