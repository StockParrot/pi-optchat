/**
 * Portable spawn: plain pipes only, with an independently owned process group.
 *
 * Presents a single `SpawnedChild` abstraction used by `session.ts` regardless
 * of underlying mode. Mirrors codex's `codex_utils_pty::pty` (tty=true) and
 * `codex_utils_pty::pipe` (tty=false).
 */

import { spawn as cpSpawn, type ChildProcess } from "node:child_process";
import { constants as osConstants } from "node:os";

import { IS_WINDOWS } from "./shell.ts";

export interface SpawnOptions {
	command: string[];
	cwd: string;
	env: NodeJS.ProcessEnv;
	tty: boolean;
	cols?: number;
	rows?: number;
	/** Windows-only: pass args verbatim (needed for cmd.exe quoting). */
	windowsVerbatimArguments?: boolean;
}

/**
 * Signature for the "something exited" callback. `exitCode` may be null when
 * killed by a signal (and `signal` is set in that case). `failureMessage` is
 * set when the "exit" was actually an async spawn/runtime error (e.g. ENOENT
 * for a missing shell binary or a bad cwd) so callers can surface a
 * diagnosable failure instead of a silent empty exit.
 */
export type ExitCallback = (
	exitCode: number | null,
	signal: NodeJS.Signals | null,
	failureMessage?: string,
) => void;

export interface SpawnedChild {
	readonly pid: number | undefined;
	readonly tty: boolean;
	/**
	 * The direct child process (the shell) has exited. Distinct from the
	 * session's close-based exit: descendants that inherited the stdout/stderr
	 * pipe keep it open, so pipe EOF (and thus `close`) can lag the process
	 * exit indefinitely. Exposed so callers can explain a session that stays
	 * "running" after its shell is gone.
	 */
	readonly processExited: boolean;
	/** Write raw bytes to the child's stdin (or PTY input side). */
	write(data: Uint8Array): boolean;
	/** Subscribe to data chunks (combined stdout+stderr). Returns unsubscribe. */
	onData(handler: (chunk: Uint8Array) => void): () => void;
	/** Subscribe to the child's exit event. Fires at most once. */
	onExit(handler: ExitCallback): void;
	/** Send a signal to the process group; silently no-ops if already dead. */
	kill(signal?: NodeJS.Signals): void;
}

export const isPtyAvailable = () => false;
export const getPtyLoadError = () => "OptChat portable execution supports pipes only (tty: false).";

// Numeric signal → name, built from the platform's full signal table so our
// ExitCallback always reports SIG* strings (SIGSEGV, SIGPIPE, SIGUSR1, …
// included — a hand-picked subset previously made tty-mode crashes look like
// exit_code=0). First name wins for aliased numbers (e.g. SIGABRT/SIGIOT).
const SIGNAL_NAMES: Record<number, NodeJS.Signals> = {};
for (const [name, num] of Object.entries(osConstants.signals)) {
	if (SIGNAL_NAMES[num] === undefined) SIGNAL_NAMES[num] = name as NodeJS.Signals;
}

/** Resolve a numeric signal to its SIG* name for the current platform. */
export function signalNameFromNumber(num: number): NodeJS.Signals | null {
	return SIGNAL_NAMES[num] ?? null;
}

/**
 * Windows: force-kill the whole process tree rooted at `pid`.
 *
 * There are no POSIX signals or process groups on Windows. Killing only the
 * direct child (the shell) leaves grandchildren alive holding the stdio
 * pipes open, which delays our `close` event indefinitely and orphans the
 * subtree. `taskkill /T /F` terminates the tree rooted at `pid`. Fire-and-
 * forget: the child's `close` event is the source of truth for exit.
 *
 * Limitation: /T enumerates children of a LIVE root — if the direct child
 * already exited while a backgrounded grandchild lives on, taskkill finds
 * nothing to kill. True group semantics would need a Job Object
 * (JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE); POSIX handles this case via
 * process groups (`kill -pid` works after the leader exits).
 */
/**
 * Absolute path to taskkill.exe. Never spawn the bare name: Windows'
 * CreateProcess checks the parent's cwd before PATH, so a taskkill.exe
 * planted in an untrusted repository would execute with every kill.
 */
function taskkillPath(): string {
	const root = process.env.SystemRoot ?? process.env.windir ?? "C:\\Windows";
	return `${root}\\System32\\taskkill.exe`;
}

