import type { BashTerminalContext, ExecAgent, SandboxPolicy, ToolRunContext } from "./dsh-types.js";
/** Ask the user once per `sessionId:shell:mode` whether an unhostable shell may run unconfined. */
export type ConsentFn = (shell: string, policy: SandboxPolicy) => Promise<void>;
/** Test seam: forget every stored consent (never called from product paths). */
export declare function resetConsents(): void;
/**
 * Build the per-call consent asker. The approval request is routed through an
 * agent, so the exec context is bound here; the shell/mode pair comes from the
 * call site.
 * @param ctx - plugin context; reads the `approval` service via ctx.get.
 * @param opts.toolName - the tool the ask is attributed to (UI grouping).
 * @param exec - the live tool call (agent, callId, cancellation signal).
 */
export declare function createConsent(ctx: Pick<BashTerminalContext, "get">, opts: {
    toolName: string;
}, exec: Pick<ToolRunContext, "signal"> & {
    agent?: ExecAgent;
    callId?: string;
}): ConsentFn;
