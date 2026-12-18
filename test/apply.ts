import { apply, internals } from "../lib/index.js";
import type { ForegroundResult, BackgroundResult } from "../lib/index.js";
import { sandboxDenialMarker, escalationHintMarker } from "../lib/dsh.js";
import { resetConsents } from "../lib/sandbox-consent.js";
import type {
  BashTerminalContext,
  JobSpec,
  PromptAssembly,
  SubprocessSpawnSpec,
  ToolDefinition,
  ToolRunContext
} from "../lib/dsh-types.js";
import assert from "node:assert";

// ---- mock ctx for apply() ----
let registered: ToolDefinition | null = null;
let userDefaultShell = "powershell"; // what the user picked in the Web UI
let sandboxMode = "danger-full-access"; // per-call sandbox policy mode
let assembleHandler: ((assembly: PromptAssembly, context: unknown, next: () => Promise<PromptAssembly>) => Promise<PromptAssembly>) | null = null;
const spawnCalls: SubprocessSpawnSpec[] = [];
const jobsStarted: JobSpec[] = [];
// The compat channels arrive through ctx.inject: both the settings bridge and the
// browser-terminal routes. Resolved synchronously here (a real host defers until
// both services exist), so apply() is asserted to MOUNT them, not skip them.
const bridgeRoutes: string[] = [];
const settingsMutations: Array<{ id: string; path: string[]; value: unknown }> = [];
// Approval asks are recorded so the consent flow can assert ask-counts.
const approvalAsks: Array<{ reason?: string }> = [];
// The host seam is async since 0.2.x (findings F1); the mock must be too — a
// sync mock is what locked the original crash in (task_24).
let confineSawSignal = false;

const ctx: BashTerminalContext = {
  logger: { info: () => {} },
  systemPrompt: { section: (s) => { assert.ok(s.name === "tool:bash-terminal"); } },
  tools: { register: (tool) => { registered = tool; } },
  on: (event, handler) => { if (event === "system-prompt/assemble") assembleHandler = handler; },
  shellEnv: { collect: () => ({ DSH_WEB_URL: "http://127.0.0.1:3080" }) },
  sandboxPolicy: {
    resolve: () => ({ mode: sandboxMode, workspaceRoot: "D:/WorkSpace", sessionId: "s1" })
  },
  sandbox: {
    confine: async (argv: string[], _policy: unknown, signal?: AbortSignal) => {
      confineSawSignal = signal instanceof AbortSignal;
      return { argv: ["sandbox-runner", "--", ...argv], enforcement: "full", denialSignatures: ["access denied"] };
    }
  },
  get: (key) => key === "approval" ? { request: async (input: { reason?: string }) => { approvalAsks.push(input ?? {}); return "allowed-once"; } } : key === "jobs" ? { start: (spec: JobSpec) => { jobsStarted.push(spec); return "job-bg-1"; } } : key === "sandbox" ? ctx.sandbox : key === "sandboxPolicy" ? ctx.sandboxPolicy : undefined,
  effect: () => () => {},
  inject: (_deps, cb) => {
    cb({
      webServer: { register: (route: { kind: string; path: string }) => { bridgeRoutes.push(route.path); return () => {}; } },
      settings: {
        mutate: async (id: string, ops: { op: string; path: string[]; value: unknown }[]) => {
          for (const op of ops) settingsMutations.push({ id, path: op.path, value: op.value });
        },
      },
      effect: (fn: () => unknown) => fn(),
    });
  },
  subprocess: null
};
// 0.1.7: the loader hands `.volatile()` fields to apply() as live refs.
apply(ctx, { defaultShell: { get: () => userDefaultShell } } as never);
assert.ok(registered, "tool registered");
// Both host channels mounted: the six-line settings bridge and the browser
// terminal's own route (its socket route is absent here because this mock webserver
// has no registerUpgrade, which is the reported degradation, not a crash).
assert.ok(bridgeRoutes.includes("/api/bash-terminal/config"), "config bridge registered");
assert.ok(bridgeRoutes.includes("/api/bash-terminal/terminals"), "browser terminal route registered");
const reg = registered as ToolDefinition;
assert.strictEqual(reg.name, "shell");
assert.strictEqual(reg.parameters.properties.shell, undefined, "model-facing shell param removed");
// rc.4 alignment: the registered copy still tells the model description is required...
assert.deepStrictEqual(reg.parameters.required, ["description", "command"], "model-facing required list stays in rc4 order");
assert.strictEqual(reg.parameters.properties.description?.type, "string", "description stays a string on the model schema");
assert.strictEqual(reg.parameters.properties.description?.required, undefined, "defineTool compiled description as optional for execution");

