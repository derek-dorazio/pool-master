/**
 * Jest `globalSetup` for the integration lane: the build identity core-api reads (#180), the
 * migrated database (#3034, `migrated-database.ts`), and the index check's plan database copied
 * from it (#3070, `index-plan-database.ts`). Jest compiles both as it loads them.
 */
const { writeTestVersionInfo } = require('../support/version-info-global-setup.cjs');
const { prepareMigratedDatabase } = require('./migrated-database.ts');
const { preparePlanDatabase } = require('./index-plan-database.ts');

module.exports = async function globalSetup() {
  writeTestVersionInfo();
  await prepareMigratedDatabase();
  await preparePlanDatabase();
};
