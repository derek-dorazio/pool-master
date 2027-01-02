/**
 * Jest `globalSetup` for the integration lane: the build identity core-api reads (#180), the
 * migrated database (#3034, `migrated-database.ts`), the index check's plan database copied
 * from it (#3070, `index-plan-database.ts`), and each Jest worker's own test database and plan
 * database (`workers.cjs`, `worker-database.cjs`). Jest compiles the `.ts` files as it loads them.
 */
const { writeTestVersionInfo } = require('../support/version-info-global-setup.cjs');
const { INTEGRATION_WORKERS } = require('./workers.cjs');
const { prepareMigratedDatabase, prepareWorkerDatabases } = require('./migrated-database.ts');
const { preparePlanDatabase } = require('./index-plan-database.ts');

module.exports = async function globalSetup() {
  writeTestVersionInfo();
  await prepareMigratedDatabase();
  await preparePlanDatabase(INTEGRATION_WORKERS);
  await prepareWorkerDatabases(INTEGRATION_WORKERS);
};
