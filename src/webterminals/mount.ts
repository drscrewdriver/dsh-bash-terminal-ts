// The wiring seam between the plugin's live config and the browser terminal.
//
// It lives in its own module because of one hard ordering fact (findings F1): the
// host entry this plugin ships returns early on non-Windows platforms, since the
// *model tool* is Windows-only. The browser terminal is not a Windows-only idea,
// so its mount has to happen before that return - and keeping it in one call makes
// that ordering visible at the call site instead of buried in a 1000-line apply().
//
// Everything environment-dependent arrives as live reads (config fields are
// `.volatile()` on the 0.1.7+ lines, and older lines re-read from the same
// closure), never a snapshot: a switch flipped in the settings page must apply to
// the next allocation without a restart.

import { createCatalogProvider } from "./catalog.js";
import { listWslDistros } from "./catalog.js";
import { reportSettingsSurface, settingsSurface } from "../settings-surface.js";
import { confineSpawn } from "../confine-spawn.js";
import { createConsent } from "../sandbox-consent.js";
import { registerUiTerminalRoutes } from "./host.js";
import { UiTerminalRegistry } from "./registry.js";
import { createUiSpawner, detectBackend } from "./pty.js";
import { SHELL_PRIORITY } from "../shells.js";
import type { ShellSwitches } from "../shells.js";
import type { ResolvedPaths } from "../dsh-types.js";
import type { UiTerminalInfo } from "./protocol.js";

/** How many terminals one session may hold, and how many exist host-wide. */
const MAX_PER_SESSION = 6;
const MAX_TOTAL = 12;
/** Detached-shell grace: long enough to survive a page reload, short enough to
 * not leak a shell someone abandoned. */
const IDLE_GRACE_MS = 120_000;
/** Replayed screen budget per terminal. */
const SCROLLBACK_BYTES = 200_000;

/** A live `.volatile()` reference as the 0.1.7+ loader hands it. */
interface VolatileRef<T> {
  get(): T;
}

/** Read a config field that may be a value or a live ref. */
function live<T>(value: T | VolatileRef<T> | undefined, fallback: T): T {
  if (typeof value === "object" && value !== null && typeof (value as VolatileRef<T>).get === "function") {
    const got = (value as VolatileRef<T>).get();
    return got === undefined ? fallback : got;
  }
  return value === undefined ? fallback : (value as T);
}

/** The session lookup for one terminal's cwd. */
interface SessionsLike {
  get?(id: string): { header?: { cwd?: string } } | undefined;
}

/** The service-arrival context cordis hands the `inject` callback. */
interface ArrivalContext {
  webServer?: unknown;
  settings?: unknown;
  effect(fn: () => unknown, name?: string): unknown;
}

/** What the caller passes; all of it comes from the plugin's own context. */
export interface MountInput {
  /** The plugin context, widened: only three reads are used. */
  ctx: {
    subprocess?: { spawnTerminal?: unknown };
    get?(name: string): unknown;
    effect(fn: () => unknown, name?: string): unknown;
    inject?(deps: string[], fn: (svcCtx: ArrivalContext) => void): void;
    logger?: { info?(msg: string): void; warn?(msg: string): void };
  };
  config: Record<string, unknown>;
  paths: ResolvedPaths;
  /** The stored default shell ('' when the user never chose one). */
  configuredShell(): string;
  /**
   * Persist one config path. index.ts owns this (it holds the settings-service
   * dance for every line, including the <=0.1.6 self-registration retry), and the
   * service instance only exists here, so it is passed back in.
   */
  persist(svc: unknown, path: readonly string[], value: unknown): Promise<void>;
  platform?: NodeJS.Platform;
  /**
   * Optional recorder fired after a browser-terminal close. The plugin's
   * `ScreenHistoryStore` uses this so the model's `terminal {action:"history",
   * source:"screen"}` sees bottom-dock sessions too, not only model-tool ones.
   */
  onRetire?(info: UiTerminalInfo, snapshot: string): void;
}

/** The mount outcome, reported through the routes' `unavailable` field. */
export interface BrowserTerminalMount {
  /** 'ok', or why a terminal cannot be offered. */
  unavailable(): string;
  dispose(): void;
}

/**
 * Mount the browser terminal: routes, socket, registry, catalog cache.
 * @returns the disposer and the availability answer the settings page reads.
 */
