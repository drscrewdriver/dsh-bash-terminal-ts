// Informed consent for shells the DSH ACL runner cannot host (findings F3).
//
// Git Bash and MSYS2 abort under the Windows restricted token
// (CreateFileMapping Win32 error 5) - that is a physical property of the Cygwin
// runtime, not a bug this plugin can fix. The user's decision (spec 决策记录):
// let them run, but NEVER silently. The first confined-mode call of a session
// asks the approval service once; the answer is remembered in-process only for
// that `sessionId:shell:mode` triple. Nothing is persisted to disk - a stored
// "yes" would turn one-time consent into a standing grant, which is exactly
// what the host contract forbids ("silent unconfined passthrough is forbidden"
// covers the silent part; a forgotten prompt would be the slow version of it).
//
// Four terminal branches, all explicit (spec T3):
//   allowed-once  -> remembered, command runs with *-unconfined-consented
//   rejected      -> throw; text tells the model to stop, not to work around
//   no approver   -> throw a readable error pointing at danger-full-access
//   no agent      -> same (the approval cannot be routed without one)
//   cancelled / unavailable -> throw, nothing remembered
//
// Mirrors the payload of @deepseek-ai/dsh-sandbox's approveEscalation request
// so the approval UI renders it like any other sandbox ask.

import type { BashTerminalContext, ExecAgent, SandboxPolicy, ToolRunContext } from "./dsh-types.js";

/** Ask the user once per `sessionId:shell:mode` whether an unhostable shell may run unconfined. */
export type ConsentFn = (shell: string, policy: SandboxPolicy) => Promise<void>;

/**
 * Process-scoped memory of granted consents. Module level on purpose: the
 * factory is called per tool execution (it binds the call context), but the
 * promise is "ask once per session", so the answers must outlive one call.
 * Key: `${sessionId}:${shell}:${mode}`. Cleared only by a host restart.
 */
const granted = new Set<string>();

/** Test seam: forget every stored consent (never called from product paths). */
export function resetConsents(): void {
  granted.clear();
}

const consentReason = (shell: string, mode: string): string =>
  `run ${shell} commands unconfined under sandbox mode "${mode}" for this session`;

const consentDisplay = (shell: string, mode: string): Record<string, string> => ({
  en: `Git Bash / MSYS2 cannot be confined by the DSH sandbox on Windows (the ACL restricted-token runner cannot host Cygwin). Allow ${shell} to run UNCONFINED for this session under "${mode}"? Declining keeps the command blocked; PowerShell stays fully sandboxed.`,
  zh: `Git Bash / MSYS2 无法被 DSH 的 Windows ACL 沙箱约束（受限 token 无法承载 Cygwin 运行时）。是否允许 ${shell} 在本会话中以 "${mode}" 模式【不受沙箱约束】运行？拒绝后该后端命令将被阻止；PowerShell 仍受完整沙箱保护。`,
});

/**
 * Build the per-call consent asker. The approval request is routed through an
 * agent, so the exec context is bound here; the shell/mode pair comes from the
 * call site.
 * @param ctx - plugin context; reads the `approval` service via ctx.get.
 * @param opts.toolName - the tool the ask is attributed to (UI grouping).
 * @param exec - the live tool call (agent, callId, cancellation signal).
 */
export function createConsent(
  ctx: Pick<BashTerminalContext, "get">,
  opts: { toolName: string },
  exec: Pick<ToolRunContext, "signal"> & { agent?: ExecAgent; callId?: string }
): ConsentFn {
  return async (shell, policy) => {
    const sessionId = policy.sessionId ?? "anonymous";
    const key = `${sessionId}:${shell}:${policy.mode}`;
    if (granted.has(key)) return;
    const approver = ctx.get("approval") as { request?: (input: unknown) => Promise<unknown> } | undefined;
    if (approver === undefined || typeof approver.request !== "function") {
      throw new Error(
        `dsh-bash-terminal-ts: ${shell} cannot be confined under "${policy.mode}" and no approval service is composed to ask about it - ` +
        `switch the session to danger-full-access or choose the powershell backend.`
      );
    }
    if (exec.agent === undefined) {
      throw new Error(
        `dsh-bash-terminal-ts: ${shell} consent under "${policy.mode}" needs an agent to route the approval through, but this call has none - ` +
        `switch the session to danger-full-access or choose the powershell backend.`
      );
    }
    const outcome = await approver.request({
      agent: exec.agent,
      toolName: opts.toolName,
      ...(exec.callId !== undefined ? { callId: exec.callId } : {}),
      reason: consentReason(shell, policy.mode),
      displayReason: consentDisplay(shell, policy.mode),
      ...(exec.signal !== undefined ? { signal: exec.signal } : {}),
    });
    if (outcome === "allowed-once") {
      granted.add(key);
      return;
    }
    if (outcome === "rejected") {
      throw new Error(
        `dsh-bash-terminal-ts: the user rejected running ${shell} unconfined under "${policy.mode}"; the command stays blocked. ` +
        `Do not retry it through ${shell} again - either ask the user to switch the session to danger-full-access, or use the powershell backend (fully sandboxed).`
      );
    }
    if (outcome === "cancelled") {
      throw new Error(`dsh-bash-terminal-ts: consent request for ${shell} (unconfined under "${policy.mode}") was cancelled.`);
    }
    // "unavailable" or anything else the seam can answer: fail closed, remember nothing.
    throw new Error(
      `dsh-bash-terminal-ts: no approval channel is available to ask about running ${shell} unconfined under "${policy.mode}" - ` +
      `switch the session to danger-full-access or choose the powershell backend.`
    );
  };
}