function killWindowsTree(pid: number): void {
	try {
		const tk = cpSpawn(taskkillPath(), ["/pid", String(pid), "/T", "/F"], {
			stdio: "ignore",
			windowsHide: true,
		});
		tk.on("error", () => {});
	} catch {
		// taskkill missing/unspawnable — nothing more we can do
	}
}

/** Spawn an owned process group; PTY is deliberately unavailable in the portable build. */
export function spawnChild(opts: SpawnOptions): SpawnedChild {
 if (opts.tty) throw new Error(getPtyLoadError());
 return spawnPipes(opts);
}

// ---------------- Pipes impl ----------------

function spawnPipes(opts: SpawnOptions): SpawnedChild {
	const [file, ...args] = opts.command;
	if (!file) throw new Error("spawnChild: empty command");
	const child: ChildProcess = cpSpawn(file, args, {
		cwd: opts.cwd,
		env: opts.env,
		// POSIX: own process group so we can `kill -pid` the whole tree.
		// Windows has no process groups; we tree-kill via taskkill instead.
		detached: !IS_WINDOWS,
		stdio: ["pipe", "pipe", "pipe"],
		windowsHide: true,
		windowsVerbatimArguments: opts.windowsVerbatimArguments,
	});

	const dataHandlers = new Set<(chunk: Uint8Array) => void>();
	const exitHandlers = new Set<ExitCallback>();
	let exited = false;
	let processExited = false;
	// The process `exit` event fires when the shell itself ends, before its
	// stdio streams are closed. Background jobs that inherited the output
	// pipe delay the `close` event indefinitely; this flag keeps the two
	// distinct so a held-open session is diagnosable instead of looking like
	// a still-working command.
	child.once("exit", () => {
		processExited = true;
	});

	const onChunk = (chunk: Buffer) => {
		const view = new Uint8Array(chunk);
		for (const h of dataHandlers) {
			try {
				h(view);
			} catch {
				// ignore
			}
		}
	};
	child.stdout?.on("data", onChunk);
	child.stderr?.on("data", onChunk);
	// Swallow async stdin errors (EPIPE when the child closes its stdin while
	// we still hold the write end). Without this handler a single EPIPE is an
	// unhandled 'error' event that crashes the entire host process.
	child.stdin?.on("error", () => {});

	const finalize = (code: number | null, signal: NodeJS.Signals | null, failureMessage?: string) => {
		if (exited) return;
		exited = true;
		for (const h of exitHandlers) {
			try {
				h(code, signal, failureMessage);
			} catch {
				// ignore
			}
		}
		exitHandlers.clear();
		dataHandlers.clear();
	};
	// Use `close`, not `exit`: on macOS, very short-lived commands can emit the
	// process `exit` event before stdout/stderr have delivered their final data.
	// Treating `close` as our completion signal preserves trailing output before
	// ExecSession drains and finalizes the response.
	child.once("close", (code, signal) => finalize(code, signal));
	child.once("error", (err) => {
		// Async spawn/runtime failure (ENOENT shell binary, nonexistent cwd, …).
		// Force an "exit" notification so callers don't hang, and carry the
		// error message so the LLM sees a diagnosable failure.
		const base = err?.message ?? String(err);
		const msg = /ENOENT/.test(base) ? `${base} (check shell binary and workdir: ${opts.cwd})` : base;
		finalize(null, null, `process error: ${msg}`);
	});

	return {
		pid: child.pid,
		tty: false,
		get processExited() {
			return processExited;
		},
		write(data) {
			const stdin = child.stdin;
			if (exited || !stdin || stdin.destroyed || stdin.writableEnded) return false;
			// Ignore the backpressure return value of stream.write(): `false`
			// there means "queued, buffer full", not "dropped". Our contract is
			// `false` = bytes were NOT accepted.
			stdin.write(Buffer.from(data));
			return true;
		},
		onData(handler) {
			dataHandlers.add(handler);
			return () => dataHandlers.delete(handler);
		},
		onExit(handler) {
			if (exited) return;
			exitHandlers.add(handler);
		},
		kill(signal = "SIGTERM") {
			if (exited || !child.pid) return;
			if (IS_WINDOWS) {
				// Windows has no graceful console signal we can deliver from
				// here (taskkill without /F sends WM_CLOSE, which console apps
				// ignore). Every signal maps to a force tree-kill.
				killWindowsTree(child.pid);
				return;
			}
			try {
				process.kill(-child.pid, signal);
			} catch {
				try {
					process.kill(child.pid, signal);
				} catch {
					// already gone
				}
			}
		},
	};
}
