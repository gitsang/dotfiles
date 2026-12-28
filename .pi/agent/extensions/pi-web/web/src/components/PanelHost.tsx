import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as api from "../api.ts";
import { describeError } from "../api.ts";
import type { PanelFrame, PanelHit, PanelInfo, SessionSummary } from "../types.ts";
import type { ToastKind } from "./Toasts.tsx";
import { ChevronIcon } from "./Icons.tsx";

export interface PanelHostProps {
  sessions: SessionSummary[];
  selectedSession: SessionSummary | null;
  onSelectSession: (id: string) => void;
  onToast: (text: string, kind?: ToastKind) => void;
}

interface PanelMeta {
  available?: boolean;
  title?: string;
  streamError?: boolean;
}

/**
 * pi-panel sidebar section: lists panels from `GET /api/panels`, opens one SSE
 * stream per panel (`/api/panels/:id/stream`), renders `frame.rows[].text`
 * verbatim (monospace, leading whitespace preserved), maps row clicks through
 * `frame.hits` to `toggle` actions or session jumps, and reports sidebar width
 * via debounced `resize` actions (~width / 8 columns).
 */
export function PanelHost({ sessions, selectedSession, onSelectSession, onToast }: PanelHostProps) {
  const [panels, setPanels] = useState<PanelInfo[]>([]);
  const [frames, setFrames] = useState<Record<string, PanelFrame>>({});
  const [meta, setMeta] = useState<Record<string, PanelMeta>>({});
  const [loaded, setLoaded] = useState(false);
  const [collapsed, setCollapsed] = useState(false);

  const bodyRef = useRef<HTMLDivElement | null>(null);
  const sourcesRef = useRef<Map<string, EventSource>>(new Map());
  const lastColsRef = useRef(0);

  const panelIds = useMemo(
    () => panels.map((info) => info.descriptor?.id).filter((id): id is string => typeof id === "string" && id.length > 0),
    [panels],
  );
  const panelIdsKey = panelIds.join("\n");
  const panelIdsRef = useRef<string[]>([]);
  panelIdsRef.current = panelIds;

  const patchMeta = useCallback((id: string, patch: Partial<PanelMeta>) => {
    setMeta((prev) => ({ ...prev, [id]: { ...(prev[id] ?? {}), ...patch } }));
  }, []);

  // Discover panels (poll slowly so new/removed descriptors show up).
  useEffect(() => {
    let disposed = false;
    const load = async () => {
      try {
        const list = await api.listPanels();
        if (disposed) return;
        setPanels(list);
        setLoaded(true);
      } catch {
        if (!disposed) setLoaded(true);
      }
    };
    void load();
    const timer = window.setInterval(load, 5000);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, []);

  // One EventSource per panel id; frames simply re-render (animating frames keep coming).
  useEffect(() => {
    const active = new Set(panelIdsRef.current);
    for (const [id, source] of sourcesRef.current) {
      if (!active.has(id)) {
        source.close();
        sourcesRef.current.delete(id);
      }
    }
    for (const id of active) {
      if (sourcesRef.current.has(id)) continue;
      const source = api.openPanelStream(id, {
        onPanel: (info) => {
          patchMeta(id, { available: info.available, ...(info.title ? { title: info.title } : {}) });
        },
        onFrame: (frame) => {
          setFrames((prev) => ({ ...prev, [id]: frame }));
          patchMeta(id, { available: true, streamError: false });
        },
        onOpen: () => patchMeta(id, { streamError: false }),
        onError: () => patchMeta(id, { streamError: true }),
      });
      sourcesRef.current.set(id, source);
    }
  }, [panelIdsKey, patchMeta]);

  // Close all panel streams on unmount.
  useEffect(() => {
    const sources = sourcesRef.current;
    return () => {
      for (const source of sources.values()) source.close();
      sources.clear();
    };
  }, []);

  // Report the available width (in columns) to every panel when it changes.
  useEffect(() => {
    if (collapsed) return;
    const node = bodyRef.current;
    if (!node) return;
    lastColsRef.current = 0;
    let timer: number | null = null;
    const send = () => {
      const ids = panelIdsRef.current;
      if (ids.length === 0) return;
      const width = node.clientWidth;
      if (width < 60) return;
      const cols = Math.max(16, Math.min(240, Math.round(width / 8)));
      if (cols === lastColsRef.current) return;
      lastColsRef.current = cols;
      for (const id of ids) {
        api.sendPanelAction(id, { t: "resize", width: cols }).catch(() => {
          // Best effort: the panel will re-send frames with its current width.
        });
      }
    };
    const schedule = (delay: number) => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        send();
      }, delay);
    };
    const observer = new ResizeObserver(() => schedule(250));
    observer.observe(node);
    schedule(60);
    return () => {
      observer.disconnect();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [collapsed, panelIdsKey]);

  const selectedKeys = useMemo(() => {
    const keys = new Set<string>();
    if (selectedSession) {
      keys.add(selectedSession.id);
      if (selectedSession.pid !== undefined && selectedSession.pid !== null) keys.add(String(selectedSession.pid));
    }
    return keys;
  }, [selectedSession]);

  const handleHit = useCallback(
    (panelId: string, hit: PanelHit) => {
      if (hit.kind === "toggle") {
        api.sendPanelAction(panelId, { t: "toggle", agentId: hit.agentId }).catch((error) => {
          onToast(describeError(error, "Panel action failed"));
        });
        return;
      }
      const target = sessions.find(
        (session) =>
          session.id === hit.agentId ||
          (session.pid !== undefined && session.pid !== null && (String(session.pid) === hit.agentId || session.pid === Number(hit.agentId))),
      );
      if (target) {
        onSelectSession(target.id);
      } else {
        onToast(`No session found for agent ${hit.agentId}`, "info");
      }
    },
    [sessions, onSelectSession, onToast],
  );

  return (
    <section className={`panels-section${collapsed ? " collapsed" : ""}`}>
      <button type="button" className="panels-head" onClick={() => setCollapsed((value) => !value)} aria-expanded={!collapsed}>
        <ChevronIcon open={!collapsed} size={13} />
        <span className="panels-title">Panels</span>
        {panels.length > 0 && <span className="panels-count">{panels.length}</span>}
      </button>
      {!collapsed && (
        <div className="panels-body" ref={bodyRef}>
          {panels.length === 0 && <div className="panels-empty">{loaded ? "No panels" : "Loading panels…"}</div>}
          {panels.map((info) => {
            const id = info.descriptor.id;
            const frame = frames[id];
            const panelMeta = meta[id];
            const available = panelMeta?.available ?? info.available !== false;
            const title = panelMeta?.title || info.descriptor.title || id;
            const rows = frame?.rows ?? [];
            const hitMap = new Map<number, PanelHit>();
            for (const hit of frame?.hits ?? []) {
              if (!hitMap.has(hit.row)) hitMap.set(hit.row, hit);
            }
            return (
              <div className={`panel-card${available ? "" : " unavailable"}`} key={id}>
                <div className="panel-card-head">
                  <span className={`status-dot ${available ? "idle" : "offline"}`} />
                  <span className="panel-card-title" title={id}>
                    {title}
                  </span>
                  {!available && (
                    <span className="panel-badge" title={info.error ?? "Panel unavailable"}>
                      unavailable
                    </span>
                  )}
                  {panelMeta?.streamError && <span className="panel-badge">reconnecting…</span>}
                </div>
                <div className="panel-rows">
                  {rows.length === 0 && (
                    <div className="panel-empty">{available ? "Waiting for frame…" : "Panel is not available."}</div>
                  )}
                  {rows.map((row, index) => {
                    const hit = hitMap.get(index);
                    const rowAgent = row.agentId ?? hit?.agentId;
                    const selected = Boolean(rowAgent && selectedKeys.has(rowAgent));
                    const className = `panel-row${hit ? " clickable" : ""}${selected ? " selected" : ""}${
                      row.focused ? " focused" : ""
                    }${row.animating ? " animating" : ""}`;
                    const text = row.text && row.text.length > 0 ? row.text : " ";
                    if (hit) {
                      return (
                        <button
                          type="button"
                          key={index}
                          className={className}
                          onClick={() => handleHit(id, hit)}
                          title={hit.kind === "toggle" ? "Toggle group" : "Jump to session"}
                        >
                          {text}
                        </button>
                      );
                    }
                    return (
                      <div key={index} className={className}>
                        {text}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
