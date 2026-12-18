// Hand-written boundary types for the DSH seams this plugin consumes.
//
// The @deepseek-ai/* packages ship their own .d.ts, but their full generic
// surface (cordis Context augmentation, agent/session graphs) is far wider
// than what a plugin touches. These structural types describe exactly the
// face this plugin programs against — call them the plugin's side of the
// contract. Value imports stay on the real packages (see ./dsh.ts); only
// the shapes live here, so peer version drift cannot ripple into this tree.

// ---- shared ------------------------------------------------------------------

/**
 * The terminal backends this plugin exposes.
 *
 * Re-exported from `./shell-id.js` rather than declared here: the browser graph
 * needs the same union (socket frames, catalog rows) and `shell-id.ts` is the one
 * module with no Node references, so it is the single source of truth. Declaring
 * a second copy here is how `niu` shipped in the union the catalog reads while
 * `SHELL_DESCRIPTIONS` stayed five-keyed - a drift the compiler cannot see,
 * because `Record<ShellId, string>` only complains in the module that owns the
 * wider union.
 */
export type { ShellId } from "./shell-id.js";

/** Permissive node of the DSH JSON-schema dialect used in tool output declarations. */
export interface JsonSchemaNode {
  type?: string;
  required?: boolean;
  const?: string;
  enum?: readonly string[];
  properties?: Record<string, JsonSchemaNode>;
  items?: JsonSchemaNode;
  oneOf?: JsonSchemaNode[];
  additionalProperties?: boolean;
}

/** Model-facing content block (subset). */
export interface ContentBlock {
  type: string;
  text?: string;
}

// ---- tool surface ------------------------------------------------------------

/** One entry of a tool's `parameters` declaration. */
export interface ToolParameterProperty {
  type: string;
  required?: boolean;
  description?: string;
  enum?: readonly string[];
}

export interface ToolParameters {
  type: "object";
  properties: Record<string, ToolParameterProperty>;
  required?: string[];
}

/** Flat parameter map as accepted by defineTool (wrapped into `ToolParameters` by the runtime). */
export type ToolParameterMap = Record<string, ToolParameterProperty>;

/** The exec object every tool body receives. */
export interface ToolRunContext {
  /** Caller cancellation; observe or forward it in async work. */
  signal: AbortSignal;
  callId?: string;
  agent?: ExecAgent;
}

/** The agent slice of exec this plugin reads (session cwd) or passes on (owner). */
export interface ExecAgent {
  /** Session id; JobSpec.owner is a SessionId string, not the agent object. */
  id?: string;
  session: { header: { cwd?: string } };
}

export interface ToolResult {
  content: ContentBlock[];
  isError?: boolean;
}

/** Tool output view handed to presentResult. */
export interface CallView {
  card: string;
  [key: string]: unknown;
}

/** A fully specified tool: schema, canonical output, body, presentations. */
export interface ToolSpec<TValue> {
  name: string;
  description: string;
  parameters: ToolParameterMap;
  output: {
    schema: JsonSchemaNode;
    render: (args: unknown, value: TValue) => ContentBlock[];
  };
  execute: (args: Record<string, unknown>, exec: ToolRunContext) => Promise<TValue>;
  presentCall?: (args: Record<string, unknown>) => CallView;
  presentResult?: (args: Record<string, unknown>, result: ToolResult) => CallView | undefined;
}

/** Canonical output declaration, erased of the tool's value type (registry face). */
export interface ToolOutputDefinition {
  schema: JsonSchemaNode;
  render: (args: unknown, value: unknown) => ContentBlock[];
}

/** What defineTool hands back (opaque to the plugin; registered as-is). */
export interface ToolDefinition {
  name: string;
  description: string;
  parameters: ToolParameters;
  output: ToolOutputDefinition;
  execute: (args: Record<string, unknown>, exec: ToolRunContext) => Promise<unknown>;
  presentCall?: (args: Record<string, unknown>) => CallView | undefined;
  presentResult?: (args: Record<string, unknown>, result: ToolResult) => CallView | undefined;
}

// ---- ctx services ------------------------------------------------------------

export interface LoggerSeam {
  info?: (message: string) => void;
  warn?: (message: string) => void;
  error?: (message: string) => void;
}

export interface SystemPromptSection {
  name: string;
  order: number;
  text: string;
}

export interface SystemPromptSeam {
  section(spec: SystemPromptSection): unknown;
}

export interface ToolsSeam {
  register(tool: ToolDefinition): unknown;
}

/** A tool entry seen during system-prompt assembly (description re-render). */
export interface AssembledToolRef {
  name: string;
  description?: string;
}

export interface PromptAssembly {
  tools: AssembledToolRef[];
  [key: string]: unknown;
}

/** Type of the system-prompt/assemble waterfall listener. */
export type AssembleHandler = (
  assembly: PromptAssembly,
  context: unknown,
  next: () => Promise<PromptAssembly>
) => Promise<PromptAssembly>;

export interface ShellEnvSeam {
  collect(exec: ToolRunContext): Record<string, string> | undefined;
}

export interface SettingsScope<T> {
  get(): T;
}

export interface SettingsSeam {
  register<T>(namespace: string, schema: unknown, options: { base: T }): SettingsScope<T>;
}

// ---- sandbox ------------------------------------------------------------------

export interface SandboxPolicy {
  mode: string;
  workspaceRoot?: string;
  sessionId?: string;
}