export function mountBrowserTerminals(input: MountInput): BrowserTerminalMount {
  const platform = input.platform ?? process.platform;
  const config = input.config;
  /**
   * In-process overrides for the fields this feature writes.
   *
   * Hosts up to 0.1.6 have no config hot-reload: `settings.mutate` persists the
   * value, but the object handed to `apply` never changes, so a switch flipped in
   * the settings page would only take effect after a restart. The plugin's legacy
   * bridge already solves that for `defaultShell` with a `shellOverride`; this is
   * the same mechanism for the activation switches. On 0.1.7+ the `.volatile()` ref
   * is already live, the map merely shadows it with the value we just wrote - a
   * no-op in the good case, the fix in the old one.
   */
  const overrides = new Map<string, unknown>();
  const readField = <T>(key: string, fallback: T): T => {
    if (overrides.has(key)) return overrides.get(key) as T;
    return live(config[key] as T | VolatileRef<T> | undefined, fallback);
  };
  const switches = (): ShellSwitches => ({
    // Powershell is not in here: it is the floor and has no switch by design (R2).
    gitbash: readField("shellGitBash", true),
    msys2: readField("shellMsys2", true),
    wsl: readField("shellWsl", true),
    niu: readField("shellNiu", true),
    cmd: readField("shellCmd", true),
  });
  const wslDistro = (): string => readField("wslDistro", "").trim();
  /** The master switch: off hides the child switches and refuses allocations. */
  const enabled = (): boolean => readField("bottomTerminal", true);
  /**
   * Opt-in to publishing `webTerminals` for the official bottom row. Off by default and
   * deliberately NOT derived from "no controller detected": the client-side check that
   * would be needed for that is a boot-time race, and losing it takes down the host's
   * own terminal (findings D15-1).
   */
  const shimOfficialTerminal = (): boolean => readField("shimOfficialTerminal", false);

  // The WSL distro list, probed LAZILY on the first catalog read and re-probed
  // after a switch write. `undefined` is "still unknown / the probe timed out",
  // which the catalog treats as neutral rather than as evidence of absence.
  // Lazy matters: mounting the routes must not spawn `wsl.exe` in a process that
  // never opens a terminal (unit mocks, headless hosts, non-WSL machines).
  let distros: readonly string[] | undefined;
  let probing = false;
  const reprobe = (): void => {
    probing = true;
    void listWslDistros(input.paths.wsl).then((found) => {
      distros = found;
      probing = false;
      catalog.invalidate();
    }, () => {
      probing = false;
    });
  };

  const catalog = createCatalogProvider({
    paths: () => input.paths,
    switches,
    wslDistro,
    distros: () => {
      if (distros === undefined && !probing) reprobe();
      return distros;
    },
  });

  const backend = detectBackend({ platform, seam: input.ctx.subprocess as never });
  const spawner = backend === undefined ? undefined : createUiSpawner({ platform, seam: input.ctx.subprocess as never });
  const registry = new UiTerminalRegistry({
    maxPerSession: MAX_PER_SESSION,
    maxTotal: MAX_TOTAL,
    idleGraceMs: IDLE_GRACE_MS,
    scrollback: SCROLLBACK_BYTES,
    spawn: async (spec) => {
      if (spawner === undefined) throw new Error("no PTY backend on this host");
      return await spawner.spawn(spec);
    },
    onRetire: input.onRetire,
  });

  let unavailable = "not-installed";
  let routes: { dispose(): void; socket: string } | undefined;
  const isLoopback = (request: { socket?: { remoteAddress?: string } }): boolean => {
    const addr = request.socket?.remoteAddress ?? "";
    return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
  };
  const cwdFor = (sessionId: string): string => {
    const sessions = (input.ctx.get?.("sessions") ?? undefined) as SessionsLike | undefined;
    return sessions?.get?.(sessionId)?.header?.cwd ?? process.cwd();
  };

  /**
   * The browser-terminal confine wiring (spec T5): the session (and the agent
   * an approval ask routes through) come from the `agents` service, the policy
   * from `sandboxPolicy.resolve({session})`. A composition without the seams
   * passes argv through unchanged - honestly unconfined, never a hard failure
   * (the same rule the shell tool follows after task_20).
   */
  const confine = async (argv: string[], sessionId: string, shellId: string): Promise<{ argv: string[] }> => {
    const agents = input.ctx.get?.("agents") as { get?(id: string): { session?: unknown; agent?: unknown } } | undefined;
    const rec = agents?.get?.(sessionId);
    const session = rec?.session;
    const policySeam = input.ctx.get?.("sandboxPolicy") as { resolve(scope: { session?: unknown }): { mode: string; sessionId?: string; workspaceRoot?: string } } | undefined;
    if (policySeam === undefined) return { argv };
    const policy = policySeam.resolve(session ? { session } : {});
    if (policy.mode === "danger-full-access") return { argv };
    const consent = createConsent(
      { get: (key: string) => input.ctx.get?.(key) },
      { toolName: "terminal" },
      { agent: (rec?.agent ?? rec) as never, signal: new AbortController().signal }
    );
    const confined = await confineSpawn(input.ctx as never, argv, policy, shellId, undefined, consent);
    return { argv: confined.argv };
  };

  // webServer arrives only through injection; until then the routes report their
  // absence rather than pretending a terminal is available.
  input.ctx.inject?.(["webServer", "settings"], (svcCtx) => {
    // Classified the moment the settings service arrives: the browser cannot tell which
    // generation it is talking to, and the answer decides whether it paints its own
    // floating panel or stays out of the way.
    reportSettingsSurface(svcCtx.settings as never);
    routes = registerUiTerminalRoutes(svcCtx.webServer as Parameters<typeof registerUiTerminalRoutes>[0], {
      catalog: () => catalog.catalog(),
      paths: () => input.paths,
      env: (id) => catalog.env(id),
      enabled,
      shimOfficialTerminal,
      settingsSurface,
      configuredShell: input.configuredShell,
      switches,
      wslDistro,
      writeConfig: async (path, value) => {
        await input.persist(svcCtx.settings, path, value);
        // Remember it for this process too (the ≤0.1.6 hot-reload gap above).
        overrides.set(path.join("."), value);
        // A write also forgets the cached catalog and the WSL answer, so the
        // settings row never reports a stale result immediately after a click.
        distros = undefined;
        catalog.invalidate();
      },
      registry,
      confine,
      cwdFor,
      unavailableReason: () => unavailable,
      isLoopback,
      historyShell: () => readField("historyShell", false),
      historyEntries: () => readField("historyEntries", 20),
    });
    unavailable = backend === undefined ? "no-pty-backend" : routes.socket === "mounted" ? "ok" : routes.socket;
    input.ctx.logger?.info?.(`dsh-bash-terminal-ts: browser terminal routes ${unavailable} (backend=${backend ?? "none"}, priority=${SHELL_PRIORITY.join(">")})`);
    svcCtx.effect(() => () => {
      routes?.dispose();
      void registry.dispose();
    }, "bash-terminal: browser terminal routes");
  });

  return {
    unavailable: () => unavailable,
    dispose: () => {
      routes?.dispose();
      void registry.dispose();
    },
  };
}
