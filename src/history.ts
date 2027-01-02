// Terminal history primitives for the `terminal` tool's new `history` action.
//
// Two independent sources, merged behind a single `source: "auto"` alias:
//   A. Human shell command history — PSReadLine (PowerShell) and .bash_history
//      (Git Bash / MSYS2 / WSL). Niubash has no persistent history file.
//   B. Screen history — the tail of a recently closed `terminal` session,
//      after ANSI stripping and credential redaction.
//
// The `session` axis (what the agent ran) is deliberately absent — that is
// the host's `ctx.sessionQuery` domain (session-query-sqlite is mounted in
// apps/cli composition already), and duplicating it here would create a
// second source of truth. See plan spec R2 for the reasoning.
//
// All Node dependencies are confined to `node:fs/promises` and
// `node:child_process`, so this module runs identically across the six
// DSH compatibility lines the plugin currently ships against.

import { open, rename, readFile, mkdir, stat } from "node:fs/promises";
import { spawn as nodeSpawn } from "node:child_process";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";

import type { ResolvedPaths } from "./dsh-types.js";
import type { ShellId } from "./shell-id.js";

/**
 * A minimal spawn contract so tests can inject a stub. The default uses
 * `node:child_process.spawn`. Implementations must reject on timeout, not
 * on non-zero exit code — a `cat` on a missing file exits 1 and is a
 * legitimate result the caller inspects.
 */
export interface SpawnResult {
  stdout: string;
  stderr: string;
  code: number;
}

export type SpawnFn = (
  command: string,
  argv: readonly string[],
  options: { timeoutMs: number }
) => Promise<SpawnResult>;

/** Where a shell keeps its human-entered command history. */
export interface ShellHistorySource {
  shell: ShellId | string;
  /** Absolute host path; for WSL this is a `wsl:<distro>:<in-distro-path>` pseudo-URI. */
  path: string;
  hint: "psreadline" | "bash_history";
}

/** One command line, already parsed and (where applicable) joined across continuations. */
export interface ShellHistoryLine {
  command: string;
  shell: ShellId | string;
  source: string;
}

/**
 * A closed terminal session's screen tail. The `tail` field has already
 * gone through ANSI stripping and credential redaction; the `truncated`
 * flag says whether the buffer was clipped to fit `maxBytes`.
 */
export interface ScreenHistoryEntry {
  id: string;
  shell: ShellId | string;
  cwd: string;
  startedAt: number;
  endedAt: number;
  exitCode: number | null;
  tail: string;
  truncated: boolean;
}

// ---- credential redaction -------------------------------------------------
//
// Fixed pattern set — deliberately not configurable. The invariant is
// "when in doubt, mask"; the goal is that no plausible credential leaks
// through the `historyShell` surface into a model prompt or session log.
// 40-char lowercase hex strings are NOT redacted: that shape is the git
// commit SHA, and masking every long hex string destroys most useful
// history output.