export interface SandboxPolicySeam {
  /** `mode` is the approved one-shot override (host: request.mode outranks the session log). */
  resolve(scope: { session?: unknown; mode?: string }): SandboxPolicy;
}

/** One runner-failure classification rule from the host sandbox seam (@0.2.x). */
export interface SandboxRunnerFailureRule {
  fatalSignatures: string[];
  allowedExitCodes?: number[];
  informationalLines?: string[];
}

export interface SandboxConfineResult {
  argv: string[];
  enforcement: string;
  denialSignatures?: string[];
  /** Local runner-failure rules; classify before treating stderr as command output. */
  runnerFailureRules?: SandboxRunnerFailureRule[];
}

export interface SandboxSeam {
  /** ASYNC since 0.2.x (host dsh-sandbox lib): consumers must await before reading argv. */
  confine(argv: string[], policy: SandboxPolicy, signal?: AbortSignal): Promise<SandboxConfineResult>;
}

/** Sandbox facts embedded in a canonical result. */
export interface SandboxFacts {
  mode: string;
  enforcement: string;
  denialSignatures?: string[];
  runnerFailureRules?: SandboxRunnerFailureRule[];
  denied?: boolean;
}

export interface EscalationRequest {
  requestedMode: string;
  justification: string;
  effectiveMode: string;
  subject: string;
}

export interface EscalationContext {
  approver?: unknown;
  agent?: unknown;
  callId?: string;
  toolName: string;
  signal: AbortSignal;
}

// ---- background jobs ------------------------------------------------------------

export interface JobHooks {
  cancel: () => void;
  done: Promise<unknown>;
  readOutput: () => string;
}

export interface JobSpec {
  kind: string;
  label: string;
  owner?: unknown;
  run: () => JobHooks;
}

export interface JobsRegistry {
  start(spec: JobSpec): string;
}

// ---- subprocess seam ------------------------------------------------------------

/** Executable paths per backend; undefined when a backend is not installed. */
export interface ResolvedPaths {
  pwsh?: string;
  gitbash?: string;
  msys2?: string;
  wsl?: string;
  /** Niubash (native bash reimplementation); see candidateNiuPaths in index.ts. */
  niu?: string;
  /** cmd.exe path; defaults to SystemRoot\System32\cmd.exe when absent. */
  cmd?: string;
}

export interface CollectSpec {
  maxBytes: number;
  spill: { maxBytes: number };
}

export interface StdioSpec {
  stdin: { data: string } | "ignore";
  stdout: CollectSpec;
  stderr: CollectSpec;
}

export interface SubprocessSpawnSpec {
  argv: string[];
  cwd?: string;
  stdio: StdioSpec;
  graceMs: number;
  signal?: AbortSignal;
  env?: Record<string, string | undefined>;
}

export interface CollectedStream {
  readFrom(offset: number): { text: string; lossy: boolean; nextOffset: number; spillPath?: string };
}

export interface SubprocessOutcome {
  exitCode: number | null;
  signal: string | null;
}

export interface SubprocessHandle {
  collected: { stdout: CollectedStream; stderr: CollectedStream };
  done: Promise<SubprocessOutcome>;
  terminate: () => void | Promise<void>;
}

export interface TerminalSpawnSpec {
  argv: string[];
  cwd: string;
  env: Record<string, string | undefined>;
  rows: number;
  cols: number;
  graceMs?: number;
}

export interface TerminalHandle {
  pid: number;
  output: NodeJS.ReadableStream;
  done: Promise<SubprocessOutcome>;
  write(data: string): void | Promise<void>;
  signalForeground(sig: string): void | Promise<unknown>;
  terminate(): Promise<void>;
}

export interface SubprocessSeam {
  spawn(spec: SubprocessSpawnSpec): SubprocessHandle;
  spawnTerminal?(spec: TerminalSpawnSpec): Promise<TerminalHandle>;
}

// ---- approval ------------------------------------------------------------------

export interface ApprovalSeam {
  request(input: unknown): Promise<unknown>;
}

// ---- plugin context (server side) ----------------------------------------------

/**
 * The structural context face dsh-bash-terminal-ts programs against: the union
 * of every `ctx.*` member touched by src/index.ts and src/terminal.ts.
 */
export interface BashTerminalContext {
  logger?: LoggerSeam;
  systemPrompt: SystemPromptSeam;
  tools: ToolsSeam;
  on(event: "system-prompt/assemble", handler: AssembleHandler): void;
  shellEnv: ShellEnvSeam;
  /**
   * Optional since task_20: the seams are read through ctx.get() as fallback, so
   * a composition without a sandbox still loads (absence = honest unconfined).
   */
  sandboxPolicy?: SandboxPolicySeam;
  sandbox?: SandboxSeam;
  get(key: string): unknown;
  effect(fn: () => void | (() => void), name?: string): unknown;
  /**
   * Service-arrival callback (cordis core). Both host channels mount through it:
   * the six-line settings bridge and the browser terminal's routes. Typed to the
   * services they actually read; the derived context carries more.
   */
  inject?(deps: string[], callback: (svcCtx: { webServer?: unknown; settings?: unknown; effect(fn: () => void | (() => void), name?: string): unknown }) => void): void;
  /** Injected via `inject: ["subprocess"]`; tests may defer assignment. */
  subprocess: SubprocessSeam | null;
}
