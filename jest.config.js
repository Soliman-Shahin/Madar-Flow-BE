/** @type {import('ts-jest').JestConfigWithTsJest} */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/src'],
  testMatch: ['**/__tests__/**/*.ts', '**/?(*.)+(spec|test).ts'],
  transform: {
    '^.+\\.tsx?$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.test.json' }],
  },
  moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json', 'node'],
  testTimeout: 20000, // measuring coverage makes the first request of a file slow
  // Only with --coverage, as CI runs it.
  collectCoverageFrom: [
    'src/app/**/*.ts',
    '!src/app/test/**',
    '!src/app/**/*.spec.ts',
  ],
  // A floor: raise it when the figure grows, never lower it.
  coverageThreshold: {
    global: { statements: 75, branches: 64, functions: 71, lines: 76 },
  },
  coverageReporters: ['text-summary', 'json-summary'],
  setupFilesAfterEnv: ['<rootDir>/src/app/test/setup.ts'],
};
