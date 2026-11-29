// The single confine entry for every spawn path (spec T2/T5).
//
// Lives beside sandbox-consent.ts because the terminal tool and the browser
// terminal need the SAME dispatch the shell tool uses — three copies of a
// security boundary is how the terminal path ended up bypassing it entirely
// (findings F4). index.ts, terminal.ts and webterminals/mount.ts all call
// confineSpawn here; no path may spawn confined-capable argv without it.
//
// Host contract (findings F1/F3):
//   confine(argv, policy, signal) is ASYNC since 0.2.x — awaiting is mandatory.
//   "silent unconfined passthrough is forbidden" — every non-confined branch
//   reports honest facts (unconfined / wsl-isolation / *-unconfined-consented).

import { SandboxUnavailableError } from "./dsh.js";
import type { ConsentFn } from "./sandbox-consent.js";
import type {
  BashTerminalContext,
  SandboxConfineResult,
  SandboxFacts,
  SandboxPolicy,
  SandboxPolicySeam,
  SandboxSeam,
  ToolRunContext
} from "./dsh-types.js";

/** Runtimes the Windows ACL restricted-token runner cannot host (Cygwin family). */
export const CYGWIN_SHELLS: ReadonlySet<string> = new Set(["gitbash", "msys2"]);

/**
 * Resolve the per-call sandbox policy. The seams are read through ctx.get with
 * the injected property as fallback, so a composition without a sandbox answers
 * honestly as unconfined instead of throwing (spec R3: 无沙箱组合工具仍可用).
 */
export function resolveCallPolicy(ctx: BashTerminalContext, exec: ToolRunContext): SandboxPolicy {
  // ONLY ctx.get: an injected property that was declared away is a HARD TRAP on
  // the real cordis ctx ("cannot get property sandboxPolicy without inject",
  // measured live on 0.2.2-rc.5) — a direct ctx.sandboxPolicy read must never
  // come back, not even as an ?? fallback.
  const seam = ctx.get("sandboxPolicy") as SandboxPolicySeam | undefined;
  if (seam === undefined || typeof seam.resolve !== "function") {
    return { mode: "danger-full-access" };
  }
  return seam.resolve(exec.agent ? { session: exec.agent.session } : {});
}

/**
 * One argv → confined-or-honestly-reported argv. Dispatch, in order:
 *   danger-full-access  -> untouched, facts say `unconfined`.
 *   wsl                 -> untouched; the VM's isolation IS the sandbox.
 *   CYGWIN_SHELLS       -> one informed-consent ask per session (never silent),
 *                          then facts say `*-unconfined-consented`.
 *   everything else     -> `await confine(argv, policy, signal)` — the only
 *                          truly-enforcing path (powershell, niu, cmd).
 * @throws SandboxUnavailableError when the composition confines but carries no
 *  sandbox provider; a plain Error when a Cygwin-family shell needs consent and
 *  no consent channel is wired.
 */
export async function confineSpawn(
  ctx: BashTerminalContext,
  argv: string[],
  policy: SandboxPolicy,
  shell: string,
  signal?: AbortSignal,
  consent?: ConsentFn
): Promise<{ argv: string[]; sandbox?: SandboxFacts }> {
  if (policy.mode === "danger-full-access") {
    return { argv, sandbox: { mode: policy.mode, enforcement: "unconfined" } };
  }
  if (shell === "wsl") {
    return { argv, sandbox: { mode: policy.mode, enforcement: "wsl-isolation" } };
  }
  if (CYGWIN_SHELLS.has(shell)) {
    if (consent === undefined) {
      throw new Error(
        `dsh-bash-terminal-ts: ${shell} cannot be confined by this host's runner and no consent channel is wired - ` +
        `choose the powershell backend or run the session in danger-full-access.`
      );
    }
    await consent(shell, policy);
    return { argv, sandbox: { mode: policy.mode, enforcement: `${shell}-unconfined-consented` } };
  }
  const seam = ctx.get("sandbox") as SandboxSeam | undefined;
  if (seam === undefined || typeof seam.confine !== "function") {
    throw new SandboxUnavailableError(policy.mode, `shell backend ${JSON.stringify(shell)} needs a sandbox provider, but none is composed`);
  }
  const confined: SandboxConfineResult = await seam.confine(argv, policy, signal);
  return {
    argv: confined.argv,
    sandbox: {
      mode: policy.mode,
      enforcement: confined.enforcement,
      ...(confined.denialSignatures !== undefined ? { denialSignatures: confined.denialSignatures } : {}),
      ...(confined.runnerFailureRules !== undefined ? { runnerFailureRules: confined.runnerFailureRules } : {})
    }
  };
}
