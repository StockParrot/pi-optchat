# Embedded copy changes

## 2026-12-13

- Vendored upstream 0.13.1 at `1baa4161f3d556af9f3eb9ae26219983b5cfe96d` under MIT.
- Added OptChat child pending-work/completion callbacks and main reset control.
- Added bounded private archives and cleanup; retained terminal-safe bounded results.
- Kept bash; omitted native PTY loading and codemode shadowing; removed render timers.
- Updated readonly render types and added real-SDK child lifecycle/safety regressions.
- Capped aggregate attached-call collection and resolved relative workdir against the agent cwd.