const REDACT_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  // CLI-style secrets: --password=xxx / --password xxx / --token xxx / --api-key xxx
  // Two rules so the user's original separator (`=` vs space) is preserved in the
  // redacted output — a reader still sees the shape that was typed.
  [/\s(--(?:password|passwd|pwd|token|api-key|apikey|secret|access-key|account-key|auth))=(\S+)/gi, " $1=***"],
  [/\s(--(?:password|passwd|pwd|token|api-key|apikey|secret|access-key|account-key|auth))\s+(\S+)/gi, " $1 ***"],
  // Environment-variable assignments: FOO_SECRET=bar / API_KEY=xyz / TOKEN=xyz
  [/\b([A-Z0-9_]*(?:SECRET|TOKEN|APIKEY|API_KEY|PASSWORD|PASSWD|ACCESS_KEY|PRIVATE_KEY|AUTH_TOKEN|CLIENT_SECRET)[A-Z0-9_]*)=(\S+)/g, "$1=***"],
  // HTTP Bearer tokens (case-insensitive, tolerant of trailing punctuation)
  [/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer ***"],
  // Common prefixed tokens: GitHub PAT (ghp/gho/ghu/ghs/ghr), OpenAI (sk-, sk-proj-,
  // sk-svcacct-, sk-admin-), Slack (xox[baprs]-), AWS access key, GitLab PAT,
  // Discord bot (MT.xxx.yyy), npm _authToken (npm_ + 20+), PyPI (pypi-AgEIcHlwaS5vcmc
  // + 20+), SendGrid (SG.xxx.yyy), Stripe (sk_live_/sk_test_), Google API (AIza…35),
  // Twilio SK + 32 hex.
  [/\b(gh[pousr]_[A-Za-z0-9]{20,}|sk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|glpat-[A-Za-z0-9_-]{20,}|MT[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}|npm_[A-Za-z0-9]{20,}|pypi-AgEIcHlwaS5vcmc[A-Za-z0-9_=-]{20,}|SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}|sk(?:_live|_test|_readonly)_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{35}|SK[a-f0-9]{32})\b/g, "***"],
  // Azure Connection String / storage account key: AccountKey=<base64 16+ chars>
  [/(AccountKey|AccountSuffix)=([^;\s'"]{16,})/gi, "$1=***"],
  // JWT (three dot-separated base64url segments; first starts with ey)
  [/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\b/g, "***"],
  // HTTP Authorization header value — stops at quote/comma/newline so a
  // surrounding `-H 'Authorization: Bearer xxx'` shell argument keeps its
  // closing quote and any following argv intact.
  [/\bAuthorization\s*:\s*[^'"\r\n;,]+/gi, "Authorization: ***"],
  // Basic-auth URL form: https://user:pass@host
  [/(\b[a-z][a-z0-9+.-]*:\/\/[^:/\s@]+:)([^@\s]+)(@)/gi, "$1***$3"],
];

/**
 * Replace credential-shaped substrings with `***`. Idempotent — running
 * twice on already-redacted text produces the same output. Never throws.
 */
/**
 * Default path of the screen-history JSON. A non-empty, trimmed `DSH_HOME`
 * wins; otherwise the legacy `~/.dsh` root is used. The explicit
 * `historyPath` config (handled by the caller) still takes precedence.
 */
export function defaultScreenHistoryPath(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir()
): string {
  const root = (env.DSH_HOME ?? "").trim() || join(home, ".dsh");
  return join(root, "dsh-bash-terminal-ts", "history.json");
}

export function redactCommand(command: string): string {
  if (!command) return command;
  let out = command;
  for (const [pattern, replacement] of REDACT_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

// ---- ANSI stripping (for ScreenHistoryStore.record) ----------------------
//
// Covers CSI (colour / cursor / erase), OSC (window title, hyperlink),
// DCS, and the two-byte ESC forms. Kept in this module rather than pulled
// from terminal.ts because history.ts is the only consumer outside the
// runtime PTY path today.

const ANSI_RE = new RegExp(
  [
    // ESC [ ... final-byte  (CSI)
    "\\x1b\\[[0-?]*[ -/]*[@-~]",
    // ESC ] ... BEL or ST   (OSC)
    "\\x1b\\][^\\x07\\x1b]*(?:\\x07|\\x1b\\\\)",
    // ESC P ... ST          (DCS)
    "\\x1bP[^\\x1b]*\\x1b\\\\",
    // ESC ^ / ESC _ ... ST  (PM / APC)
    "\\x1b[\\^_][^\\x1b]*\\x1b\\\\",
    // Two-byte ESC sequences (ESC ( B, ESC =, ESC >, etc.)
    "\\x1b[()#][0-9A-Za-z]",
    "\\x1b[=><MH78c]",
    // Lone CSI-final control chars that survived above
    "[\\x00-\\x08\\x0b\\x0c\\x0e-\\x1a\\x1c-\\x1f]",
  ].join("|"),
  "g"
);

/** Strip xterm escape sequences so the tail is plain text. */
export function stripAnsi(input: string): string {
  return input.replace(ANSI_RE, "");
}

// ---- PSReadLine / bash_history parsers -----------------------------------

/**
 * PSReadLine's `ConsoleHost_history.txt` writes one command per line
 * with CRLF endings. Multi-statement commands joined with `;` stay on
 * one physical line — we do NOT try to split them, because that would
 * mis-attribute side effects.
 */
export function parsePsReadLine(text: string): string[] {
  if (!text) return [];
  const out: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\r$/, "");
    if (line.length === 0) continue;
    out.push(line);
  }
  return out;
}

/**
 * bash_history lines are either `#<epoch>` timestamps (present when
 * HISTTIMEFORMAT is set) or the command itself; a command may span
 * multiple physical lines joined by a trailing backslash.
 */
export function parseBashHistory(text: string): string[] {
  if (!text) return [];
  const out: string[] = [];
  let buffer = "";
  let inContinuation = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\r$/, "");
    if (!inContinuation && /^#\d+$/.test(line)) continue; // HISTTIMEFORMAT stamp
    if (line.endsWith("\\")) {
      buffer += line.slice(0, -1) + " ";
      inContinuation = true;
      continue;
    }
    if (inContinuation) {
      buffer += line;
      out.push(buffer);
      buffer = "";
      inContinuation = false;
    } else {
      if (line.length === 0) continue;
      out.push(line);
    }
  }
  if (inContinuation && buffer.length > 0) out.push(buffer.trimEnd());
  return out;
}

// ---- Candidate path discovery -------------------------------------------
//
// Returns candidate files in preference order; the caller does the I/O and
// is responsible for reporting unreadable candidates in its result.

function firstDefined(...vals: Array<string | undefined>): string | undefined {
  for (const v of vals) if (v && v.length) return v;
  return undefined;
}

function deriveMsys2Root(msys2Bin: string): string {
  // msys2 path looks like C:\msys64\usr\bin\bash.exe — walk up three levels.
  const parts = msys2Bin.split(/[\\/]+/);
  // Trim trailing "usr/bin/bash.exe"
  for (let i = parts.length - 1; i >= 0; i--) {
    const seg = parts[i];
    if (seg && seg.toLowerCase() === "usr") return parts.slice(0, i).join("\\");
  }
  // Fallback: strip three components
  return parts.slice(0, Math.max(1, parts.length - 3)).join("\\");
}

/**
 * Enumerate plausible history files for one shell, without claiming any of
 * them exists. WSL entries use a `wsl:<distro>:<path>` pseudo-URI so
 * `readShellHistory` can distinguish them and route via `wsl.exe` instead
 * of trying to hit a UNC path that needs a per-distro username.
 */
export function historyCandidates(
  shell: ShellId | string,
  paths: ResolvedPaths,
  env: NodeJS.ProcessEnv = process.env
): ShellHistorySource[] {
  const userprofile = firstDefined(env.USERPROFILE, env.HOME);
  const appdata = firstDefined(env.APPDATA);
  switch (shell) {
    case "powershell": {
      const out: ShellHistorySource[] = [];
      if (appdata) {
        out.push({
          shell,
          path: join(appdata, "Microsoft", "Windows", "PowerShell", "PSReadLine", "ConsoleHost_history.txt"),
          hint: "psreadline",
        });
      }
      if (userprofile) {
        out.push({
          shell,
          path: join(userprofile, ".config", "powershell", "PSReadLine", "ConsoleHost_history.txt"),
          hint: "psreadline",
        });
      }
      return out;
    }
    case "gitbash": {
      const out: ShellHistorySource[] = [];
      const seen = new Set<string>();
      for (const home of [userprofile, env.HOME]) {
        if (!home) continue;
        const p = join(home, ".bash_history");
        if (seen.has(p.toLowerCase())) continue;
        seen.add(p.toLowerCase());
        out.push({ shell, path: p, hint: "bash_history" });
      }
      return out;
    }
    case "msys2": {
      if (!paths.msys2) return [];
      const root = deriveMsys2Root(paths.msys2);
      const username = firstDefined(env.USERNAME, env.USER) ?? "";
      const out: ShellHistorySource[] = [];
      // Preferred: the guessed `home/<user>/.bash_history`. MSYS2 installers
      // sometimes set a custom home, so /etc/passwd is the fallback below;
      // `root/.bash_history` stays as the last resort.
      if (username) out.push({ shell, path: join(root, "home", username, ".bash_history"), hint: "bash_history" });
      out.push({ shell, path: join(root, "etc", "passwd"), hint: "bash_history" });
      out.push({ shell, path: join(root, "root", ".bash_history"), hint: "bash_history" });
      return out;
    }
    case "wsl": {
      // We can't know the in-distro username without probing, so use `~`
      // as the readShellHistory side to expand via `wsl sh -c 'cat ~/.bash_history'`.
      const distro = firstDefined(env.DSH_WSL_DISTRO, env.WSL_DISTRO_NAME) ?? "";
      const label = distro || "default";
      return [
        { shell, path: `wsl:${label}:~/.bash_history`, hint: "bash_history" },
      ];
    }
    case "niu":
      // niu is documented as not writing persistent history today; keep the
      // case here so the type-checker forces us to reconsider when that changes.
      return [];
    default:
      return [];
  }
}

// ---- Read side ----------------------------------------------------------

function truncateTail(text: string, maxBytes: number): { text: string; truncated: boolean } {
  if (maxBytes <= 0) return { text: "", truncated: text.length > 0 };
  const byteLen = Buffer.byteLength(text, "utf8");
  if (byteLen <= maxBytes) return { text, truncated: false };
  // Walk back from the tail until we land on a UTF-8 lead byte.
  const buf = Buffer.from(text, "utf8");
  let start = buf.length - maxBytes;
  while (start < buf.length) {
    const b = buf[start];
    if (b === undefined || (b & 0xc0) !== 0x80) break;
    start++;
  }
  return { text: buf.subarray(start).toString("utf8"), truncated: true };
}

async function readTail(filePath: string, maxBytes: number): Promise<string> {
  const info = await stat(filePath);
  const fh = await open(filePath, "r");
  try {
    const size = info.size;
    const readLen = Math.min(size, maxBytes);
    const startPos = size - readLen;
    const buf = Buffer.alloc(readLen);
    await fh.read(buf, 0, readLen, startPos);
    return buf.toString("utf8");
  } finally {
    await fh.close();
  }
}

async function defaultSpawn(
  command: string,
  argv: readonly string[],
  options: { timeoutMs: number }
): Promise<SpawnResult> {
  return new Promise((resolve, reject) => {
    const child = nodeSpawn(command, argv as string[], { windowsHide: true });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill("SIGKILL"); } catch { /* ignore */ }
      reject(new Error(`spawn timeout after ${options.timeoutMs}ms: ${command}`));
    }, options.timeoutMs);
    child.stdout?.on("data", (chunk) => { stdout += chunk.toString("utf8"); });
    child.stderr?.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ stdout, stderr, code: code ?? -1 });
    });
  });
}

