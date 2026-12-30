// Flat ESLint config. Server code runs on Node (CommonJS); the UI bundle runs
// in the browser. Tests use the Node test runner.
module.exports = [
  {
    ignores: ['node_modules/**', 'data/**', 'coverage/**', 'public/**'],
  },
  {
    files: ['app.js'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'script',
      globals: {
        window: 'readonly', document: 'readonly', localStorage: 'readonly', location: 'readonly',
        navigator: 'readonly', fetch: 'readonly', FormData: 'readonly', FileReader: 'readonly',
        Blob: 'readonly', URL: 'readonly', URLSearchParams: 'readonly', TextDecoder: 'readonly',
        TextEncoder: 'readonly', AbortController: 'readonly', AbortSignal: 'readonly', Intl: 'readonly',
        speechSynthesis: 'readonly', SpeechSynthesisUtterance: 'readonly', MediaRecorder: 'readonly',
        HTMLElement: 'readonly', Image: 'readonly', CustomEvent: 'readonly', requestAnimationFrame: 'readonly',
        confirm: 'readonly', alert: 'readonly', setTimeout: 'readonly', clearTimeout: 'readonly',
        setInterval: 'readonly', clearInterval: 'readonly', console: 'readonly', crypto: 'readonly',
        pdfjsLib: 'readonly', Tesseract: 'readonly', JSZip: 'readonly', mammoth: 'readonly',
        getSelection: 'readonly', Range: 'readonly', Node: 'readonly', Event: 'readonly',
        MutationObserver: 'readonly', ResizeObserver: 'readonly', matchMedia: 'readonly',
        structuredClone: 'readonly', Element: 'readonly', KeyboardEvent: 'readonly', MouseEvent: 'readonly',
        DOMParser: 'readonly', MediaStream: 'readonly', XMLSerializer: 'readonly',
      },
    },
    rules: {
      'no-undef': 'error',
      'no-unused-vars': ['warn', { caughtErrors: 'none' }],
      eqeqeq: ['error', 'always', { null: 'ignore' }],
    },
  },
  {
    // Browser-side callbacks passed to page.evaluate() run in Chrome, not Node.
    files: ['tests/e2e/**/*.js'],
    languageOptions: {
      globals: {
        document: 'readonly', window: 'readonly', MouseEvent: 'readonly', NodeFilter: 'readonly',
        Element: 'readonly',
      },
    },
  },
  {
    files: ['**/*.js'],
    ignores: ['app.js'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'commonjs',
      globals: {
        require: 'readonly', module: 'writable', process: 'readonly', __dirname: 'readonly',
        console: 'readonly', Buffer: 'readonly', setTimeout: 'readonly', clearTimeout: 'readonly',
        setInterval: 'readonly', clearInterval: 'readonly', fetch: 'readonly', AbortSignal: 'readonly',
        AbortController: 'readonly', TextDecoder: 'readonly', URL: 'readonly', URLSearchParams: 'readonly',
        structuredClone: 'readonly',
      },
    },
    rules: {
      'no-unused-vars': ['warn', { argsIgnorePattern: '^_|next|req', caughtErrors: 'none' }],
      'no-undef': 'error',
      'no-empty': ['error', { allowEmptyCatch: true }],
      eqeqeq: ['error', 'always', { null: 'ignore' }],
    },
  },
];
