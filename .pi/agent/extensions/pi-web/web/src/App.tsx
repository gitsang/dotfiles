import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as api from "./api.ts";
import { ApiError, describeError } from "./api.ts";
import type {
  ConnectionState,
  ConversationState,
  DeliverAs,
  ImageContent,
  PromptImage,
  SessionSummary,
  ThinkingLevel,
  UiCommand,
} from "./types.ts";
import {
  appendLocalUserMessage,
  applyEvent,
  applyOlderPage,
  applySessionSummary,
  conversationFromSnapshot,
  dropPendingLocalMessages,
  localUserMessageId,
  reconcileSnapshot,
  removeLocalUserMessage,
  setConversationModels,
} from "./stream.ts";
import { conversationCache } from "./cache.ts";
import { isSlashPrompt, mergeSlashCommands, parseSlashCommand, resolveBuiltinAction } from "./commands.ts";
import { draftStore } from "./drafts.ts";
import {
  CHAT_BOUNDS,
  CHAT_COLUMN_GUTTER,
  DEFAULT_CHAT_WIDTH,
  DEFAULT_SIDEBAR_WIDTH,
  MAX_CHAT_WIDTH,
  SIDEBAR_BOUNDS,
  applyLayoutVariables,
  normalizeLayout,
  persistLayout,
  readLayout,
  layoutStorage,
  type LayoutPrefs,
} from "./layout.ts";
import {
  KEYMAP_STORAGE_KEY,
  applyOverride,
  parseOverrides,
  readTuiBindings,
  resolveKeymap,
  serializeOverrides,
  type KeyAction,
  type KeyBindings,
  type KeybindingOverrides,
} from "./keymap.ts";
import { Login } from "./components/Login.tsx";
import { Sidebar } from "./components/Sidebar.tsx";
import { RightPanel } from "./components/RightPanel.tsx";
import { LayoutResizer } from "./components/LayoutResizer.tsx";
import { Header } from "./components/Header.tsx";
import { ChatView } from "./components/ChatView.tsx";
import { Composer } from "./components/Composer.tsx";
import { NewSessionDialog } from "./components/NewSessionDialog.tsx";
import { Toasts } from "./components/Toasts.tsx";
import type { Toast, ToastKind } from "./components/Toasts.tsx";
import { loadPlugins, setHostActions, unloadPlugins } from "./plugins/runtime.tsx";
import { resolveAgentSession, sessionNotFoundMessage } from "./plugins/session.ts";
import type { HostPanelControls, HostSlotProps } from "./plugins/types.ts";

type AuthPhase = "loading" | "login" | "ready";

const SELECTED_KEY = "pi-web.selectedSession";
const SESSION_POLL_MS = 6000;
const RECENT_SELECTION_GRACE_MS = 15000;
/** Window in which a second `getSessionModels` call for the same session is skipped. */
const MODELS_FETCH_GRACE_MS = 5000;

function readStoredSelection(): string | null {
  try {
    const value = window.localStorage.getItem(SELECTED_KEY);
    return value && value.trim() ? value : null;
  } catch {
    return null;
  }
}

