// dsh-bash-terminal-ts: interactive terminal tool over the official PTY seam.
// ctx.subprocess.spawnTerminal (node-pty under the hood) allocates a real
// terminal; this module owns model-facing sessions: open / send / read /
// signal (Ctrl+C etc.) / close. The backend follows the user's default
// terminal setting, exactly like the shell tool.
//
// Windows note: the official seam's process inspector is POSIX-only
// (createProcessInspector throws on win32), so on Windows the PTY is
// allocated directly through node-pty. Session readiness here is
// output-quiet based (waitSettled), which needs no process inspection.

import { randomUUID } from "node:crypto";
import { isAbsolute, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { TOOL_ABORTED, defineTool, HarnessError } from "./dsh.js";
// Single source of truth for backend env (msys2 MSYSTEM injection, WSL WSLENV).
// The cycle with ./index.js is safe: buildEnv is a hoisted function declaration
// and is only called at tool-execution time, never during module evaluation.
import { buildEnv } from "./index.js";
// The PTY path must confine like the shell tool (findings F4: it used to spawn
// completely around the sandbox — a write backdoor under workspace-write).
import { confineSpawn, resolveCallPolicy } from "./confine-spawn.js";
import { createConsent } from "./sandbox-consent.js";
import {
  groupByCwd,
  readShellHistory,
  type ScreenHistoryStore,
  type ShellHistoryLine,
} from "./history.js";
import type {
  BashTerminalContext,
  JobsRegistry,
  ResolvedPaths,
  TerminalHandle,
  TerminalSpawnSpec
} from "./dsh-types.js";

const MAX_BUFFER_BYTES = 1024 * 1024;
const DEFAULT_ROWS = 30;
const DEFAULT_COLS = 110;
const DEFAULT_IDLE_MS = 10 * 60 * 1000;
const MAX_SESSIONS = 8;
const TERMINAL_SIGNALS = ["SIGINT", "SIGTERM", "SIGKILL", "SIGTSTP", "SIGHUP"] as const;

export type TerminalSignal = (typeof TERMINAL_SIGNALS)[number];

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

interface TerminalBufferRead {
  delta: string;
  nextOffset: number;
  truncated: boolean;
}

interface TerminalBuffer {
  append(chunk: string): void;
  readFrom(offset: number): TerminalBufferRead;
  snapshot(): string;
  wasTruncated(): boolean;
  lastAppendAt(): number;
}

/**
 * Wait until the terminal output goes quiet (no new bytes for quietMs) or the
 * cap elapses. Reads after interactive input then return the complete reply
 * instead of a fixed-delay slice.
 */
async function waitSettled(buffer: TerminalBuffer, quietMs = 300, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  let last = buffer.lastAppendAt();
  while (Date.now() - start < timeoutMs) {
    await delay(80);
    const now = buffer.lastAppendAt();
    if (now > last) {
      last = now;
      continue;
    }
    if (Date.now() - last >= quietMs) return;
  }
}

/** Interactive-shell argv (no -c: the terminal itself is the session). */
export function terminalArgv(
  shell: string,
  paths: ResolvedPaths,
  distro?: string
): Array<string | undefined> {
  switch (shell) {
    case "powershell": return [paths.pwsh, "-NoLogo", "-NoProfile"];
    case "gitbash": return [paths.gitbash, "-i"];
    case "niu":
      // Interactive non-login: reads ~/.niubashrc (the only startup file niu
      // reads on Windows), keeps the user's prompt and colours.
      return [paths.niu, "-i"];
    case "msys2":
      // -l, NOT -lc: this argv carries no command (the PTY itself is the
      // session), and `bash -lc` with no operand dies immediately with
      // "-c: option requires an argument" (measured: exit 2). A login shell is
      // also what sources /etc/profile, putting /usr/bin and /mingw64/bin on
      // PATH for the interactive session.
      return [paths.msys2, "-l"];
    case "wsl": {
      // Verified under ConPTY: 'wsl -e bash -i' on the DEFAULT distro fails with
      // a WSL service RPC error (0x8007072c), while 'wsl -- bash -i' works;
      // with an explicit -d distro, '-e bash -i' also works.
      if (distro !== undefined && distro.trim().length > 0) {
        return [paths.wsl, "-d", distro.trim(), "-e", "bash", "-i"];
      }
      return [paths.wsl, "--", "bash", "-i"];
    }
    case "cmd":
      return [paths.cmd ?? "cmd.exe", "/K"];
    default: throw new Error("invalid shell: " + JSON.stringify(shell));
  }
}

/** In-memory output ring for one session (drop-oldest at the cap). */
function createBuffer(): TerminalBuffer {
  let text = "";
  let truncated = false;
  let lastAppendAt = Date.now();
  return {
    append(chunk: string) {
      text += chunk;
      lastAppendAt = Date.now();
      if (text.length > MAX_BUFFER_BYTES) {
        text = text.slice(text.length - MAX_BUFFER_BYTES);
        truncated = true;
      }
    },
    readFrom(offset: number): TerminalBufferRead {
      const delta = offset >= text.length ? "" : text.slice(offset);
      return { delta, nextOffset: text.length, truncated };
    },
    snapshot: () => text,
    wasTruncated: () => truncated,
    lastAppendAt: () => lastAppendAt
  };
}

/** Minimal node-pty face used by the direct-win32 path (shape-cast at import). */
interface NodePtyTerm {
  pid: number;
  write(data: string): void;
  /** Resize the PTY window (ConPTY propagates it to the foreground process). */
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
  onData(callback: (chunk: string) => void): void;
  onExit(callback: (event: { exitCode: number; signal: unknown }) => void): void;
}

type NodePtySpawn = (
  file: string,
  args: readonly string[],
  options: { name: string; cols: number; rows: number; cwd: string; env: Record<string, string | undefined> }
) => NodePtyTerm;

/**
 * node-pty >=1.2.0-beta (ConPTY dll path) assigns the inner pid only after the
 * agent connects its data pipe; it reads 0 before that. The 1.1.x line reports
 * it synchronously, so waiting is a no-op there.
 */
async function waitForPid(term: NodePtyTerm, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (term.pid <= 0 && Date.now() < deadline) await delay(25);
  if (term.pid <= 0) {
    try { term.kill(); } catch { /* already dead */ }
    throw new Error("terminal: node-pty did not report a process id within " + timeoutMs + "ms (ConPTY agent did not connect)");
  }
}

/** Terminal-emulator options for one PTY allocation. */
export interface PtyStyle {
  /** The terminal type the PTY advertises (and the one `$TERM` should say). */
  readonly name: string;
  /**
   * Variables forced into the child environment. The model tool pins
   * `TERM=dumb`/`NO_COLOR=1` so output stays parseable; the browser terminal
   * passes `{}` because its whole point is a coloured, cursor-controlled screen.
   */
  readonly forceEnv: Readonly<Record<string, string | undefined>>;
}

/** The tool's own style: a dumb, colourless, pager-free screen. */
export const TOOL_PTY_STYLE: PtyStyle = { name: "dumb", forceEnv: { TERM: "dumb", NO_COLOR: "1" } };

/** The browser terminal's style: a real xterm, colours and cursor control on. */
export const UI_PTY_STYLE: PtyStyle = { name: "xterm-256color", forceEnv: {} };

/**
 * Direct node-pty handle with the same surface the official seam returns:
 * output (stream), pid, done, write / signalForeground / terminate, plus
 * `resize` (which the seam only grew on newer host lines, so callers probe).
 * Used on win32, where the official `spawnTerminal`'s process inspector is
 * unsupported.
 *
 * `style` is a parameter rather than a constant because the ConPTY quirks below
 * are shared by both consumers: a second copy of this function is how the
 * browser terminal would end up with the tool's `TERM=dumb`.
 */
export async function spawnPtyHandle(spec: TerminalSpawnSpec, style: PtyStyle = TOOL_PTY_STYLE): Promise<TerminalHandle & { resize(cols: number, rows: number): void }> {
  const { argv, cwd, env, rows, cols } = spec;
  const mod = (await import("node-pty")) as unknown as { default?: { spawn: NodePtySpawn }; spawn: NodePtySpawn };
  const nodePty = mod.default ?? mod;
  const term = nodePty.spawn(argv[0]!, argv.slice(1), {
    name: style.name,
    cols,
    rows,
    cwd,
    env: { ...env, ...style.forceEnv },
  });
  await waitForPid(term);
  const output = new PassThrough();
  term.onData((chunk) => output.write(Buffer.from(chunk, "utf8")));
  const done = new Promise<{ exitCode: number; signal: string | null }>((resolveDone) => {
    term.onExit(({ exitCode, signal }) => resolveDone({ exitCode, signal: typeof signal === "string" ? signal : null }));
  });
  return {
    pid: term.pid,
    output,
    done,
    write: (data) => term.write(data),
    // ConPTY honours a real resize; the tool path never calls it, so this is the
    // one seam capability the browser terminal adds on top of the same handle.
    resize: (nextCols, nextRows) => term.resize(nextCols, nextRows),
    // node-pty accepts no named signals on Windows: Ctrl+C is the \x03 byte
    // (ConPTY delivers it to the foreground process), other signals degrade
    // to terminating the session.
    signalForeground: (sig) => {
      if (sig === "SIGINT") { term.write("\x03"); return; }
      term.kill();
    },
    terminate: async () => { try { term.kill(); } catch { /* already dead */ } }
  };
}

export interface TerminalSessionInfo {
  sessionId: string;
  shell: string;
  pid: number;
  closed: boolean;
}

interface TerminalSession {
  id: string;
  handle: TerminalHandle;
  buffer: TerminalBuffer;
  shell: string;
  distro?: string;
  closed: boolean;
  idleMs: number;
  idleTimer?: NodeJS.Timeout;
  touch: () => void;
}

export interface TerminalOpenOptions {
  argv: string[];
  shell: string;
  cwd: string;
  env: Record<string, string | undefined>;
  rows: number;
  cols: number;
  distro?: string;
  initial?: string;
  idleMs?: number;
}

export interface TerminalRegistry {
  open(options: TerminalOpenOptions): Promise<TerminalSession>;
  get(id: string): TerminalSession;
  send(id: string, input: string): Promise<TerminalBufferRead>;
  read(id: string): TerminalBufferRead;
  signal(id: string, sig: string): Promise<TerminalBufferRead>;
  close(id: string): Promise<boolean>;
  list(): TerminalSessionInfo[];
}

/**
 * Optional sink the registry calls after a session is torn down, so the
 * plugin's ScreenHistoryStore can capture the tail before the buffer is
 * garbage-collected. Kept out of the tool's contract: the tool registry
 * itself never reads history, only writes through this hook.
 */
export type TerminalRetireHook = (record: {
  id: string;
  shell: string;
  cwd: string;
  startedAt: number;
  endedAt: number;
  exitCode: number | null;
  snapshot: string;
}) => void;

/**
 * Terminal-session registry owned by the plugin fiber: opens PTYs through
 * the official seam, forwards output into a capped buffer, and tears every
 * session down on plugin disposal.
 */
export function createTerminalRegistry(ctx: BashTerminalContext, onRetire?: TerminalRetireHook): TerminalRegistry {
  const sessions = new Map<string, TerminalSession>();
  ctx.effect(() => () => {
    for (const session of sessions.values()) {
      void session.handle.terminate().catch(() => { /* already dead */ });
    }
    sessions.clear();
  }, "bash-terminal: terminal sessions teardown");

  async function open(options: TerminalOpenOptions): Promise<TerminalSession> {
    const { argv, shell, cwd, env, rows, cols, distro, initial, idleMs } = options;
    if (sessions.size >= MAX_SESSIONS) {
      throw new Error("terminal: too many open sessions (" + MAX_SESSIONS + "); close one before opening another");
    }
    let handle: TerminalHandle;
    if (process.platform === "win32") {
      handle = await spawnPtyHandle({ argv, cwd, env, rows, cols });
    } else {
      const spawnTerminal = ctx.subprocess?.spawnTerminal;
      if (spawnTerminal === undefined) {
        throw new Error("terminal: ctx.subprocess.spawnTerminal seam unavailable");
      }
      handle = await spawnTerminal({ argv, cwd, env, rows, cols, graceMs: 3000 });
    }
    const buffer = createBuffer();
    handle.output.on("data", (chunk: unknown) => buffer.append(typeof chunk === "string" ? chunk : String(chunk)));
    const session: TerminalSession = {
      id: randomUUID(),
      handle,
      buffer,
      shell,
      distro,
      closed: false,
      idleMs: idleMs ?? DEFAULT_IDLE_MS,
      touch: () => { /* replaced below */ }
    };
    // Idle guard: any read/send/signal touches the timer; expiry terminates the
    // session so an abandoned PTY never leaks a process tree.
    const touch = (): void => {
      if (session.closed) return;
      clearTimeout(session.idleTimer);
      session.idleTimer = setTimeout(() => {
        if (session.closed) return;
        session.closed = true;
        sessions.delete(session.id);
        void session.handle.terminate().catch(() => { /* already dead */ });
      }, session.idleMs);
    };
    session.touch = touch;
    touch();
    sessions.set(session.id, session);
    if (initial !== undefined && initial.length > 0) {
      await handle.write(initial);
      await waitSettled(buffer);
    }
    return session;
  }

  function get(id: string): TerminalSession {
    const session = sessions.get(id);
    if (session === undefined) throw new Error("terminal session not found: " + JSON.stringify(id));
    if (session.closed) throw new Error("terminal session is closed: " + JSON.stringify(id));
    session.touch();
    return session;
  }

  async function send(id: string, input: string): Promise<TerminalBufferRead> {
    const session = get(id);
    await session.handle.write(input);
    await waitSettled(session.buffer);
    return read(id);
  }

  async function signal(id: string, sig: string): Promise<TerminalBufferRead> {
    const session = get(id);
    if (!(TERMINAL_SIGNALS as readonly string[]).includes(sig)) {
      throw new Error("invalid terminal signal: " + JSON.stringify(sig));
    }
    await session.handle.signalForeground(sig);
    await waitSettled(session.buffer);
    return read(id);
  }

  function read(id: string): TerminalBufferRead {
    const session = get(id);
    const { delta, nextOffset, truncated } = session.buffer.readFrom(0);
    return { delta, nextOffset, truncated };
  }

  async function close(id: string): Promise<boolean> {
    const session = get(id);
    session.closed = true;
    clearTimeout(session.idleTimer);
    sessions.delete(id);
    // Snapshot BEFORE terminate so the last chunk of output is included;
    // after terminate the buffer is closed and further reads yield "".
    const snapshot = session.buffer.snapshot();
    const startedAt = session.handle.pid !== undefined ? session.buffer.lastAppendAt() : Date.now();
    await session.handle.terminate();
    if (onRetire !== undefined) {
      try {
        const done = await Promise.race([
          session.handle.done.then((d) => d).catch(() => null),
          new Promise<null>((r) => setTimeout(() => r(null), 100)),
        ]);
        onRetire({
          id: session.id,
          shell: session.shell,
          cwd: session.distro !== undefined ? "wsl:" + session.distro : "",
          startedAt,
          endedAt: Date.now(),
          exitCode: done?.exitCode ?? null,
          snapshot,
        });
      } catch { /* recorder must never break close() */ }
    }
    return true;
  }

  function list(): TerminalSessionInfo[] {
    return [...sessions.values()].map((session) => ({
      sessionId: session.id,
      shell: session.shell,
      pid: session.handle.pid,
      closed: session.closed
    }));
  }

  return { open, get, send, read, signal, close, list };
}

/** The terminal tool's arguments after runtime validation (discriminated by action). */
export type ValidatedTerminalArgs =
  | { action: "open"; sessionId?: string; command?: string; distro?: string; workdir?: string; idleMs?: number }
  | { action: "send"; sessionId: string; input: string }
  | { action: "read"; sessionId: string }
  | { action: "signal"; sessionId: string; signal: TerminalSignal }
  | { action: "close"; sessionId: string }
  | { action: "list" }
  | { action: "history"; source?: "auto" | "shell" | "screen"; pattern?: string; cwd?: string; limit?: number };

const HISTORY_SOURCES = ["auto", "shell", "screen"] as const;

export function validateArgs(args: Record<string, unknown>): asserts args is ValidatedTerminalArgs {
  const action = args.action;
  if (typeof action !== "string" || ["open", "send", "read", "signal", "close", "list", "history"].indexOf(action) === -1) {
    throw new Error("invalid action: expected open, send, read, signal, close, list, or history");
  }
  if ((action === "send" || action === "read" || action === "signal" || action === "close") && (typeof args.sessionId !== "string" || args.sessionId.length === 0)) {
    throw new Error("invalid sessionId: required for " + action);
  }
  if (action === "send" && (typeof args.input !== "string" || args.input.length === 0)) {
    throw new Error("invalid input: expected a non-empty string for send");
  }
  if (action === "signal" && (typeof args.signal !== "string" || (TERMINAL_SIGNALS as readonly string[]).indexOf(args.signal) === -1)) {
    throw new Error("invalid signal: expected one of " + TERMINAL_SIGNALS.join(", "));
  }
  if (action === "history") {
    if (args.source !== undefined && (typeof args.source !== "string" || (HISTORY_SOURCES as readonly string[]).indexOf(args.source) === -1)) {
      throw new Error("invalid source: expected one of " + HISTORY_SOURCES.join(", "));
    }
    if (args.limit !== undefined) {
      if (typeof args.limit !== "number" || !Number.isInteger(args.limit) || args.limit < 1 || args.limit > 100) {
        throw new Error("invalid limit: expected an integer in 1..100");
      }
    }
    if (args.pattern !== undefined) {
      if (typeof args.pattern !== "string" || args.pattern.length === 0 || args.pattern.length > 512) {
        throw new Error("invalid pattern: expected a non-empty string of at most 512 characters");
      }
    }
    if (args.cwd !== undefined && typeof args.cwd !== "string") {
      throw new Error("invalid cwd: expected a string");
    }
  }
}

export interface TerminalOpenResult {
  kind: "open";
  sessionId: string;
  jobId?: string;
  pid: number;
  shell: string;
  output: string;
}

export interface TerminalSessionResult {
  kind: "session";
  output: string;
  truncated?: boolean;
}

export interface TerminalClosedResult {
  kind: "closed";
  sessionId: string;
}

export interface TerminalListResult {
  kind: "list";
  sessions: TerminalSessionInfo[];
}

export interface TerminalHistoryResult {
  kind: "history";
  source: "shell" | "screen";
  entries: Array<
    | { kind: "command"; command: string; shell: string }
    | { kind: "screen"; id: string; shell: string; cwd: string; endedAt: number; exitCode: number | null; tail: string; truncated: boolean }
  >;
  sources: Array<{ path: string; shell: string; readable: boolean; bytes?: number; reason?: string }>;
  note?: string;
}

export type TerminalToolResult = TerminalOpenResult | TerminalSessionResult | TerminalClosedResult | TerminalListResult | TerminalHistoryResult;

/** Read-side config the `history` action needs to gate + bound its queries. */
export interface HistoryReadConfig {
  historyShell: boolean;
  historyEntries: number;
  historyMaxBytes: number;
}

export interface TerminalToolHistoryDeps {
  store: ScreenHistoryStore;
  readConfig(): HistoryReadConfig;
  /** Optional: paths/env threaded through to `readShellHistory`. */
  paths?: ResolvedPaths;
  env?: NodeJS.ProcessEnv;
}

export function terminalTool(
  ctx: BashTerminalContext,
  registry: TerminalRegistry,
  paths: ResolvedPaths,
  defaultShell: () => string,
  history?: TerminalToolHistoryDeps
) {
  return defineTool<TerminalToolResult>({
    name: "terminal",
    description: "Interactive terminal session over the user's default terminal (Settings -> General -> Default terminal: powershell / gitbash / msys2 / wsl). A real PTY hosts a persistent shell: open a session, send input and read output across turns, deliver signals (Ctrl+C = SIGINT) to the foreground process, and close when done. Backend and env follow the shell tool exactly; the session survives between calls until closed and is managed as a background job (job_kill / job_output work on it); idle sessions close automatically. Use this for interactive programs (REPLs, ssh, databases, TUI tools) or when you need shell state (cwd, variables, aliases) to persist across calls.",
    parameters: {
      action: {
        type: "string",
        enum: ["open", "send", "read", "signal", "close", "list", "history"],
        required: true,
        description: "open: create a session and return its id. send: write input and read new output. read: read new output without writing. signal: send a signal to the foreground process (SIGINT for Ctrl+C). close: terminate the session. list: list live sessions. history: review human shell command history and recently closed terminal screens (screen source always available; shell source requires the plugin's historyShell setting to be turned on)."
      },
      sessionId: {
        type: "string",
        description: "Session id returned by open; required for send/read/signal/close."
      },
      command: {
        type: "string",
        description: "With action open: optional command to run immediately in the fresh shell (Enter appended). Default starts an interactive shell."
      },
      distro: {
        type: "string",
        description: "WSL distribution (only when the configured default terminal is wsl)."
      },
      input: {
        type: "string",
        description: "With action send: the input to write (no implicit newline; append \\n or \\r for Enter)."
      },
      signal: {
        type: "string",
        enum: TERMINAL_SIGNALS,
        description: "With action signal: signal to the foreground process group (SIGINT = Ctrl+C, SIGKILL, SIGTERM, SIGTSTP, SIGHUP)."
      },
      workdir: {
        type: "string",
        description: "Working directory for the session (open only). Defaults to the session workspace."
      },
      idleMs: {
        type: "number",
        description: "Idle timeout in ms (open only): the session closes automatically after this long without send/read/signal. Default 600000 (10 min)."
      },
      source: {
        type: "string",
        enum: ["auto", "shell", "screen"],
        description: "With action history: which source to read. `auto` (default) merges shell first then screen; `shell` reads the human-entered command history files (PSReadLine / .bash_history); `screen` reads the tail of recently closed terminal sessions."
      },
      pattern: {
        type: "string",
        description: "With action history: literal substring filter (not a regex, capped at 512 chars). Matches screen-tail lines; shell commands are always returned redacted."
      },
      cwd: {
        type: "string",
        description: "With action history: approximate cwd filter (best-effort — shell grouping is heuristic)."
      },
      limit: {
        type: "number",
        description: "With action history: max entries returned (integer, 1..100). Defaults to the plugin's historyEntries config."
      }
    },
    output: {
      schema: {
        oneOf: [
          {
            type: "object",
            additionalProperties: false,
            properties: {
              kind: { type: "string", required: true, const: "open" },
              sessionId: { type: "string", required: true },
              jobId: { type: "string" },
              pid: { type: "integer", required: true },
              shell: { type: "string", required: true },
              output: { type: "string" }
            }
          },
          {
            type: "object",
            additionalProperties: false,
            properties: {
              kind: { type: "string", required: true, const: "session" },
              output: { type: "string", required: true },
              truncated: { type: "boolean" }
            }
          },
          {
            type: "object",
            additionalProperties: false,
            properties: {
              kind: { type: "string", required: true, const: "closed" },
              sessionId: { type: "string", required: true }
            }
          },
          {
            type: "object",
            additionalProperties: false,
            properties: {
              kind: { type: "string", required: true, const: "list" },
              sessions: {
                type: "array",
                items: {
                  type: "object",
                  additionalProperties: false,
                  properties: {
                    sessionId: { type: "string", required: true },
                    shell: { type: "string", required: true },
                    pid: { type: "integer", required: true },
                    closed: { type: "boolean" }
                  }
                }
              }
            }
          },
          {
            type: "object",
            additionalProperties: false,
            properties: {
              kind: { type: "string", required: true, const: "history" },
              source: { type: "string", required: true, enum: ["shell", "screen"] },
              entries: {
                type: "array",
                items: {
                  type: "object",
                  additionalProperties: true,
                  properties: {
                    kind: { type: "string", required: true, enum: ["command", "screen"] }
                  }
                }
              },
              sources: {
                type: "array",
                items: {
                  type: "object",
                  additionalProperties: false,
                  properties: {
                    path: { type: "string", required: true },
                    shell: { type: "string", required: true },
                    readable: { type: "boolean", required: true },
                    bytes: { type: "integer" },
                    reason: { type: "string" }
                  }
                }
              },
              note: { type: "string" }
            }
          }
        ]
      },
      render: (_args, value) => [{
        type: "text",
        text: value.kind === "open"
          ? "terminal session " + value.sessionId + " (pid " + value.pid + ", " + value.shell + ")" + (value.output ? "\n" + value.output : "")
          : value.kind === "closed"
            ? "terminal session " + value.sessionId + " closed"
            : value.kind === "list"
              ? (value.sessions.length === 0 ? "no open terminal sessions" : value.sessions.map((s) => s.sessionId + " (" + s.shell + ", pid " + s.pid + ")").join("\n"))
              : value.kind === "history"
                ? renderHistory(value)
                : value.truncated === true
                  ? (value.output.length === 0 ? "[terminal buffer overflowed; oldest output dropped]" : value.output + "\n[terminal buffer overflowed; oldest output dropped]")
                  : value.output
      }]
    },
    async execute(args, exec): Promise<TerminalToolResult> {
      validateArgs(args);
      if (exec.signal.aborted) {
        const error = new HarnessError("tool call aborted", TOOL_ABORTED);
        error.name = "AbortError";
        throw error;
      }
      const headerCwd = exec.agent?.session.header.cwd;
      switch (args.action) {
        case "open": {
          const shell = defaultShell();
          const argv0 = terminalArgv(shell, paths, args.distro);
          if (argv0[0] === undefined) throw new Error("terminal: " + shell + " backend unavailable - executable not found");
          // Only element 0 (the resolved executable) can be undefined; guarded above.
          const argv = argv0 as string[];
          const cwd = args.workdir !== undefined ? (headerCwd !== undefined && !isAbsolute(args.workdir) ? resolve(headerCwd, args.workdir) : args.workdir) : (headerCwd ?? process.cwd());
          // buildEnv, not an inline duplicate: the msys2 backend needs its
          // MSYSTEM=MINGW64 injection here too, or the login shell sources
          // /etc/profile with the default MSYS environment and /mingw64/bin
          // (gcc, make) never joins PATH. It also owns the WSL WSLENV layering,
          // so a terminal session's env follows the shell tool exactly.
          // process.env.WSLENV is passed explicitly: spawnTerminal replaces the
          // child environment wholesale (childEnv(spec.env)), so the ambient
          // allow-list is not otherwise visible and inherited entries such as
          // WT_SESSION / WT_PROFILE_ID would be dropped.
          const env = buildEnv(shell, ctx.shellEnv.collect(exec), process.env.WSLENV);
          // Confine BEFORE the PTY is allocated (spec T5): an interactive shell
          // under a confined mode either runs wrapped, consented, or not at all.
          const consent = createConsent(ctx, { toolName: "terminal" }, exec);
          const policy = resolveCallPolicy(ctx, exec);
          const { argv: confinedArgv } = await confineSpawn(ctx, argv, policy, shell, exec.signal, consent);
          const session = await registry.open({ argv: confinedArgv, shell, cwd, env, rows: DEFAULT_ROWS, cols: DEFAULT_COLS, distro: args.distro, initial: args.command !== undefined ? args.command + "\r" : undefined, idleMs: args.idleMs });
          const jobs = ctx.get("jobs") as JobsRegistry | undefined;
          let jobId: string | undefined;
          if (jobs !== undefined) {
            try {
              jobId = jobs.start({
                kind: "terminal/session",
                label: "terminal " + session.id.slice(0, 8) + " (" + shell + ")",
                // owner is the SessionId string, never the agent object (F5).
                ...(exec.agent?.id !== undefined ? { owner: exec.agent.id } : {}),
                run: () => ({
                  cancel: () => { void session.handle.terminate().catch(() => { /* already dead */ }); },
                  done: session.handle.done,
                  readOutput: () => registry.read(session.id).delta
                })
              });
            } catch (e) {
              // No orphan PTYs (spec T6): a session the registry will not track
              // is a process nobody can close, so tear it down before rethrow.
              await registry.close(session.id).catch(() => { /* already gone */ });
              throw e;
            }
          }
          return { kind: "open", sessionId: session.id, ...(jobId !== undefined ? { jobId } : {}), pid: session.handle.pid, shell, output: session.buffer.snapshot() };
        }
        case "send": {
          const { delta, truncated } = await registry.send(args.sessionId, args.input);
          return { kind: "session", output: delta, ...(truncated ? { truncated } : {}) };
        }
        case "read": {
          const { delta, truncated } = registry.read(args.sessionId);
          return { kind: "session", output: delta, ...(truncated ? { truncated } : {}) };
        }
        case "signal": {
          const { delta, truncated } = await registry.signal(args.sessionId, args.signal);
          return { kind: "session", output: delta, ...(truncated ? { truncated } : {}) };
        }
        case "close": {
          await registry.close(args.sessionId);
          return { kind: "closed", sessionId: args.sessionId };
        }
        case "list": {
          return { kind: "list", sessions: registry.list() };
        }
        case "history": {
          if (history === undefined) {
            return { kind: "history", source: "screen", entries: [], sources: [], note: "history subsystem is not mounted on this host" };
          }
          const cfg = history.readConfig();
          const wanted = args.source ?? "auto";
          const limit = args.limit ?? cfg.historyEntries;
          const pattern = args.pattern;
          const cwdFilter = args.cwd;
          const shellRes = wanted === "screen"
            ? null
            : cfg.historyShell === false
              ? { gated: true as const }
              : await readShellHistoryFor(cfg, history, pattern, cwdFilter, limit);
          const screenEntries = history.store.list({ pattern, cwd: cwdFilter, limit });
          const merged: TerminalHistoryResult = buildHistoryResult(wanted, shellRes, screenEntries, cfg);
          return merged;
        }
      }
      throw new Error("unreachable");
    },
    presentCall: (args) => ({
      card: "terminal",
      title: args.action === "history"
        ? "terminal history" + (args.source !== undefined ? " " + String(args.source) : "")
        : "terminal " + String(args.action) + (args.sessionId !== undefined ? " " + String(args.sessionId) : ""),
      ...(args.input !== undefined ? { description: args.input } : {}),
      ...(args.action === "history" && args.pattern !== undefined ? { description: "pattern: " + String(args.pattern) } : {})
    })
  });
}

// ---- history helpers (kept here so the execute() case stays a few lines) ---

type ShellReadOutcome =
  | { gated: true }
  | { gated?: false; lines: ShellHistoryLine[]; sources: Array<{ path: string; shell: string; readable: boolean; bytes?: number; reason?: string }> };

async function readShellHistoryFor(
  cfg: HistoryReadConfig,
  history: TerminalToolHistoryDeps,
  pattern: string | undefined,
  cwd: string | undefined,
  limit: number
): Promise<ShellReadOutcome> {
  const targets = ["powershell", "gitbash", "msys2", "wsl"] as const;
  const all: ShellHistoryLine[] = [];
  const allSources: Array<{ path: string; shell: string; readable: boolean; bytes?: number; reason?: string }> = [];
  for (const shell of targets) {
    const r = await readShellHistory(shell, history.paths ?? {}, history.env ?? process.env, {
      maxBytes: cfg.historyMaxBytes,
      timeoutMs: 2000,
    });
    all.push(...r.lines);
    for (const s of r.sources) allSources.push(s);
  }
  let filtered = all;
  if (pattern !== undefined) filtered = filtered.filter((l) => l.command.includes(pattern));
  if (cwd !== undefined) {
    const groups = groupByCwd(filtered);
    const target = cwd.replace(/[\\/]+$/, "");
    filtered = groups.filter((g) => g.cwd === target || target.endsWith(g.cwd) || g.cwd.endsWith(target)).flatMap((g) => g.commands.map((c) => ({ command: c, shell: "grouped", source: "" })));
  }
  return { lines: filtered.slice(0, limit), sources: allSources };
}

function buildHistoryResult(
  wanted: "auto" | "shell" | "screen",
  shellRes: ShellReadOutcome | null,
  screenEntries: ReturnType<ScreenHistoryStore["list"]>,
  cfg: HistoryReadConfig
): TerminalHistoryResult {
  const entries: TerminalHistoryResult["entries"] = [];
  const sources: TerminalHistoryResult["sources"] = [];
  let note: string | undefined;
  if (wanted !== "screen") {
    if (shellRes && "gated" in shellRes && shellRes.gated === true) {
      note = cfg.historyShell === false ? "shell command history is disabled by the plugin setting (contains plaintext credentials by design); only screen history returned." : undefined;
    } else if (shellRes && shellRes.lines) {
      for (const line of shellRes.lines) entries.push({ kind: "command", command: line.command, shell: line.shell });
      for (const s of shellRes.sources) sources.push(s);
    }
  }
  if (wanted !== "shell") {
    for (const e of screenEntries) {
      entries.push({ kind: "screen", id: e.id, shell: e.shell, cwd: e.cwd, endedAt: e.endedAt, exitCode: e.exitCode, tail: e.tail, truncated: e.truncated });
    }
  }
  if (entries.length === 0) {
    note = note ?? "no history entries matched (screen store empty and/or shell source disabled).";
  }
  const dominant: "shell" | "screen" = wanted === "screen" ? "screen" : wanted === "shell" ? "shell" : (shellRes && !(("gated" in shellRes) && shellRes.gated) ? "shell" : "screen");
  return { kind: "history", source: dominant, entries, sources, ...(note !== undefined ? { note } : {}) };
}

function renderHistory(value: TerminalHistoryResult): string {
  const head = `[history:${value.source}] ${value.entries.length} entries`;
  const noteLine = value.note !== undefined ? "\n" + value.note : "";
  if (value.entries.length === 0) return head + (noteLine || " (empty)");
  const lines: string[] = [head];
  for (const entry of value.entries) {
    if (entry.kind === "command") {
      lines.push("$ " + entry.command + "  (" + entry.shell + ")");
    } else {
      const tail = entry.tail.length > 240 ? entry.tail.slice(-240) : entry.tail;
      lines.push("# " + entry.id + " [" + entry.shell + " cwd=" + entry.cwd + " exit=" + (entry.exitCode ?? "?") + (entry.truncated ? " truncated" : "") + "]\n" + tail);
    }
  }
  return lines.join("\n");
}
