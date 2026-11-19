# Contributing

Thanks for your interest. agentropy is young, so the most useful contributions right now are bug reports about data it misreads and new providers.

## Setup

You need Node.js 22+, stable Rust, and the [Tauri prerequisites](https://tauri.app/start/prerequisites/).

```sh
npm install
npm run tauri dev
```

## Before you open a pull request

```sh
cargo fmt --all
cargo clippy --all-targets -- -D warnings
cargo test
npm run typecheck
npm run lint
npm test
```

`cargo test` also regenerates the TypeScript types in `src/lib/bindings/` from the Rust model. If you changed the model, commit the regenerated files; CI fails when they are out of date.

## Rules of the codebase

- **The core has no UI code.** Everything under `crates/core` must build and test without Tauri.
- **Providers never change anything.** A provider describes a change as a `ChangePlan`; only `safety::Executor` acts, it starts read-only, and it keeps a copy before anything is removed.
- **Prefer the tool's own command for changes.** If the tool can make the change itself (`claude purge`, `claude plugin disable`), plan a `RunTool` operation instead of editing its files.
- **Scanning and reading run no programs.** Only `plan` may ask a tool what it would do.
- **Providers never guess the machine.** No `std::env`, no home-folder lookups and no `std::process` inside a provider: go through `Host`, so the code can be tested against a fixture.
- **A scan never fails as a whole.** Turn problems into `Diagnostic`s and keep going. Vendors change formats without notice.
- **Secrets never leave the core.** Anything shown to the user passes through `mask`. Add credential file names to the deny list in `host.rs`.
- **Every parser gets a fixture.** Add a fake home folder under `crates/core/tests/fixtures/` that reproduces the case, and assert on it.

## Reporting a format problem

If agentropy shows wrong or missing data, the Diagnostics panel on the overview usually says what it could not read. Please include:

- the tool and its version;
- your operating system;
- the diagnostic text;
- the *shape* of the file involved (key names, record types), with all values removed.

Never paste transcripts, tokens or account details into an issue.

## Adding a tool

See [docs/adding-a-provider.md](docs/adding-a-provider.md).

## Licence

By contributing you agree that your contribution is licensed under [Apache-2.0](LICENSE).
