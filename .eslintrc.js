'use strict';

const INDENT_SIZE = 2;

module.exports = {
  root: true,
  env: {
    es6: true,
    browser: false,
    node: true,
  },
  extends: [],
  parserOptions: {
    ecmaVersion: 13,
  },
  rules: {
    'arrow-spacing': 'error',
    'eol-last': 'error',
    indent: [ 'warn', INDENT_SIZE, { ignoredNodes: [ 'TemplateLiteral' ] } ],
    'keyword-spacing': 'error',
    'no-multi-spaces': 'error',
    'no-spaced-func': 'error',
    'no-trailing-spaces': 'error',
    'no-whitespace-before-property': 'error',
    'semi-spacing': 'error',
    'space-before-blocks': 'error',
    'space-in-parens': 'error',
    'spaced-comment': 'error',
    'no-irregular-whitespace': 'error',
    'no-plusplus': 'off',
    'no-extra-semi': 'error',
    'semi-style': 'error',
    'comma-dangle': [ 'error', 'always-multiline' ],
    semi: [ 'warn', 'always', { omitLastInOneLineBlock: true } ],
    'max-len': [ 'warn', { code: 150 } ],
    'arrow-parens': [ 'error', 'as-needed' ],
    'newline-before-return': 'error',
    'object-curly-spacing': [ 'error', 'always' ],
    'array-bracket-spacing': [ 'error', 'always' ],
    curly: [ 'error', 'all' ],
    'brace-style': [ 'error', '1tbs', { allowSingleLine: true } ],
    'arrow-body-style': [ 'error', 'as-needed' ],
    eqeqeq: 'error',
    // warn and error are failure diagnostics; plain log calls are not allowed.
    'no-console': [ 'error', { allow: [ 'warn', 'error' ] } ],
    'no-alert': 'error',
    'no-else-return': 'error',
    'no-cond-assign': 'error',
    'no-const-assign': 'error',
    'no-dupe-else-if': 'error',
    'no-dupe-keys': 'error',
    'no-duplicate-case': 'error',
    'no-duplicate-imports': 'error',
    'no-func-assign': 'error',
    'no-import-assign': 'error',
    'no-self-assign': 'error',
    'no-self-compare': 'error',
    'no-sparse-arrays': 'error',
    'no-template-curly-in-string': 'error',
    'no-unreachable': 'error',
    'no-unused-expressions': 'error',
    'no-unused-vars': 'error',
    'no-empty': 'error',
    'no-floating-decimal': 'error',
    'no-global-assign': 'error',
    'no-loop-func': 'error',
    'no-multi-assign': 'error',
    'no-nested-ternary': 'error',
    'no-new': 'error',
    'no-new-func': 'error',
    'no-new-object': 'error',
    // 2 is ignored as an idiom, not a value: JSON.stringify indent, process.argv[2],
    // slice(2) and regex capture group 2 all mean "the second thing", never a tunable.
    'no-magic-numbers': [ 'warn', { ignore: [ 1, -1, 0, 2 ] } ],
    'no-return-assign': 'error',
    'no-return-await': 'error',
    'no-unneeded-ternary': 'error',
    'no-useless-concat': 'error',
    'prefer-const': 'error',
    'prefer-template': 'error',
    'quote-props': [ 'error', 'as-needed' ],
    'comma-spacing': [ 'error', { before: false, after: true } ],
    'dot-location': [ 'error', 'property' ],
    'jsx-quotes': [ 'error', 'prefer-double' ],
    quotes: [ 'error', 'single' ],
    'padding-line-between-statements': [
      'error',
      { blankLine: 'always', prev: '*', next: [ 'if', 'for' ] },
    ],
    'func-style': [ 'warn' ],
    'prefer-rest-params': 0,
    yoda: [ 'warn', 'always' ],

    'no-undef': 0, // => 2,
    'require-await': 'off',
    'no-multiple-empty-lines': [ 'error', { max: 1 } ],
  },
  overrides: [
    {
      // The front app runs in the browser as plain ES5 scripts served as-is (no bundler, no
      // transpile). Formatting rules apply; the Node-only and style-preference rules that the
      // server code follows do not.
      files: [ '**/*.js' ],
      env: { browser: true, node: false },
      rules: {
        'prefer-template': 'off',
        'no-magic-numbers': 'off',
        'no-console': 'off',
        'func-style': 'off',
        // Markup is built inline as template literals; wrapping them buys nothing here.
        'max-len': 'off',
      },
    },
    {
      // Scenario specs are generated output. Their assertions quote app copy verbatim, which is
      // routinely longer than the line budget, and a regeneration would drop any manual reflow.
      files: [ '**/scenarios/**/*.ts' ],
      rules: {
        'max-len': 'off',
      },
    },
    {
      // Test files carry fixture values (ports, status codes, durations, counts) and long
      // assertion messages by nature. Correctness rules still apply; these two do not.
      files: [ '**/tests/**/*.ts' ],
      rules: {
        'no-magic-numbers': 'off',
        'max-len': 'off',
      },
    },
    {
      // The door site is a visual project: inline markup, drawing geometry and tuning values
      // are its content, like the front app before it. Correctness rules still apply.
      files: [ 'site/src/**' ],
      rules: {
        'func-style': 'off',
        'max-len': 'off',
        'no-magic-numbers': 'off',
      },
    },
    {
      files: [ '**/*.ts', '**/*.tsx' ],
      parser: '@typescript-eslint/parser',
      plugins: [ '@typescript-eslint' ],
      parserOptions: {
        ecmaVersion: 13,
      },
      rules: {
        // TS-aware replacements for rules that misfire on TS syntax
        'no-unused-vars': 'off',
        '@typescript-eslint/no-unused-vars': [ 'error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' } ],
        'no-unused-expressions': 'off',
        '@typescript-eslint/no-unused-expressions': 'error',
      },
    },
  ],
  ignorePatterns: [
    'package.json',
    'tmp/',
    '**/node_modules/*',
    '**/build/*',
    '**/dist/*',
    'prototype/**',
    'tests/fixtures/**',
    'plugins/javascript/*/_shared/**',
    // docs/ holds design prototypes and handoff notes, not shipped code.
    'docs/**',
    // site/public/ is served as-is: fonts and minified vendor libraries.
    'site/public/**',
    // .agents holds the session-watch skill's TS twin; lint it despite the dot.
    '!.agents/**',
  ],
};
