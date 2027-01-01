# Local fork maintenance

Preserve the existing local features when integrating upstream updates.

## Responsiveness

Local additions must not freeze the harness event loop with slow filesystem I/O,
fsync, compression, full-profile copies or synchronous subprocesses. Use async I/O
or a worker, and preserve durability, write ordering, recovery, bounded queues and
lock ownership. Await the appropriate barriers before acknowledging saves,
forwarding captured inputs, restoring backtrack or releasing a profile. A promise
around synchronous work does not make it non-blocking. Test responsiveness as well
as failure and concurrency behavior.

Keep inherited upstream persistence behavior for parity unless a concrete need
justifies an explicit exception. Do not turn this policy into a broad rewrite of
upstream memory/journals/usage storage. One authorized exception is model/Settings
saving: rapid selections should return UI focus immediately, queue durable saves
in order, distinguish saving from saved, and report failures.

Measured HDD stalls justify a second exception in the live profile only:
`FileStore.live()`, asynchronous Inbox receipts, batched usage and coalesced
limits share the existing worker. Preserve offline synchronous APIs, receipt
ordering, report delivery across aborts and profile shutdown barriers. Preserve
incremental v2 manifests/packs, legacy gzip reading and `test/hybrid.test.ts`.

For an idle, text-only TUI input the default is aggressive: allow first inference
before durable acknowledgement, not profile writes before the cut. Keep the
pending status, failure handling, one-turn bound, and the blocked-capture test in
`test/backtrack-integration.test.ts`. `OPTCHAT_INPUT_MODE=hybrid` opts back into
durable-before-send. Steering, image inputs and noninteractive use stay ordered.
