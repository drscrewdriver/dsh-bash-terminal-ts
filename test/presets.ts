// Guardrail for the shipped Agent Preset templates (`agent-presets/*/`).
//
// Distributing presets means the same persona text is copied into six variants,
// so one stale reference in a shared line ships six times. Two such references
// were live at once and neither was caught by any test:
//
//   1. `{{cwd}}` — the host stopped registering this prompt variable in
//      0.2.1-alpha.2. Interpolation is strict, so a single leftover raises
//      `unknown prompt variable "{{cwd}}"` and the WHOLE preset is refused
//      (the panel shows a red "load failed" card). The working directory now
//      comes from the host runtime context, so nothing is lost by removing it.
//   2. retired host packages — the old workflow family, the removed list-agents
//      subpath and agent-tool-presentation. A preset that still names one installs
//      but cannot resolve (or mounts a row the current host no longer has).
//
// This file is a zero-dependency text scan on purpose: the repo has no `yaml`
// dependency, and a raw scan can also see comments — which is exactly where the
// misleading "`{{cwd}}` resolves from the workspace" line lived and kept the bug
// alive. Keep it that way: do not "improve" it into a parsed-YAML check.

import assert from "node:assert";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PRESETS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "agent-presets");

/** Prompt variables the current host registers. Anything else refuses the preset. */
const ALLOWED_PROMPT_VARS = ["model", "provider"];

/** Packages that were renamed or removed; naming one installs a preset that cannot load. */
const RETIRED_PACKAGES = [
  "@deepseek-ai/dsh-workflow-worker-thread",
  "@deepseek-ai/dsh-workflow-ptc",
  "@deepseek-ai/dsh-tool-workflow",
  "@deepseek-ai/dsh-tool-ralph",
  "@deepseek-ai/dsh-tool-subagent-control/list-agents",
  "@deepseek-ai/dsh-agent-tool-presentation",
];

/** Old row ids / isolation keys / engine names that current hosts no longer expose. */
const RETIRED_ROW_TOKENS = [
  "workflowEngine",
  "workflow-ptc",
  "tool-workflow",
  "tool-ralph",
  "tool-subagent-list-agents",
  "tool-presentation",
];

/** The opt-in PTC template uses the current registry-projection row. */
const PTC_PACKAGE = "@deepseek-ai/dsh-tool-registry-ptc";

const VAR_RE = /\{\{\s*([A-Za-z_][\w-]*)\s*\}\}/g;

function templates(): string[] {
  return readdirSync(PRESETS_DIR)
    .filter((name) => name.startsWith("standard-"))
    .map((name) => join(PRESETS_DIR, name, "agent.cordis.yml"))
    .filter((file) => {
      try {
        return statSync(file).isFile();
      } catch {
        return false;
      }
    });
}

const files = templates();
assert.ok(files.length >= 6, `expected at least six preset templates, found ${files.length}`);
let ptcTemplates = 0;

for (const file of files) {
  const label = file.slice(PRESETS_DIR.length + 1).replace(/[\\/]agent\.cordis\.yml$/, "");
  const text = readFileSync(file, "utf8");

  // 1. Only variables the host still registers. An unregistered one is not a
  //    degraded render — it throws during assembly and the preset never loads.
  const used = [...new Set([...text.matchAll(VAR_RE)].map((m) => m[1]!))].sort();
  const unknown = used.filter((name) => !ALLOWED_PROMPT_VARS.includes(name));
  assert.deepStrictEqual(
    unknown,
    [],
    `${label}: uses prompt variables the host does not register (${unknown.join(", ")}); allowed: ${ALLOWED_PROMPT_VARS.join(", ")}`,
  );

  // 2. `{{cwd}}` gets its own assertion so the failure names the actual defect
  //    even if the allowlist above is ever widened by mistake.
  assert.ok(
    !/\{\{\s*cwd\s*\}\}/.test(text),
    `${label}: references the removed {{cwd}} prompt variable — the whole preset will fail to load`,
  );

  // 3. No retired package names/rows; the PTC template uses tool-registry-ptc.
  for (const retired of RETIRED_PACKAGES) {
    assert.ok(
      !text.includes(retired),
      `${label}: still names the retired package ${retired} — the installed preset cannot resolve it`,
    );
  }
  for (const token of RETIRED_ROW_TOKENS) {
    assert.ok(
      !text.includes(token),
      `${label}: still contains retired row/token ${token} — the current host does not provide it`,
    );
  }
  if (label.startsWith("standard-ptc-")) {
    ptcTemplates += 1;
    assert.ok(text.includes("- id: tool-registry-ptc"), `${label}: PTC template must name the tool-registry-ptc row`);
    assert.ok(text.includes(PTC_PACKAGE), `${label}: PTC template is missing ${PTC_PACKAGE}`);
  } else {
    assert.ok(
      !text.includes("tool-registry-ptc"),
      `${label}: only the opt-in PTC template may mount tool-registry-ptc`,
    );
  }

  // 4. Every plugin row names a resolvable package. This catches a hand-edited
  //    `name:` that lost its scope or was deleted outright.
  const rows = text.split(/\r?\n/);
  rows.forEach((line, index) => {
    const match = /^\s*name:\s*(.+?)\s*$/.exec(line);
    if (!match) return;
    const value = match[1]!.replace(/^['"]|['"]$/g, "");
    // Only plugin names are scoped this way; `name:` under other keys does not
    // exist in these templates, so a bare value here is a real mistake.
    assert.ok(
      value.startsWith("@deepseek-ai/") || value.startsWith("cordis:"),
      `${label}:${index + 1}: plugin name "${value}" is not a resolvable package`,
    );
  });

  // 5. Remote workspaces bind the official host-bound `bash` to the remote
  //    execution host. A template without that row leaves a remote session with
  //    only the local `shell`, which the host rejects with HOST_UNSUPPORTED.
  //    Both niu templates mount it; every other template and tool-pwsh stay disabled.
  const rowBlock = (id: string): string => {
    const start = text.indexOf(`- id: ${id}`);
    assert.ok(start >= 0, `${label}: missing row ${id}`);
    const rest = text.slice(start + 1);
    const next = rest.search(/^\s*- id: /m);
    return next < 0 ? text.slice(start) : text.slice(start, start + 1 + next);
  };
  assert.ok(
    /^\s*disabled:\s*true\s*$/m.test(rowBlock("tool-pwsh")),
    `${label}: tool-pwsh must stay disabled (shell is the local terminal entry)`,
  );
  if (label === "standard-win-niu" || label === "standard-ptc-niu") {
    assert.ok(
      !/^\s*disabled:\s*true\s*$/m.test(rowBlock("tool-bash")),
      `${label}: tool-bash must stay mounted for remote execution hosts`,
    );
    assert.ok(
      text.includes("host-bound `bash` tool") && text.includes("HOST_UNSUPPORTED"),
      `${label}: persona must route remote sessions to bash and local sessions to shell`,
    );
  } else {
    assert.ok(
      /^\s*disabled:\s*true\s*$/m.test(rowBlock("tool-bash")),
      `${label}: tool-bash must stay disabled (shell is the only terminal entry)`,
    );
  }
}

assert.ok(ptcTemplates >= 1, "expected at least one standard-ptc-* preset template");
console.log(`PRESET TEMPLATE GUARD PASSED (${files.length} templates)`);
