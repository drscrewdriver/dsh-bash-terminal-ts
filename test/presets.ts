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
//   2. `@deepseek-ai/dsh-workflow-worker-thread` — renamed to
//      `@deepseek-ai/dsh-workflow-ptc` in host 0.1.6-alpha.1. A preset that
//      still names the old package installs but cannot resolve it.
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
const RETIRED_PACKAGES = ["@deepseek-ai/dsh-workflow-worker-thread"];

/** Every preset directory must name this package instead of the retired one. */
const REQUIRED_PACKAGES = ["@deepseek-ai/dsh-workflow-ptc"];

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

  // 3. No retired package names; the replacement must be present.
  for (const retired of RETIRED_PACKAGES) {
    assert.ok(
      !text.includes(retired),
      `${label}: still names the retired package ${retired} — the installed preset cannot resolve it`,
    );
  }
  for (const required of REQUIRED_PACKAGES) {
    assert.ok(text.includes(required), `${label}: is missing ${required}`);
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
}

console.log(`PRESET TEMPLATE GUARD PASSED (${files.length} templates)`);
