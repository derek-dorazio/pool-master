/**
 * Jest `globalSetup` for the integration lane: the build identity core-api reads (#180), and the
 * index check's plan database (#3070, `index-plan-database.ts`, which Jest compiles as it loads it).
 */
const { writeTestVersionInfo } = require('../support/version-info-global-setup.cjs');
const { preparePlanDatabase } = require('./index-plan-database.ts');

module.exports = async function globalSetup() {
  writeTestVersionInfo();
  await preparePlanDatabase();
};