// ---- mock subprocess + execute() ----
const fakeHandle = {
  collected: {
    stdout: { readFrom: () => ({ text: "mock-out", lossy: false, nextOffset: 1 }) },
    stderr: { readFrom: () => ({ text: "", lossy: false, nextOffset: 0 }) }
  },
  done: Promise.resolve({ exitCode: 0, signal: null }),
  terminate: () => {}
};
ctx.subprocess = {
  spawn: (spec) => { spawnCalls.push(spec); return fakeHandle; }
};

const exec: ToolRunContext = { signal: new AbortController().signal, agent: { id: "agent-s1", session: { header: { cwd: "D:/WorkSpace" } } }, callId: "c1" };

// rc.4 alignment: execution through the real defineTool accepts an omitted description.
userDefaultShell = "powershell";
const omittedExecResult = await reg.execute({ command: "Get-Date" }, exec) as ForegroundResult;
assert.strictEqual(omittedExecResult.kind, "foreground", "omitted description still executes");
spawnCalls.length = 0;

// rc.4 alignment: presenter output omits the absent keys instead of emitting undefined/empty values.
assert.deepStrictEqual(reg.presentCall!({ command: "ls" }), { card: "terminal", title: "ls" }, "foreground call without description has no description/cwd keys");
assert.deepStrictEqual(reg.presentCall!({ command: "ls", description: "list" }), { card: "terminal", title: "ls", description: "list" }, "foreground call with description unchanged");
assert.deepStrictEqual(
  reg.presentCall!({ command: "sleep 1", run_in_background: true }),
  { card: "generic", title: "sleep 1", kind: "execute", rawInput: "sleep 1" },
  "background call without description has no content key"
);
assert.deepStrictEqual(
  reg.presentCall!({ command: "sleep 1", description: "t", run_in_background: true }),
  { card: "generic", title: "sleep 1", kind: "execute", rawInput: "sleep 1", content: [{ type: "text", text: "t" }] },
  "background call with description unchanged"
);
assert.strictEqual(reg.presentCall!({ command: "ls", description: null }), undefined, "invalid description falls back to the generic row");
const omittedPresent = reg.presentResult!({ command: "ls" }, { content: [{ type: "text", text: "ok\n[exit code: 0]" }] });
assert.strictEqual(omittedPresent?.card, "terminal", "presentResult still renders terminal card without description");
assert.strictEqual(omittedPresent?.output, "ok");