function parseWslUri(uri: string): { distro: string; path: string } | null {
  if (!uri.startsWith("wsl:")) return null;
  const rest = uri.slice(4);
  const sep = rest.indexOf(":");
  if (sep < 0) return null;
  return { distro: rest.slice(0, sep), path: rest.slice(sep + 1) };
}

export interface ReadShellHistoryOptions {
  maxBytes: number;
  timeoutMs: number;
  /** Injectable for tests; defaults to a `node:child_process.spawn` wrapper. */
  spawn?: SpawnFn;
}

export interface ReadShellHistoryResult {
  lines: ShellHistoryLine[];
  sources: Array<ShellHistorySource & { readable: boolean; bytes?: number; reason?: string }>;
}

/**
 * Read every candidate for one shell, tolerating per-file errors. A
 * missing file or an unreadable path is recorded on `sources[]` with a
 * `reason`, not thrown. WSL pseudo-URIs go through `wsl -d <distro> -e
 * sh -c 'cat ~/.bash_history'` (or `sh -c 'cat <path>'` when the path is
 * absolute in-distro). The `spawn` parameter exists so tests can inject
 * a fake without touching `node:child_process`.
 */
export async function readShellHistory(
  shell: ShellId | string,
  paths: ResolvedPaths,
  env: NodeJS.ProcessEnv,
  options: ReadShellHistoryOptions
): Promise<ReadShellHistoryResult> {
  const spawn: SpawnFn = options.spawn ?? defaultSpawn;
  const candidates = historyCandidates(shell, paths, env);
  const sources: ReadShellHistoryResult["sources"] = [];
  const lines: ShellHistoryLine[] = [];
  if (candidates.length === 0) {
    if (shell === "niu") {
      sources.push({
        shell,
        path: "",
        hint: "bash_history",
        readable: false,
        reason: "niu has no persistent command history",
      });
    }
    return { lines, sources };
  }
  for (const candidate of candidates) {
    const wsl = parseWslUri(candidate.path);
    if (wsl) {
      const inPath = wsl.path || "~/.bash_history";
      const argv: string[] = ["-e", "sh", "-c", `cat ${inPath} 2>/dev/null || true`];
      if (wsl.distro && wsl.distro !== "default") argv.unshift("-d", wsl.distro);
      try {
        // 2000ms was the plan's ceiling; a cold WSL VM (especially on Windows
        // Server SKUs) can need 3-4s before it accepts `wsl -e sh`, so v0.9.7
        // floors the WSL branch at 5000ms regardless of the caller's timeout.
        const r = await spawn("wsl", argv, { timeoutMs: Math.max(options.timeoutMs, 5000) });
        if (r.code !== 0 && r.stdout.length === 0) {
          sources.push({ ...candidate, readable: false, reason: `wsl exit ${r.code}: ${r.stderr.slice(0, 200) || "empty"}` });
          continue;
        }
        const { text } = truncateTail(r.stdout, options.maxBytes);
        const parsed = candidate.hint === "psreadline" ? parsePsReadLine(text) : parseBashHistory(text);
        for (const cmd of parsed) lines.push({ command: cmd, shell, source: candidate.path });
        sources.push({ ...candidate, readable: true, bytes: Buffer.byteLength(r.stdout, "utf8") });
      } catch (err) {
        sources.push({ ...candidate, readable: false, reason: `spawn failed: ${(err as Error).message}` });
      }
      continue;
    }
    try {
      const text = await readTail(candidate.path, options.maxBytes);
      // msys2 /etc/passwd detour: not itself a history file, but a way to find
      // the real home when the guessed `USERNAME` did not exist as a directory.
      const lowerPath = candidate.path.toLowerCase();
      if (lowerPath.endsWith("etc\\passwd") || lowerPath.endsWith("etc/passwd")) {
        const derived = parseMsys2Passwd(text, env.USERNAME ?? env.USER ?? "");
        if (derived !== null) {
          try {
            const realText = await readTail(derived, options.maxBytes);
            const realParsed = parseBashHistory(realText);
            for (const cmd of realParsed) lines.push({ command: cmd, shell, source: derived });
            sources.push({ shell, path: derived, hint: "bash_history", readable: true, bytes: Buffer.byteLength(realText, "utf8") });
            continue;
          } catch {
            sources.push({ shell, path: derived, hint: "bash_history", readable: false, reason: "passwd-derived home not readable" });
            continue;
          }
        }
        sources.push({ ...candidate, readable: false, reason: "no matching username in msys2 /etc/passwd" });
        continue;
      }
      const parsed = candidate.hint === "psreadline" ? parsePsReadLine(text) : parseBashHistory(text);
      for (const cmd of parsed) lines.push({ command: cmd, shell, source: candidate.path });
      sources.push({ ...candidate, readable: true, bytes: Buffer.byteLength(text, "utf8") });
    } catch (err) {
      const e = err as NodeJS.ErrnoException;
      const reason = e.code === "ENOENT" ? "file does not exist" : e.code === "EACCES" ? "permission denied" : e.message;
      sources.push({ ...candidate, readable: false, reason });
    }
  }
  return { lines, sources };
}

