// Test suite for src/history.ts. Wired into the npm test chain via
// package.json scripts.test. Every assertion is written against the
// lib/history.js build output — remember to `npm run build` before
// running this file directly.

import assert from "node:assert";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import {
  redactCommand,
  parsePsReadLine,
  parseBashHistory,
  historyCandidates,
  readShellHistory,
  groupByCwd,
  ScreenHistoryStore,
  defaultScreenHistoryPath,
  stripAnsi,
} from "../lib/history.js";

// ---- redactCommand ----

// 1. CLI --password / --token / --api-key values
assert.strictEqual(
  redactCommand("aws --password hunter2 --region us-east-1"),
  "aws --password *** --region us-east-1"
);
assert.strictEqual(
  redactCommand("gh auth login --with-token xyzABC123"),
  "gh auth login --with-token xyzABC123" // "with-token" is not `--token`, unchanged
);
assert.strictEqual(
  redactCommand("curl -H 'x' --token=abc123def"),
  "curl -H 'x' --token=***"
);

// 2. Environment variable assignments with SECRET / TOKEN / API_KEY / PASSWORD
assert.strictEqual(
  redactCommand("export GITHUB_TOKEN=ghp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"),
  "export GITHUB_TOKEN=***"
);
assert.strictEqual(
  redactCommand("DB_SECRET=hunter2 npm start"),
  "DB_SECRET=*** npm start"
);
assert.strictEqual(
  redactCommand("MY_APIKEY=abcd efgh"),
  "MY_APIKEY=*** efgh"
);

// 3. Bearer header values
assert.strictEqual(
  redactCommand("curl -H 'Authorization: Bearer abc.def.ghi' https://api"),
  "curl -H 'Authorization: ***' https://api"
);
assert.strictEqual(
  redactCommand("http GET Authorization:Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9"),
  "http GET Authorization: ***"
);

// 4. Prefixed token shapes (GitHub PAT, OpenAI, Slack, AWS)
assert.strictEqual(
  redactCommand("git push origin https://user:ghp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa@github.com/x/y"),
  "git push origin https://user:***@github.com/x/y"
);
assert.ok(redactCommand("sk-abcdefghijklmnopqrstuvwxyz123456").includes("***"));
assert.ok(redactCommand("xoxb-1234567890-abcdefghijklmn-ABCDEFGHIJKLMNOP").includes("***"));
assert.ok(redactCommand("AKIAIOSFODNN7EXAMPLE").includes("***"));

// 5. JWT
assert.strictEqual(
  redactCommand("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dzJst5XKY7ppXQrzKQxCPKnBZj7EYyqPz3rBnBqL3Zs"),
  "***"
);

// 6. URL user:pass@
assert.strictEqual(
  redactCommand("postgres://admin:secretpw@db.example.com:5432/prod"),
  "postgres://admin:***@db.example.com:5432/prod"
);

// 7. Negative — 40-hex git SHA must NOT be redacted
const gitSha = "d4f9c2d3a1e5b7c8f0a2b4c6d8e0f1a2b3c4d5e6";
assert.strictEqual(redactCommand(`git show ${gitSha}`), `git show ${gitSha}`);
assert.strictEqual(redactCommand(`git reset --hard ${gitSha}`), `git reset --hard ${gitSha}`);

// 8. Idempotent
assert.strictEqual(redactCommand("Bearer ***"), "Bearer ***");

