import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as api from "./api.ts";
import { ApiError, describeError } from "./api.ts";
import type {
  ConnectionState,
  ConversationState,
  DeliverAs,
  PromptImage,
  SessionSummary,
  ThinkingLevel,
  UiCommand,
} from "./types.ts";
import {
  applyEvent,
  applyOlderPage,
  applySessionSummary,
  conversationFromSnapshot,
  setConversationModels,
} from "./stream.ts";
import { isSlashPrompt, mergeSlashCommands, parseSlashCommand, resolveBuiltinAction } from "./commands.ts";
import { Login } from "./components/Login.tsx";
import { Sidebar } from "./components/Sidebar.tsx";
import { Header } from "./components/Header.tsx";
import { ChatView } from "./components/ChatView.tsx";
import { Composer } from "./components/Composer.tsx";
import { NewSessionDialog } from "./components/NewSessionDialog.tsx";
import { Toasts } from "./components/Toasts.tsx";
import type { Toast, ToastKind } from "./components/Toasts.tsx";
import { loadPlugins, setHostActions, unloadPlugins } from "./plugins/runtime.tsx";
import { findSessionByAgentId } from "./plugins/session.ts";
import type { HostSlotProps } from "./plugins/types.ts";

type AuthPhase = "loading" | "login" | "ready";

const SELECTED_KEY = "pi-web.selectedSession";
const SESSION_POLL_MS = 2000;
const RECENT_SELECTION_GRACE_MS = 15000;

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

  const selectedRef = useRef<string | null>(selectedId);
  selectedRef.current = selectedId;
  const convRef = useRef<ConversationState | null>(conv);
  convRef.current = conv;
  const recentSelectionRef = useRef<{ id: string; at: number } | null>(null);
  const prewarmedRef = useRef<string | null>(null);
  const eventSeqRef = useRef(0);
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
      setPhase((prev) => (prev === "ready" ? "login" : prev));
      setSessions([]);
      setConv(null);
      setConn("idle");
      setCommands([]);
      invalidateOlderPage();
    });
    return () => api.setUnauthorizedHandler(null);
  }, [invalidateOlderPage]);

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
    const load = async () => {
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
        setSelectedId(null);
        setConv(null);
        setConn("idle");
      }
    };
    void load();
    const timer = window.setInterval(load, SESSION_POLL_MS);
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [phase, refreshSessions]);

  const selectSession = useCallback(
    (id: string | null) => {
      setSidebarOpen(false);
      if (selectedRef.current === id) return;
      setConv(null);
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
      const target = findSessionByAgentId(sessions, agentId);
      if (target) {
        selectSession(target.id);
        return;
      }
      pushToast(`No session found for agent ${agentId}`, "info");
    },
    [sessions, selectSession, pushToast],
  );

  useEffect(() => {
    setHostActions({ openSession: openSessionForAgent, toast: pushToast });
  }, [openSessionForAgent, pushToast]);

  const composerSlotHost = useMemo<HostSlotProps>(
    () => ({
      selectedSession: selectedSummary ? { id: selectedSummary.id, pid: selectedSummary.pid ?? null } : null,
      openSession: openSessionForAgent,
      toast: pushToast,
    }),
    [selectedSummary, openSessionForAgent, pushToast],
  );

  useEffect(() => {
    if (phase !== "ready") return;
    void loadPlugins();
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

  // A history session that just became live/daemon may not have delivered a
  // fresh snapshot with models yet (only a `session` summary / `state` event):
  // fill the model picker once the source flips.
  useEffect(() => {
    if (phase !== "ready" || !selectedId || !convSource || convSource === "history") return;
    if ((convRef.current?.models.length ?? 0) > 0) return;
    let cancelled = false;
    api
      .getSessionModels(selectedId)
      .then((models) => {
        if (cancelled || models.length === 0) return;
        setConv((prev) => (prev && prev.sessionId === selectedId ? setConversationModels(prev, models) : prev));
      })
      .catch(() => {
        // Non-fatal: the picker stays empty until the menu is reopened.
      });
    return () => {
      cancelled = true;
    };
  }, [phase, selectedId, convSource]);

  const handleWake = useCallback(() => {
    const id = selectedRef.current;
    if (!id) return;
    if (prewarmedRef.current === id) return;
    const current = convRef.current;
    const source = current && current.sessionId === id ? current.source : null;
    if (source !== "history") return;
    prewarmedRef.current = id;
    void api.prewarmSession(id).catch(() => {
      // Best effort; the next command (or another focus) resumes again.
    });
  }, []);

  // --- session SSE stream --------------------------------------------------
  useEffect(() => {
    if (phase !== "ready" || !selectedId) {
      setConv(null);
      setConn("idle");
      return;
    }
    let disposed = false;
    setConv(null);
    setConn("connecting");
    eventSeqRef.current = 0;

    const source = api.openSessionStream(selectedId, {
      onSnapshot: (snapshot) => {
        if (disposed) return;
        const snapshotId = typeof snapshot.id === "string" && snapshot.id ? snapshot.id : selectedId;
        if (snapshotId !== selectedId) return;
        // A fresh snapshot replaces the conversation (and its pagination), so
        // any older-page request from before it must not apply.
        invalidateOlderPage();
        eventSeqRef.current =
          typeof snapshot.seq === "number" && Number.isFinite(snapshot.seq) ? snapshot.seq : eventSeqRef.current;
        setConv(conversationFromSnapshot(snapshot));
        setConn("open");
        // Snapshots may carry an empty model list; fill it through get_models.
        if ((snapshot.models?.length ?? 0) === 0 && snapshot.source !== "history") {
          void api
            .getSessionModels(selectedId)
            .then((models) => {
              if (disposed || models.length === 0) return;
              setConv((prev) => (prev && prev.sessionId === selectedId ? setConversationModels(prev, models) : prev));
            })
            .catch(() => {
              // Non-fatal: the model picker just stays empty.
            });
        }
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
    });

    return () => {
      disposed = true;
      source.close();
    };
  }, [phase, selectedId, refreshSessions, selectSession, invalidateOlderPage]);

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

  const handleStopDaemon = useCallback(async () => {
    const id = selectedRef.current;
    if (!id) return;
    try {
      await api.stopSession(id);
      pushToast("Stopped the daemon-owned session", "info");
      void refreshSessions();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return;
      pushToast(describeError(error, "Stop daemon failed"));
    }
  }, [pushToast, refreshSessions]);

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
            pushToast(describeError(error, `/${parsed?.name ?? "command"} failed`));
          }
          return false;
        }
      }

      // Slash prompts go through pi's prompt-template expansion so extension
      // commands / skills / templates execute on the pi side.
      const expandPromptTemplates = isSlashPrompt(text) ? true : undefined;
      try {
        await api.promptSession(id, text, {
          deliverAs,
          images: images.length > 0 ? images : undefined,
          expandPromptTemplates,
        });
        if (wasHistory) void refreshSessions();
        return true;
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 401)) pushToast(describeError(error, "Send failed"));
        return false;
      }
    },
    [pushToast, refreshSessions, selectSession],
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
          onStopDaemon={() => void handleStopDaemon()}
        />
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
            />
          </div>
        )}
      </main>

      {newSessionOpen && (
        <NewSessionDialog onCancel={() => setNewSessionOpen(false)} onCreate={handleCreateSession} />
      )}
      <Toasts toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
