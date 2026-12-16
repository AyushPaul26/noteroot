export default {
  testEnvironment: 'jsdom',
  testMatch: ['**/__tests__/**/*.test.js'],
  // The first import of app.js in a suite is transformed cold and can
  // take over jest's 5 s default when the whole suite runs in parallel
  // (#270); the hook then times out and fails every test after it.
  testTimeout: 30000,
  transform: {
    '^.+\\.js$': ['babel-jest', { presets: [['@babel/preset-env', { targets: { node: 'current' } }]] }],
  },
  transformIgnorePatterns: ['/node_modules/'],
  collectCoverageFrom: [
    'lib/**/*.js',
    'plugins/**/*.js',
    '!**/node_modules/**',
    '!**/vim/**',
    '!lib/turndown*.js', // vendored third-party bundle
  ],
  coverageThreshold: {
    global: {
      // Ratchet floor (#26, #163): measured 96.23 branches, 99.15 functions,
      // 99.92 lines, 99.39 statements. Raise as coverage grows; never lower.
      branches: 96,
      functions: 99,
      lines: 99,
      statements: 99,
    },
  },
  setupFilesAfterEnv: ['<rootDir>/__tests__/setup.js'],
  moduleNameMapper: {
    '^/vim/vimwasm\\.js$': '<rootDir>/__tests__/mocks/vimwasm.js',
    '^/lib/vim-mode\\.js$': '<rootDir>/lib/vim-mode.js',
    '^/lib/panels\\.js$': '<rootDir>/lib/panels.js',
    '^/lib/(.*)$': '<rootDir>/lib/$1',
    '^/plugins/(.*)$': '<rootDir>/plugins/$1',
  },
};
