const { createDefaultPreset } = require("ts-jest");

const tsJestTransformCfg = createDefaultPreset().transform;

/** @type {import("jest").Config} **/
module.exports = {
  testEnvironment: "node",

  transform: {
    ...tsJestTransformCfg,
  },

  moduleNameMapper: {
    "^@/(.*)$": "<rootDir>/src/$1",
  },

  // DB가 필요한 테스트는 npm run test:integration으로 실행한다.
  testPathIgnorePatterns: ["/node_modules/", "\\.integration\\.spec\\.ts$"],
};