export default function App() {
  // --- auth ---------------------------------------------------------------
  const [phase, setPhase] = useState<AuthPhase>("loading");
  const [passwordRequired, setPasswordRequired] = useState(true);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loginBusy, setLoginBusy] = useState(false);

  // --- sessions + selection ----------------------------------------------
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(readStoredSelection);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [newSessionOpen, setNewSessionOpen] = useState(false);
  /** Contribution id of the open right-hand dock panel (`sidebar.right` slot). */
  const [rightPanelId, setRightPanelId] = useState<string | null>(null);

  // --- live conversation --------------------------------------------------
  const [conv, setConv] = useState<ConversationState | null>(null);
  const [conn, setConn] = useState<ConnectionState>("idle");
  const [olderLoading, setOlderLoading] = useState(false);
  const [olderError, setOlderError] = useState<string | null>(null);

  // --- toasts -------------------------------------------------------------
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastSeq = useRef(0);

  // --- slash commands -----------------------------------------------------
  const [commands, setCommands] = useState<UiCommand[]>([]);

  // --- composer keybindings (TUI keybindings.json + per-browser overrides) --
  const [tuiKeybindings, setTuiKeybindings] = useState<Partial<KeyBindings> | null>(null);
  const [keybindingOverrides, setKeybindingOverrides] = useState<KeybindingOverrides>(() => {
    try {
      return parseOverrides(window.localStorage.getItem(KEYMAP_STORAGE_KEY));
    } catch {
      return {};
    }
  });
  const keybindingOverridesRef = useRef(keybindingOverrides);
  keybindingOverridesRef.current = keybindingOverrides;
  const keymap = useMemo(
    () => resolveKeymap(tuiKeybindings, keybindingOverrides),
    [tuiKeybindings, keybindingOverrides],
  );
  const persistKeybindingOverrides = useCallback((next: KeybindingOverrides) => {
    keybindingOverridesRef.current = next;
    setKeybindingOverrides(next);
    try {
      const raw = serializeOverrides(next);
      if (raw === "{}") window.localStorage.removeItem(KEYMAP_STORAGE_KEY);
      else window.localStorage.setItem(KEYMAP_STORAGE_KEY, raw);
    } catch {
      // localStorage unavailable: the override still applies for this tab.
    }
  }, []);
  const handleSetKeybindingOverride = useCallback(
    (action: KeyAction, chords: string[] | null) => {
      persistKeybindingOverrides(applyOverride(keybindingOverridesRef.current, tuiKeybindings, action, chords));
    },
    [persistKeybindingOverrides, tuiKeybindings],
  );
  const handleResetKeybindings = useCallback(() => {
    persistKeybindingOverrides({});
  }, [persistKeybindingOverrides]);

  // --- resizable columns (sidebar + chat column, `pi-web.layout`) ---------
  const [layout, setLayout] = useState<LayoutPrefs>(() => readLayout(layoutStorage()));
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const layoutTarget = useMemo(
    () => (typeof document === "undefined" ? null : document.documentElement.style),
    [],
  );
  // Written straight onto `:root` (not a React `style` prop) so a re-render
  // during a drag cannot snap the live preview back to the committed width.
  useLayoutEffect(() => {
    applyLayoutVariables(layout, layoutTarget);
  }, [layout, layoutTarget]);
  const commitLayout = useCallback((patch: Partial<LayoutPrefs>) => {
    const next = normalizeLayout({ ...layoutRef.current, ...patch });
    layoutRef.current = next;
    setLayout(next);
    persistLayout(next, layoutStorage());
  }, []);
  const mainRef = useRef<HTMLDivElement | null>(null);
  // The chat column can never take the whole main area: leave room for the
  // in-flow turn rail (`--turn-nav-w`) and the handle itself.
  const chatAvailableMax = useCallback(() => {
    const node = mainRef.current;
    if (!node) return MAX_CHAT_WIDTH;
    return node.clientWidth - CHAT_COLUMN_GUTTER;
  }, []);

  const selectedRef = useRef<string | null>(selectedId);
  selectedRef.current = selectedId;
  const convRef = useRef<ConversationState | null>(conv);
  convRef.current = conv;
  const recentSelectionRef = useRef<{ id: string; at: number } | null>(null);
  const prewarmedRef = useRef<string | null>(null);
  const modelsFetchRef = useRef<{ id: string; at: number } | null>(null);
  const olderTokenRef = useRef(0);
  const olderLoadingRef = useRef(false);
  const olderStaleRef = useRef(false);

  const selectedSummary = selectedId ? (sessions.find((session) => session.id === selectedId) ?? null) : null;
  const convSource = conv && conv.sessionId === selectedId ? conv.source : null;

  const pushToast = useCallback((text: string, kind: ToastKind = "error") => {
    const id = ++toastSeq.current;
    setToasts((prev) => [...prev.slice(-4), { id, kind, text }]);
    window.setTimeout(
      () => {
        setToasts((prev) => prev.filter((toast) => toast.id !== id));
      },
      kind === "error" ? 6500 : 3500,
    );
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((toast) => toast.id !== id));
  }, []);

  // Invalidate any in-flight older-page request and clear its UI state.
  const invalidateOlderPage = useCallback(() => {
    olderTokenRef.current += 1;
    olderLoadingRef.current = false;
    olderStaleRef.current = false;
    setOlderLoading(false);
    setOlderError(null);
  }, []);

  useEffect(() => {
    invalidateOlderPage();
  }, [selectedId, invalidateOlderPage]);

  // --- auth boot ----------------------------------------------------------
  useEffect(() => {
    let cancelled = false;
    api
      .getAuthStatus()
      .then((status) => {
        if (cancelled) return;
        setPasswordRequired(status.passwordRequired);
        setPhase(status.authenticated ? "ready" : "login");
      })
      .catch(() => {
        if (cancelled) return;
        setPasswordRequired(true);
        setPhase("login");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    api.setUnauthorizedHandler(() => {
      unloadPlugins();
      conversationCache.clear();
      setPhase((prev) => (prev === "ready" ? "login" : prev));
      setSessions([]);
      setConv(null);
      setConn("idle");
      setCommands([]);
      invalidateOlderPage();
    });
    return () => api.setUnauthorizedHandler(null);
  }, [invalidateOlderPage]);

  // Keep the module-level conversation cache in sync so switching back to a
  // session renders instantly (and its stream can resume from `seq`).
  useEffect(() => {
    if (!conv) return;
    const id = conv.sessionId || selectedId;
    if (id) conversationCache.set(id, conv);
  }, [conv, selectedId]);

  // Persist the selected session id across reloads.
  useEffect(() => {
    try {
      if (selectedId) window.localStorage.setItem(SELECTED_KEY, selectedId);
      else window.localStorage.removeItem(SELECTED_KEY);
    } catch {
      // localStorage unavailable: ignore.
    }
  }, [selectedId]);

  // Reflect the active session in the document title.
  const fallbackTitle = (conv && conv.sessionId === selectedId ? conv.title : "") || selectedSummary?.title || "";
  useEffect(() => {
    document.title = fallbackTitle ? `${fallbackTitle} · pi-web` : "pi-web";
  }, [fallbackTitle]);

  const handleLogin = useCallback(async (password: string) => {
    setLoginBusy(true);
    setLoginError(null);
    try {
      await api.login(password);
      setPhase("ready");
    } catch (error) {
      if (error instanceof ApiError && (error.status === 401 || error.code === "invalid_password")) {
        setLoginError("Invalid password. Try again.");
      } else {
        setLoginError(describeError(error, "Sign in failed"));
      }
    } finally {
      setLoginBusy(false);
    }
  }, []);

  // --- sessions list (poll + refresh after actions) -----------------------
  const refreshSessions = useCallback(async (): Promise<SessionSummary[] | null> => {
    try {
      const list = await api.listSessions();
      setSessions(list);
      return list;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    if (phase !== "ready") return;
    let disposed = false;
    let missing = 0;
    const load = async (force: boolean = false) => {
      // Polling is paused while the tab is hidden; `focus`/`visibilitychange`
      // refresh immediately when the user comes back.
      if (!force && document.visibilityState !== "visible") return;
      const list = await refreshSessions();
      if (disposed || !list) return;
      const current = selectedRef.current;
      if (!current) {
        missing = 0;
        return;
      }
      if (list.some((session) => session.id === current)) {
        missing = 0;
        return;
      }
      // A freshly created session may take a poll or two to register.
      const recent = recentSelectionRef.current;
      if (recent && recent.id === current && Date.now() - recent.at < RECENT_SELECTION_GRACE_MS) return;
      missing += 1;
      if (missing >= 2) {
        missing = 0;
        conversationCache.delete(current);
        draftStore().remove(current);
        setSelectedId(null);
        setConv(null);
        setConn("idle");
      }
    };
    void load(true);
    const timer = window.setInterval(() => void load(), SESSION_POLL_MS);
    const onFocus = () => void load(true);
    const onVisibility = () => {
      if (document.visibilityState === "visible") void load(true);
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [phase, refreshSessions]);

  const selectSession = useCallback(
    (id: string | null) => {
      setSidebarOpen(false);
      if (selectedRef.current === id) return;
      // A cached conversation renders immediately; the stream then resumes from
      // its `seq` instead of downloading the whole history again.
      setConv(conversationCache.get(id));
      setConn(id ? "connecting" : "idle");
      setSelectedId(id);
    },
    [],
  );

  // --- plugins (web facets) ------------------------------------------------
  // Host actions used by `ctx.host.openSession` / `ctx.host.toast`; kept in
  // sync with the latest callbacks so plugins always see current sessions.
  const openSessionForAgent = useCallback(
    (agentId: string) => {
      // The cached list can lag behind (6s poll, paused while hidden), so on a
      // miss refresh `/api/sessions` once and retry before reporting failure.
      void (async () => {
        const target = await resolveAgentSession(sessions, agentId, refreshSessions);
        if (target) {
          selectSession(target.id);
          return;
        }
        pushToast(sessionNotFoundMessage(agentId), "error");
      })();
    },
    [sessions, selectSession, pushToast, refreshSessions],
  );

  useEffect(() => {
    setHostActions({ openSession: openSessionForAgent, toast: pushToast });
  }, [openSessionForAgent, pushToast]);

  // --- right-hand dock panel (`sidebar.right` slot) ------------------------
  const panelControls = useMemo<HostPanelControls>(
    () => ({
      id: rightPanelId,
      open: (id: string) => setRightPanelId(id),
      close: () => setRightPanelId(null),
      toggle: (id: string) => setRightPanelId((current) => (current === id ? null : id)),
    }),
    [rightPanelId],
  );
  // Escape closes the dock, but only when nothing else owns the key: never from
  // a text field (the composer uses Esc to interrupt), never while a dropdown
  // or a modal is open. Modals/dropdowns close on the same key press.
  useEffect(() => {
    if (rightPanelId === null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || /^(input|textarea|select)$/i.test(target.tagName))) return;
      if (document.querySelector('.menu-pop, [aria-modal="true"]')) return;
      setRightPanelId(null);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [rightPanelId]);

  const composerSlotHost = useMemo<HostSlotProps>(
    () => ({
      selectedSession: selectedSummary ? { id: selectedSummary.id, pid: selectedSummary.pid ?? null } : null,
      openSession: openSessionForAgent,
      toast: pushToast,
      panel: panelControls,
    }),
    [selectedSummary, openSessionForAgent, pushToast, panelControls],
  );
  const rightPanelSlotHost = useMemo<HostSlotProps>(
    () => ({
      selectedSession: selectedSummary ? { id: selectedSummary.id, pid: selectedSummary.pid ?? null } : null,
      openSession: openSessionForAgent,
      toast: pushToast,
      panel: panelControls,
    }),
    [selectedSummary, openSessionForAgent, pushToast, panelControls],
  );

  useEffect(() => {
    if (phase !== "ready") return;
    void loadPlugins();
  }, [phase]);

  // TUI keybindings (`<agent-dir>/keybindings.json`, served by the daemon) so
  // the composer follows the same chords the terminal does; a miss or an old
  // daemon without the endpoint falls back to the documented TUI defaults.
  useEffect(() => {
    if (phase !== "ready") return;
    let cancelled = false;
    api
      .getKeybindings()
      .then((result) => {
        if (!cancelled) setTuiKeybindings(readTuiBindings(result.actions));
      })
      .catch(() => {
        if (!cancelled) setTuiKeybindings({});
      });
    return () => {
      cancelled = true;
    };
  }, [phase]);

  // --- slash commands for the selected session ----------------------------
  // Fetched on selection, and re-fetched when the session's source changes
  // (history -> daemon/live after auto-resume, or back to history on idle
  // auto-stop) so freshly loaded extension commands appear. History -> [].
  const commandRefreshKey = `${convSource ?? ""}|${selectedSummary?.source ?? ""}|${selectedSummary?.live ? "1" : "0"}`;
  useEffect(() => {
    if (phase !== "ready" || !selectedId) {
      setCommands([]);
      return;
    }
    let cancelled = false;
    api
      .getSessionCommands(selectedId)
      .then((list) => {
        if (!cancelled) setCommands(mergeSlashCommands(list));
      })
      .catch(() => {
        if (!cancelled) setCommands(mergeSlashCommands([]));
      });
    return () => {
      cancelled = true;
    };
  }, [phase, selectedId, commandRefreshKey]);

  // Prewarm is armed once per selection/source transition: the first composer
  // focus/keystroke on a history session starts the daemon's auto-resume in
  // the background (fire-and-forget; selection alone never spawns a process).
  useEffect(() => {
    prewarmedRef.current = null;
  }, [selectedId, commandRefreshKey]);

  // Single deduped `get_models` request per session: both the source flip below
  // and snapshots with an empty model list funnel through it.
  const ensureModels = useCallback((id: string) => {
    const current = convRef.current;
    if (current && current.sessionId === id && current.models.length > 0) return;
    const pending = modelsFetchRef.current;
    if (pending && pending.id === id && Date.now() - pending.at < MODELS_FETCH_GRACE_MS) return;
    modelsFetchRef.current = { id, at: Date.now() };
    void api
      .getSessionModels(id)
      .then((models) => {
        modelsFetchRef.current = null;
        if (models.length === 0) return;
        setConv((prev) => (prev && prev.sessionId === id ? setConversationModels(prev, models) : prev));
      })
      .catch(() => {
        // Non-fatal: the picker stays empty until the menu is reopened.
        modelsFetchRef.current = null;
      });
  }, []);

  // A history session that just became live/daemon may not have delivered a
  // fresh snapshot with models yet (only a `session` summary / `state` event):
  // fill the model picker once the source flips.
  useEffect(() => {
    if (phase !== "ready" || !selectedId || !convSource || convSource === "history") return;
    ensureModels(selectedId);
  }, [phase, selectedId, convSource, ensureModels]);

  const handleWake = useCallback(() => {
    const id = selectedRef.current;
    if (!id) return;
    if (prewarmedRef.current === id) return;
    const current = convRef.current;
    const source = current && current.sessionId === id ? current.source : null;
    if (source !== "history") return;
    prewarmedRef.current = id;
    void api
      .prewarmSession(id)
      .then((result) => {
        // Already live — e.g. the same session is open in a terminal pi: nothing was
        // spawned, so just refresh so the live session shows up once bridged.
        if (result.disposition === "live") void refreshSessions();
      })
      .catch(() => {
        // Best effort; the next command (or another focus) resumes again.
      });
  }, [refreshSessions]);

  // --- session SSE stream --------------------------------------------------
  useEffect(() => {
    if (phase !== "ready" || !selectedId) {
      setConv(null);
      setConn("idle");
      return;
    }
    let disposed = false;
    // Cached conversations render immediately and resume from their `seq`;
    // uncached ones start empty and get the daemon's snapshot. Pending local
    // echoes belong to the moment of sending, so they are dropped here (session
    // switch / reconnect): the snapshot or replay then carries the real message.
    const cached = conversationCache.get(selectedId);
    setConv(cached ? dropPendingLocalMessages(cached) : cached);
    setConn("connecting");

    const source = api.openSessionStream(
      selectedId,
      {
        onSnapshot: (snapshot) => {
          if (disposed) return;
          const snapshotId = typeof snapshot.id === "string" && snapshot.id ? snapshot.id : selectedId;
          if (snapshotId !== selectedId) return;
          // A fresh snapshot replaces the conversation (and its pagination), so
          // any older-page request from before it must not apply.
          invalidateOlderPage();
          setConv((prev) => reconcileSnapshot(prev && prev.sessionId === selectedId ? prev : null, snapshot));
          setConn("open");
          // Snapshots may carry an empty model list; fill it through get_models.
          if ((snapshot.models?.length ?? 0) === 0 && snapshot.source !== "history") ensureModels(selectedId);
        },
        onResume: () => {
          if (disposed) return;
          // The replayed `event` frames carry their own seq; `resume` only means
          // the daemon caught us up without a snapshot, so the stream is live now.
          setConn("open");
        },
        onEvent: (envelope) => {
          if (disposed) return;
          setConv((prev) => (prev && prev.sessionId === selectedId ? applyEvent(prev, envelope) : prev));
        },
        onSession: (summary) => {
          if (disposed) return;
          if (summary.id && summary.id !== selectedId) return;
          setConv((prev) => (prev && prev.sessionId === selectedId ? applySessionSummary(prev, summary) : prev));
          setSessions((prev) => prev.map((session) => (session.id === summary.id ? { ...session, ...summary } : session)));
        },
        onHandoff: (handoff) => {
          if (disposed) return;
          if (handoff.sessionId === selectedId) return;
          void refreshSessions();
          selectSession(handoff.sessionId);
        },
        onError: () => {
          if (disposed) return;
          setConn("reconnecting");
        },
      },
      { since: cached?.seq ?? null },
    );

    return () => {
      disposed = true;
      source.close();
    };
  }, [phase, selectedId, refreshSessions, selectSession, invalidateOlderPage, ensureModels]);

  // --- older entries pagination -------------------------------------------
  const handleLoadOlder = useCallback(async () => {
    const id = selectedRef.current;
    if (!id) return;
    const current = convRef.current;
    if (!current || current.sessionId !== id) return;
    if (olderLoadingRef.current) return;
    const refreshingStale = olderStaleRef.current;
    if (!refreshingStale && (!current.hasMoreOlder || !current.olderCursor)) return;

    const token = ++olderTokenRef.current;
    olderLoadingRef.current = true;
    setOlderLoading(true);
    setOlderError(null);
    const finish = () => {
      if (olderTokenRef.current !== token) return;
      olderLoadingRef.current = false;
      setOlderLoading(false);
    };

    // A stale cursor no longer resolves (branch changed). Refresh the snapshot
    // once on explicit retry instead of looping on the dead cursor.
    if (refreshingStale) {
      try {
        const result = await api.getSession(id);
        if (olderTokenRef.current !== token || selectedRef.current !== id) return;
        const snapshot = result?.snapshot;
        const prev = convRef.current;
        if (
          snapshot &&
          prev &&
          prev.sessionId === id &&
          (typeof snapshot.id !== "string" || !snapshot.id || snapshot.id === id) &&
          !(typeof snapshot.seq === "number" && Number.isFinite(snapshot.seq) && snapshot.seq < prev.seq)
        ) {
          olderStaleRef.current = false;
          setConv(conversationFromSnapshot(snapshot));
          setOlderError(null);
        } else {
          setOlderError("Conversation changed while refreshing — retry to reload older messages.");
        }
      } catch (error) {
        if (olderTokenRef.current !== token || selectedRef.current !== id) return;
        if (!(error instanceof ApiError && error.status === 401)) {
          setOlderError(describeError(error, "Could not refresh this conversation"));
        }
      } finally {
        finish();
      }
      return;
    }

    const cursor = current.olderCursor as string;
    try {
      const page = await api.getSessionEntries(id, { before: cursor });
      if (olderTokenRef.current !== token || selectedRef.current !== id) return;
      setConv((prev) =>
        prev && prev.sessionId === id && prev.olderCursor === cursor ? applyOlderPage(prev, page) : prev,
      );
      setOlderError(null);
    } catch (error) {
      if (olderTokenRef.current !== token || selectedRef.current !== id) return;
      if (error instanceof ApiError && error.status === 401) return;
      if (error instanceof ApiError && error.code === "cursor_stale") {
        olderStaleRef.current = true;
      }
      setOlderError(describeError(error, "Could not load older messages"));
    } finally {
      finish();
    }
  }, []);

  // --- actions -------------------------------------------------------------
  const handleAbort = useCallback(() => {
    const id = selectedRef.current;
    if (!id) return;
    void api.abortSession(id).catch((error) => {
      if (error instanceof ApiError && error.status === 401) return;
      pushToast(describeError(error, "Stop failed"));
    });
  }, [pushToast]);

  const handleSetModel = useCallback(
    async (provider: string, modelId: string) => {
      const id = selectedRef.current;
      if (!id) return;
      const wasHistory = convRef.current?.sessionId === id && convRef.current?.source === "history";
      try {
        await api.setSessionModel(id, provider, modelId);
        setConv((prev) => (prev && prev.sessionId === id ? { ...prev, model: { provider, id: modelId } } : prev));
        if (wasHistory) void refreshSessions();
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) return;
        pushToast(describeError(error, "Model change failed"));
      }
    },
    [pushToast, refreshSessions],
  );

  const handleSetThinking = useCallback(
    async (level: ThinkingLevel) => {
      const id = selectedRef.current;
      if (!id) return;
      const wasHistory = convRef.current?.sessionId === id && convRef.current?.source === "history";
      try {
        await api.setSessionThinking(id, level);
        setConv((prev) => (prev && prev.sessionId === id ? { ...prev, thinkingLevel: level } : prev));
        if (wasHistory) void refreshSessions();
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) return;
        pushToast(describeError(error, "Thinking level change failed"));
      }
    },
    [pushToast, refreshSessions],
  );

  const handleCloseSession = useCallback(async () => {
    const id = selectedRef.current;
    if (!id) return;
    try {
      const { closed } = await api.stopSession(id);
      if (closed === "live") {
        pushToast("Asked the terminal pi to quit", "info");
      } else {
        pushToast("Stopped the daemon-owned session", "info");
      }
      void refreshSessions();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return;
      pushToast(describeError(error, "Close session failed"));
    }
  }, [pushToast, refreshSessions]);

  /** Client-side only: drop the selection and its stream; no pi process is touched. */
  const handleDisconnect = useCallback(() => {
    selectSession(null);
  }, [selectSession]);

  const handleCreateSession = useCallback(
    async (cwd: string): Promise<boolean> => {
      try {
        const { id } = await api.createSession(cwd || undefined);
        recentSelectionRef.current = { id, at: Date.now() };
        selectSession(id);
        setNewSessionOpen(false);
        pushToast("Started a new daemon session", "info");
        void refreshSessions();
        return true;
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 401)) {
          pushToast(describeError(error, "Could not start a session"));
        }
        return false;
      }
    },
    [pushToast, refreshSessions, selectSession],
  );

  /**
   * A session that turns out to be live in a terminal pi (another process owns it,
   * possibly with its extension between reconnects): tell the user which process,
   * refresh the list and re-attach so the live session is shown as soon as its
   * extension reconnects. Returns true when it handled the error.
   */
  const reportLiveElsewhere = useCallback(
    (error: unknown): boolean => {
      if (!(error instanceof ApiError)) return false;
      if (error.code !== "live_elsewhere" && error.code !== "already_live") return false;
      const id = selectedRef.current;
      pushToast(
        error.pid
          ? `This session is already running in terminal pi process ${error.pid}. Use Close session to quit it there.`
          : "This session is already running in a terminal pi process. Use Close session to quit it there.",
        "error",
      );
      void refreshSessions().then((list) => {
        // Pick the live session up (a no-op when it is already selected).
        if (id && list?.some((session) => session.id === id)) selectSession(id);
      });
      return true;
    },
    [pushToast, refreshSessions, selectSession],
  );

  const handleSend = useCallback(
    async (text: string, deliverAs: DeliverAs | undefined, images: PromptImage[]): Promise<boolean> => {
      const id = selectedRef.current;
      if (!id) return false;
      const wasHistory = convRef.current?.sessionId === id && convRef.current?.source === "history";

      // Built-in pi slash commands need the terminal UI in pi; the web maps the
      // ones a browser can execute onto daemon commands (and explains the rest).
      const parsed = parseSlashCommand(text);
      const builtin = parsed ? resolveBuiltinAction(parsed.name, parsed.args) : null;
      if (builtin) {
        try {
          if (builtin.kind === "terminal_only") {
            pushToast(`/${builtin.name} needs the pi terminal (TUI); not available in the browser.`, "info");
            return false;
          }
          if (builtin.kind === "hint") {
            pushToast(builtin.message, "info");
            return false;
          }
          if (builtin.kind === "new_session") {
            const res = await api.sendCommand<{ id?: unknown; cancelled?: unknown }>(id, { command: "new_session" });
            const newId = res.data && typeof res.data.id === "string" && res.data.id ? res.data.id : null;
            if (newId && newId !== id) {
              recentSelectionRef.current = { id: newId, at: Date.now() };
              selectSession(newId);
            }
            pushToast("Started a new session", "info");
            void refreshSessions();
            return true;
          }
          if (builtin.kind === "model") {
            const reference = builtin.reference.trim();
            let provider: string | undefined;
            let modelId: string | undefined;
            if (reference.includes("/")) {
              const slash = reference.indexOf("/");
              provider = reference.slice(0, slash);
              modelId = reference.slice(slash + 1);
            } else {
              const matches = (convRef.current?.models ?? []).filter((model) => model.id === reference);
              if (matches.length === 1) {
                provider = matches[0].provider;
                modelId = matches[0].id;
              } else {
                pushToast(
                  matches.length > 1 ? "Model name is ambiguous; use /model provider/id." : "Unknown model; use /model provider/id.",
                  "error",
                );
                return false;
              }
            }
            if (!provider || !modelId) {
              pushToast("Usage: /model [provider/model]", "info");
              return false;
            }
            await api.setSessionModel(id, provider, modelId);
            setConv((prev) => (prev && prev.sessionId === id ? { ...prev, model: { provider: provider!, id: modelId! } } : prev));
            if (wasHistory) void refreshSessions();
            return true;
          }
          // builtin.kind === "command"
          const fields = builtin.fields ?? {};
          await api.sendCommand(id, { command: builtin.command, ...fields });
          if (builtin.command === "set_thinking" && typeof fields.level === "string") {
            const level = fields.level;
            setConv((prev) => (prev && prev.sessionId === id ? { ...prev, thinkingLevel: level } : prev));
          }
          if (builtin.command === "set_session_name") void refreshSessions();
          if (builtin.command === "compact") pushToast("Compaction started", "info");
          if (wasHistory) void refreshSessions();
          return true;
        } catch (error) {
          if (!(error instanceof ApiError && error.status === 401)) {
            if (!reportLiveElsewhere(error)) pushToast(describeError(error, `/${parsed?.name ?? "command"} failed`));
          }
          return false;
        }
      }

      // Slash prompts go through pi's prompt-template expansion so extension
      // commands / skills / templates execute on the pi side.
      const expandPromptTemplates = isSlashPrompt(text) ? true : undefined;
      // Local optimistic echo (R1): conversation content is 100% SSE-driven, so a
      // sent message stays invisible until pi reports it back — for a steered
      // message on a busy session that is only after the current turn. Plain
      // prompts only: slash commands/templates may add no user entry at all, so an
      // echo there could linger. Dropped again if the request itself fails.
      const now = Date.now();
      const echoId = isSlashPrompt(text) ? null : localUserMessageId(text, now);
      if (echoId) {
        const echoImages: ImageContent[] = images.map((image) => ({
          type: "image",
          data: image.data,
          mimeType: image.mimeType,
        }));
        setConv((prev) => (prev && prev.sessionId === id ? appendLocalUserMessage(prev, text, now, echoImages) : prev));
      }
      try {
        const result = await api.promptSession(id, text, {
          deliverAs,
          images: images.length > 0 ? images : undefined,
          expandPromptTemplates,
        });
        // `pending` means pi accepted the message but did not ack in time (slow
        // prompt preflight / still-starting session): it WILL be delivered, so the
        // draft stays cleared and no "Send failed" is shown (a retry would send it
        // twice).
        if (api.promptDisposition(result) === "pending") {
          pushToast("Sent — the agent is still starting or busy; your message will be delivered as soon as it is ready", "info");
        }
        if (wasHistory) void refreshSessions();
        return true;
      } catch (error) {
        if (echoId) setConv((prev) => (prev && prev.sessionId === id ? removeLocalUserMessage(prev, echoId) : prev));
        if (!(error instanceof ApiError && error.status === 401) && !reportLiveElsewhere(error)) {
          pushToast(describeError(error, "Send failed"));
        }
        return false;
      }
    },
    [pushToast, refreshSessions, selectSession, reportLiveElsewhere],
  );

  const handleRefreshModels = useCallback(() => {
    const id = selectedRef.current;
    if (!id) return;
    void api
      .getSessionModels(id)
      .then((models) => {
        if (models.length === 0) return;
        setConv((prev) => (prev && prev.sessionId === id ? setConversationModels(prev, models) : prev));
      })
      .catch(() => {
        // Ignore; the picker stays as-is.
      });
  }, []);

  // --- render --------------------------------------------------------------
  if (phase === "loading") {
    return (
      <div className="boot-screen">
        <span className="spinner spinner-lg" />
        <span className="boot-text">Connecting to pi-web…</span>
      </div>
    );
  }

  if (phase === "login") {
    return (
      <Login onSubmit={handleLogin} busy={loginBusy} error={loginError} passwordRequired={passwordRequired} />
    );
  }

  const hasSelection = Boolean(selectedId);
  const sessionState = conv?.state ?? selectedSummary?.state ?? "offline";
  const sessionSource = conv?.source ?? selectedSummary?.source ?? "history";
  const selectorsModel = conv?.model ?? selectedSummary?.model ?? null;
  const selectorsThinkingLevel = conv?.thinkingLevel ?? selectedSummary?.thinkingLevel ?? null;
  const selectorsModels = conv?.models ?? [];
  // Same rule the header used: live/idle sessions plus wakeable history ones.
  const selectorsInteractive = conv !== null && (sessionState !== "offline" || sessionSource === "history");

  return (
    <div className={`app-shell${sidebarOpen ? " sidebar-open" : ""}`}>
      <Sidebar
        sessions={sessions}
        selectedId={selectedId}
        onSelect={selectSession}
        onToast={pushToast}
        onRefreshSessions={refreshSessions}
        panel={panelControls}
      />
      <LayoutResizer
        kind="sidebar"
        label="Resize sidebar"
        width={layout.sidebarWidth}
        bounds={SIDEBAR_BOUNDS}
        cssVar="--sidebar-w"
        target={layoutTarget}
        onCommit={(value) => commitLayout({ sidebarWidth: value })}
        onReset={() => commitLayout({ sidebarWidth: DEFAULT_SIDEBAR_WIDTH })}
      />
      {sidebarOpen && (
        <div className="sidebar-backdrop" role="presentation" onClick={() => setSidebarOpen(false)} />
      )}
      <main className="main-area">
        <Header
          summary={selectedSummary}
          conv={conv}
          conn={conn}
          hasSelection={hasSelection}
          onMenu={() => setSidebarOpen((value) => !value)}
          onCloseSession={() => void handleCloseSession()}
          onDisconnect={handleDisconnect}
        />
        <div className="main-body" ref={mainRef}>
          <ChatView
            conv={conv}
            selected={hasSelection}
            conn={conn}
            hasSessions={sessions.length > 0}
            onNewSession={() => setNewSessionOpen(true)}
            hasMoreOlder={conv && conv.sessionId === selectedId ? conv.hasMoreOlder : false}
            loadingOlder={olderLoading}
            olderError={olderError}
            onLoadOlder={handleLoadOlder}
          />
          {hasSelection && (
            <div className="composer-dock">
              <Composer
                conv={conv}
                commands={commands}
                slotHost={composerSlotHost}
                model={selectorsModel}
                thinkingLevel={selectorsThinkingLevel}
                models={selectorsModels}
                interactive={selectorsInteractive}
                onSetModel={(provider, modelId) => void handleSetModel(provider, modelId)}
                onSetThinking={(level) => void handleSetThinking(level)}
                onRefreshModels={handleRefreshModels}
                onSend={handleSend}
                onAbort={handleAbort}
                onWake={handleWake}
                onToast={pushToast}
                keymap={keymap}
                onSetKeybindingOverride={handleSetKeybindingOverride}
                onResetKeybindings={handleResetKeybindings}
              />
            </div>
          )}
          <LayoutResizer
            kind="chat"
            label="Resize chat column"
            width={layout.chatWidth}
            bounds={CHAT_BOUNDS}
            availableMax={chatAvailableMax}
            scale={2}
            cssVar="--chat-w"
            target={layoutTarget}
            onCommit={(value) => commitLayout({ chatWidth: value })}
            onReset={() => commitLayout({ chatWidth: DEFAULT_CHAT_WIDTH })}
          />
        </div>
      </main>

      <RightPanel panelId={rightPanelId} host={rightPanelSlotHost} onClose={() => setRightPanelId(null)} />

      {newSessionOpen && (
        <NewSessionDialog onCancel={() => setNewSessionOpen(false)} onCreate={handleCreateSession} />
      )}
      <Toasts toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
