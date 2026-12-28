import { useCallback, useEffect, useRef, useState } from "react";
import * as api from "./api.ts";
import { ApiError, describeError } from "./api.ts";
import type {
  ConnectionState,
  ConversationState,
  DeliverAs,
  PromptImage,
  SessionSummary,
  ThinkingLevel,
  UiPromptOutcome,
  UiPromptRequest,
} from "./types.ts";
import {
  applyEvent,
  applySessionSummary,
  conversationFromSnapshot,
  pendingPrompt,
  removePendingPrompt,
  setConversationModels,
} from "./stream.ts";
import { Login } from "./components/Login.tsx";
import { Sidebar } from "./components/Sidebar.tsx";
import { Header } from "./components/Header.tsx";
import { ChatView } from "./components/ChatView.tsx";
import { Composer } from "./components/Composer.tsx";
import { PromptDialog } from "./components/PromptDialog.tsx";
import { NewSessionDialog } from "./components/NewSessionDialog.tsx";
import { Toasts } from "./components/Toasts.tsx";
import type { Toast, ToastKind } from "./components/Toasts.tsx";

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
  const [sessionsLoaded, setSessionsLoaded] = useState(false);
  const [daemonReachable, setDaemonReachable] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(readStoredSelection);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [newSessionOpen, setNewSessionOpen] = useState(false);

  // --- live conversation --------------------------------------------------
  const [conv, setConv] = useState<ConversationState | null>(null);
  const [conn, setConn] = useState<ConnectionState>("idle");
  const [streamNonce, setStreamNonce] = useState(0);

  // --- toasts -------------------------------------------------------------
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastSeq = useRef(0);

  const selectedRef = useRef<string | null>(selectedId);
  selectedRef.current = selectedId;
  const recentSelectionRef = useRef<{ id: string; at: number } | null>(null);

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
      setPhase((prev) => (prev === "ready" ? "login" : prev));
      setSessions([]);
      setSessionsLoaded(false);
      setConv(null);
      setConn("idle");
    });
    return () => api.setUnauthorizedHandler(null);
  }, []);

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
  useEffect(() => {
    const title = conv?.title || (sessions.find((session) => session.id === selectedId)?.title ?? "");
    document.title = title ? `${title} · pi-web` : "pi-web";
  }, [conv?.title, sessions, selectedId]);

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

  const handleLogout = useCallback(async () => {
    await api.logout();
    setSessions([]);
    setSessionsLoaded(false);
    setConv(null);
    setConn("idle");
    setSelectedId(null);
    setLoginError(null);
    setPhase("login");
  }, []);

  // --- sessions list (poll + refresh after actions) -----------------------
  const refreshSessions = useCallback(async (): Promise<SessionSummary[] | null> => {
    try {
      const list = await api.listSessions();
      setSessions(list);
      setSessionsLoaded(true);
      setDaemonReachable(true);
      return list;
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 401)) setDaemonReachable(false);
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

  const selectSession = useCallback((id: string | null) => {
    setSidebarOpen(false);
    if (selectedRef.current === id) return;
    setConv(null);
    setConn(id ? "connecting" : "idle");
    setSelectedId(id);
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

    const source = api.openSessionStream(selectedId, {
      onSnapshot: (snapshot) => {
        if (disposed) return;
        const snapshotId = typeof snapshot.id === "string" && snapshot.id ? snapshot.id : selectedId;
        if (snapshotId !== selectedId) return;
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
  }, [phase, selectedId, streamNonce, refreshSessions, selectSession]);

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
      try {
        await api.setSessionModel(id, provider, modelId);
        setConv((prev) => (prev && prev.sessionId === id ? { ...prev, model: { provider, id: modelId } } : prev));
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) return;
        pushToast(describeError(error, "Model change failed"));
      }
    },
    [pushToast],
  );

  const handleSetThinking = useCallback(
    async (level: ThinkingLevel) => {
      const id = selectedRef.current;
      if (!id) return;
      try {
        await api.setSessionThinking(id, level);
        setConv((prev) => (prev && prev.sessionId === id ? { ...prev, thinkingLevel: level } : prev));
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) return;
        pushToast(describeError(error, "Thinking level change failed"));
      }
    },
    [pushToast],
  );

  const handleResume = useCallback(async () => {
    const id = selectedRef.current;
    if (!id) return;
    try {
      await api.resumeSession(id);
      pushToast("Resuming session in the daemon…", "info");
      void refreshSessions();
      setStreamNonce((value) => value + 1);
      // Give the daemon-owned rpc child a moment to register, then reconnect again.
      window.setTimeout(() => {
        setStreamNonce((value) => value + 1);
        void refreshSessions();
      }, 700);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return;
      if (error instanceof ApiError && error.code === "already_live") {
        setStreamNonce((value) => value + 1);
        void refreshSessions();
        return;
      }
      pushToast(describeError(error, "Resume failed"));
    }
  }, [pushToast, refreshSessions]);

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
      try {
        await api.promptSession(id, text, { deliverAs, images: images.length > 0 ? images : undefined });
        return true;
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 401)) pushToast(describeError(error, "Send failed"));
        return false;
      }
    },
    [pushToast],
  );

  const handlePromptResult = useCallback(
    async (prompt: UiPromptRequest, outcome: UiPromptOutcome) => {
      const id = selectedRef.current;
      if (!id) return;
      try {
        await api.submitUiPromptResult(id, prompt.requestId, outcome);
        setConv((prev) => (prev && prev.sessionId === id ? removePendingPrompt(prev, prompt.requestId) : prev));
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) return;
        if (error instanceof ApiError && error.code === "not_found") {
          // Already settled (terminal/timeout): drop it locally.
          setConv((prev) => (prev && prev.sessionId === id ? removePendingPrompt(prev, prompt.requestId) : prev));
          return;
        }
        pushToast(describeError(error, "Prompt failed"));
      }
    },
    [pushToast],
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
  const selectedSummary = selectedId ? (sessions.find((session) => session.id === selectedId) ?? null) : null;
  const pending = conv ? pendingPrompt(conv) : null;
  const promptCount = conv?.pendingUiPrompts.length ?? 0;

  return (
    <div className={`app-shell${sidebarOpen ? " sidebar-open" : ""}`}>
      <Sidebar
        sessions={sessions}
        sessionsLoaded={sessionsLoaded}
        daemonReachable={daemonReachable}
        selectedId={selectedId}
        onSelect={selectSession}
        onNewSession={() => setNewSessionOpen(true)}
        onLogout={() => void handleLogout()}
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
          onAbort={handleAbort}
          onSetModel={(provider, modelId) => void handleSetModel(provider, modelId)}
          onSetThinking={(level) => void handleSetThinking(level)}
          onResume={() => void handleResume()}
          onStopDaemon={() => void handleStopDaemon()}
          onRefreshModels={handleRefreshModels}
        />
        <ChatView
          conv={conv}
          selected={hasSelection}
          conn={conn}
          hasSessions={sessions.length > 0}
          onNewSession={() => setNewSessionOpen(true)}
        />
        {hasSelection && (
          <Composer
            conv={conv}
            onSend={handleSend}
            onAbort={handleAbort}
            onResume={() => void handleResume()}
            onToast={pushToast}
          />
        )}
      </main>

      {pending && (
        <PromptDialog
          key={pending.requestId}
          prompt={pending}
          queued={promptCount - 1}
          onSubmit={handlePromptResult}
        />
      )}
      {newSessionOpen && (
        <NewSessionDialog onCancel={() => setNewSessionOpen(false)} onCreate={handleCreateSession} />
      )}
      <Toasts toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
