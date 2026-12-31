const { createDefaultPreset } = require("ts-jest");

// 타입 검사는 npm run typecheck가 한다. 테스트마다 다시 검사하면 느려서 변환만 한다.
const tsJestTransformCfg = createDefaultPreset({ transpilation: true }).transform;

/** @type {import("jest").Config} **/
module.exports = {
  testEnvironment: "node",
  // dashboard의 화면 테스트는 Playwright로 실행한다.
  roots: ["<rootDir>/src"],

  transform: {
    ...tsJestTransformCfg,
  },

  moduleNameMapper: {
    "^@/(.*)$": "<rootDir>/src/$1",
  },

  // DB가 필요한 테스트는 npm run test:integration으로 실행한다.
  testPathIgnorePatterns: ["/node_modules/", "\\.integration\\.spec\\.ts$"],
};