// ---- cwd grouping --------------------------------------------------------
//
// Approximate by scanning the command stream for cd / Set-Location /
// Push-Location / Pop-Location / `cd --` (bash long form). We do NOT
// model `cd` inside a `;` chain as a boundary — that would produce
// wrong groupings when a caller runs `cd X; ./build` on one line.
// Users get a best-effort view; README states the approximation.

// v0.9.8 widened to catch PowerShell's named-parameter form
// (`Set-Location -Path X`, `-LiteralPath X`, `-PSPath X`) alongside the plain
// positional `cd X` / `cd "X"` / `cd 'X'` forms. Named variants are matched
// first so `-Path foo` cannot be captured as a directory literally called
// `-Path`. Multi-statement lines (`cd X; ls`) fall through on the trailing
// `\S+` capture — the caller still sees the first path token, which is what
// `groupByCwd` needs to update the bucket.
const CD_RE = /^\s*(?:cd|Set-Location|sl|Push-Location|pushd)\s+(?:-(?:Path|LiteralPath|PSPath)\s+(?:"([^"]+)"|'([^']+)'|(\S+))(?:\s+-[A-Za-z]+\s+\S+)*|"([^"]+)"|'([^']+)'|(\S+))(?:\s+\S+)*\s*$/i;
const POP_RE = /^\s*(?:Pop-Location|popd)\b/i;