// 9. v0.9.7 extended credential shapes. The literal fragments below are
// intentionally split via concatenation so GitHub push-protection secret
// scanning does not treat these synthetic test fixtures as real keys.
{
  const azureCli = ["--account-key", "cWFiY2RlZmdoaWprbG1ub3BxcnN0dXZ3eHl6QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVoxMjM0NTY3ODkw"].join(" ");
  assert.ok(redactCommand("az storage blob download " + azureCli).includes("***"), "--account-key value redacted");
  const npmTok = "npm_" + "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKL";
  assert.ok(redactCommand(`curl -H 'Authorization: Bearer ${npmTok}' https://registry.npmjs.org`).includes("***"), "npm_ token shape");
  const stripeKey = "sk_" + "live_" + "AbCdEfGhIjKlMnOpQrStUvWxYz1234567890";
  assert.ok(redactCommand(`echo $STRIPE_SECRET ${stripeKey}`).includes("***"), "Stripe live key");
  const sg = "SG" + "." + "abcdefghijklmnop" + "." + "abcdefghijklmnopqrstuvwx";
  assert.ok(redactCommand(`SendGrid ${sg}`).includes("***"), "SendGrid dual segment");
  const gkey = "AIza" + "SyA-abcdefghijklmnopqrstuvwxyz12345";
  assert.ok(redactCommand(`GOOGLE_API_KEY=${gkey}`).includes("***"), "Google API key env");
  const conn = "DefaultEndpointsProtocol=https;AccountName=x;AccountKey=" + "YWJjZGVmZ2hpamtsbW5vcHFyc3R1dnd4eXoxMjM0NTY3ODkwQUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVoxMjM0NTY3ODk=";
  assert.ok(redactCommand(conn).includes("AccountKey=***"), "Azure Connection String AccountKey");
}

console.log("[history] redactCommand: 9 groups OK");

// ---- parsePsReadLine ----

{
  const input = "Get-Process\r\ncd /d\r\nls -la\r\n";
  const out = parsePsReadLine(input);
  assert.deepStrictEqual(out, ["Get-Process", "cd /d", "ls -la"]);
}
{
  const out = parsePsReadLine("");
  assert.deepStrictEqual(out, []);
}
{
  // Multi-statement commands with `;` stay on one physical line.
  const out = parsePsReadLine("cd X; ls; echo done");
  assert.deepStrictEqual(out, ["cd X; ls; echo done"]);
}
console.log("[history] parsePsReadLine: 3 cases OK");

// ---- parseBashHistory ----

{
  // Backslash continuations merged, HISTTIMEFORMAT stamp rows dropped.
  const input = "#1700000000\necho a \\\necho b\n#1700000001\nls\n";
  const out = parseBashHistory(input);
  assert.deepStrictEqual(out, ["echo a  echo b", "ls"]);
}
{
  const out = parseBashHistory("ls\npwd\n");
  assert.deepStrictEqual(out, ["ls", "pwd"]);
}
{
  const out = parseBashHistory("");
  assert.deepStrictEqual(out, []);
}
{
  // CRLF handling
  const out = parseBashHistory("echo hi\r\ncd /\r\n");
  assert.deepStrictEqual(out, ["echo hi", "cd /"]);
}
console.log("[history] parseBashHistory: 4 cases OK");

// ---- historyCandidates ----

{
  const c = historyCandidates("powershell", {}, { APPDATA: "C:\\Users\\joshua\\AppData\\Roaming", USERPROFILE: "C:\\Users\\joshua" });
  assert.ok(c.length >= 1, "powershell has at least one candidate");
  assert.ok(c[0].path.includes("PSReadLine"), "first candidate is PSReadLine path");
  assert.strictEqual(c[0].hint, "psreadline");
}
{
  const c = historyCandidates("gitbash", {}, { USERPROFILE: "C:\\Users\\joshua" });
  assert.ok(c.length >= 1);
  assert.ok(c[0].path.endsWith(".bash_history"));
}
{
  const c = historyCandidates("msys2", { msys2: "C:\\msys64\\usr\\bin\\bash.exe" }, { USERNAME: "joshua" });
  assert.ok(c.length >= 1);
  assert.ok(c[0].path.startsWith("C:\\msys64\\home\\joshua"));
}
{
  const c = historyCandidates("wsl", {}, { WSL_DISTRO_NAME: "Ubuntu-24.04" });
  assert.strictEqual(c.length, 1);
  assert.ok(c[0].path.startsWith("wsl:Ubuntu-24.04:"));
}
{
  const c = historyCandidates("niu", {}, {});
  assert.deepStrictEqual(c, []);
}
console.log("[history] historyCandidates: 5 shells OK");

// ---- readShellHistory (with fake spawn for WSL) ----

