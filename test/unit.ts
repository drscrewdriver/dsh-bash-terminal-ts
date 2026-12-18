
import { spawnSync } from "node:child_process";
import { buildArgv, buildEnv, candidateGitBashPaths, candidateMsys2Paths, candidatePwshPaths, internals, SHELLS } from "../lib/index.js";
const { renderResult, resolveAllPaths, validateArgs, toolDescription, SHELL_DESCRIPTIONS } = internals;
import assert from "node:assert";

const paths = { pwsh: "C:\\pwsh.exe", gitbash: "C:\\Git\\bin\\bash.exe", msys2: "C:\\msys64\\usr\\bin\\bash.exe", wsl: "C:\\Windows\\System32\\wsl.exe" };
assert.deepStrictEqual(buildArgv("powershell", "echo hi", paths), ["C:\\pwsh.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "echo hi"]);
assert.deepStrictEqual(buildArgv("gitbash", "ls", paths), ["C:\\Git\\bin\\bash.exe", "-lc", "ls"]);
// msys2 must use -lc: /etc/profile is what puts /usr/bin and /mingw64/bin on PATH.
assert.deepStrictEqual(buildArgv("msys2", "ls", paths), ["C:\\msys64\\usr\\bin\\bash.exe", "-lc", "ls"]);
assert.deepStrictEqual(buildArgv("wsl", "pwd", paths, undefined), ["C:\\Windows\\System32\\wsl.exe", "-e", "bash", "-lc", "pwd"]);
assert.deepStrictEqual(buildArgv("wsl", "pwd", paths, "Ubuntu"), ["C:\\Windows\\System32\\wsl.exe", "-d", "Ubuntu", "-e", "bash", "-lc", "pwd"]);
assert.throws(() => buildArgv("fish", "x", paths));

const env = buildEnv("gitbash", { DSH_WEB_URL: "http://127.0.0.1:3080" });
assert.strictEqual(env.DSH_WEB_URL, "http://127.0.0.1:3080");
assert.strictEqual(env.NO_COLOR, "1");
// msys2 selects the MINGW64 environment so /mingw64/bin (gcc, make) joins PATH.
assert.strictEqual(buildEnv("msys2", undefined).MSYSTEM, "MINGW64");
assert.strictEqual(buildEnv("msys2", { DSH_WEB_URL: "http://x" }).MSYSTEM, "MINGW64");
// An explicitly supplied MSYSTEM always wins.
assert.strictEqual(buildEnv("msys2", { MSYSTEM: "UCRT64" }).MSYSTEM, "UCRT64");
assert.strictEqual(buildEnv("msys2", { MSYSTEM: "CLANG64" }).MSYSTEM, "CLANG64");
// ...and the default never leaks into the other backends.
assert.strictEqual(buildEnv("gitbash", undefined).MSYSTEM, undefined);
assert.strictEqual(buildEnv("powershell", undefined).MSYSTEM, undefined);
// WSLENV is WSL's allow-list, so the host's value must be LAYERED ONTO, never
// rebuilt from dshEnv alone. The inherited value is passed explicitly so these
// assertions do not depend on the ambient environment (this host really has
// WSLENV set, Windows Terminal exports WT_SESSION:WT_PROFILE_ID:).
const INHERITED = "WT_SESSION:WT_PROFILE_ID:";
const wslEnv = buildEnv("wsl", { DSH_WEB_URL: "http://x", DSH_TEST: "1" }, INHERITED);
assert.ok(wslEnv.WSLENV!.includes("DSH_WEB_URL"), "dsh key listed: " + wslEnv.WSLENV);
assert.ok(wslEnv.WSLENV!.includes("DSH_TEST"), "dsh key listed: " + wslEnv.WSLENV);
assert.ok(wslEnv.WSLENV!.includes("WT_SESSION"), "inherited WSLENV entries preserved: " + wslEnv.WSLENV);
assert.ok(wslEnv.WSLENV!.includes("WT_PROFILE_ID"), "inherited WSLENV entries preserved: " + wslEnv.WSLENV);
assert.strictEqual(wslEnv.WSLENV, "WT_SESSION:WT_PROFILE_ID:DSH_WEB_URL:DSH_TEST", "layered, in order");
assert.ok(!wslEnv.WSLENV!.includes("::"), "no empty WSLENV entry from the inherited trailing colon: " + wslEnv.WSLENV);
assert.ok(!wslEnv.WSLENV!.endsWith(":"), "no trailing separator: " + wslEnv.WSLENV);
assert.ok(!wslEnv.WSLENV!.split(":").includes("WSLENV"), "WSLENV itself is never appended: " + wslEnv.WSLENV);
// An explicit caller-supplied WSLENV wins over the inherited one.
assert.strictEqual(buildEnv("wsl", { DSH_WEB_URL: "http://x", WSLENV: "CALLER_ONLY" }, INHERITED).WSLENV, "CALLER_ONLY:DSH_WEB_URL", "declared WSLENV wins");
assert.strictEqual(buildEnv("wsl", { WSLENV: "CALLER_ONLY" }, INHERITED).WSLENV, "CALLER_ONLY", "declared WSLENV alone is kept");
// No inherited value and no declared value -> exactly the DSH keys. An explicit
// `undefined` would re-trigger the default parameter (JS semantics: defaults fire
// on undefined), so opting out of inheritance means passing the empty string.
assert.strictEqual(buildEnv("wsl", { DSH_WEB_URL: "http://x" }, "").WSLENV, "DSH_WEB_URL", "empty inherited base");
assert.ok(buildEnv("wsl", { DSH_WEB_URL: "http://x" }).WSLENV!.includes("DSH_WEB_URL"), "default base is the ambient WSLENV");
assert.strictEqual(buildEnv("wsl", undefined, INHERITED).WSLENV, undefined, "no dsh keys -> WSLENV untouched");
// msys2 must not grow a WSLENV.
assert.strictEqual(buildEnv("msys2", { DSH_WEB_URL: "http://x" }, INHERITED).WSLENV, undefined, "WSLENV is wsl-only");

assert.strictEqual(renderResult({ stdout: { text: "hello", truncated: false }, stderr: { text: "", truncated: false }, exitCode: 0, signal: null, timedOut: false, timeoutMs: 1000 }), "hello");
assert.ok(renderResult({ stdout: { text: "out", truncated: false }, stderr: { text: "err", truncated: false }, exitCode: 3, signal: null, timedOut: false, timeoutMs: 1000 }).includes("[stderr]"));
assert.ok(renderResult({ stdout: { text: "out", truncated: false }, stderr: { text: "", truncated: false }, exitCode: 3, signal: null, timedOut: false, timeoutMs: 1000 }).includes("[exit code: 3]"));
assert.ok(renderResult({ stdout: { text: "", truncated: false }, stderr: { text: "", truncated: false }, exitCode: 0, signal: null, timedOut: true, timeoutMs: 5000 }).includes("[timed out after 5000ms]"));

const real = resolveAllPaths({}, process.env);
console.log("resolved paths:", JSON.stringify(real));
assert.ok(real.pwsh, "pwsh should resolve");
assert.ok(real.gitbash && real.gitbash.toLowerCase().includes("git"), "gitbash should resolve: " + real.gitbash);
assert.ok(real.wsl, "wsl should resolve");
// The msys2 backend must never resolve to msys2.exe: the console-allocating
// Cygwin launcher returns exit 0 with ZERO bytes on both streams under piped
// stdio, so every command would silently produce no output.
if (real.msys2 !== undefined) {
  assert.ok(real.msys2.toLowerCase().endsWith("bash.exe"), "msys2 must resolve to bash.exe, not msys2.exe: " + real.msys2);
  assert.ok(!real.msys2.toLowerCase().endsWith("msys2.exe"), "msys2.exe must never win resolution: " + real.msys2);
}

const cgb = candidateGitBashPaths({ ...process.env, PATH: "C:\\Windows\\System32;C:\\Program Files\\Git\\bin" });
assert.ok(!cgb.some((p) => p.toLowerCase().includes("system32")), "system32 bash excluded");

// candidateMsys2Paths: a real bash.exe always outranks the msys2.exe fallback.
const cmz = candidateMsys2Paths({ ...process.env, PATH: "C:\\msys64\\usr\\bin;C:\\msys64\\mingw64\\bin" });
assert.ok(cmz.length > 0, "msys2 candidates produced");
assert.ok(cmz[0].toLowerCase().endsWith("bash.exe"), "first msys2 candidate is a bash.exe: " + cmz[0]);
assert.ok(/usr[\\/]bin[\\/]bash\.exe$/i.test(cmz[0]), "first candidate is the usr\\bin\\bash.exe: " + cmz[0]);
const firstMsys2Exe = cmz.findIndex((p) => p.toLowerCase().endsWith("msys2.exe"));
const lastBashExe = cmz.reduce((acc, p, i) => (p.toLowerCase().endsWith("bash.exe") ? i : acc), -1);
assert.ok(firstMsys2Exe !== -1, "msys2.exe kept as last-resort fallback");
assert.ok(lastBashExe !== -1, "bash.exe candidates present");
assert.ok(lastBashExe < firstMsys2Exe, `every bash.exe must precede msys2.exe (lastBash=${lastBashExe}, firstExe=${firstMsys2Exe}): ${JSON.stringify(cmz)}`);
assert.ok(cmz.some((p) => /mingw64/i.test(p)), "MINGW64 PATH bash.exe entries are considered");

// Live smoke test: the ported backend must actually RETURN OUTPUT. A 0-byte
// stdout here is the msys2.exe dead end this port exists to avoid.
if (real.msys2 !== undefined && real.msys2.toLowerCase().endsWith("bash.exe")) {
  const smokeArgv = buildArgv("msys2", "echo MSYS2_OK; command -v gcc make bash; echo MSYSTEM=$MSYSTEM", real as never);
  const smoke = spawnSync(smokeArgv[0] as string, smokeArgv.slice(1) as string[], {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    env: { ...process.env, ...buildEnv("msys2", undefined) } as NodeJS.ProcessEnv,
    timeout: 30000
  });
  const smokeOut = smoke.stdout ?? "";
  console.log("msys2 smoke stdout:", JSON.stringify(smokeOut.trim()));
  assert.strictEqual(smoke.status, 0, "msys2 smoke command exits 0 (stderr: " + (smoke.stderr ?? "").trim() + ")");
  assert.ok(smokeOut.trim().length > 0, "msys2 smoke stdout must not be empty");
  assert.ok(smokeOut.includes("MSYS2_OK"), "msys2 smoke prints the marker");
  assert.ok(smokeOut.includes("MSYSTEM=MINGW64"), "msys2 env carries MSYSTEM=MINGW64");
  assert.ok(smokeOut.includes("/usr/bin/bash"), "login-shell PATH exposes /usr/bin: " + JSON.stringify(smokeOut));
  // gcc is only present when the MSYS2 install has the mingw64 toolchain; when
  // it resolves at all it must come from /mingw64/bin (i.e. MSYSTEM=MINGW64
  // took effect through /etc/profile).
  if (smokeOut.includes("gcc")) {
    assert.ok(smokeOut.includes("/mingw64/bin/gcc"), "gcc resolves under /mingw64/bin: " + JSON.stringify(smokeOut));
  } else {
    console.log("NOTE: no gcc in this MSYS2 install; skipping the /mingw64/bin/gcc assertion");
  }
} else {
  console.log("NOTE: msys2 backend not installed; skipping the live smoke assertion");
}

// candidatePwshPaths is exercised for parity with the JS baseline.
assert.ok(candidatePwshPaths({}).length > 0, "pwsh candidates produced");

validateArgs({ command: "ls", description: "list" });
assert.throws(() => validateArgs({ command: "  ", description: "x" }));
// shell is user-settings controlled: a stale shell arg must be tolerated
validateArgs({ command: "ls", description: "x", shell: "fish" });
assert.throws(() => validateArgs({ command: "ls", description: "x", timeoutMs: -5 }));

// rc.4 alignment: execution/replay tolerates an omitted description, but an
// explicit null / non-string / empty / whitespace value is still rejected.
assert.strictEqual(validateArgs({ command: "ls" }).description, undefined, "omitted description passes through as undefined");
for (const bad of [null, 42, "", "   "]) {
  assert.throws(() => validateArgs({ command: "ls", description: bad }), /invalid description/, `description ${JSON.stringify(bad)} is rejected`);
}

// ---- backend-aware tool description -----------------------------------------

// Every backend is covered by its own lead sentence. This list is derived from
// the runtime `SHELLS` export, NOT hand-written: a hand-written list is exactly
// how `niu` shipped in the union while its lead sentence was missing, and the
// resulting `undefined` reached the model's prompt as an empty string.
assert.deepStrictEqual(
  Object.keys(SHELL_DESCRIPTIONS).sort(),
  [...SHELLS].sort(),
  "SHELL_DESCRIPTIONS covers every backend in SHELLS"
);
// niu -> bash-flavored description, and it must NOT inherit the MSYS wording.
const niuDesc = toolDescription(true, "niu");
assert.ok(niuDesc.includes("is niu"), "niu names the active backend");
assert.ok(niuDesc.includes("Niubash niu -lc"), "niu lead mentions the niu -lc invocation: " + niuDesc);
assert.ok(niuDesc.includes("bash 5.3"), "niu lead names the bash version it implements");
assert.ok(niuDesc.includes("no MSYS emulation layer"), "niu lead states the absence of an MSYS layer");
assert.ok(niuDesc.includes("~/.niubashrc"), "niu lead names its startup file");
assert.ok(!niuDesc.includes("undefined"), "no backend leaves an undefined hole in the description");
assert.ok(niuDesc.includes("Niubash"), "niu lead names Niubash");
// 0.11.0: niu goes through the confine path (spec T2 decision record).
assert.ok(niuDesc.includes("wrap the niu argv through the host sandbox runner"), "niu description advertises the real confine path");

// gitbash -> bash-flavored description; the active backend is named up front.
const gitDesc = toolDescription(true, "gitbash");
assert.ok(gitDesc.includes("bash -lc"), "gitbash lead mentions bash -lc: " + gitDesc);
assert.ok(gitDesc.includes("POSIX syntax"), "gitbash lead mentions POSIX");
assert.ok(gitDesc.includes("The user's chosen default terminal (Settings -> General -> Default terminal) is gitbash"), "gitbash names the active backend");
assert.ok(gitDesc.includes("gitbash"), "gitbash sandbox paragraph names the backend");
// 0.11.0 contract: consent-first, honest enforcement (checklist R2.2), never a
// silent-passthrough claim and never a false confined claim.
assert.ok(gitDesc.includes("informed-consent approval"), "gitbash description advertises the one-time consent ask");
assert.ok(gitDesc.includes("runs UNCONFINED"), "gitbash description states unconfined honestly");
assert.ok(gitDesc.includes("gitbash-unconfined-consented"), "gitbash description names the enforcement value");

// msys2 -> MSYS2 bash-flavored description; the lead names bash -lc, not msys2.exe.
const msysDesc = toolDescription(true, "msys2");
assert.ok(msysDesc.includes("MSYS2 bash -lc"), "msys2 lead mentions MSYS2 bash -lc: " + msysDesc);
assert.ok(!msysDesc.includes("msys2.exe"), "msys2 lead never advertises the msys2.exe dead end");
assert.ok(msysDesc.includes("POSIX syntax"), "msys2 lead mentions POSIX");
assert.ok(msysDesc.includes("is msys2"), "msys2 names the active backend");
assert.ok(msysDesc.includes("MSYS2"), "msys2 description names MSYS2 in the sandbox sentence");

// powershell -> PowerShell-flavored description.
const psDesc = toolDescription(true, "powershell");
assert.ok(psDesc.includes("pwsh -NoLogo -NoProfile -NonInteractive -Command"), "powershell lead mentions pwsh argv");
assert.ok(psDesc.includes("PowerShell syntax"), "powershell lead mentions PowerShell");
assert.ok(psDesc.includes("is powershell"), "powershell names the active backend");

// wsl -> Linux-bash-flavored description.
const wslDesc = toolDescription(true, "wsl");
assert.ok(wslDesc.includes("wsl [-d <distro>] -e bash -lc"), "wsl lead mentions wsl argv");
assert.ok(wslDesc.includes("/mnt/"), "wsl lead mentions /mnt/ paths");
assert.ok(wslDesc.includes("is wsl"), "wsl names the active backend");

// Shared tail: fresh shell, exit codes, background controls, and a sandbox
// sentence that matches the backend's ACTUAL enforcement path (R3 consistency —
// the pre-0.11 blanket "runs under the DSH sandbox" was false for wsl/cygwin).
for (const desc of [gitDesc, msysDesc, psDesc, wslDesc]) {
  assert.ok(desc.includes("spawns a fresh shell"), "shared fresh-shell tail");
  assert.ok(desc.includes("[exit code: N]"), "shared exit-code tail");
  assert.ok(desc.includes("run_in_background: true"), "background advertised when enabled");
  assert.ok(desc.includes("DSH sandbox"), "sandbox named in every description");
}
assert.ok(psDesc.includes("under the DSH sandbox"), "powershell confined path stated");
assert.ok(wslDesc.includes("outside the DSH sandbox") && wslDesc.includes("wsl-isolation"), "wsl states VM isolation honestly");
assert.ok(!gitDesc.includes("fail-closed"), "gitbash does not falsely claim ACL enforcement");
assert.ok(!toolDescription(false, "gitbash").includes("run_in_background"), "background hidden when disabled");

// Unknown backend falls back to the default lead without throwing.
assert.ok(toolDescription(true, "fish").includes("is powershell"), "unknown backend falls back to default");

// ---- the seam modules shared with the browser half ---------------------------
// confine-spawn.ts is the ONE confine entry (T2/T5): the assertions below pin the
// dispatch order, because a silent bypass of the sandbox boundary is the failure
// the module exists to prevent.
import { CYGWIN_SHELLS, confineSpawn, resolveCallPolicy } from "../lib/confine-spawn.js";
import { SandboxUnavailableError } from "../lib/dsh.js";
import { setTranslator, tr } from "../lib/browser-i18n.js";
import { dictionaries, fallbackDict } from "../lib/locales.js";
import { createUiSpawner, detectBackend } from "../lib/webterminals/pty.js";
import type { ShellId } from "../lib/shell-id.js";

const noSeams = { get: () => undefined } as never;
assert.deepStrictEqual(
  resolveCallPolicy(noSeams, {} as never),
  { mode: "danger-full-access" },
  "a composition with no sandbox policy answers honestly unconfined",
);
const policySeam = {
  resolve: (scope: { session?: unknown }) => ({
    mode: "workspace-write",
    ...(scope.session === undefined ? {} : { sessionId: "s1" }),
  }),
};
const ctxWithPolicy = { get: (key: string) => (key === "sandboxPolicy" ? policySeam : undefined) } as never;
assert.deepStrictEqual(
  resolveCallPolicy(ctxWithPolicy, { agent: { session: { header: { cwd: "/work" } } } } as never),
  { mode: "workspace-write", sessionId: "s1" },
  "the session is handed to the host policy seam",
);
assert.deepStrictEqual(resolveCallPolicy(ctxWithPolicy, {} as never), { mode: "workspace-write" }, "no agent means no session scope");

assert.ok(
  CYGWIN_SHELLS.has("gitbash") && CYGWIN_SHELLS.has("msys2") && !CYGWIN_SHELLS.has("powershell"),
  "the consent set is the Cygwin family only",
);

const untouched = await confineSpawn(noSeams, ["pwsh", "-c", "echo"], { mode: "danger-full-access" }, "powershell");
assert.deepStrictEqual(untouched.argv, ["pwsh", "-c", "echo"], "danger-full-access leaves argv untouched");
assert.deepStrictEqual(untouched.sandbox, { mode: "danger-full-access", enforcement: "unconfined" }, "and reports itself unconfined");

const wsl = await confineSpawn(noSeams, ["wsl", "-e", "bash"], { mode: "read-only" }, "wsl");
assert.deepStrictEqual(
  wsl.sandbox,
  { mode: "read-only", enforcement: "wsl-isolation" },
  "wsl's VM isolation IS the sandbox: unchanged argv, honest facts",
);

await assert.rejects(
  () => confineSpawn(noSeams, ["bash"], { mode: "read-only" }, "gitbash"),
  /no consent channel is wired/,
  "a Cygwin shell never passes silently: without a consent channel it refuses",
);

{
  const asks: string[] = [];
  const cygwin = await confineSpawn(noSeams, ["bash"], { mode: "read-only" }, "msys2", undefined, async (shell: string) => {
    asks.push(shell);
  });
  assert.deepStrictEqual(asks, ["msys2"], "consent is asked once, for the shell being spawned");
  assert.deepStrictEqual(
    cygwin.sandbox,
    { mode: "read-only", enforcement: "msys2-unconfined-consented" },
    "a consented Cygwin run is labelled as such, never as enforced",
  );
}

await assert.rejects(
  () => confineSpawn(noSeams, ["pwsh"], { mode: "read-only" }, "powershell"),
  (error: unknown) => error instanceof SandboxUnavailableError,
  "confining without a provider fails closed instead of spawning unconfined",
);

{
  const seen: Array<{ argv: string[]; mode: string }> = [];
  const ctxWithSandbox = {
    get: (key: string) =>
      key === "sandbox"
        ? {
            confine: async (argv: string[], policy: { mode: string }) => {
              seen.push({ argv, mode: policy.mode });
              return { argv: ["sandbox-runner", ...argv], enforcement: "acl", denialSignatures: ["Access is denied."] };
            },
          }
        : undefined,
  } as never;
  const confined = await confineSpawn(ctxWithSandbox, ["pwsh", "-c", "dir"], { mode: "read-only" }, "powershell");
  assert.deepStrictEqual(seen, [{ argv: ["pwsh", "-c", "dir"], mode: "read-only" }], "the enforcing path awaits the host seam");
  assert.deepStrictEqual(confined.argv, ["sandbox-runner", "pwsh", "-c", "dir"], "the confined argv is what the caller spawns");
  assert.deepStrictEqual(
    confined.sandbox,
    { mode: "read-only", enforcement: "acl", denialSignatures: ["Access is denied."] },
    "denial signatures are carried into the result",
  );
}

// shell-id.ts is type-only; this pins the six ids both halves name, so an id added
// on one side alone goes red here.
const SHELL_IDS: ShellId[] = ["powershell", "gitbash", "msys2", "wsl", "niu", "cmd"];
assert.deepStrictEqual(SHELL_IDS, [...SHELLS], "shell-id names the same six backends SHELLS builds");

// locales.ts: one complete dictionary per registered language, and the no-bind
// fallback is the Chinese one (0.1.0/0.1.1 hosts expose no locale.bind at all).
const LANG_KEYS = ["zh", "en", "ja", "ko", "fr", "de", "it", "ru", "es", "pt"];
assert.deepStrictEqual(Object.keys(dictionaries), LANG_KEYS, "one dictionary per registered host language");
const zhKeys = Object.keys(dictionaries.zh!).sort();
for (const lang of LANG_KEYS) {
  assert.deepStrictEqual(Object.keys(dictionaries[lang]!).sort(), zhKeys, lang + " carries exactly the zh key set");
}
assert.deepStrictEqual(fallbackDict, dictionaries.zh, "the fallback IS the zh dictionary");

// browser-i18n.ts: tr starts on the fallback, then calls whatever the host bound.
// One process per suite, so installing a translator here cannot leak into client.ts.
assert.strictEqual(tr("tab.new"), dictionaries.zh!["tab.new"], "before binding, tr answers from the zh fallback");
assert.strictEqual(tr("no.such.key"), "no.such.key", "an unknown key falls back to the key itself");
setTranslator((key: string, params?: Record<string, string | number>) => key + "/" + String(params?.count ?? 0));
assert.strictEqual(tr("tab.limit", { count: 6 }), "tab.limit/6", "the host-bound translator is what tr calls");
setTranslator((key: string) => "default:" + key);
assert.strictEqual(tr("tab.new"), "default:tab.new", "a second bind replaces the first");

// pty.ts: which allocator a deployment gets, and that a missing backend refuses
// instead of handing the registry a dead terminal.
assert.strictEqual(detectBackend({ platform: "win32", seam: undefined }), "node-pty", "win32 goes direct: the seam inspector is POSIX-only");
assert.strictEqual(detectBackend({ platform: "linux", seam: undefined }), undefined, "no seam outside win32 means no backend, so the browser hears no-pty-backend");
assert.strictEqual(
  detectBackend({ platform: "linux", seam: { spawnTerminal: async () => Promise.reject(new Error("unused")) } }),
  "seam",
  "a composed seam is the POSIX allocator",
);
assert.throws(() => createUiSpawner({ platform: "linux", seam: undefined }), /no PTY backend/, "createUiSpawner refuses when detection found nothing");

const seamSpecs: Array<Record<string, unknown>> = [];
const seamSpawner = createUiSpawner({
  platform: "linux",
  seam: {
    spawnTerminal: async (spec) => {
      seamSpecs.push(spec as unknown as Record<string, unknown>);
      return { pid: 7, output: { on() {} } as never, done: Promise.resolve({ exitCode: 0 }), write() {}, terminate() {} };
    },
  },
});
assert.strictEqual(seamSpawner.backend, "seam", "the seam spawner names its backend");
const seamHandle = await seamSpawner.spawn({ argv: ["bash", "-lc", "ls"], cwd: "/work", env: { TERM: "xterm-256color" }, rows: 24, cols: 80 } as never);
assert.strictEqual(seamHandle.pid, 7, "the seam's handle is returned to the registry");
assert.strictEqual(seamSpecs[0]!.terminalType, "xterm-256color", "the seam is told the emulator style (UI_PTY_STYLE, not the tool style)");
assert.strictEqual(seamSpecs[0]!.graceMs, 5000, "and the default TERM->SIGKILL grace");

console.log("ALL UNIT TESTS PASSED");
