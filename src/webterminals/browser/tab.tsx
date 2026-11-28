// The bottom-dock tab component: multi-slot terminal with an internal sub-tab bar.
//
// Architecture: each "slot" is one live EmbeddedTerminal instance (one PTY, one
// xterm, one WebSocket). Slots coexist; switching between them hides/shows the
// host div without disposing the controller, so output accumulates in the
// background and a switch back is instant. The backend supports up to 6
// concurrent terminals per session (maxPerSession); the + button disables at
// that ceiling.
//
// Lifecycle rules:
//  - An xterm instance belongs to the DOM node it was opened into. Each slot
//    gets its own stable div; the div must not be recreated on re-render (hence
//    the Map<id, HTMLDivElement> + callback ref pattern).
//  - Closing a sub-tab disposes the controller (socket + xterm) AND calls
//    closeTerminal on the backend so the PTY process is reaped immediately,
//    rather than waiting for the idle grace.
//  - Component unmount disposes all controllers (sockets close) but does NOT
//    call closeTerminal — the backend's idle reaper handles cleanup, and a
//    quick remount can re-adopt via terminalId.

import { useCallback, useEffect, useRef, useState } from "react";
import { EmbeddedTerminal, pickableRows } from "./xterm";
import type { EmbeddedPhase } from "./xterm";
import { ShellPicker } from "./shell-picker";
import { closeTerminal, readConfig } from "./api";
import type { CatalogEntry } from "./api";
import { tr } from "../../browser-i18n";

/** The props dsh-better-sidebar hands every tab component (`TabComponentProps`). */
export interface MultiShellTabProps {
  scope?: { sessionId?: string };
  tab?: { id?: string; title?: string };
}

/** One live terminal slot within the panel. */
interface TerminalSlot {
  readonly terminalId: string;
  readonly shell: string;
  phase: EmbeddedPhase;
  detail: string;
  title: string;
  controller: EmbeddedTerminal;
}

/** The hard ceiling from the backend (mount.ts MAX_PER_SESSION). */
const MAX_SLOTS = 6;

/** Phase keys for the badge label. */
const PHASE_KEYS: Record<EmbeddedPhase, string> = {
  allocating: "tab.phase.allocating",
  connecting: "tab.phase.connecting",
  running: "tab.phase.running",
  exited: "tab.phase.exited",
  failed: "tab.phase.failed",
};