function normalizeCwd(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed.replace(/[\\/]+$/, "");
}

/**
 * Bucket commands by their approximate working directory. The returned
 * array preserves file order; commands before any cd fall under a
 * `cwd: ""` group meaning "unknown / default".
 */
export function groupByCwd(lines: ShellHistoryLine[]): Array<{ cwd: string; commands: string[] }> {
  const groups: Array<{ cwd: string; commands: string[] }> = [];
  let current = "";
  const stack: string[] = [];
  for (const line of lines) {
    const pop = POP_RE.test(line.command);
    const cd = line.command.match(CD_RE);
    let newCwd: string | null = null;
    if (pop) {
      newCwd = stack.pop() ?? "";
    } else if (cd) {
      // Groups 1-3 are the `-Path/-LiteralPath/-PSPath` named variants,
      // groups 4-6 are the positional `"..."/'...'/bare` shapes. First non-empty
      // wins, which is exactly what an actual `cd` command resolves to.
      const target = normalizeCwd(cd[1] ?? cd[2] ?? cd[3] ?? cd[4] ?? cd[5] ?? cd[6]);
      if (target) {
        // Only push a real dir change (skip `cd -` and `cd` alone).
        if (target !== "-" && target !== "~") stack.push(current);
        newCwd = target;
      }
    }
    // The cd / Set-Location line itself belongs to the group it was
    // executed from — switch `current` only after appending.
    const last = groups[groups.length - 1];
    if (last && last.cwd === current) {
      last.commands.push(line.command);
    } else {
      groups.push({ cwd: current, commands: [line.command] });
    }
    if (newCwd !== null) {
      current = newCwd;
    }
  }
  return groups;
}

