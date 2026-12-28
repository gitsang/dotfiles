import { useCallback, useEffect, useRef, useState } from "react";
import * as api from "./api.ts";
import { ApiError, describeError } from "./api.ts";
import type {
  ConnectionState,
  ConversationState,
  DeliverAs,
  EditorTextInjection,
  NoticeLevel,
  PromptImage,
  SessionSummary,
  ThinkingLevel,
  UiCommand,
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
import { isSlashPrompt, mergeSlashCommands, parseSlashCommand, resolveBuiltinAction } from "./commands.ts";
import { Login } from "./components/Login.tsx";
import { Sidebar } from "./components/Sidebar.tsx";
import { Header } from "./components/Header.tsx";
import { ChatView } from "./components/ChatView.tsx";
import { Composer } from "./components/Composer.tsx";
import {
  Notices,
  UiFooterSurface,
  UiHeaderSurface,
  UiStatusBar,
  UiWidgetsSurface,
} from "./components/PluginSurfaces.tsx";
import type { NoticeItem } from "./components/PluginSurfaces.tsx";
import { PromptDialog } from "./components/PromptDialog.tsx";
import { NewSessionDialog } from "./components/NewSessionDialog.tsx";
import { Toasts } from "./components/Toasts.tsx";
import type { Toast, ToastKind } from "./components/Toasts.tsx";

type AuthPhase = "loading" | "login" | "ready";

const SELECTED_KEY = "pi-web.selectedSession";
const SESSION_POLL_MS = 2000;
const RECENT_SELECTION_GRACE_MS = 15000;
const MAX_NOTICES = 5;
const NOTICE_INFO_TTL_MS = 10_000;
const NOTICE_DEDUPE_MS = 4000;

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

  // --- toasts + plugin notices -------------------------------------------
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastSeq = useRef(0);
  const [notices, setNotices] = useState<NoticeItem[]>([]);
  const noticeSeq = useRef(0);
  const lastNoticeRef = useRef<{ message: string; level: NoticeLevel; at: number } | null>(null);

  // --- slash commands + editor_text injection ----------------------------
  const [commands, setCommands] = useState<UiCommand[]>([]);
  const [editorInject, setEditorInject] = useState<EditorTextInjection | null>(null);
  const editorInjectSeq = useRef(0);

  const selectedRef = useRef<string | null>(selectedId);
  selectedRef.current = selectedId;
  const convRef = useRef<ConversationState | null>(conv);
  convRef.current = conv;
  const recentSelectionRef = useRef<{ id: string; at: number } | null>(null);
  const prewarmedRef = useRef<string | null>(null);
  const eventSeqRef = useRef(0);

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

  const dismissNotice = useCallback((id: number) => {
    setNotices((prev) => prev.filter((notice) => notice.id !== id));
  }, []);

  const clearNotices = useCallback(() => {
    lastNoticeRef.current = null;
    setNotices([]);
  }, []);

  /**
   * `notice` events (`ctx.ui.notify`): transient stack above the composer.
   * `info` auto-dismisses after 10s; `warning`/`error` stay until dismissed.
   * Identical consecutive messages within a few seconds are deduped.
   */
  const pushNotice = useCallback((level: NoticeLevel, message: string) => {
    const text = typeof message === "string" ? message.trim() : "";
    if (!text) return;
    const now = Date.now();
    const last = lastNoticeRef.current;
    if (last && last.message === text && last.level === level && now - last.at < NOTICE_DEDUPE_MS) {
      last.at = now;
      return;
    }
    lastNoticeRef.current = { message: text, level, at: now };
    const id = ++noticeSeq.current;
    setNotices((prev) => [...prev.slice(-(MAX_NOTICES - 1)), { id, level, message: text }]);
    if (level === "info") {
      window.setTimeout(() => {
        setNotices((prev) => prev.filter((notice) => notice.id !== id));
      }, NOTICE_INFO_TTL_MS);
    }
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
      setCommands([]);
      setEditorInject(null);
      clearNotices();
    });
    return () => api.setUnauthorizedHandler(null);
  }, [clearNotices]);

  // Persist the selected session id across reloads.
  useEffect(() => {
    try {
      if (selectedId) window.localStorage.setItem(SELECTED_KEY, selectedId);
      else window.localStorage.removeItem(SELECTED_KEY);
    } catch {
      // localStorage unavailable: ignore.
    }
  }, [selectedId]);

  // Reflect the active session in the document title: a plugin `windowTitle`
  // (`ctx.ui.setTitle`) wins; otherwise the session title, else `pi-web`.
  const windowTitle = conv && conv.sessionId === selectedId ? conv.ui.windowTitle : null;
  const fallbackTitle = (conv && conv.sessionId === selectedId ? conv.title : "") || selectedSummary?.title || "";
  useEffect(() => {
    if (windowTitle) {
      document.title = windowTitle;
      return;
    }
    document.title = fallbackTitle ? `${fallbackTitle} · pi-web` : "pi-web";
  }, [windowTitle, fallbackTitle]);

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
    setCommands([]);
    setEditorInject(null);
    clearNotices();
    setPhase("login");
  }, [clearNotices]);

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

  const selectSession = useCallback(
    (id: string | null) => {
      setSidebarOpen(false);
      if (selectedRef.current === id) return;
      setConv(null);
      setConn(id ? "connecting" : "idle");
      setEditorInject(null);
      clearNotices();
      setSelectedId(id);
    },
    [clearNotices],
  );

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
        // Transient surface events with side effects (notice stack, composer
        // injection) are handled here; the reducer only advances the watermark.
        const rawSeq = (envelope as { seq?: unknown }).seq;
        const seq = typeof rawSeq === "number" && Number.isFinite(rawSeq) ? rawSeq : eventSeqRef.current + 1;
        if (seq > eventSeqRef.current) {
          eventSeqRef.current = seq;
          const event = envelope.event;
          if (event && typeof event === "object") {
            if (event.type === "notice") {
              const level: NoticeLevel = event.level === "warning" || event.level === "error" ? event.level : "info";
              if (typeof event.message === "string") pushNotice(level, event.message);
            } else if (event.type === "editor_text") {
              const text = typeof event.text === "string" ? event.text : "";
              const mode = event.mode === "append" ? "append" : "set";
              setEditorInject({ seq: ++editorInjectSeq.current, text, mode });
            }
          }
        }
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
  }, [phase, selectedId, refreshSessions, selectSession, pushNotice]);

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
  const pending = conv ? pendingPrompt(conv) : null;
  const promptCount = conv?.pendingUiPrompts.length ?? 0;
  const ui = conv && conv.sessionId === selectedId ? conv.ui : null;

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
          onStopDaemon={() => void handleStopDaemon()}
          onRefreshModels={handleRefreshModels}
        />
        <UiHeaderSurface lines={ui?.header ?? null} />
        <ChatView
          conv={conv}
          selected={hasSelection}
          conn={conn}
          hasSessions={sessions.length > 0}
          onNewSession={() => setNewSessionOpen(true)}
        />
        {hasSelection && (
          <div className="composer-dock">
            <Notices notices={notices} onDismiss={dismissNotice} />
            <UiWidgetsSurface widgets={ui?.widgets ?? []} placement="aboveEditor" />
            <Composer
              conv={conv}
              commands={commands}
              editorInject={editorInject}
              onSend={handleSend}
              onAbort={handleAbort}
              onWake={handleWake}
              onToast={pushToast}
            />
            <UiWidgetsSurface widgets={ui?.widgets ?? []} placement="belowEditor" />
            <UiFooterSurface lines={ui?.footer ?? null} />
            <UiStatusBar statuses={ui?.statuses ?? {}} />
          </div>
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