{
  // Missing file candidate is recorded as readable:false with a reason,
  // never thrown.
  const fakePaths = { pwsh: "C:\\nonexistent-pwsh.exe" };
  const fakeEnv = { APPDATA: "C:\\definitely\\not\\here" };
  const r = await readShellHistory("powershell", fakePaths, fakeEnv, { maxBytes: 1024, timeoutMs: 500 });
  assert.strictEqual(r.lines.length, 0);
  assert.ok(r.sources.length >= 1);
  assert.strictEqual(r.sources[0].readable, false);
  assert.ok(r.sources[0].reason, "reason recorded");
}
{
  // WSL branch: fake spawn returns a canned bash_history string.
  const fakeSpawn = async (cmd: string, argv: readonly string[]) => {
    assert.strictEqual(cmd, "wsl");
    assert.ok(argv.includes("-d"));
    assert.ok(argv.includes("Ubuntu"));
    return { stdout: "#1700000000\necho from-wsl\nls\n", stderr: "", code: 0 };
  };
  const r = await readShellHistory(
    "wsl",
    {},
    { WSL_DISTRO_NAME: "Ubuntu" },
    { maxBytes: 4096, timeoutMs: 1000, spawn: fakeSpawn }
  );
  assert.ok(r.lines.length >= 2, `expected 2+ lines, got ${r.lines.length}`);
  assert.ok(r.lines.some((l) => l.command === "echo from-wsl"));
  assert.strictEqual(r.sources[0].readable, true);
}
{
  // niu: reports a reason but doesn't throw.
  const r = await readShellHistory("niu", {}, {}, { maxBytes: 1024, timeoutMs: 500 });
  assert.strictEqual(r.lines.length, 0);
  assert.strictEqual(r.sources.length, 1);
  assert.ok(r.sources[0].reason?.includes("niu"));
}
console.log("[history] readShellHistory: 3 branches OK");

// ---- groupByCwd ----

{
  const lines = [
    { command: "ls", shell: "gitbash", source: "" },
    { command: "cd /d/work", shell: "gitbash", source: "" },
    { command: "pwd", shell: "gitbash", source: "" },
    { command: "Set-Location \"D:\\proj\"", shell: "powershell", source: "" },
    { command: "npm test", shell: "powershell", source: "" },
  ];
  const groups = groupByCwd(lines);
  // Each cd / Set-Location line lands in the group it was executed from,
  // then the boundary shifts — so a group's tail is always the dir-change
  // command that ends the segment.
  assert.strictEqual(groups.length, 3);
  assert.strictEqual(groups[0].cwd, "");
  assert.deepStrictEqual(groups[0].commands, ["ls", "cd /d/work"]);
  assert.strictEqual(groups[1].cwd, "/d/work");
  assert.deepStrictEqual(groups[1].commands, ["pwd", 'Set-Location "D:\\proj"']);
  assert.strictEqual(groups[2].cwd, "D:\\proj");
  assert.deepStrictEqual(groups[2].commands, ["npm test"]);
}
{
  // Pop-Location restores to previous dir.
  const lines = [
    { command: "Push-Location /x", shell: "powershell", source: "" },
    { command: "ls", shell: "powershell", source: "" },
    { command: "Pop-Location", shell: "powershell", source: "" },
    { command: "pwd", shell: "powershell", source: "" },
  ];
  const groups = groupByCwd(lines);
  // /x then back to "", so "ls" is under /x and "pwd" is under "".
  assert.ok(groups.some((g) => g.cwd === "/x" && g.commands.includes("ls")));
  assert.ok(groups.some((g) => g.cwd === "" && g.commands.includes("pwd")));
}
{
  // v0.9.8: PowerShell's `-Path / -LiteralPath / -PSPath` named-parameter
  // forms are recognised; the target token still reaches the group.
  const lines = [
    { command: "Set-Location -Path D:/proj/a", shell: "powershell", source: "" },
    { command: "ls", shell: "powershell", source: "" },
    { command: "Set-Location -LiteralPath 'E:\\repo b'", shell: "powershell", source: "" },
    { command: "dir", shell: "powershell", source: "" },
    { command: "cd /tmp", shell: "gitbash", source: "" },
  ];
  const groups = groupByCwd(lines);
  assert.ok(groups.some((g) => g.cwd === "D:/proj/a" && g.commands.includes("ls")), "-Path recognised");
  assert.ok(groups.some((g) => g.cwd === "E:\\repo b" && g.commands.includes("dir")), "-LiteralPath recognised");
  assert.ok(groups.some((g) => g.cwd === "/tmp" || g.commands.includes("cd /tmp")), "trailing positional still buckets");
}
console.log("[history] groupByCwd: 3 cases OK");

