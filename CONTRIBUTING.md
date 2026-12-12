# Contributing to SOIL for JavaScript

Thank you for considering a contribution to soil-core. This repository provides a JavaScript implementation
of the [SOIL](https://github.com/DLR-RB/soil-documentation) framework for browsers and Node.js.
Contributions can range from a typo fix in the README to new features —
all of them are valuable.

This document explains how to contribute to the project.

## How to contribute

1. **Small changes** — feel free to open a pull request directly for documentation fixes,
   small bug fixes, or clarifications.
2. **Large or behavioural changes** — please open an *issue* first to describe the proposal, or
   start a discussion in an existing issue. This avoids duplicated work and ensures the change
   aligns with the SOIL design before you spend time implementing it.
3. **Questions** — use the issue tracker. It keeps the conversation searchable for others.

### Setting up locally

Requires Node.js 22 or later. The integration tests also require Swift 6.2 and `openssl`.

```sh
npm install            # install the development dependencies (TypeScript, for the type declarations)
npm run build:server   # build the Swift server for the integration tests (optional, they are skipped otherwise)
npm test               # run the test suite (recommended before opening a pull request)
```

### Opening a pull request

- Keep the change focused; make one logical change per pull request.
- Add or update tests to cover the change.
- Keep the library free of dependencies, and usable in browsers and Node.js without a build step.
- Document public functions and classes with JSDoc comments, and update the type declarations with `npm run build:types`
  (a test checks that they are up to date).
- Update the [`README.md`](README.md) if the change affects the public API or usage examples,
  and add an entry to the [`CHANGELOG.md`](CHANGELOG.md).
- Write a clear, descriptive pull request title and body explaining **what** changed and
  **why**.

## License

By contributing to this repository, you agree that your contributions are licensed under the
[MIT License](LICENSE.txt).

## Acknowledgements

This work follows the contributing practices of the broader SOIL project. See the
[SOIL documentation repository](https://github.com/DLR-RB/soil-documentation) for the
underlying concepts.