// ---- ScreenHistoryStore (LRU with optional persist) ----------------------

export interface ScreenHistoryStoreOptions {
  size: number;
  path: string;
  maxBytes: number;
  /** Injectable for tests. Defaults to `node:fs/promises`. */
  fs?: {
    readFile: typeof readFile;
    writeFile: (p: string, data: string) => Promise<void>;
    rename: typeof rename;
    mkdir: typeof mkdir;
  };
}

function defaultWriteFile(p: string, data: string): Promise<void> {
  // Imported lazily so this file's top-level import graph stays small when
  // a caller only uses the pure-function exports.
  return import("node:fs/promises").then(m => m.writeFile(p, data, "utf8"));
}

/**
 * Bounded, in-memory LRU of recently closed terminal sessions with an
 * optional on-disk mirror. Persist is best-effort: a failed write logs
 * nothing and does not throw, since a corrupted history file must never
 * be the reason the `terminal` tool stops returning data.
 */
export class ScreenHistoryStore {
  private readonly size: number;
  private readonly path: string;
  private readonly maxBytes: number;
  private readonly fsAdapter: NonNullable<ScreenHistoryStoreOptions["fs"]>;
  private readonly entries: Map<string, ScreenHistoryEntry> = new Map();
  // v0.9.8 coalescing state: while a write is in flight we queue a single
  // follow-up flush instead of stacking N concurrent renames. Disposal
  // short-circuits both paths so a plugin reload cannot leak a rename.
  private persistInFlight: Promise<void> | null = null;
  private persistQueued = false;
  private disposed = false;

  constructor(options: ScreenHistoryStoreOptions) {
    this.size = Math.max(1, options.size | 0);
    this.path = options.path;
    this.maxBytes = Math.max(0, options.maxBytes | 0);
    this.fsAdapter = options.fs ?? {
      readFile,
      writeFile: defaultWriteFile,
      rename,
      mkdir,
    };
  }