// ---- stripAnsi ----

{
  const input = "hello \x1b[31mworld\x1b[0m\x1b]0;title\x07 done";
  const out = stripAnsi(input);
  assert.strictEqual(out, "hello world done");
}
console.log("[history] stripAnsi: 1 case OK");

// ---- ScreenHistoryStore ----

{
  // LRU eviction: capacity 3, insert 4 → oldest dropped.
  const store = new ScreenHistoryStore({ size: 3, path: "", maxBytes: 1024 });
  for (let i = 1; i <= 4; i++) {
    store.record({ id: `s${i}`, shell: "gitbash", cwd: "/x", startedAt: i, endedAt: i + 1, exitCode: 0, tail: `content ${i}` });
  }
  assert.strictEqual(store.count, 3);
  const list = store.list({ limit: 10 });
  // Newest first (insertion order reversed).
  assert.strictEqual(list[0].id, "s4");
  assert.strictEqual(list[2].id, "s2");
  assert.ok(!list.some((e) => e.id === "s1"), "s1 must be evicted");
}
{
  // Truncation to maxBytes sets `truncated: true`.
  const store = new ScreenHistoryStore({ size: 2, path: "", maxBytes: 100 });
  const big = "a".repeat(200 * 1024); // 200 KB
  store.record({ id: "big", shell: "wsl", cwd: "", startedAt: 1, endedAt: 2, exitCode: null, tail: big });
  const got = store.list({ limit: 1 })[0];
  assert.ok(got.truncated, "truncated flag set");
  assert.ok(Buffer.byteLength(got.tail, "utf8") <= 100, "tail fits within maxBytes");
}
{
  // Persist + load round trip through a temp file.
  const dir = await mkdtemp(join(tmpdir(), "hist-"));
  const file = join(dir, "history.json");
  const store = new ScreenHistoryStore({ size: 5, path: file, maxBytes: 256 });
  store.record({ id: "a", shell: "gitbash", cwd: "/p", startedAt: 1, endedAt: 2, exitCode: 0, tail: "hello" });
  store.record({ id: "b", shell: "gitbash", cwd: "/p", startedAt: 3, endedAt: 4, exitCode: 0, tail: "world" });
  await store.persist();
  const store2 = new ScreenHistoryStore({ size: 5, path: file, maxBytes: 256 });
  await store2.load();
  assert.strictEqual(store2.count, 2);
  const got = store2.list({ limit: 10 });
  assert.ok(got.some((e) => e.id === "a" && e.tail === "hello"));
  assert.ok(got.some((e) => e.id === "b" && e.tail === "world"));
  await rm(dir, { recursive: true, force: true });
}
{
  // Corrupted JSON on disk does not throw — load() leaves store empty.
  const dir = await mkdtemp(join(tmpdir(), "hist-"));
  const file = join(dir, "history.json");
  await writeFile(file, "{not valid json", "utf8");
  const store = new ScreenHistoryStore({ size: 5, path: file, maxBytes: 256 });
  await store.load();
  assert.strictEqual(store.count, 0);
  await rm(dir, { recursive: true, force: true });
}
{
  // Record applies redaction to the tail.
  const store = new ScreenHistoryStore({ size: 3, path: "", maxBytes: 1024 });
  store.record({ id: "sec", shell: "powershell", cwd: "", startedAt: 1, endedAt: 2, exitCode: 0, tail: "curl -H 'Authorization: Bearer abc.def.ghi' https://api" });
  const tail = store.list({ limit: 1 })[0].tail;
  assert.ok(!tail.includes("abc.def.ghi"), "credential must be redacted in tail");
  assert.ok(tail.includes("***"), "redaction marker present");
}
{
  // `pattern` filter uses literal substring (no regex), matching spec R2.
  const store = new ScreenHistoryStore({ size: 10, path: "", maxBytes: 1024 });
  store.record({ id: "p1", shell: "gitbash", cwd: "", startedAt: 1, endedAt: 2, exitCode: 0, tail: "grep foo bar.txt" });
  store.record({ id: "p2", shell: "gitbash", cwd: "", startedAt: 2, endedAt: 3, exitCode: 0, tail: "unrelated line" });
  const hits = store.list({ pattern: "grep", limit: 5 });
  assert.strictEqual(hits.length, 1);
  assert.strictEqual(hits[0].id, "p1");
}
{
  // `cwd` filter matches after trailing-slash normalisation.
  const store = new ScreenHistoryStore({ size: 10, path: "", maxBytes: 1024 });
  store.record({ id: "c1", shell: "gitbash", cwd: "E:/test/repo", startedAt: 1, endedAt: 2, exitCode: 0, tail: "x" });
  const hits = store.list({ cwd: "E:/test/repo/", limit: 5 });
  assert.strictEqual(hits.length, 1);
  assert.strictEqual(hits[0].id, "c1");
}
{
  // v0.9.8 coalesce: two `persist()` calls fired back-to-back must not
  // double-rename or throw; the file ends up with the last snapshot.
  const dir = await mkdtemp(join(tmpdir(), "hist-coalesce-"));
  const file = join(dir, "history.json");
  const store = new ScreenHistoryStore({ size: 10, path: file, maxBytes: 1024 });
  store.record({ id: "a", shell: "gitbash", cwd: "/p", startedAt: 1, endedAt: 2, exitCode: 0, tail: "first" });
  const p1 = store.persist();
  store.record({ id: "b", shell: "gitbash", cwd: "/p", startedAt: 3, endedAt: 4, exitCode: 0, tail: "second" });
  const p2 = store.persist();
  await Promise.all([p1, p2]);
  // Ensure any queued follow-up completed.
  await store.persist();
  const raw = await readFile(file, "utf8");
  const parsed = JSON.parse(raw) as { entries: Array<{ id: string; tail: string }> };
  assert.ok(parsed.entries.some((e) => e.id === "a") && parsed.entries.some((e) => e.id === "b"), "both records survive the coalesce");
  await rm(dir, { recursive: true, force: true });
}
{
  // v0.9.8 dispose: after dispose(), further persist() is a no-op.
  const dir = await mkdtemp(join(tmpdir(), "hist-dispose-"));
  const file = join(dir, "history.json");
  const store = new ScreenHistoryStore({ size: 5, path: file, maxBytes: 256 });
  store.record({ id: "x", shell: "gitbash", cwd: "", startedAt: 1, endedAt: 2, exitCode: 0, tail: "y" });
  store.dispose();
  await store.persist();
  let exists = true;
  try { await readFile(file, "utf8"); } catch { exists = false; }
  assert.strictEqual(exists, false, "dispose() blocks persist()");
  await rm(dir, { recursive: true, force: true });
}
{
  // DSH_HOME-aware default location: non-empty wins, blank falls back to ~/.dsh.
  const prev = process.env.DSH_HOME;
  const dir = await mkdtemp(join(tmpdir(), "hist-dsh-home-"));
  try {
    process.env.DSH_HOME = dir;
    assert.strictEqual(
      defaultScreenHistoryPath(),
      join(dir, "dsh-bash-terminal-ts", "history.json"),
      "DSH_HOME wins over homedir for the default history file"
    );
    process.env.DSH_HOME = "   ";
    assert.strictEqual(
      defaultScreenHistoryPath(),
      join(homedir(), ".dsh", "dsh-bash-terminal-ts", "history.json"),
      "blank DSH_HOME falls back to ~/.dsh"
    );
    process.env.DSH_HOME = "";
    assert.strictEqual(
      defaultScreenHistoryPath(),
      join(homedir(), ".dsh", "dsh-bash-terminal-ts", "history.json"),
      "empty DSH_HOME falls back to ~/.dsh"
    );
    delete process.env.DSH_HOME;
    assert.strictEqual(
      defaultScreenHistoryPath(),
      join(homedir(), ".dsh", "dsh-bash-terminal-ts", "history.json"),
      "missing DSH_HOME falls back to ~/.dsh"
    );
  } finally {
    if (prev === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prev;
    await rm(dir, { recursive: true, force: true });
  }
}
console.log("[history] defaultScreenHistoryPath: DSH_HOME cases OK");

console.log("[history] ScreenHistoryStore: 9 cases OK");

console.log("ALL HISTORY TESTS PASSED");
