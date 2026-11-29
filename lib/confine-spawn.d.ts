import type { ConsentFn } from "./sandbox-consent.js";
import type { BashTerminalContext, SandboxFacts, SandboxPolicy, ToolRunContext } from "./dsh-types.js";
/** Runtimes the Windows ACL restricted-token runner cannot host (Cygwin family). */
export declare const CYGWIN_SHELLS: ReadonlySet<string>;
/**
 * Resolve the per-call sandbox policy. The seams are read through ctx.get with
 * the injected property as fallback, so a composition without a sandbox answers
 * honestly as unconfined instead of throwing (spec R3: 无沙箱组合工具仍可用).
 */
export declare function resolveCallPolicy(ctx: BashTerminalContext, exec: ToolRunContext): SandboxPolicy;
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
export declare function confineSpawn(ctx: BashTerminalContext, argv: string[], policy: SandboxPolicy, shell: string, signal?: AbortSignal, consent?: ConsentFn): Promise<{
    argv: string[];
    sandbox?: SandboxFacts;
}>;
