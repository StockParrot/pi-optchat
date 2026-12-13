# Embedded unified execution

Derived from [iamwrm/pi-unified-exec](https://github.com/iamwrm/pi-unified-exec),
version 0.13.1, commit `1baa4161f3d556af9f3eb9ae26219983b5cfe96d`.
Copyright (c) 2026 Ren Wang, MIT; the full license is in `LICENSE` beside this file.
This copy is maintained with the StockParrot OptChat fork, not auto-updated from npm.

Local policy changes:

- Embedded in main OptChat and each SDK child as independent extension instances.
- Keep built-in `bash` enabled by default. No codemode replacement or native PTY loader.
- `on_exit: "wake"` can be used for finite jobs needed by the current task. Default `none`
  leaves no obligation to keep a finished subagent alive. Indefinite servers must use `none`.
- Children route completions to their owner loop and retain their concurrency slot until
  armed wakes are resolved. They wait without model calls, then continue their task.
- Profile switches, `/backtrack`, session shutdown and child stop terminate owned jobs and
  disarm callbacks. This is process management, not an OS sandbox or filesystem rollback.
- Logs use a private temporary directory (0700) and exclusive 0600 files. Each instance
  retains at most 64 files, 4 MiB per file and 64 MiB total accepted writes. Completed
  archives are pruned oldest-first under quota pressure; active archives are protected.
  A per-file 512 KiB asynchronous queue bound stops archival on disk backpressure.
- Truncation/backpressure/write failure makes the archive explicitly partial, visible in
  `failure_message` and, when writable, in the log. Tool output remains separately bounded
  and can contain later output than the archived prefix. A log path is not permanent.
- Dead-host temporary directories older than 24 hours are cleaned at the next archive
  creation. Live-host directories are never swept. Retained logs may contain secrets;
  they are private, not redacted. No credentials or user data are bundled.
- No renderer-owned interval survives transcript disposal. Pi's regular streaming updates
  drive elapsed-time presentation. Current Pi's readonly render arrays are preserved.
- Each attached call also retains at most 1 MiB plus omission markers: draining the
  per-session buffer cannot accumulate an unbounded noisy-command response.

Upstream regression tests live in `test/unified-exec/`; OptChat-specific archive,
reset, sibling isolation and child-lifetime tests are in `test/execution-*.test.ts`.
Requalify these against local Pi artifacts on upgrades, without provider credentials.