/** The multi-shell terminal tab. */
export function MultiShellTerminal(props: MultiShellTabProps) {
  const sessionId = props.scope?.sessionId;
  const [slots, setSlots] = useState<TerminalSlot[]>([]);
  const [activeIdx, setActiveIdx] = useState(0);
  const [rows, setRows] = useState<CatalogEntry[]>([]);
  const [shell, setShell] = useState("");
  const hostRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  // Guard against React 18 StrictMode double-mount creating two PTYs.
  const creatingRef = useRef(false);

  // ── catalog reload ──────────────────────────────────────────────────────────
  const reload = useCallback((): void => {
    readConfig().then(
      (snapshot) => {
        const pickable = pickableRows(snapshot);
        setRows(pickable);
        setShell((current) =>
          pickable.some((row) => row.id === current) ? current : (pickable[0]?.id ?? "")
        );
      },
      () => { /* surfaces through slot phase */ },
    );
  }, []);

  useEffect(() => { reload(); }, [reload]);

  // ── auto-create first slot on mount ────────────────────────────────────────
  useEffect(() => {
    if (sessionId === undefined || shell === "" || slots.length > 0 || creatingRef.current) return;
    void createSlot(shell);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, shell]);

  // ── slot lifecycle ─────────────────────────────────────────────────────────
  async function createSlot(shellId: string): Promise<void> {
    if (sessionId === undefined || creatingRef.current) return;
    creatingRef.current = true;
    // Wait for the host div to be rendered for this new slot.
    // We use a placeholder id so React can mount the div before the controller attaches.
    const placeholderId = `pending-${Date.now()}`;
    const newSlot: TerminalSlot = {
      terminalId: placeholderId,
      shell: shellId,
      phase: "allocating",
      detail: "",
      title: "",
      controller: null as unknown as EmbeddedTerminal, // will be set after create resolves
    };
    setSlots((prev) => [...prev, newSlot]);
    setActiveIdx(slots.length); // point to the new slot (slots.length is the pre-push index)

    // Give React a tick to render the div.
    await new Promise<void>((r) => { requestAnimationFrame(() => r()); });

    const host = hostRefs.current.get(placeholderId);
    if (host === null || host === undefined) {
      creatingRef.current = false;
      setSlots((prev) => prev.filter((s) => s.terminalId !== placeholderId));
      return;
    }

    const result = await EmbeddedTerminal.create(host, sessionId, shellId, {
      onPhase: (next, reason) => {
        setSlots((prev) => prev.map((s) =>
          s.terminalId === placeholderId
            ? { ...s, phase: next, detail: reason ?? "" }
            : s
        ));
      },
      onTitle: (text) => {
        setSlots((prev) => prev.map((s) =>
          s.terminalId === placeholderId ? { ...s, title: text } : s
        ));
      },
    });

    if (result instanceof EmbeddedTerminal) {
      // Replace the placeholder id with the real terminalId.
      const realId = result.id || placeholderId;
      setSlots((prev) => prev.map((s) =>
        s.terminalId === placeholderId
          ? { ...s, terminalId: realId, controller: result }
          : s
      ));
      // Re-key the hostRef so the div lookup works on subsequent renders.
      const el = hostRefs.current.get(placeholderId);
      if (el !== undefined) {
        hostRefs.current.delete(placeholderId);
        hostRefs.current.set(realId, el);
      }
    } else {
      // Allocation failed — remove the slot.
      setSlots((prev) => prev.filter((s) => s.terminalId !== placeholderId));
    }
    creatingRef.current = false;
  }

  function closeSlot(idx: number): void {
    const slot = slots[idx];
    if (slot === undefined) return;
    slot.controller?.dispose();
    if (slot.terminalId !== "" && !slot.terminalId.startsWith("pending-")) {
      void closeTerminal(slot.terminalId).catch(() => { /* already gone */ });
    }
    hostRefs.current.delete(slot.terminalId);
    setSlots((prev) => {
      const next = prev.filter((_, i) => i !== idx);
      if (activeIdx >= next.length) setActiveIdx(Math.max(0, next.length - 1));
      return next;
    });
  }

  // ── unmount: dispose all controllers, do NOT closeTerminal ─────────────────
  useEffect(() => {
    return () => {
      for (const slot of slots) {
        slot.controller?.dispose();
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── render ─────────────────────────────────────────────────────────────────
  const activeSlot = slots[activeIdx];

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}>
      {/* ── sub-tab bar (only when >1 slot) ─────────────────────────────────── */}
      {slots.length > 1 ? (
        <div className="btSubTabBar" style={{ display: "flex", alignItems: "center", gap: 0, borderBottom: "1px solid var(--dsw-alias-border-l2, #333)", flex: "none" }}>
          {slots.map((slot, i) => (
            <div
              key={slot.terminalId}
              className={"btSubTab" + (i === activeIdx ? " btSubTabActive" : "")}
              style={{
                display: "flex", alignItems: "center", gap: 4, padding: "4px 10px",
                cursor: "pointer", fontSize: 12, borderBottom: i === activeIdx ? "2px solid var(--dsw-alias-bg-brand, #4a9eff)" : "2px solid transparent",
                opacity: i === activeIdx ? 1 : 0.7,
              }}
              onClick={() => setActiveIdx(i)}
            >
              <span
                className="btSubTabDot"
                data-phase={slot.phase}
                style={{
                  width: 6, height: 6, borderRadius: "50%",
                  background: slot.phase === "running" ? "#30d158" : slot.phase === "failed" ? "#ff453a" : "#8e8e93",
                }}
              />
              <span style={{ maxWidth: 100, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {slot.title || slot.shell}
              </span>
              <button
                type="button"
                style={{ border: "none", background: "none", cursor: "pointer", fontSize: 14, lineHeight: 1, padding: "0 2px", color: "inherit" }}
                title={tr("tab.closeSlot")}
                onClick={(e) => { e.stopPropagation(); closeSlot(i); }}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      ) : null}

      {/* ── toolbar: shell picker + new button + status ─────────────────────── */}
      <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 10px", flex: "none" }}>
        <ShellPicker
          compact
          rows={rows.map((row) => ({ id: row.id, label: row.label }))}
          value={shell}
          onChange={(next) => setShell(next)}
        />
        <button
          type="button"
          className="btSelector"
          style={{ height: 28, fontSize: 12 }}
          disabled={shell === "" || slots.length >= MAX_SLOTS}
          title={slots.length >= MAX_SLOTS ? tr("tab.limit") : undefined}
          onClick={() => void createSlot(shell)}
        >
          {tr("tab.new")}
        </button>
        {activeSlot !== undefined ? (
          <span className={"btBadge" + (activeSlot.phase === "running" ? " btBadgeOk" : "")}>
            {tr(PHASE_KEYS[activeSlot.phase])}
            {activeSlot.detail === "" ? "" : ` · ${activeSlot.detail}`}
          </span>
        ) : null}
      </div>

      {/* ── terminal host area: one absolute div per slot ───────────────────── */}
      <div style={{ position: "relative", flex: 1, minHeight: 0 }}>
        {slots.map((slot, i) => (
          <div
            key={slot.terminalId}
            ref={(el) => {
              if (el !== null) hostRefs.current.set(slot.terminalId, el);
              else hostRefs.current.delete(slot.terminalId);
            }}
            style={{
              position: "absolute", inset: 0,
              padding: "0 10px 10px", outline: "none",
              display: i === activeIdx ? "block" : "none",
            }}
          />
        ))}
      </div>
    </div>
  );
}
