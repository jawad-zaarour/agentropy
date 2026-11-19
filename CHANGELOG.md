# Changelog

All notable changes to agentropy are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## Unreleased

### Added

- Project scaffold: Tauri 2 desktop shell, Rust core library, React + TypeScript UI.
- The provider interface (`Provider`, `Host`, `Registry`) and the tool-neutral data model, with TypeScript types generated from Rust.
- Claude provider, read-only: detection of Claude Code and the Claude desktop app; projects, sessions (metadata), memory, skills, commands, subagents, hooks, MCP servers, plugins and settings; disk usage per folder.
- Secret masking and a credential deny list in the core.
- The safety module's types, with an executor that refuses every write.
- Terminal-style UI with GREEN, AMBER and PAPER themes, full keyboard operation and reduced-motion support.
- Fixture-based tests for the core, a contrast test for the themes, and CI on Windows, macOS and Linux.