// 1) user setting = powershell (default) -> powershell argv
userDefaultShell = "powershell";
const result = await reg.execute({ command: "Get-Date", description: "t" }, exec) as ForegroundResult;
assert.strictEqual(result.kind, "foreground");
assert.strictEqual(result.exitCode, 0);
assert.strictEqual(spawnCalls.length, 1);
const spec = spawnCalls[0];
assert.ok(spec.argv[0].endsWith("pwsh.exe") || spec.argv[0].endsWith("powershell.exe"), "pwsh/powershell resolved: " + spec.argv[0]);
assert.deepStrictEqual(spec.argv.slice(1, 5), ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command"]);
assert.strictEqual(spec.cwd, "D:/WorkSpace");
assert.strictEqual(spec.env!.DSH_WEB_URL, "http://127.0.0.1:3080");
assert.strictEqual(spec.graceMs, 3000);
assert.ok(spec.signal instanceof AbortSignal);

// 2) user setting = gitbash -> gitbash argv (model cannot override)
userDefaultShell = "gitbash";
spawnCalls.length = 0;
await reg.execute({ command: "echo hi", description: "test" }, exec);
assert.deepStrictEqual(spawnCalls[0].argv.slice(0, 2), ["C:\\Program Files\\Git\\bin\\bash.exe", "-lc"]);

// 3) user setting = wsl + distro + workdir
userDefaultShell = "wsl";
spawnCalls.length = 0;
await reg.execute({ command: "pwd", description: "t", distro: "Ubuntu", workdir: "projects" }, exec);
const wslPath = (process.env.SystemRoot ?? "C:\\Windows").replace(/\\$/, "") + "\\System32\\wsl.exe";
assert.deepStrictEqual(spawnCalls[0].argv, [wslPath, "-d", "Ubuntu", "-e", "bash", "-lc", "pwd"]);
assert.strictEqual(spawnCalls[0].cwd, "D:\\WorkSpace\\projects");
assert.ok(spawnCalls[0].env!.WSLENV!.includes("DSH_WEB_URL"), "WSLENV should carry DSH vars");
// The layered allow-list must stay well-formed whatever the host had set.
assert.ok(!spawnCalls[0].env!.WSLENV!.includes("::"), "layered WSLENV has no empty entry: " + spawnCalls[0].env!.WSLENV);
assert.ok(!spawnCalls[0].env!.WSLENV!.endsWith(":"), "layered WSLENV has no trailing separator: " + spawnCalls[0].env!.WSLENV);
assert.ok(!spawnCalls[0].env!.WSLENV!.split(":").includes("WSLENV"), "WSLENV key is not appended to itself: " + spawnCalls[0].env!.WSLENV);

// 4) timeout clamp: timeoutMs beyond max is capped
userDefaultShell = "powershell";
spawnCalls.length = 0;
await reg.execute({ command: "x", description: "t", timeoutMs: 99999999 }, exec);
assert.ok(spawnCalls[0].signal, "has fused signal");

// render output shape
const rendered = reg.output.render({}, { kind: "foreground", stdout: { text: "hi", truncated: false }, stderr: { text: "", truncated: false }, exitCode: 0, signal: null, timedOut: false, timeoutMs: 1, aborted: false });
assert.strictEqual(rendered[0].text, "hi");

// 5) sandbox: danger-full-access -> no confine, honest unconfined facts
userDefaultShell = "powershell";
sandboxMode = "danger-full-access";
spawnCalls.length = 0;
const full = await reg.execute({ command: "x", description: "t" }, exec) as ForegroundResult;
assert.ok(!spawnCalls[0].argv.includes("sandbox-runner"), "no confine under danger-full-access");
assert.strictEqual(full.sandbox?.enforcement, "unconfined", "danger-full-access reports unconfined");

// 6) sandbox: read-only + powershell -> confine argv through ctx.sandbox
sandboxMode = "read-only";
spawnCalls.length = 0;
const confined = await reg.execute({ command: "x", description: "t" }, exec) as ForegroundResult;
assert.strictEqual(spawnCalls[0].argv[0], "sandbox-runner", "confined argv first element is the runner");
assert.deepStrictEqual(confined.sandbox, { mode: "read-only", enforcement: "full", denied: false });
assert.ok(confineSawSignal, "confine receives the call signal (R2.5)");

// 7) sandbox: read-only + wsl -> not confined (WSL isolation is the sandbox)
sandboxMode = "read-only";
userDefaultShell = "wsl";
spawnCalls.length = 0;
const wslConfined = await reg.execute({ command: "echo hi", description: "t" }, exec) as ForegroundResult;
assert.ok(!spawnCalls[0].argv.includes("sandbox-runner"), "wsl not confined");
assert.strictEqual(wslConfined.sandbox!.enforcement, "wsl-isolation");

// 8) sandbox: read-only + gitbash -> consented unconfined (the ACL runner cannot
// host Cygwin, so the user is asked once per session — never silent).
userDefaultShell = "gitbash";
spawnCalls.length = 0;
const asksBefore = approvalAsks.length;
const gitConfined = await reg.execute({ command: "echo hi", description: "t" }, exec) as ForegroundResult;
assert.ok(!spawnCalls[0].argv.includes("sandbox-runner"), "gitbash not confined under read-only");
assert.strictEqual(gitConfined.sandbox!.enforcement, "gitbash-unconfined-consented");
assert.strictEqual(approvalAsks.length, asksBefore + 1, "gitbash consent asked once");
await reg.execute({ command: "echo again", description: "t" }, exec);
assert.strictEqual(approvalAsks.length, asksBefore + 1, "consent remembered for the session");

// 9) user setting = msys2 -> bash.exe -lc argv + MSYSTEM=MINGW64 env, and the
// msys2-unconfined enforcement. Guarded: the backend must be installed (the
// tool throws "backend unavailable" otherwise).
const msys2Path = (internals.resolveAllPaths({}, process.env) as { msys2?: string }).msys2;
if (msys2Path !== undefined) {
  assert.ok(
    !msys2Path.toLowerCase().endsWith("msys2.exe"),
    "msys2 resolves to bash.exe, not the msys2.exe launcher: " + msys2Path
  );
  sandboxMode = "danger-full-access";
  userDefaultShell = "msys2";
  spawnCalls.length = 0;
  await reg.execute({ command: "echo hi", description: "t" }, exec);
  assert.deepStrictEqual(spawnCalls[0].argv, [msys2Path, "-lc", "echo hi"], "msys2 argv uses -lc");
  assert.strictEqual(spawnCalls[0].env!.MSYSTEM, "MINGW64", "msys2 env carries MSYSTEM=MINGW64");

  sandboxMode = "read-only";
  spawnCalls.length = 0;
  const msys2Confined = await reg.execute({ command: "echo hi", description: "t" }, exec) as ForegroundResult;
  assert.ok(!spawnCalls[0].argv.includes("sandbox-runner"), "msys2 not confined under read-only");
  assert.strictEqual(msys2Confined.sandbox!.enforcement, "msys2-unconfined-consented");
} else {
  console.log("NOTE: msys2 backend not installed; skipping the msys2 execute assertions");
}
sandboxMode = "danger-full-access";

// 10) sandbox escalation: sandbox_permissions + justification widens policy
userDefaultShell = "powershell";
sandboxMode = "read-only";
spawnCalls.length = 0;
const escalated = await reg.execute({ command: "x", description: "t", sandbox_permissions: "danger-full-access", justification: "need full access for the test" }, exec) as ForegroundResult;
assert.strictEqual(escalated.sandbox?.enforcement, "unconfined", "danger-full-access approved -> unconfined facts");

// 11) escalation pairing validation
await assert.rejects(() => reg.execute({ command: "x", description: "t", sandbox_permissions: "workspace-write" }, exec), /justification/);
await assert.rejects(() => reg.execute({ command: "x", description: "t", justification: "why" }, exec), /sandbox_permissions/);

// 12) params advertise escalation modes
assert.ok(reg.parameters.properties.sandbox_permissions, "sandbox_permissions advertised");
assert.deepStrictEqual(reg.parameters.properties.sandbox_permissions!.enum, ["workspace-write", "danger-full-access"]);

// 13) fail-closed: sandbox backend unavailable -> SandboxUnavailableError-like rejection
sandboxMode = "read-only";
userDefaultShell = "powershell";
const realConfine = ctx.sandbox!.confine;
ctx.sandbox!.confine = async () => { throw new Error("sandbox mode \"read-only\" is requested but no sandbox backend is usable on this host"); };
await assert.rejects(() => reg.execute({ command: "x", description: "t" }, exec), /no sandbox backend/);
ctx.sandbox!.confine = realConfine;

// 14) background execution registers a job with working hooks
userDefaultShell = "powershell";
sandboxMode = "danger-full-access";
spawnCalls.length = 0;
const bg = await reg.execute({ command: "sleep 1", description: "t", run_in_background: true }, exec) as BackgroundResult;
assert.strictEqual(bg.kind, "background");
assert.strictEqual(bg.jobId, "job-bg-1");
assert.strictEqual(jobsStarted.length, 1);
assert.strictEqual(jobsStarted[0].kind, "shell/powershell");
// owner is the SessionId string, never the agent object (findings F5).
assert.strictEqual(jobsStarted[0].owner, "agent-s1");
const bgHooks = jobsStarted[0].run();
assert.strictEqual(typeof bgHooks.cancel, "function");
assert.ok(bgHooks.done instanceof Promise);
assert.strictEqual(typeof bgHooks.readOutput, "function");
assert.ok(spawnCalls.length >= 1, "background spawned");

// invalid args throw
await assert.rejects(() => reg.execute({ command: "", description: "t" }, exec));

// an out-of-enum user value fails closed at execute time (backend unresolvable)
userDefaultShell = "fish";
await assert.rejects(() => reg.execute({ command: "x", description: "t" }, exec));

// ---- 0.11.0 sandbox regression battery (plan task_25-28) --------------------
resetConsents();

// task_25: the confine entry is async — the original crash (F1) was sync usage
// against the async host seam, which left argv undefined. An un-awaited call
// can never yield the wrapped runner, so this assertion goes red the moment
// anyone drops the await.
const confineP = internals.confineSpawn(ctx, ["pwsh.exe", "-Command", "x"], { mode: "workspace-write" }, "powershell");
assert.ok(confineP instanceof Promise, "confineSpawn returns a Promise");
const confineR = await confineP;
assert.strictEqual(confineR.argv[0], "sandbox-runner", "awaited confine wraps argv at index 0");

// task_26: {mode} x {shell} dispatch matrix over the shared confine entry.
const matrix: Array<[string, string, string]> = [
  ["powershell", "workspace-write", "full"],
  ["cmd", "workspace-write", "full"],
  ["niu", "workspace-write", "full"],
  ["gitbash", "workspace-write", "gitbash-unconfined-consented"],
  ["msys2", "read-only", "msys2-unconfined-consented"],
  ["wsl", "workspace-write", "wsl-isolation"],
  ["powershell", "danger-full-access", "unconfined"],
];
for (const [shell, mode, want] of matrix) {
  let asked = 0;
  const r = await internals.confineSpawn(ctx as never, ["x"], { mode, sessionId: "matrix" }, shell, undefined, async () => { asked += 1; });
  assert.strictEqual(r.sandbox?.enforcement, want, `matrix ${shell}/${mode}`);
  const cygwin = shell === "gitbash" || shell === "msys2";
  const shouldAsk = cygwin && mode !== "danger-full-access" ? 1 : 0;
  assert.strictEqual(asked, shouldAsk, `consent asked only for cygwin confined (${shell}/${mode})`);
}

// task_27: a denied background command appends marker + hint exactly once, on
// the post-settle read only (the only channel back to the model is job_output).
{
  sandboxMode = "workspace-write";
  userDefaultShell = "powershell";
  const origSpawn = ctx.subprocess!.spawn;
  ctx.subprocess = {
    spawn: (spec: SubprocessSpawnSpec) => {
      spawnCalls.push(spec);
      return {
        collected: {
          stdout: { readFrom: () => ({ text: "attempted write", lossy: false, nextOffset: 1 }) },
          stderr: { readFrom: () => ({ text: "Error: access denied for C:\\outside", lossy: false, nextOffset: 1 }) }
        },
        done: Promise.resolve({ exitCode: 4, signal: null }),
        terminate: () => {}
      };
    }
  };
  await reg.execute({ command: "x", description: "t", run_in_background: true }, exec) as BackgroundResult;
  const denyHooks = jobsStarted[jobsStarted.length - 1].run();
  await denyHooks.done;
  const firstRead = denyHooks.readOutput();
  assert.ok(firstRead.includes(sandboxDenialMarker("workspace-write")), "background denial marker appended");
  assert.ok(firstRead.includes(escalationHintMarker("command")), "background escalation hint appended");
  const secondRead = denyHooks.readOutput();
  assert.ok(!secondRead.includes(sandboxDenialMarker("workspace-write")), "marker appears exactly once");
  ctx.subprocess = { spawn: origSpawn };
}

// task_28: a composition without sandbox services omits the escalation params
// (the host refuses empty enums), the approve path fails closed, and plain
// commands still run with honest unconfined facts.
{
  registered = null;
  const ctxNoSb = {
    logger: { info: () => {} },
    systemPrompt: { section: () => {} },
    tools: { register: (t: ToolDefinition) => { registered = t; } },
    on: () => {},
    shellEnv: { collect: () => ({}) },
    get: () => undefined,
    effect: () => () => {},
    inject: () => {},
    subprocess: {
      spawn: (spec: SubprocessSpawnSpec) => {
        spawnCalls.push(spec);
        return {
          collected: {
            stdout: { readFrom: () => ({ text: "", lossy: false, nextOffset: 0 }) },
            stderr: { readFrom: () => ({ text: "", lossy: false, nextOffset: 0 }) }
          },
          done: Promise.resolve({ exitCode: 0, signal: null }),
          terminate: () => {}
        };
      }
    }
  } as unknown as BashTerminalContext;
  apply(ctxNoSb, { defaultShell: "powershell" } as never);
  const regNo = registered as unknown as ToolDefinition;
  assert.strictEqual(regNo.parameters.properties.sandbox_permissions, undefined, "no sandbox_permissions without sandbox services");
  assert.strictEqual(regNo.parameters.properties.justification, undefined, "no justification either");
  await assert.rejects(
    () => regNo.execute({ command: "x", description: "t", sandbox_permissions: "danger-full-access", justification: "why" }, exec),
    /escalation unavailable/
  );
  spawnCalls.length = 0;
  const plain = await regNo.execute({ command: "x", description: "t" }, exec) as ForegroundResult;
  assert.strictEqual(plain.sandbox?.enforcement, "unconfined", "no-sandbox composition reports honestly");
  assert.ok(!spawnCalls[0].argv.includes("sandbox-runner"), "argv untouched without a sandbox");
  userDefaultShell = "powershell";
}

// task_28b (live-found defect): the real cordis ctx THROWS on any read of an
// undeclared injected property (`cannot get property "sandboxPolicy" without
// inject`, measured on 0.2.2-rc.5 headless). A services-present-but-
// properties-trapped ctx must still confine correctly: only ctx.get may be
// used by the confine path.
{
  registered = null;
  const seamCtx = {
    logger: { info: () => {} },
    systemPrompt: { section: () => {} },
    tools: { register: (t: ToolDefinition) => { registered = t; } },
    on: () => {},
    shellEnv: { collect: () => ({}) },
    effect: () => () => {},
    inject: () => {},
    subprocess: {
      spawn: (spec: SubprocessSpawnSpec) => {
        spawnCalls.push(spec);
        return {
          collected: {
            stdout: { readFrom: () => ({ text: "", lossy: false, nextOffset: 0 }) },
            stderr: { readFrom: () => ({ text: "", lossy: false, nextOffset: 0 }) }
          },
          done: Promise.resolve({ exitCode: 0, signal: null }),
          terminate: () => {}
        };
      }
    },
    get: (key: string) =>
      key === "sandboxPolicy" ? { resolve: () => ({ mode: "workspace-write", sessionId: "s-trap" }) }
        : key === "sandbox" ? { confine: async (argv: string[]) => ({ argv: ["sandbox-runner", "--", ...argv], enforcement: "full" }) }
        : undefined
  } as Record<string, unknown>;
  for (const trapped of ["sandbox", "sandboxPolicy"]) {
    Object.defineProperty(seamCtx, trapped, {
      get() { throw new Error(`cannot get property ${JSON.stringify(trapped)} without inject`); },
      configurable: true
    });
  }
  apply(seamCtx as never, { defaultShell: "powershell" } as never);
  const regTrap = registered as unknown as ToolDefinition;
  spawnCalls.length = 0;
  const trapResult = await regTrap.execute({ command: "x", description: "t" }, exec) as ForegroundResult;
  assert.strictEqual(spawnCalls[0].argv[0], "sandbox-runner", "confine reached via ctx.get despite trapped properties");
  assert.strictEqual(trapResult.sandbox?.enforcement, "full");
  userDefaultShell = "powershell";
}

// ---- system-prompt/assemble: description re-renders with the user's shell ----

assert.ok(assembleHandler, "assemble waterfall listener registered");
// assigned only inside the `on` mock closure; cast away the initializer narrowing
const assemble = assembleHandler as (assembly: PromptAssembly, context: unknown, next: () => Promise<PromptAssembly>) => Promise<PromptAssembly>;
const makeAssembly = (): PromptAssembly => ({
  tools: [
    { name: "shell", description: "stale-description" },
    { name: "read", description: "read a file" }
  ],
  sections: [],
  contexts: []
});

// gitbash user setting -> bash-flavored description for the shell tool only.
userDefaultShell = "gitbash";
const gitAssembly = await assemble(makeAssembly(), {}, async () => makeAssembly());
assert.ok(gitAssembly.tools[0].description!.includes("bash -lc"), "gitbash description applied");
assert.ok(gitAssembly.tools[0].description!.includes("is gitbash"), "gitbash backend named");
assert.strictEqual(gitAssembly.tools[1].description, "read a file", "other tools untouched");

// Hot-reload: switching the setting re-renders on the next assembly.
userDefaultShell = "powershell";
const psAssembly = await assemble(makeAssembly(), {}, async () => makeAssembly());
assert.ok(psAssembly.tools[0].description!.includes("pwsh -NoLogo"), "powershell description applied after setting change");
assert.ok(!psAssembly.tools[0].description!.includes("bash -lc"), "stale gitbash description gone");

// Registration-time description already matches the initial setting.
assert.ok(reg.description.includes("is powershell"), "registration-time description matches initial default");

// ---- activation gate: switches are ONE truth (user decision, 2026-10) ------

// A second apply with gitbash switched off: execution fails closed AND the
// model-facing description degrades to the floor instead of promising a
// backend the user disabled.
registered = null;
apply(ctx, { defaultShell: { get: () => userDefaultShell }, shellGitBash: false } as never);
// apply() fills `registered` through the fake register hook; TS cannot see
// through the indirect assignment, hence the double assertion.
const reg2 = registered as unknown as ToolDefinition;
const assemble2 = assembleHandler as (a: PromptAssembly, c: unknown, n: () => Promise<PromptAssembly>) => Promise<PromptAssembly>;
userDefaultShell = "gitbash";
await assert.rejects(() => reg2.execute({ command: "ls", description: "t" }, exec), /not activated/);
const offAssembly = await assemble2(makeAssembly(), {}, async () => makeAssembly());
assert.ok(offAssembly.tools[0].description!.includes("is powershell"), "switched-off backend falls back to the floor in the description");
// wsl was never switched off (default on): the same apply still runs it.
userDefaultShell = "wsl";
spawnCalls.length = 0;
await reg2.execute({ command: "echo hi", description: "t" }, exec);
assert.ok(spawnCalls[0].argv[0].toLowerCase().includes("wsl.exe"), "activated backends keep working");

console.log("APPLY/EXECUTE MOCK TESTS PASSED");