  /** Record a closed session. Redacts + truncates before storing. */
  record(entry: Omit<ScreenHistoryEntry, "tail" | "truncated"> & { tail: string }): void {
    const stripped = stripAnsi(entry.tail ?? "");
    const redacted = redactCommand(stripped);
    const { text, truncated } = truncateTail(redacted, this.maxBytes);
    const id = entry.id ?? makeId(entry);
    const stored: ScreenHistoryEntry = {
      id,
      shell: entry.shell,
      cwd: entry.cwd,
      startedAt: entry.startedAt,
      endedAt: entry.endedAt,
      exitCode: entry.exitCode,
      tail: text,
      truncated,
    };
    // Move-to-end semantics for LRU.
    this.entries.delete(id);
    this.entries.set(id, stored);
    while (this.entries.size > this.size) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.entries.delete(oldestKey);
    }
  }

  list(filter: { pattern?: string; cwd?: string; limit?: number } = {}): ScreenHistoryEntry[] {
    const pattern = filter.pattern && filter.pattern.length > 0 ? filter.pattern : null;
    const cwd = filter.cwd ? filter.cwd.replace(/[\\/]+$/, "") : null;
    const limit = Math.max(1, filter.limit ?? this.size);
    const out: ScreenHistoryEntry[] = [];
    // Iterate newest-first (insertion order reversed).
    const all = Array.from(this.entries.values()).reverse();
    for (const entry of all) {
      if (pattern && !entry.tail.includes(pattern)) continue;
      if (cwd && entry.cwd.replace(/[\\/]+$/, "") !== cwd) continue;
      out.push(entry);
      if (out.length >= limit) break;
    }
    return out;
  }

  async load(): Promise<void> {
    if (!this.path) return;
    try {
      const raw = await this.fsAdapter.readFile(this.path, "utf8");
      const parsed = JSON.parse(raw) as { entries?: ScreenHistoryEntry[] };
      if (!Array.isArray(parsed.entries)) return;
      for (const e of parsed.entries) {
        if (!e || typeof e.id !== "string" || typeof e.tail !== "string") continue;
        this.entries.set(e.id, {
          id: e.id,
          shell: e.shell ?? "unknown",
          cwd: e.cwd ?? "",
          startedAt: e.startedAt ?? 0,
          endedAt: e.endedAt ?? 0,
          exitCode: typeof e.exitCode === "number" || e.exitCode === null ? e.exitCode : null,
          tail: e.tail,
          truncated: !!e.truncated,
        });
        while (this.entries.size > this.size) {
          const oldestKey = this.entries.keys().next().value;
          if (oldestKey === undefined) break;
          this.entries.delete(oldestKey);
        }
      }
    } catch {
      // Corrupted / missing file: start from an empty store rather than
      // throwing so the terminal tool's close path never depends on it.
    }
  }

  async persist(): Promise<void> {
    if (!this.path || this.disposed) return;
    // Coalesce: if a write is already running, mark the queue and let the
    // in-flight one pick up the freshest snapshot when it finishes.
    if (this.persistInFlight !== null) {
      this.persistQueued = true;
      await this.persistInFlight;
      if (this.persistQueued) return this.persist();
      return;
    }
    this.persistInFlight = this.doPersist();
    let wasQueued: boolean;
    try {
      await this.persistInFlight;
    } finally {
      this.persistInFlight = null;
      wasQueued = this.persistQueued;
      this.persistQueued = false;
    }
    if (wasQueued && !this.disposed) {
      // A caller asked us to write while we were mid-flight — flush the
      // latest in-memory view again.
      return this.persist();
    }
  }

  private async doPersist(): Promise<void> {
    const snapshot = Array.from(this.entries.values());
    const payload = JSON.stringify({ version: 1, entries: snapshot }, null, 2);
    const tmpPath = `${this.path}.tmp-${process.pid}-${Date.now()}`;
    try {
      await this.fsAdapter.mkdir(dirname(this.path), { recursive: true });
      await this.fsAdapter.writeFile(tmpPath, payload);
      await this.fsAdapter.rename(tmpPath, this.path);
    } catch {
      // Best-effort: swallow and keep serving in-memory results.
    }
  }

  dispose(): void {
    this.disposed = true;
    this.entries.clear();
  }

  get count(): number {
    return this.entries.size;
  }
}

function makeId(entry: Omit<ScreenHistoryEntry, "tail" | "truncated"> & { tail: string }): string {
  const h = createHash("sha1");
  h.update(String(entry.startedAt));
  h.update("|");
  h.update(String(entry.endedAt));
  h.update("|");
  h.update(entry.shell);
  h.update("|");
  h.update(entry.cwd);
  return h.digest("hex").slice(0, 20);
}

/**
 * Look up one username inside an msys2 `/etc/passwd` blob and return the
 * absolute home path (converted from POSIX-ish to Windows-ish), or null
 * when the name is absent.
 */
function parseMsys2Passwd(text: string, username: string): string | null {
  if (!username) return null;
  const lower = username.toLowerCase();
  for (const line of text.split(/\r?\n/)) {
    const parts = line.split(":");
    if (parts.length < 6) continue;
    if ((parts[0] ?? "").toLowerCase() !== lower) continue;
    const home = parts[5] ?? "";
    if (home.length === 0) return null;
    return home.replace(/\//g, "\\");
  }
  return null;
}

/** Re-export the union so `terminal.ts` can pick a single import source. */
export type HistoryShellId = ShellId;
