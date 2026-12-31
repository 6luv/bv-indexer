const baseConfig = require("./jest.config");

/** @type {import("jest").Config} **/
module.exports = {
  ...baseConfig,
  testMatch: ["**/*.integration.spec.ts"],
  testPathIgnorePatterns: ["/node_modules/"],
  globalSetup: "<rootDir>/src/tests/support/integration-setup.ts",
  testTimeout: 20000,
};
