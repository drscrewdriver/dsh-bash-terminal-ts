import { rename, readFile, mkdir } from "node:fs/promises";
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
export type SpawnFn = (command: string, argv: readonly string[], options: {
    timeoutMs: number;
}) => Promise<SpawnResult>;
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
/**
 * Replace credential-shaped substrings with `***`. Idempotent — running
 * twice on already-redacted text produces the same output. Never throws.
 */
/**
 * Default path of the screen-history JSON. A non-empty, trimmed `DSH_HOME`
 * wins; otherwise the legacy `~/.dsh` root is used. The explicit
 * `historyPath` config (handled by the caller) still takes precedence.
 */
export declare function defaultScreenHistoryPath(env?: NodeJS.ProcessEnv, home?: string): string;
export declare function redactCommand(command: string): string;
/** Strip xterm escape sequences so the tail is plain text. */
export declare function stripAnsi(input: string): string;
/**
 * PSReadLine's `ConsoleHost_history.txt` writes one command per line
 * with CRLF endings. Multi-statement commands joined with `;` stay on
 * one physical line — we do NOT try to split them, because that would
 * mis-attribute side effects.
 */
export declare function parsePsReadLine(text: string): string[];
/**
 * bash_history lines are either `#<epoch>` timestamps (present when
 * HISTTIMEFORMAT is set) or the command itself; a command may span
 * multiple physical lines joined by a trailing backslash.
 */
export declare function parseBashHistory(text: string): string[];
/**
 * Enumerate plausible history files for one shell, without claiming any of
 * them exists. WSL entries use a `wsl:<distro>:<path>` pseudo-URI so
 * `readShellHistory` can distinguish them and route via `wsl.exe` instead
 * of trying to hit a UNC path that needs a per-distro username.
 */
export declare function historyCandidates(shell: ShellId | string, paths: ResolvedPaths, env?: NodeJS.ProcessEnv): ShellHistorySource[];
export interface ReadShellHistoryOptions {
    maxBytes: number;
    timeoutMs: number;
    /** Injectable for tests; defaults to a `node:child_process.spawn` wrapper. */
    spawn?: SpawnFn;
}
export interface ReadShellHistoryResult {
    lines: ShellHistoryLine[];
    sources: Array<ShellHistorySource & {
        readable: boolean;
        bytes?: number;
        reason?: string;
    }>;
}
/**
 * Read every candidate for one shell, tolerating per-file errors. A
 * missing file or an unreadable path is recorded on `sources[]` with a
 * `reason`, not thrown. WSL pseudo-URIs go through `wsl -d <distro> -e
 * sh -c 'cat ~/.bash_history'` (or `sh -c 'cat <path>'` when the path is
 * absolute in-distro). The `spawn` parameter exists so tests can inject
 * a fake without touching `node:child_process`.
 */
export declare function readShellHistory(shell: ShellId | string, paths: ResolvedPaths, env: NodeJS.ProcessEnv, options: ReadShellHistoryOptions): Promise<ReadShellHistoryResult>;
/**
 * Bucket commands by their approximate working directory. The returned
 * array preserves file order; commands before any cd fall under a
 * `cwd: ""` group meaning "unknown / default".
 */
export declare function groupByCwd(lines: ShellHistoryLine[]): Array<{
    cwd: string;
    commands: string[];
}>;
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
/**
 * Bounded, in-memory LRU of recently closed terminal sessions with an
 * optional on-disk mirror. Persist is best-effort: a failed write logs
 * nothing and does not throw, since a corrupted history file must never
 * be the reason the `terminal` tool stops returning data.
 */
export declare class ScreenHistoryStore {
    private readonly size;
    private readonly path;
    private readonly maxBytes;
    private readonly fsAdapter;
    private readonly entries;
    private persistInFlight;
    private persistQueued;
    private disposed;
    constructor(options: ScreenHistoryStoreOptions);
    /** Record a closed session. Redacts + truncates before storing. */
    record(entry: Omit<ScreenHistoryEntry, "tail" | "truncated"> & {
        tail: string;
    }): void;
    list(filter?: {
        pattern?: string;
        cwd?: string;
        limit?: number;
    }): ScreenHistoryEntry[];
    load(): Promise<void>;
    persist(): Promise<void>;
    private doPersist;
    dispose(): void;
    get count(): number;
}
/** Re-export the union so `terminal.ts` can pick a single import source. */
export type HistoryShellId = ShellId;
