const js = require('@eslint/js');
const globals = require('globals');

// Bug-finding rules only. Formatting is left alone on purpose, so turning the
// linter on does not rewrite files that work.
const rules = {
  ...js.configs.recommended.rules,
  'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none', ignoreRestSiblings: true }],
  'no-empty': ['error', { allowEmptyCatch: true }],
  'no-var': 'error',
  'no-eval': 'error',
  'no-implied-eval': 'error',
  'no-new-func': 'error',
  'no-self-compare': 'error',
  'no-unreachable-loop': 'error',
  'no-constant-binary-expression': 'error',
  // Control characters are matched on purpose, to strip them from input.
  'no-control-regex': 'off',
  eqeqeq: ['error', 'always', { null: 'ignore' }],
};

module.exports = [
  { ignores: ['node_modules/**', '.npm-cache/**', 'coverage/**', 'backups/**', 'frontend/**/vendor/**', 'frontend/**/*.min.js'] },
  {
    files: ['**/*.js'],
    ignores: ['frontend/**'],
    languageOptions: { ecmaVersion: 2024, sourceType: 'commonjs', globals: globals.node },
    rules,
  },
  {
    files: ['frontend/**/*.js'],
    languageOptions: { ecmaVersion: 2024, sourceType: 'module', globals: globals.browser },
    rules,
  },
];
