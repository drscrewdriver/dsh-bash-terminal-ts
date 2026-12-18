// dsh-bash-terminal-ts - one shell tool, four Windows terminals.
//
// Registers a model-facing shell tool. The terminal backend (powershell /
// gitbash / msys2 / wsl) is chosen by the USER in the Web UI settings (default
// terminal); the model cannot pick it — the tool always obeys the user's
// choice:
//   - powershell: pwsh -NoLogo -NoProfile -NonInteractive -Command <cmd>
//   - gitbash:    Git for Windows bash -lc <cmd>  (POSIX; /d/... paths)
//   - msys2:      MSYS2 bash -lc <cmd>  (POSIX; /c/... paths, full GCC/mingw64 toolchain)
//   - wsl:        wsl [-d <distro>] -e bash -lc <cmd>  (Linux; /mnt/d/... paths)
//
// The tool spawns through the shared ctx.subprocess seam (process-tree
// termination, SIGTERM->grace->SIGKILL, spill files) and registers background
// handles with the generic ctx.jobs registry, mirroring the shipped
// dsh-tool-bash / dsh-tool-pwsh story call-for-call. It deliberately
// does NOT consume the ctx.shell capability seam: the platform's own
// sandboxed PowerShell executor keeps serving the pwsh tool. This tool is
// an additional, user-selected terminal that still honors the DSH sandbox:
// confined modes wrap the spawn argv through ctx.sandbox (fail-closed, read
// through ctx.get so a composition without a sandbox still loads and reports
// honestly). PowerShell, cmd and niu take the real confine path; WSL relies on
// the VM's own isolation; Git Bash and MSYS2 cannot be hosted by the DSH
// Windows ACL restricted-token runner (bash aborts with "CreateFileMapping
// ... Win32 error 5") and therefore need ONE informed-consent approval per
// session before running unconfined — never a silent passthrough.

import { lstatSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { mountBrowserTerminals } from "./webterminals/mount.js";
import { ScreenHistoryStore } from "./history.js";
import {
  ESCALATION_TARGETS,
  TOOL_ABORTED,
  approveEscalation,
  defineTool,
  escalationHintMarker,
  clampTimeout,
  deadline,
  parseExitStatus,
  timeoutOf,
  sandboxDenialMarker,
  validateEscalationArgs,
  matchesSignature,
  classifyRunnerFailure,
  SandboxUnavailableError,
  z,
  HarnessError
} from "./dsh.js";
import { createConsent } from "./sandbox-consent.js";
import { confineSpawn, resolveCallPolicy, CYGWIN_SHELLS } from "./confine-spawn.js";
import type {
  BashTerminalContext,
  ExecAgent,
  JobsRegistry,
  JsonSchemaNode,
  ResolvedPaths,
  SandboxFacts,
  SandboxPolicy,
  ShellId,
  ToolRunContext
} from "./dsh-types.js";
import { createTerminalRegistry, terminalTool } from "./terminal.js";

/** Stable Cordis plugin name. */
export const name = "bash-terminal";
/** Composition entry id (the `tool-bash-terminal` row the bundle patch declares). */
const ENTRY_ID = "tool-bash-terminal";
/** Services required before the tool can register. The sandbox seams are
 * optional BY DESIGN (spec R3): a composition without them must still load the
 * plugin — they are read through ctx.get() and absence is reported honestly as
 * unconfined instead of failing the entry. */
export const inject = ["tools", "systemPrompt", "shellEnv", "subprocess", "settings"];

/** The terminal backends this tool exposes, in catalog order. */
export const SHELLS = ["powershell", "gitbash", "msys2", "wsl", "niu", "cmd"] as const;
/** The backend used when the caller does not name one. */
export const DEFAULT_SHELL: ShellId = "powershell";
/** Default per-command timeout (ms). */
const DEFAULT_TIMEOUT_MS = 120000;
/** Upper bound a caller's timeoutMs is capped to. */
const MAX_TIMEOUT_MS = 600000;
/** SIGTERM->SIGKILL grace (ms), matching dsh-bash-local's default. */
const DEFAULT_GRACE_MS = 3000;
/** Per-stream in-memory cap before spilling (bytes). */
const DEFAULT_MAX_OUTPUT_BYTES = 64 * 1024;
/** Per-stream spill file cap (bytes). */
const DEFAULT_MAX_SPILL_BYTES = 64 * 1024 * 1024;
/** Timeout code stamped on the deadline's TimeoutReason. */
const TIMEOUT_CODE = "SHELL_TIMEOUT";

/** Model-friendly environment overrides (same set dsh-bash-local hardcodes). */
const ENV_OVERRIDES: Record<string, string> = {
  NO_COLOR: "1",
  TERM: "dumb",
  PAGER: "cat",
  GIT_PAGER: "cat"
};

/** Live reference the 0.1.7 loader hands `apply` for `.volatile()` config fields. */
interface VolatileRef<T> {
  get(): T;
}

/** Static shape of the runtime configuration schema. */
export interface ConfigValues {
  defaultShell: string;
  timeoutMs: number;
  maxTimeoutMs: number;
  pwshPath: string;
  gitBashPath: string;
  msys2Path: string;
  wslPath: string;
  /**
   * The bottom terminal's MASTER switch. Off outranks every child choice: the
   * settings row hides the per-shell switches (a switch for something that cannot
   * run is a lie) and the routes refuse allocations.
   */
  bottomTerminal: boolean;
  /**
   * Opt in to publishing the client-side `webTerminals` service, which is what powers
   * dsh-better-sidebar's OFFICIAL bottom "Terminal" row on a deployment that has no
   * terminal controller. Default false: the name is also provided by the host's own
   * controller client, cordis refuses the second provider, and the controller's provide
   * is unguarded - so claiming it by default breaks the first-party terminal and the
   * whole web boot on DSH 0.2.0+ (measured). Turn it on only where the official row is
   * dead because no controller exists.
   */
  shimOfficialTerminal: boolean;
  /**
   * Browser-terminal activation (R1/R2). The default is `true` for all three:
   * a switch means "allowed", and availability is ANDed with it by the catalog -
   * so "detected means on" needs no probe at schema level, while an explicit
   * `false` is a real opt-out even on a machine that has the shell.
   */
  shellGitBash: boolean;
  shellMsys2: boolean;
  shellWsl: boolean;
  /** WSL distribution for the browser terminal; '' means the WSL default. */
  wslDistro: string;
  /** Fixed niu.exe path; '' = auto-discovery via candidateNiuPaths. */
  niuPath: string;
  /** Activation switch for the Niubash row (default true: detected means on). */
  shellNiu: boolean;
  /** Activation switch for cmd.exe (default true: always present on Windows). */
  shellCmd: boolean;
  /**
   * Human shell history (`terminal {action:"history",source:"shell"}`). Off by
   * default because PSReadLine stores commands verbatim, which routinely
   * includes plaintext API keys and passwords; the plugin redacts before
   * returning, but the switch stays opt-in.
   */
  historyShell: boolean;
  /** Entries returned by a `history` call (bounded 1..100 by validateArgs). */
  historyEntries: number;
  /** Tail budget per source file / screen entry, in bytes. */
  historyMaxBytes: number;
  /** Where ScreenHistoryStore persists; '' resolves to ~/.dsh/dsh-bash-terminal-ts/history.json. */
  historyPath: string;
}

/** Runtime configuration schema. */
export const Config = z.object({
  defaultShell: z.string().default(DEFAULT_SHELL).volatile(),
  timeoutMs: z.number().default(DEFAULT_TIMEOUT_MS),
  maxTimeoutMs: z.number().default(MAX_TIMEOUT_MS),
  pwshPath: z.string().default(""),
  gitBashPath: z.string().default(""),
  msys2Path: z.string().default(""),
  wslPath: z.string().default(""),
  // `.volatile()` on the new fields: the browser terminal reads them on every
  // allocation, and a flip in the settings page has to take effect without a
  // restart (0.1.7+ hands apply a live ref; older lines re-read the same value).
  bottomTerminal: z.boolean().default(true).volatile(),
  shimOfficialTerminal: z.boolean().default(false).volatile(),
  shellGitBash: z.boolean().default(true).volatile(),
  shellMsys2: z.boolean().default(true).volatile(),
  shellWsl: z.boolean().default(true).volatile(),
  wslDistro: z.string().default("").volatile(),
  niuPath: z.string().default(""),
  shellNiu: z.boolean().default(true).volatile(),
  shellCmd: z.boolean().default(true).volatile(),
  historyShell: z.boolean().default(false).volatile(),
  historyEntries: z.number().default(20),
  historyMaxBytes: z.number().default(65536),
  historyPath: z.string().default("")
});

// ---- executable resolution ------------------------------------------------

function candidateExists(candidate: string): boolean {
  try {
    const stat = lstatSync(candidate);
    return stat.isFile() || stat.isSymbolicLink();
  } catch {
    return false;
  }
}

function resolveFromCandidates(candidates: readonly string[]): string | undefined {
  for (const candidate of candidates) {
    if (candidateExists(candidate)) return candidate;
  }
  return undefined;
}

/** Well-known PowerShell install locations plus PATH entries, newest first. */
export function candidatePwshPaths(env: NodeJS.ProcessEnv = process.env): string[] {
  const programFiles = env.ProgramFiles ?? "C:\\Program Files";
  const systemRoot = env.SystemRoot ?? "C:\\Windows";
  const candidates = [join(programFiles, "PowerShell", "7", "pwsh.exe")];
  for (const entry of (env.PATH ?? "").split(";")) {
    const trimmed = entry.trim().replace(/^"|"$/g, "");
    if (trimmed.length === 0) continue;
    candidates.push(join(trimmed, "pwsh.exe"));
  }
  candidates.push(join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"));
  return candidates;
}

/**
 * Git for Windows locations, then PATH bash.exe entries EXCLUDING the
 * System32 launcher (c:\\windows\\system32\\bash.exe is the WSL
 * forwarder, not a Git Bash shell).
 */
export function candidateGitBashPaths(env: NodeJS.ProcessEnv = process.env): string[] {
  const programFiles = env.ProgramFiles ?? "C:\\Program Files";
  const systemRoot = (env.SystemRoot ?? "C:\\Windows").toLowerCase();
  const localAppData = env.LOCALAPPDATA ?? "";
  const candidates = [
    join(programFiles, "Git", "bin", "bash.exe"),
    join(programFiles, "Git", "usr", "bin", "bash.exe")
  ];
  if (localAppData.length > 0) candidates.push(join(localAppData, "Programs", "Git", "bin", "bash.exe"));
  for (const entry of (env.PATH ?? "").split(";")) {
    const trimmed = entry.trim().replace(/^"|"$/g, "");
    if (trimmed.length === 0) continue;
    if (trimmed.toLowerCase().includes(systemRoot)) continue;
    candidates.push(join(trimmed, "bash.exe"));
  }
  return candidates;
}

/**
 * MSYS2 locations, in preference order: the real `bash.exe` under usr\bin
 * first, then bin\bash.exe, and `msys2.exe` dead last.
 *
 * msys2.exe is NOT a usable backend for piped execution: it is the console-
 * allocating Cygwin launcher, so a spawn with piped stdio returns exit 0 with
 * zero bytes on both stdout and stderr (measured on this machine against
 * MSYS2 with bash 5.3.15). Keeping it in the list only as a last-resort
 * fallback preserves the path the config docs reference, but a working
 * bash.exe always wins.
 *
 * MSYS2 uses the same Cygwin/MSYS2 runtime as Git Bash, so it cannot run
 * under the DSH Windows ACL restricted-token sandbox.
 */
export function candidateMsys2Paths(env: NodeJS.ProcessEnv = process.env): string[] {
  const candidates = [
    "C:\\msys64\\usr\\bin\\bash.exe",
    "C:\\msys64\\bin\\bash.exe"
  ];
  for (const entry of (env.PATH ?? "").split(";")) {
    const trimmed = entry.trim().replace(/^"|"$/g, "");
    if (trimmed.length === 0) continue;
    const lower = trimmed.toLowerCase();
    if (lower.includes("msys64") || lower.includes("mingw64")) {
      candidates.push(join(trimmed, "bash.exe"));
    }
  }
  candidates.push("C:\\msys64\\msys2.exe"); // last resort: see the note above
  return candidates;
}

/**
 * Niubash locations, in preference order: the per-user installer default
 * (LOCALAPPDATA\Programs\Niubash) first, then the winget shim link, then a
 * machine-wide install, then PATH entries. Read from the registry on this
 * machine: the installer writes a USER Path entry pointing at the capitalized
 * directory, so the first candidate must match that exact casing on
 * case-sensitive filesystems (Windows itself is case-insensitive).
 */
export function candidateNiuPaths(env: NodeJS.ProcessEnv = process.env): string[] {
  const localAppData = env.LOCALAPPDATA ?? "";
  const programFiles = env.ProgramFiles ?? "C:\\Program Files";
  const candidates: string[] = [];
  if (localAppData.length > 0) {
    candidates.push(join(localAppData, "Programs", "Niubash", "niu.exe"));
    candidates.push(join(localAppData, "Microsoft", "WinGet", "Links", "niu.exe"));
  }
  candidates.push(join(programFiles, "Niubash", "niu.exe"));
  for (const entry of (env.PATH ?? "").split(";")) {
    const trimmed = entry.trim().replace(/^"|"$/g, "");
    if (trimmed.length === 0) continue;
    candidates.push(join(trimmed, "niu.exe"));
  }
  return candidates;
}

export function defaultWslPath(env: NodeJS.ProcessEnv = process.env): string {
  const systemRoot = env.SystemRoot ?? "C:\\Windows";
  return join(systemRoot, "System32", "wsl.exe");
}

/** Executable paths, possibly undefined when a backend is not installed. */
export type { ResolvedPaths };

type PathConfig = Partial<Pick<ConfigValues, "pwshPath" | "gitBashPath" | "msys2Path" | "wslPath" | "niuPath">>;

export function resolveAllPaths(
  config: PathConfig = {},
  env: NodeJS.ProcessEnv = process.env
): ResolvedPaths {
  const pwsh = config.pwshPath && config.pwshPath.trim().length > 0
    ? config.pwshPath
    : resolveFromCandidates(candidatePwshPaths(env));
  const gitbash = config.gitBashPath && config.gitBashPath.trim().length > 0
    ? config.gitBashPath
    : resolveFromCandidates(candidateGitBashPaths(env));
  const msys2 = config.msys2Path && config.msys2Path.trim().length > 0
    ? config.msys2Path
    : resolveFromCandidates(candidateMsys2Paths(env));
  const wsl = config.wslPath && config.wslPath.trim().length > 0
    ? config.wslPath
    : defaultWslPath(env);
  const niu = config.niuPath && config.niuPath.trim().length > 0
    ? config.niuPath
    : resolveFromCandidates(candidateNiuPaths(env));
  return { pwsh, gitbash, msys2, wsl, niu };
}

// ---- argv / env construction ------------------------------------------------

export function buildArgv(
  shell: string,
  command: string,
  paths: ResolvedPaths,
  distro?: string
): Array<string | undefined> {
  switch (shell) {
    case "powershell":
      return [paths.pwsh, "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command];
    case "gitbash":
      return [paths.gitbash, "-lc", command];
    case "msys2":
      // -lc, not -c: a login shell sources /etc/profile, which is what puts
      // /usr/bin and /mingw64/bin on PATH. With a bare -c, `tr`, `sed`, `gcc`
      // and friends are all "command not found".
      return [paths.msys2, "-lc", command];
    case "niu":
      // Same login-shell rule: -lc sources the profile chain so winuxcmd's
      // bin directory joins PATH. (niu has no MSYS runtime; see findings F2
      // for the sandbox question this backend answers.)
      return [paths.niu, "-lc", command];
    case "wsl": {
      const distroArg = distro !== undefined && distro.trim().length > 0 ? ["-d", distro.trim()] : [];
      return [paths.wsl, ...distroArg, "-e", "bash", "-lc", command];
    }
    default:
      throw new Error(`invalid shell: ${JSON.stringify(shell)} (expected one of ${SHELLS.join(", ")})`);
  }
}

/**
 * Merge the DSH_* environment over the process environment. For WSL, only
 * variables explicitly listed in WSLENV cross the boundary, so every DSH_*
 * key is appended there — and the list is *layered onto* whatever WSLENV the
 * host already had (Windows Terminal exports e.g. `WT_SESSION:WT_PROFILE_ID:`),
 * never rebuilt from scratch: WSLENV is an allow-list, so dropping the
 * inherited entries would silently stop them crossing into WSL.
 *
 * @param inheritedWslenv - the ambient WSLENV to layer onto. Callers that
 *   replace the child environment wholesale (the PTY path) must pass
 *   `process.env.WSLENV` explicitly, because the ambient value is not visible
 *   through `dshEnv`.
 */
export function buildEnv(
  shell: string,
  dshEnv?: Record<string, string>,
  inheritedWslenv: string | undefined = process.env.WSLENV
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...ENV_OVERRIDES, ...dshEnv };
  if (shell === "msys2") {
    // Picks the MINGW64 environment, so /mingw64/bin (gcc, make, ...) joins
    // PATH via /etc/profile. Without it MSYS2 defaults to the bare MSYS
    // environment. An explicit caller-supplied value wins.
    if (env.MSYSTEM === undefined) env.MSYSTEM = "MINGW64";
  }
  if (shell === "wsl") {
    const keys = Object.keys(dshEnv ?? {});
    if (keys.length > 0) {
      // An explicit WSLENV in dshEnv wins over the inherited one; otherwise the
      // inherited value is the base. Either way the base is SPLIT into entries
      // (the host value ends with a trailing ":", so string concatenation would
      // produce a malformed empty entry) and the WSLENV key itself is excluded
      // (it is a key of dshEnv too, and appending it would add a bogus entry).
      const declared = Object.prototype.hasOwnProperty.call(dshEnv ?? {}, "WSLENV");
      const base = declared
        ? env.WSLENV
        : (typeof inheritedWslenv === "string" && inheritedWslenv.length > 0 ? inheritedWslenv : env.WSLENV);
      const parts = typeof base === "string" ? base.split(":") : [];
      env.WSLENV = [...parts, ...keys.filter((k) => k !== "WSLENV").flatMap((k) => k.split(":"))]
        .map((p) => p.trim())
        .filter((p) => p.length > 0)
        .join(":");
    }
  }
  return env;
}

// ---- spawn plumbing over ctx.subprocess ---------------------------------------

export interface SpawnResolution {
  command: string;
  workdir: string;
  timeoutMs: number;
  stdoutMaxBytes: number;
  stdin?: string;
}

function spawnSpec(resolved: SpawnResolution, argv: string[], env: Record<string, string | undefined>, signal: AbortSignal) {
  const collect = (maxBytes: number) => ({ maxBytes, spill: { maxBytes: DEFAULT_MAX_SPILL_BYTES } });
  return {
    argv,
    cwd: resolved.workdir,
    stdio: {
      stdin: resolved.stdin !== undefined ? { data: resolved.stdin } : "ignore",
      stdout: collect(resolved.stdoutMaxBytes),
      stderr: collect(DEFAULT_MAX_OUTPUT_BYTES)
    },
    graceMs: DEFAULT_GRACE_MS,
    signal,
    env
  } as const;
}

function collectedOutput(handle: { collected: { stdout: unknown; stderr: unknown } }) {
  const { stdout, stderr } = handle.collected;
  if (!isCollectedStream(stdout) || !isCollectedStream(stderr)) {
    throw new Error("dsh-bash-terminal-ts: subprocess implementation dropped a requested collect stream");
  }
  return { stdout, stderr };
}

function isCollectedStream(value: unknown): value is CollectedLike {
  return typeof value === "object" && value !== null && typeof (value as CollectedLike).readFrom === "function";
}

interface CollectedLike {
  readFrom(offset: number): { text: string; lossy: boolean; nextOffset: number; spillPath?: string };
}

interface StreamOutput {
  text: string;
  truncated: boolean;
  spillPath?: string;
}

function finalOutput(reader: CollectedLike): StreamOutput {
  const read = reader.readFrom(0);
  return {
    text: read.text,
    truncated: read.lossy,
    ...(read.spillPath !== undefined ? { spillPath: read.spillPath } : {})
  };
}

export interface ForegroundOutcome {
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  aborted: boolean;
  timeoutMs: number;
  stdout: StreamOutput;
  stderr: StreamOutput;
}

async function runForeground(
  ctx: BashTerminalContext,
  argv: string[],
  resolved: SpawnResolution,
  env: Record<string, string | undefined>,
  signal: AbortSignal,
  timeoutMs: number
): Promise<ForegroundOutcome> {
  const subprocess = requireSubprocess(ctx);
  const d = deadline(signal, timeoutMs, TIMEOUT_CODE);
  try {
    const handle = subprocess.spawn(spawnSpec(resolved, argv, env, d.signal));
    const outcome = await handle.done;
    const collected = collectedOutput(handle);
    const timedOut = timeoutOf(d.signal, TIMEOUT_CODE) !== undefined;
    const aborted = d.signal.aborted && !timedOut;
    return {
      exitCode: outcome.exitCode,
      signal: outcome.signal,
      timedOut,
      aborted,
      timeoutMs,
      stdout: finalOutput(collected.stdout),
      stderr: finalOutput(collected.stderr)
    };
  } finally {
    d[Symbol.dispose]();
  }
}

function requireSubprocess(ctx: BashTerminalContext) {
  const subprocess = ctx.subprocess;
  if (subprocess === null) {
    throw new Error("dsh-bash-terminal-ts: ctx.subprocess seam unavailable (missing inject service)");
  }
  return subprocess;
}

export interface ProcessRead {
  delta: string;
  lossy: boolean;
  stdoutSpillPath?: string;
  stderrSpillPath?: string;
}

interface BackgroundProc {
  status: "running" | "killed" | "completed";
  exitCode: number | null;
  signal: string | null;
  /** Rolling tail of everything stderr produced so far (capped) — lets the
   * post-settle read scan match denial signatures against consumed deltas. */
  stderrSeen: string;
  done: Promise<void>;
  readOutput(): ProcessRead;
  kill(): boolean;
}

function startBackground(
  ctx: BashTerminalContext,
  argv: string[],
  resolved: SpawnResolution,
  env: Record<string, string | undefined>,
  signal: AbortSignal
): BackgroundProc {
  const subprocess = requireSubprocess(ctx);
  const running = subprocess.spawn(spawnSpec(resolved, argv, env, signal));
  const collected = collectedOutput(running);
  let stdoutOffset = 0;
  let stderrOffset = 0;
  let stderrSeen = "";
  const rememberStderr = (chunk: string): void => {
    if (chunk.length === 0) return;
    stderrSeen = (stderrSeen + chunk).slice(-DEFAULT_MAX_OUTPUT_BYTES);
  };
  let spawnFailureNote: string | undefined;
  const consumeSpawnFailure = (): string => {
    const note = spawnFailureNote ?? "";
    spawnFailureNote = undefined;
    return note;
  };
  const proc: BackgroundProc = {
    status: "running",
    exitCode: null,
    signal: null,
    get stderrSeen() { return stderrSeen; },
    done: running.done.then((outcome) => {
      if (proc.status === "running") {
        proc.status = signal?.aborted === true || outcome.signal !== null ? "killed" : "completed";
      }
      proc.exitCode = outcome.exitCode;
      proc.signal = outcome.signal;
    }, (error: unknown) => {
      proc.status = "killed";
      spawnFailureNote = `spawn failed: ${String(error)}`;
    }),
    readOutput: () => {
      const out = collected.stdout.readFrom(stdoutOffset);
      const err = collected.stderr.readFrom(stderrOffset);
      stdoutOffset = out.nextOffset;
      stderrOffset = err.nextOffset;
      const errText = err.text.length > 0 ? err.text : consumeSpawnFailure();
      rememberStderr(errText);
      const separator = out.text.length > 0 && !out.text.endsWith("\n") ? "\n" : "";
      return {
        delta: out.text + (errText.length > 0 ? `${separator}[stderr]\n${errText}` : ""),
        lossy: out.lossy || err.lossy,
        ...(out.spillPath !== undefined ? { stdoutSpillPath: out.spillPath } : {}),
        ...(err.spillPath !== undefined ? { stderrSpillPath: err.spillPath } : {})
      };
    },
    kill: () => {
      if (proc.status !== "running") return false;
      proc.status = "killed";
      running.terminate();
      return true;
    }
  };
  return proc;
}

function processOutcome(proc: BackgroundProc): { status: string; detail: string } {
  if (proc.status === "killed") {
    return { status: "killed", detail: proc.signal !== null ? `signal: ${proc.signal}` : "killed before exit" };
  }
  return { status: "completed", detail: `exit code: ${proc.exitCode ?? 0}` };
}

// ---- model-facing rendering ---------------------------------------------------

function streamText(output: StreamOutput): string {
  if (!output.truncated) return output.text;
  return `${output.text}\n[output truncated; full output: ${output.spillPath ?? "(unavailable)"}]`;
}

export interface RenderedResult {
  stdout: StreamOutput;
  stderr: StreamOutput;
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  timeoutMs: number;
}

export function renderResult(result: RenderedResult): string {
  const out = streamText(result.stdout);
  const err = streamText(result.stderr);
  let body = out;
  if (err.length > 0) {
    if (body.length > 0 && !body.endsWith("\n")) body += "\n";
    body += `[stderr]\n${err}`;
  }
  if (body.length === 0) body = "(no output)";
  const markers: string[] = [];
  if (result.timedOut) markers.push(`[timed out after ${result.timeoutMs}ms]`);
  if (result.signal !== null) markers.push(`[killed by signal: ${result.signal}]`);
  else if (result.exitCode !== 0) markers.push(`[exit code: ${result.exitCode}]`);
  if (markers.length === 0) return body;
  if (!body.endsWith("\n")) body += "\n";
  return body + markers.join("\n");
}

function renderProcessRead(read: ProcessRead): string {
  const notices: string[] = [];
  if (read.lossy) {
    const paths = [read.stdoutSpillPath, read.stderrSpillPath].filter((p) => p !== undefined);
    notices.push(`[some output was dropped from memory; full output: ${paths.length > 0 ? paths.join(", ") : "(unavailable)"}]`);
  }
  if (notices.length === 0) return read.delta;
  return `${read.delta}${read.delta.length > 0 && !read.delta.endsWith("\n") ? "\n" : ""}${notices.join("\n")}`;
}

// ---- tool description / validation --------------------------------------------

/** Model-facing lead sentence for each backend. The user's default terminal is
 * stated up front so the model never has to guess which syntax applies. */
export const SHELL_DESCRIPTIONS: Record<ShellId, string> = {
  powershell: "Execute a PowerShell command (pwsh -NoLogo -NoProfile -NonInteractive -Command <command>) and return its stdout/stderr. PowerShell syntax; native Windows paths (C:\\...); environment variables via $env:NAME.",
  gitbash: "Execute a bash command (Git for Windows bash -lc <command>) and return its stdout/stderr. POSIX syntax; paths like /d/WorkSpace; PATH includes /usr/bin and /mingw64/bin so git, npm, ssh etc. work; environment variables via $NAME.",
  msys2: "Execute a bash command (MSYS2 bash -lc <command>) and return its stdout/stderr. POSIX syntax; paths like /c/...; PATH includes /usr/bin and /mingw64/bin so git, npm, gcc, make etc. work; environment variables via $NAME. MSYS2 provides a full GCC/mingw64 toolchain.",
  wsl: "Execute a Linux bash command (wsl [-d <distro>] -e bash -lc <command>) and return its stdout/stderr. Linux syntax; Windows files under /mnt/d/...; environment variables via $NAME.",
  niu: "Execute a bash command (Niubash niu -lc <command>) and return its stdout/stderr. GNU bash 5.3 semantics; WinuxCmd applets (ls, cp, rm, grep, find, cat, sed, awk, ...) are on PATH; native Windows paths such as C:\\... are kept as-is while /c/... style arguments are translated; environment variables via $NAME. Niubash is a native binary with no MSYS emulation layer, so /dev/* redirects other than /dev/null do not exist; its startup file is ~/.niubashrc.",
  cmd: "Execute a command via cmd.exe (cmd /C <command>) and return its stdout/stderr. Windows batch syntax; native paths (C:\\...); environment variables via %NAME%. Limited to built-in commands and PATH executables; no bash/PowerShell features.",
};

/**
 * Render the model-facing tool description for one backend. The backend is
 * whatever the user chose in Settings -> General -> Default terminal; the
 * description names it explicitly so the model writes the right syntax.
 * @param backgroundEnabled - advertise `run_in_background` controls.
 * @param shell - active backend; unknown values fall back to the default.
 */
export function toolDescription(backgroundEnabled: boolean, shell: string = DEFAULT_SHELL): string {
  const active: ShellId = (SHELLS as readonly string[]).includes(shell) ? (shell as ShellId) : DEFAULT_SHELL;
  const lead = SHELL_DESCRIPTIONS[active];
  // The sandbox paragraph must match what confineSpawn actually does for THIS
  // backend (checklist R3: description vs enforcement) - the old blanket claim
  // that everything but PowerShell "runs unconfined" was false for cmd/niu,
  // and silent-gitbash-passthrough is gone.
  const sandboxNote = CYGWIN_SHELLS.has(active)
    ? `${active} cannot be wrapped by the DSH sandbox's Windows ACL restricted-token runner, so the FIRST ${active} command of a session under a confined mode (read-only / workspace-write) asks the user for one informed-consent approval; after consent the shell runs UNCONFINED and every result reports enforcement "${active}-unconfined-consented". A declined consent blocks the command - do not work around it, suggest danger-full-access or the powershell backend instead.`
    : active === "wsl"
      ? "Commands run outside the DSH sandbox by design: the WSL virtual machine carries its own isolation, and results report enforcement \"wsl-isolation\"."
      : `Commands run under the DSH sandbox: confined modes (read-only / workspace-write) wrap the ${active} argv through the host sandbox runner and deny fail-closed; a denial comes with a [sandbox:] marker and an escalation hint for a one-shot sandbox_permissions retry (danger-full-access and Git Bash / MSYS2 do not pass through the runner).`;
  const base = [
    `The user's chosen default terminal (Settings -> General -> Default terminal) is ${active}; commands run there.`,
    lead,
    `Each call spawns a fresh shell: no state (cwd, variables, aliases) persists between calls - pass workdir instead of using cd. Non-zero exits are reported as [exit code: N] markers; investigate failures before moving on. Long output is truncated to its tail; the full output is saved to a file whose path is reported when available. ${sandboxNote}`
  ].join(" ");
  if (!backgroundEnabled) return base;
  return base + " Set run_in_background: true for long-running commands: the call returns a job id immediately; read its output with job_output and stop it with job_kill. No timeout applies to background runs.";
}

/** The shell tool's arguments after runtime validation. */
export type ValidatedShellArgs = {
  command: string;
  description?: string;
  timeoutMs?: number;
  distro?: string;
  sandbox_permissions?: string;
  justification?: string;
  workdir?: string;
  run_in_background?: boolean;
  stdin?: string;
};

export function validateArgs(args: Record<string, unknown>): ValidatedShellArgs {
  if (typeof args.command !== "string" || args.command.trim().length === 0) {
    throw new Error("invalid command: expected a non-empty string");
  }
  if (args.description !== undefined && (typeof args.description !== "string" || args.description.trim().length === 0)) {
    throw new Error("invalid description: expected a non-empty string");
  }
  if (args.timeoutMs !== undefined && (typeof args.timeoutMs !== "number" || !Number.isFinite(args.timeoutMs) || args.timeoutMs <= 0)) {
    throw new Error(`invalid timeoutMs: expected a positive number, got ${JSON.stringify(args.timeoutMs)}`);
  }
  validateEscalationArgs(args.sandbox_permissions, args.justification);
  return args as ValidatedShellArgs;
}

/**
 * The confine entry lives in ./confine-spawn.js so the terminal tool and the
 * browser terminal share ONE dispatch with this tool (findings F4: the bypass
 * existed because the boundary was spelled once per path). Re-exported through
 * internals for the {mode}×{shell} matrix tests.
 */

function resolveWorkdir(modelWorkdir: string | undefined, exec: ToolRunContext): string | undefined {
  const headerCwd = exec.agent?.session.header.cwd;
  if (modelWorkdir === undefined) return headerCwd;
  if (headerCwd !== undefined && !isAbsolute(modelWorkdir)) return resolve(headerCwd, modelWorkdir);
  return modelWorkdir;
}

export interface ForegroundResult {
  kind: "foreground";
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  aborted: boolean;
  timeoutMs: number;
  stdout: StreamOutput;
  stderr: StreamOutput;
  sandbox?: SandboxFacts;
}

export interface BackgroundResult {
  kind: "background";
  jobId: string;
}

export type ShellToolResult = ForegroundResult | BackgroundResult;

function canonicalResult(result: ForegroundOutcome & { sandbox?: SandboxFacts }): ForegroundResult {
  const output = (stream: StreamOutput): StreamOutput => ({
    text: stream.text,
    truncated: stream.truncated,
    ...(stream.spillPath !== undefined ? { spillPath: stream.spillPath } : {})
  });
  return {
    kind: "foreground",
    exitCode: result.exitCode,
    signal: result.signal,
    timedOut: result.timedOut,
    aborted: result.aborted,
    timeoutMs: result.timeoutMs,
    stdout: output(result.stdout),
    stderr: output(result.stderr),
    ...(result.sandbox !== undefined ? { sandbox: result.sandbox } : {})
  };
}

const BACKGROUND_OUTPUT_PROPERTIES: Record<string, JsonSchemaNode> = {
  kind: { type: "string", required: true, const: "background" },
  jobId: { type: "string", required: true }
};

/**
 * Persist one config path through the host settings service.
 *
 * Shared by the model tool's `defaultShell` write and the browser terminal's
 * activation switches, because the line-dependent part is the whole difficulty:
 * ≤0.1.6 loaders do not register a plugin's settings namespace automatically, so
 * the first `mutate` fails with "not registered" and the caller has to register it
 * (with the written value as the base, so the retry sees it) and retry. On rc.1+
 * the namespace is already owned by the loader, that branch never fires, and the
 * plain `mutate` is the whole story.
 * @param svc - the host `settings` service (untyped: shapes differ per line).
 * @param path - the config path inside this plugin's entry (one level today).
 * @throws when the line has no `mutate` at all - the caller reports it, and the
 *  value then applies for this process only.
 */
export async function persistConfigValue(svc: unknown, path: readonly string[], value: unknown): Promise<void> {
  const service = svc as {
    mutate?: (id: string, ops: { op: "set"; path: string[]; value: unknown }[]) => Promise<unknown>;
    register?: (id: string, schema: unknown, opts?: unknown) => unknown;
  };
  if (typeof service?.mutate !== "function") {
    throw new Error(
      "settings service exposes no mutate on this host line - the value applies for this process only; persist via cordis.patch.yml"
    );
  }
  const ops = [{ op: "set" as const, path: [...path], value }];
  try {
    await service.mutate(ENTRY_ID, ops);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (!/not registered/i.test(message) || typeof service.register !== "function") {
      throw e;
    }
    console.warn(`[dsh-bash-terminal-ts] legacy line: registering settings namespace ${ENTRY_ID}`);
    service.register(ENTRY_ID, Config, { base: { [path.join(".")]: value } });
    await service.mutate(ENTRY_ID, ops);
    console.warn("[dsh-bash-terminal-ts] legacy settings namespace registered");
  }
}

// ---- plugin -------------------------------------------------------------------

export function apply(ctx: BashTerminalContext, config: Partial<ConfigValues> = {}): void {
  const paths = resolveAllPaths(config, process.env);
  // 0.1.7: `defaultShell` is a `.volatile()` config field — the loader hands
  // `apply` a live ref and the latest value is resolved on every read; there
  // is no settings registration call anymore (removed with the 0.1.7 host).
  // compat-legacy: ≤0.1.6 的宿主没有配置热重载,bridge 写入走这个覆盖值
  // (rc.1+ 上 volatile 与覆盖值同源同写,二者一致)。
  let shellOverride: string | undefined;
  /** The stored value, verbatim - including one that is no longer selectable. */
  const storedShell = (): string => {
    if (typeof shellOverride === "string" && (SHELLS as readonly string[]).includes(shellOverride)) {
      return shellOverride;
    }
    const v = config.defaultShell as string | VolatileRef<string> | undefined;
    if (typeof v === "string") return v;
    const got = typeof v?.get === "function" ? v.get() : undefined;
    return typeof got === "string" ? got : DEFAULT_SHELL;
  };
  let warnedStale = false;
  /**
   * The shell the TOOL will run. Deliberately the stored value, un-sanitised:
   * `buildArgv`/`terminalArgv` throw for anything outside SHELLS, so an
   * out-of-enum choice fails closed at call time rather than quietly running the
   * command in a different shell than the model was told about.
   */
  const currentShell = storedShell;
  /**
   * The activation switches are ONE truth: a switch off hides the backend from
   * the dock AND makes it an invalid shell-tool target (powershell is the
   * floor and always on). A stored defaultShell pointing at a switched-off
   * backend is therefore stale, not executable.
   */
  const switchOn = (shell: string): boolean => {
    const read = <T>(v: T | VolatileRef<T> | undefined, fallback: T): T =>
      typeof v === "object" && v !== null && typeof (v as VolatileRef<T>).get === "function"
        ? ((v as VolatileRef<T>).get() ?? fallback)
        : ((v as T | undefined) ?? fallback);
    if (shell === "powershell") return true;
    if (shell === "gitbash") return read(config.shellGitBash as boolean | undefined, true);
    if (shell === "msys2") return read(config.shellMsys2 as boolean | undefined, true);
    if (shell === "wsl") return read(config.shellWsl as boolean | undefined, true);
    if (shell === "niu") return read(config.shellNiu as boolean | undefined, true);
    return false;
  };
  /**
   * What the model is TOLD. Sanitised, because this one runs on every prompt
   * assembly: an invalid stored value must not break the whole prompt, and naming
   * the floor is honest about what a successful call would use.
   */
  const describedShell = (): string => {
    const stored = storedShell();
    if ((SHELLS as readonly string[]).includes(stored) && switchOn(stored)) return stored;
    if (!warnedStale) {
      warnedStale = true;
      ctx.logger?.warn?.(`dsh-bash-terminal-ts: defaultShell ${JSON.stringify(stored)} is not a selectable/activated backend; shell calls will fail closed and the bottom terminal falls back to ${DEFAULT_SHELL}`);
    }
    return DEFAULT_SHELL;
  };

  // ---- ScreenHistoryStore ----
  // Sits above the win32 return so the browser half (which is not Windows-
  // only) still records tails on non-win hosts where the plugin is mounted.
  const readNum = <T extends number>(v: T | VolatileRef<T> | undefined, fallback: T): T =>
    typeof v === "object" && v !== null && typeof (v as VolatileRef<T>).get === "function"
      ? ((v as VolatileRef<T>).get() ?? fallback)
      : ((v as T | undefined) ?? fallback);
  const readBool = (v: boolean | VolatileRef<boolean> | undefined, fallback: boolean): boolean =>
    typeof v === "object" && v !== null && typeof (v as VolatileRef<boolean>).get === "function"
      ? ((v as VolatileRef<boolean>).get() ?? fallback)
      : ((v as boolean | undefined) ?? fallback);
  const readStr = (v: string | VolatileRef<string> | undefined, fallback: string): string =>
    typeof v === "object" && v !== null && typeof (v as VolatileRef<string>).get === "function"
      ? ((v as VolatileRef<string>).get() ?? fallback)
      : ((v as string | undefined) ?? fallback);
  const historyReadConfig = () => ({
    historyShell: readBool(config.historyShell as boolean | undefined, false),
    historyEntries: Math.max(1, Math.min(100, readNum(config.historyEntries as number | undefined, 20))),
    historyMaxBytes: Math.max(1024, readNum(config.historyMaxBytes as number | undefined, 65536)),
  });
  const historyPath = (): string => {
    const explicit = readStr(config.historyPath as string | undefined, "").trim();
    if (explicit.length > 0) return explicit;
    return join(homedir(), ".dsh", "dsh-bash-terminal-ts", "history.json");
  };
  const screenHistory = new ScreenHistoryStore({
    size: 30,
    path: historyPath(),
    maxBytes: historyReadConfig().historyMaxBytes,
  });
  void screenHistory.load();
  ctx.effect(() => () => {
    void screenHistory.persist();
    screenHistory.dispose();
  }, "bash-terminal: screen history store");
  /** Fire-and-forget recorder used by both registry close paths. */
  const recordRetire = (rec: { id: string; shell: string; cwd: string; startedAt: number; endedAt: number; exitCode: number | null; snapshot: string }): void => {
    try {
      screenHistory.record({
        id: rec.id,
        shell: rec.shell,
        cwd: rec.cwd,
        startedAt: rec.startedAt,
        endedAt: rec.endedAt,
        exitCode: rec.exitCode,
        tail: rec.snapshot,
      });
      void screenHistory.persist();
    } catch { /* recorder must never break a close */ }
  };

  // The browser terminal (bottom dock / embedded shell). Mounted BEFORE the
  // win32 return below: the model tool is Windows-only, the terminal is not
  // (finding F1). Its routes report their own availability, so a host without
  // `registerUpgrade` or without any PTY backend shows a reason instead of a
  // dead panel.
  const browserTerminals = mountBrowserTerminals({
    ctx: ctx as never,
    config: config as Record<string, unknown>,
    paths,
    configuredShell: storedShell,
    persist: async (svc, path, value) => {
      await persistConfigValue(svc, path, value);
      // ≤0.1.6 hosts have no config hot-reload, so mirror a defaultShell write into
      // the same in-process override the legacy bridge uses. Without it, choosing a
      // shell in the bottom-terminal section would only reach the model tool after
      // a restart - the exact divergence the bridge's `shellOverride` exists to kill.
      if (path.length === 1 && path[0] === "defaultShell" && typeof value === "string") {
        shellOverride = value;
      }
    },
    onRetire: (info, snapshot) => {
      recordRetire({
        id: info.id,
        shell: info.shellId,
        cwd: info.cwd ?? "",
        startedAt: 0,
        endedAt: Date.now(),
        exitCode: info.exitCode ?? null,
        snapshot,
      });
    },
  });
  ctx.effect(() => () => browserTerminals.dispose(), "bash-terminal: browser terminal teardown");

  if (process.platform !== "win32") {
    ctx.logger?.info?.("dsh-bash-terminal-ts: only meaningful on win32; skipping tool registration");
    return;
  }
  const backgroundEnabled = true;
  // R5/R6 and finding F8: an invalid stored value used to throw here, which failed
  // the whole entry - the tool, the settings row and the browser terminal all
  // disappeared. The entry now stays mounted, the tool fails closed per call, and
  // the browser terminal substitutes the floor and says so.
  /** Official sandbox-escalation surface (mirrors tool-bash): advertise the
   * escalation modes ONLY when the composition confines (spec T4/R2.3). The
   * plugin deliberately does not read ctx.shell.sandboxMode, so the same fact
   * is probed through the two seams it does consume: sandbox + sandboxPolicy.
   * Without them there is nothing to escalate from - an empty enum keeps the
   * field out of the schema and the approve path fails closed. */
  const hasConfinement = (): boolean => ctx.get("sandbox") !== undefined && ctx.get("sandboxPolicy") !== undefined;
  const escalationModes = hasConfinement() ? ESCALATION_TARGETS : [];
  const approveShellEscalation = (
    mode: string,
    justification: string,
    exec: ToolRunContext,
    standingPolicy: SandboxPolicy
  ): Promise<string> => {
    if (!hasConfinement()) {
      throw new HarnessError("sandbox escalation unavailable: this host composition has no sandbox provider to escalate from", "SANDBOX_ESCALATION_UNAVAILABLE");
    }
    return approveEscalation({
      requestedMode: mode,
      justification,
      effectiveMode: standingPolicy.mode,
      subject: "command"
    }, {
      approver: ctx.get("approval"),
      agent: exec.agent,
      callId: exec.callId,
      toolName: "shell",
      signal: exec.signal
    });
  };

  ctx.systemPrompt.section({
    name: "tool:bash-terminal",
    order: 105,
    text: "Use the shell tool for terminal commands: it runs in the terminal the user chose in Settings -> General -> Default terminal (PowerShell, Git Bash, MSYS2, WSL, Niubash, or cmd) and follows the DSH sandbox per backend: PowerShell, cmd and niu are confined through the host sandbox in restricted modes (denials fail closed); Git Bash and MSYS2 cannot be hosted by the Windows ACL runner, so their first confined-mode command of a session needs one informed-consent approval and afterwards they run unconfined (results say so); WSL relies on the VM's own isolation. Prefer it over the pwsh tool for everyday commands; keep the pwsh tool for cases that specifically need the sandboxed PowerShell surface."
  });

  // compat-legacy: 六线统一配置通道(≤0.1.6 无 client-store 模块表,client 走本
  // bridge 读写 defaultShell)。写路径 = settings.mutate;≤0.1.6 的 loader 不会自动
  // 注册命名空间,复用 perm-gate 自门控(not registered → register → 重试);
  // rc.1+ 命名空间由 loader 占用,该分支自然不命中。GET 带回当前值与可选集。
  // 宿主 context 类型未收录 inject/局部服务形状,compat 桥按宽化面调用。
  // 窄面型只覆盖本桥用到的三个字段，避免 any 外泄。
  interface BridgeReq {
    socket?: { remoteAddress?: string };
    method?: string;
    on(event: "data", cb: (chunk: Buffer) => void): void;
    on(event: "end", cb: () => void): void;
  }
  interface BridgeRes {
    writeHead(status: number, headers: Record<string, string>): void;
    end(body: string): void;
  }
  type BridgeSvcCtx = {
    settings: unknown;
    webServer: { register: (route: { kind: string; path: string; handler: (req: BridgeReq, res: BridgeRes) => void }) => () => void };
    effect: (fn: () => (() => void) | void, label?: string) => void;
  };
  const compatCtx = ctx as unknown as { inject?: (deps: string[], fn: (svcCtx: BridgeSvcCtx) => void) => void };
  if (typeof compatCtx.inject !== "function") {
    // A context without `inject` (a bare mock, or a host that resolves services
    // only synchronously) cannot receive the bridge at all. Skipping it must not
    // take the tool down with it - the tool is what the model calls.
    ctx.logger?.warn?.("dsh-bash-terminal-ts: ctx.inject unavailable - the settings bridge is not mounted (defaultShell reads still work, writes will not)");
  } else compatCtx.inject(["webServer", "settings"], (svcCtx: BridgeSvcCtx) => {
    const svc = svcCtx.settings;
    const writeShell = async (value: string): Promise<void> => {
      // One implementation for every config write (the browser terminal's switches
      // go through the same helper), so the legacy self-registration dance exists
      // in exactly one place.
      await persistConfigValue(svc, ["defaultShell"], value);
      shellOverride = value;
    };
    svcCtx.effect(
      () => {
        const json = (res: unknown, status: number, body: unknown): void => {
          (res as { writeHead: (s: number, h: Record<string, string>) => void; end: (b: string) => void }).writeHead(status, { "content-type": "application/json; charset=utf-8" });
          (res as { end: (b: string) => void }).end(JSON.stringify(body));
        };
        const handler = (req: BridgeReq, res: BridgeRes): void => {
          const addr = req.socket?.remoteAddress ?? "";
          if (addr !== "127.0.0.1" && addr !== "::1" && addr !== "::ffff:127.0.0.1") {
            json(res, 403, { ok: false, code: "loopback-only" });
            return;
          }
          if (req.method === "GET") {
            // 缝内省:compat 验证用——当前线 ctx.subprocess 的真实能力面
            const seam = ctx as unknown as { subprocess?: Record<string, unknown> };
            const sp = seam.subprocess as { spawn?: unknown; spawnTerminal?: unknown } | undefined;
            json(res, 200, {
              ok: true,
              value: {
                defaultShell: currentShell(),
                shells: SHELLS,
                seam: { spawn: typeof sp?.spawn, spawnTerminal: typeof sp?.spawnTerminal },
              },
            });
            return;
          }
          if (req.method !== "POST") {
            json(res, 405, { ok: false, code: "method-not-allowed" });
            return;
          }
          const chunks: Buffer[] = [];
          let size = 0;
          req.on("data", (c: Buffer) => {
            size += c.length;
            if (size <= 65536) chunks.push(c);
          });
          req.on("end", () => {
            let body: { defaultShell?: unknown };
            try {
              body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
            } catch {
              json(res, 400, { ok: false, code: "bad-json" });
              return;
            }
            const value = typeof body.defaultShell === "string" ? body.defaultShell : "";
            if (!(SHELLS as readonly string[]).includes(value)) {
              json(res, 400, { ok: false, code: "invalid-shell" });
              return;
            }
            void writeShell(value)
              .then(() => json(res, 200, { ok: true, value: { defaultShell: value } }))
              .catch((e: unknown) => json(res, 500, { ok: false, code: "write-failed", message: e instanceof Error ? e.message : String(e) }));
          });
        };
        const registered = [
          svcCtx.webServer.register({ kind: "exact", path: "/api/bash-terminal/config", handler }),
        ];
        return () => {
          for (const dispose of registered) dispose();
        };
      }, "bash-terminal: compat config bridge");
  });

  const toolName = "shell";
  const terminalRegistry = createTerminalRegistry(ctx, (rec) => recordRetire(rec));
  // The interactive terminal obeys the SAME activation gate as the shell tool:
  // the getter throws for a switched-off backend, so a session cannot open on
  // a shell the user just disabled.
  ctx.tools.register(terminalTool(ctx, terminalRegistry, paths, () => {
    const shell = currentShell();
    if ((SHELLS as readonly string[]).includes(shell) && !switchOn(shell)) {
      throw new Error(`dsh-bash-terminal-ts: ${shell} backend is not activated - enable its switch in the plugin settings first.`);
    }
    return shell;
  }, {
    store: screenHistory,
    readConfig: historyReadConfig,
    paths,
    env: process.env,
  }));

  // The model-facing description must track the user's chosen default
  // terminal: a static description listing every backend leaves the model
  // guessing which syntax applies. Re-render it on every prompt assembly —
  // settings are hot-reloaded, so a change shows up on the next request
  // without a restart.
  ctx.on("system-prompt/assemble", async (_assembly, _context, next) => {
    const assembled = await next();
    const description = toolDescription(backgroundEnabled, describedShell());
    const tools = Array.isArray(assembled.tools)
      ? assembled.tools.map((tool) => (tool.name === toolName ? { ...tool, description } : tool))
      : assembled.tools;
    return { ...assembled, tools };
  });

  const shellTool = defineTool<ShellToolResult>({
    name: toolName,
    description: toolDescription(backgroundEnabled, currentShell()),
    parameters: {
      command: {
        type: "string",
        required: true,
        description: "The command to execute in the selected terminal."
      },
      description: {
        type: "string",
        description: "Clear, concise description of what this command does in active voice, 5-10 words (shown in the UI). Examples: \"ls\" -> \"List files in current directory\"; \"git status\" -> \"Show working tree status\"; \"npm install\" -> \"Install package dependencies\"."
      },
      distro: {
        type: "string",
        description: "WSL distribution to use (only when the configured default terminal is wsl). Defaults to the system default distribution."
      },
      // Advertised only when the composition confines: the host's defineTool
      // rejects an empty enum, so the gated shape OMITS both fields entirely
      // (checklist R2.3: schema 里不出现 sandbox_permissions).
      ...(escalationModes.length > 0 ? {
        sandbox_permissions: {
          type: "string",
          enum: escalationModes,
          description: "The wider sandbox mode this command needs. Only valid as a one-shot retry of a command the sandbox just denied; requires justification and user approval."
        },
        justification: {
          type: "string",
          description: "Required with sandbox_permissions: one sentence for the user explaining why this exact command needs the wider access."
        },
      } : {}),
      workdir: {
        type: "string",
        description: "Working directory for this command. Defaults to the session workspace; a relative path is resolved against it."
      },
      timeoutMs: {
        type: "number",
        description: "Timeout in milliseconds. The executor applies its configured default and cap, and kills the command on expiry."
      },
      run_in_background: {
        type: "boolean",
        description: "Run in the background and return a job id immediately (collect with job_output, stop with job_kill). No timeout applies."
      }
    },
    output: {
      schema: {
        oneOf: [
          { type: "object", additionalProperties: false, properties: BACKGROUND_OUTPUT_PROPERTIES },
          {
            type: "object",
            additionalProperties: false,
            properties: {
              kind: { type: "string", required: true, const: "foreground" },
              exitCode: { required: true, oneOf: [{ type: "integer" }, { type: "null" }] },
              signal: { required: true, oneOf: [{ type: "string" }, { type: "null" }] },
              timedOut: { type: "boolean", required: true },
              aborted: { type: "boolean", required: true },
              timeoutMs: { type: "number", required: true },
              sandbox: {
                type: "object",
                additionalProperties: false,
                properties: {
                  mode: { type: "string", required: true },
                  enforcement: { type: "string", required: true },
                  denied: { type: "boolean" }
                }
              },
              stdout: {
                type: "object",
                additionalProperties: false,
                required: true,
                properties: {
                  text: { type: "string", required: true },
                  truncated: { type: "boolean", required: true },
                  spillPath: { type: "string" }
                }
              },
              stderr: {
                type: "object",
                additionalProperties: false,
                required: true,
                properties: {
                  text: { type: "string", required: true },
                  truncated: { type: "boolean", required: true },
                  spillPath: { type: "string" }
                }
              }
            }
          }
        ]
      },
      render: (_args, value) => {
        if (value.kind === "background") return [{ type: "text", text: `started background job ${value.jobId}` }];
        let text = renderResult(value);
        if (value.sandbox?.denied === true) {
          if (!text.endsWith("\n")) text += "\n";
          text += sandboxDenialMarker(value.sandbox.mode) + "\n" + escalationHintMarker("command");
        }
        return [{ type: "text", text }];
      }
    },
    async execute(args, exec) {
      const v = validateArgs(args);
      const shell = currentShell();
      if ((SHELLS as readonly string[]).includes(shell) && !switchOn(shell)) {
        throw new Error(`dsh-bash-terminal-ts: ${shell} backend is not activated - ask the user to enable its switch in the plugin settings (bottom terminal), or choose another default terminal.`);
      }
      const argv0 = buildArgv(shell, v.command, paths, v.distro);
      if (argv0[0] === undefined) {
        throw new Error(`dsh-bash-terminal-ts: ${shell} backend unavailable - executable not found. Install it or set the corresponding *Path config.`);
      }
      // Only element 0 (the resolved executable) can be undefined; guarded above.
      const argv = argv0 as string[];
      const workdir = resolveWorkdir(v.workdir, exec);
      const timeoutMs = clampTimeout(v.timeoutMs, config.timeoutMs ?? DEFAULT_TIMEOUT_MS, config.maxTimeoutMs ?? MAX_TIMEOUT_MS, "shell timeoutMs");
      const dshEnv = ctx.shellEnv.collect(exec);
      const env = buildEnv(shell, dshEnv);
      let policy = resolveCallPolicy(ctx, exec);
      if (v.sandbox_permissions !== undefined && v.justification !== undefined) {
        const approvedMode = await approveShellEscalation(v.sandbox_permissions, v.justification, exec, policy);
        policy = { ...policy, mode: approvedMode };
      }
      // One confined-spawn entry for every backend (spec T2); consent is bound
      // to this call so the approval ask routes through the same agent/callId.
      const consent = createConsent(ctx, { toolName }, exec);
      const { argv: confinedArgv, sandbox } = await confineSpawn(ctx, argv, policy, shell, exec.signal, consent);
      const resolved: SpawnResolution = {
        command: v.command,
        workdir: workdir ?? process.cwd(),
        timeoutMs,
        stdoutMaxBytes: DEFAULT_MAX_OUTPUT_BYTES,
        ...(v.stdin !== undefined ? { stdin: v.stdin } : {})
      };
      if (v.run_in_background === true) {
        const jobs = ctx.get("jobs") as JobsRegistry | undefined;
        if (jobs === undefined) throw new Error("background jobs unavailable: load @deepseek-ai/dsh-jobs and @deepseek-ai/dsh-tool-jobs");
        if (exec.signal.aborted) {
          const error = new HarnessError("tool call aborted", TOOL_ABORTED);
          error.name = "AbortError";
          throw error;
        }
        return {
          kind: "background",
          jobId: jobs.start({
            kind: `shell/${shell}`,
            label: v.command,
            // JobSpec.owner is a SessionId string; the agent object renders as
            // "[object Object]" and the registry answers JOB_OWNER_NOT_LIVE (F5).
            ...(exec.agent?.id !== undefined ? { owner: exec.agent.id } : {}),
            run: () => {
              const proc = startBackground(ctx, confinedArgv, resolved, env, exec.signal);
              let denialMarked = false;
              return {
                cancel: () => void proc.kill(),
                done: proc.done.then(() => processOutcome(proc)),
                // Post-settle denial surfacing (spec R2.4): a rejected background
                // command must reach the model with the marker + hint exactly once,
                // otherwise it retries the same write forever.
                readOutput: () => {
                  const text = renderProcessRead(proc.readOutput());
                  if (denialMarked || sandbox === undefined || proc.status === "running") return text;
                  denialMarked = true;
                  const extras: string[] = [];
                  if (sandbox.denialSignatures !== undefined && matchesSignature(proc.exitCode, proc.stderrSeen, sandbox.denialSignatures)) {
                    extras.push(sandboxDenialMarker(sandbox.mode), escalationHintMarker("command"));
                  }
                  if (sandbox.runnerFailureRules !== undefined) {
                    const runner = classifyRunnerFailure(proc.exitCode, proc.stderrSeen, sandbox.runnerFailureRules);
                    if (runner !== undefined) extras.push(new SandboxUnavailableError(sandbox.mode, runner.detail).message);
                  }
                  if (extras.length === 0) return text;
                  return text.endsWith("\n") ? text + extras.join("\n") : `${text}\n${extras.join("\n")}`;
                }
              };
            }
          })
        };
      }
      const result = await runForeground(ctx, confinedArgv, resolved, env, exec.signal, timeoutMs);
      if (result.aborted) {
        const error = new HarnessError("tool call aborted", TOOL_ABORTED);
        error.name = "AbortError";
        throw error;
      }
      // Host matcher, not a local toLowerCase().includes: exitCode must be
      // non-zero too, so a successful command that merely mentions a signature
      // is never reported as denied (spec R2.5 / findings F1 companion).
      const denied = sandbox?.denialSignatures !== undefined
        ? matchesSignature(result.exitCode, result.stderr.text, sandbox.denialSignatures)
        : false;
      // Local runner failure != command stderr: the wrap itself broke, so the
      // mode is unenforceable here - surface the host's fail-closed error.
      if (sandbox?.runnerFailureRules !== undefined) {
        const runner = classifyRunnerFailure(result.exitCode, result.stderr.text, sandbox.runnerFailureRules);
        if (runner !== undefined) throw new SandboxUnavailableError(policy.mode, runner.detail);
      }
      return canonicalResult({
        ...result,
        ...(sandbox !== undefined ? { sandbox: { mode: sandbox.mode, enforcement: sandbox.enforcement, denied } } : {})
      });
    },
    presentCall: (args) => {
      if (args.run_in_background === true) {
        return {
          card: "generic",
          title: args.command as string,
          kind: "execute",
          rawInput: args.command,
          ...(args.description !== undefined
            ? { content: [{ type: "text", text: args.description as string }] }
            : {})
        };
      }
      return {
        card: "terminal",
        title: args.command as string,
        ...(args.description !== undefined ? { description: args.description as string } : {}),
        ...(args.workdir !== undefined ? { cwd: args.workdir } : {})
      };
    },
    presentResult: (args, result) => {
      const block = result.content.length === 1 ? result.content[0] : undefined;
      if (block === undefined || block.type !== "text") return undefined;
      const raw = block.text ?? "";
      if (args.run_in_background === true || result.isError) {
        return { card: "generic", content: [{ type: "text", text: "```console\n" + raw.replace(/\n+$/, "") + "\n```" }] };
      }
      const { body, ...exit } = parseExitStatus(raw);
      return { card: "terminal", output: body, ...exit };
    }
  });
  // Keep the model's required fields separate from the schema defineTool uses for execution and replay.
  ctx.tools.register({
    ...shellTool,
    parameters: { ...shellTool.parameters, required: ["description", "command"] }
  });
}

//#region internals for tests
export const internals = {
  candidateExists,
  resolveAllPaths,
  resolveWorkdir,
  renderResult,
  processOutcome,
  startBackground,
  runForeground,
  spawnSpec,
  buildEnv,
  buildArgv,
  validateArgs,
  toolDescription,
  confineSpawn,
  CYGWIN_SHELLS,
  SHELL_DESCRIPTIONS,
  DEFAULT_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
  DEFAULT_MAX_OUTPUT_BYTES
};
//#endregion

// re-export for plugin consumers (type-only)
export type {
  ExecAgent,
  JobsRegistry,
  JsonSchemaNode,
  SandboxFacts,
  SandboxPolicy,
  ShellId,
  ToolRunContext
};
