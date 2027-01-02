import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as api from "./api.ts";
import { ApiError, describeError } from "./api.ts";
import type {
  ConnectionState,
  ConversationState,
  DeliverAs,
  ImageContent,
  ImportableSession,
  PromptImage,
  SessionSummary,
  ThinkingLevel,
  UiCommand,
} from "./types.ts";
import { guessHomeDir, isSelectableSession, uniqueCwds, type ActionResult } from "./launch.ts";
import { reportWebFocus, type SessionSelectionOrigin } from "./focus.ts";
import { IMPORTABLE_DIALOG_LIMIT } from "./importable.ts";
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
  SESSION_POLL_MS,
  TOAST_DEDUPE_MS,
  isDuplicateToast,
  sessionPollIntervalMs,
  shouldReconnectAfterHidden,
  shouldSkipPoll,
} from "./lifecycle.ts";
import {
  APP_HEIGHT_VAR,
  KEYBOARD_OPEN_CLASS,
  MOBILE_LAYOUT_QUERY,
  computeViewportAdjustment,
} from "./viewport.ts";
import {
  cachedSummaryToSummary,
  readSummaryCache,
  summaryCacheStorage,
  writeSummaryCache,
} from "./summaryCache.ts";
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
import {
  SYSTEM_LIGHT_QUERY,
  THEME_COLORS,
  applyResolvedTheme,
  readTheme,
  resolveTheme,
  themeStorage,
  writeTheme,
  type ThemePref,
} from "./theme.ts";
import { isSettingsShortcut } from "./settings.ts";
import { LoaderCircle } from "lucide-react";
import { Login } from "./components/Login.tsx";
import { Sidebar } from "./components/Sidebar.tsx";
import { RightPanel } from "./components/RightPanel.tsx";
import { MainView } from "./components/MainView.tsx";
import { LayoutResizer } from "./components/LayoutResizer.tsx";
import { Header } from "./components/Header.tsx";
import { ChatView } from "./components/ChatView.tsx";
import { Composer } from "./components/Composer.tsx";
import { StartCliDialog } from "./components/StartCliDialog.tsx";
import { ImportDialog } from "./components/ImportDialog.tsx";
import { SettingsDialog } from "./components/SettingsDialog.tsx";
import { showToast, TOAST_DURATION_MS, toastKey } from "./components/Toasts.tsx";
import type { ToastKind } from "./components/Toasts.tsx";
import { loadPlugins, setHostActions, unloadPlugins } from "./plugins/runtime.tsx";
import { resolveAgentSession, sessionNotFoundMessage } from "./plugins/session.ts";
import { useSlotSnapshot } from "./plugins/Slot.tsx";
import { resolveActiveMainView, toggleMainViewId } from "./plugins/mainView.ts";
import type { HostPanelControls, HostSlotProps, HostViewControls } from "./plugins/types.ts";

type AuthPhase = "loading" | "login" | "ready";

const SELECTED_KEY = "pi-web.selectedSession";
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

/**
 * Whether a document-level `Escape` press is free to close a shell overlay
 * (drawer / dock): never inside a text field (the composer uses Esc to
 * interrupt), never while a dropdown or a modal dialog is open — those own the
 * focus and must not have the shell close underneath them.
 */
function escapeIsFree(event: KeyboardEvent): boolean {
  if (event.key !== "Escape" || event.defaultPrevented) return false;
  const target = event.target as HTMLElement | null;
  if (target && (target.isContentEditable || /^(input|textarea|select)$/i.test(target.tagName))) return false;
  // Menus and floating pickers own the key: the shell must not close the
  // drawer / dock / main view underneath them. `[role="menu"]` covers the kit
  // `KitMenu` (Radix `DropdownMenu`); the filtered model picker is the shadcn
  // Combobox recipe (`Popover` + cmdk, `data-slot="popover-content"`) — its
  // panel is a labelled group, not a menu, so it needs its own probe. Both
  // replace the pre-shadcn `.menu-pop` probe.
  return !document.querySelector('[role="menu"], [data-slot="popover-content"], [aria-modal="true"]');
}

export default function App() {
  // --- auth ---------------------------------------------------------------
  const [phase, setPhase] = useState<AuthPhase>("loading");
  const [passwordRequired, setPasswordRequired] = useState(true);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loginBusy, setLoginBusy] = useState(false);

  // --- sessions + selection ----------------------------------------------
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  /** True once the first `GET /api/sessions` answered (gates the cached summary). */
  const [sessionsLoaded, setSessionsLoaded] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(readStoredSelection);
  /** False between an `offline` event and the next `online` (shown as a header badge). */
  const [online, setOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine !== false));
  /**
   * Bumped to force the selected session's SSE stream to reopen with the
   * cached `seq`: on `online`, on a bfcache restore (`pageshow.persisted`) and
   * after the tab spent long enough hidden that the socket is presumed dead.
   */
  const [streamEpoch, setStreamEpoch] = useState(0);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [startCliOpen, setStartCliOpen] = useState(false);
  const [startCliInitialCwd, setStartCliInitialCwd] = useState("");
  const [startCliSuggestions, setStartCliSuggestions] = useState<string[]>([]);
  const [importOpen, setImportOpen] = useState(false);
  /** Opens the Import-session dialog (header, chat empty state, `host.openImport`). */
  const openImportDialog = useCallback(() => setImportOpen(true), []);
  /** The one settings page (sidebar footer gear / `Ctrl+,`). */
  const [settingsOpen, setSettingsOpen] = useState(false);
  /** Contribution id of the open right-hand dock panel (`sidebar.right` slot). */
  const [rightPanelId, setRightPanelId] = useState<string | null>(null);
  /**
   * Contribution id requested as the active main view (`main` slot), or `null`
   * while the session window is shown. Resolved against the live contributions
   * below, so an unloaded plugin falls back to the session window. Not
   * persisted: a main view is a per-tab takeover, like the right-hand dock.
   */
  const [mainViewId, setMainViewId] = useState<string | null>(null);

  // --- live conversation --------------------------------------------------
  const [conv, setConv] = useState<ConversationState | null>(null);
  const [conn, setConn] = useState<ConnectionState>("idle");
  const [olderLoading, setOlderLoading] = useState(false);
  const [olderError, setOlderError] = useState<string | null>(null);

  // --- toasts -------------------------------------------------------------
  // Rendering is sonner's `<Toaster />` (main.tsx); the shell keeps the dedupe
  // window (`TOAST_DEDUPE_MS`, `isDuplicateToast`) and per-kind durations.
  /** Last-shown time per `kind:text` key so identical toasts collapse. */
  const toastSeenRef = useRef(new Map<string, number>());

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

  // --- theme (Auto / Dark / Light, `pi-web.theme`) -------------------------
  // `index.html` already set `data-theme` before the first paint; this keeps
  // it in sync when the user picks a theme or the OS scheme changes live.
  const [themePref, setThemePref] = useState<ThemePref>(() => readTheme(themeStorage()));
  const [systemLight, setSystemLight] = useState<boolean>(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia(SYSTEM_LIGHT_QUERY).matches
      : false,
  );
  const resolvedTheme = resolveTheme(themePref, !systemLight);
  useLayoutEffect(() => {
    if (typeof document === "undefined") return;
    applyResolvedTheme(resolvedTheme, document.documentElement);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", THEME_COLORS[resolvedTheme]);
  }, [resolvedTheme]);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const query = window.matchMedia(SYSTEM_LIGHT_QUERY);
    setSystemLight(query.matches);
    const onChange = (event: MediaQueryListEvent) => setSystemLight(event.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);
  const handleThemeChange = useCallback((next: ThemePref) => {
    setThemePref(next);
    writeTheme(next, themeStorage());
  }, []);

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
  /** Settings → Other: restore the default column widths (300px / 920px). */
  const handleResetLayout = useCallback(() => {
    commitLayout({ sidebarWidth: DEFAULT_SIDEBAR_WIDTH, chatWidth: DEFAULT_CHAT_WIDTH });
  }, [commitLayout]);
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
  const connRef = useRef<ConnectionState>(conn);
  connRef.current = conn;
  const recentSelectionRef = useRef<{ id: string; at: number } | null>(null);
  const modelsFetchRef = useRef<{ id: string; at: number } | null>(null);
  const olderTokenRef = useRef(0);
  const olderLoadingRef = useRef(false);
  const olderStaleRef = useRef(false);

  // Last-selected summary from the previous page load (`sessionStorage`): only
  // used until the first session list arrives, so a cold start on a slow link
  // shows the session's title/cwd immediately instead of "Untitled session".
  const summaryStorage = useMemo(() => summaryCacheStorage(), []);
  const cachedSelection = useMemo(() => readSummaryCache(summaryStorage), [summaryStorage]);
  const selectedSummary = selectedId
    ? (sessions.find((session) => session.id === selectedId) ??
      (!sessionsLoaded && cachedSelection && cachedSelection.id === selectedId
        ? cachedSummaryToSummary(cachedSelection)
        : null))
    : null;
  const selectedStarting = selectedSummary?.source === "starting";
  const convSource = conv && conv.sessionId === selectedId ? conv.source : null;
  const liveSessions = useMemo(() => sessions.filter((session) => session.source === "live"), [sessions]);

  const pushToast = useCallback((text: string, kind: ToastKind = "error") => {
    // Identical text within TOAST_DEDUPE_MS is one notification: a burst of
    // failing requests (weak network) must not stack five copies of it.
    const key = toastKey(kind, text);
    const now = Date.now();
    if (isDuplicateToast(toastSeenRef.current.get(key), now, TOAST_DEDUPE_MS)) return;
    toastSeenRef.current.set(key, now);
    showToast(kind, text, key);
    window.setTimeout(
      () => {
        if (toastSeenRef.current.get(key) === now) toastSeenRef.current.delete(key);
      },
      TOAST_DURATION_MS[kind],
    );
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
      setSessionsLoaded(false);
      setConv(null);
      setConn("idle");
      setCommands([]);
      // The plugin chrome goes with the plugins that contributed it: after the
      // next login the plugins register again, and a stale id would pop the
      // previous main view / dock panel back open without anyone clicking it.
      setMainViewId(null);
      setRightPanelId(null);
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

  // Remember the selected session's display fields for the next cold start.
  // Keyed on primitives so the 6s list poll does not rewrite the same value.
  const cachedTitle = selectedSummary?.title ?? "";
  const cachedCwd = selectedSummary?.cwd ?? "";
  const cachedSource = selectedSummary?.source ?? "";
  useEffect(() => {
    if (!sessionsLoaded) return;
    if (!selectedId) {
      writeSummaryCache(summaryStorage, null);
      return;
    }
    // A selection that is not in the live list (closed / gone) is not cached:
    // the missing-session handling clears the selection and the cache after it.
    if (!selectedSummary) return;
    writeSummaryCache(summaryStorage, {
      id: selectedId,
      title: cachedTitle,
      cwd: cachedCwd,
      source: cachedSource === "starting" ? "starting" : "live",
    });
  }, [sessionsLoaded, summaryStorage, selectedId, selectedSummary, cachedTitle, cachedCwd, cachedSource]);

  // --- mobile viewport (soft keyboard) ------------------------------------
  // On the mobile layout the shell follows `visualViewport.height` while the
  // soft keyboard is open (`--app-h` + `html.keyboard-open`), so the composer
  // stays visible above the keyboard instead of being covered by it.
  useEffect(() => {
    const viewport = typeof window === "undefined" ? null : window.visualViewport;
    const media =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia(MOBILE_LAYOUT_QUERY)
        : null;
    const root = document.documentElement;
    const apply = () => {
      const adjustment = computeViewportAdjustment({
        layoutHeight: window.innerHeight,
        visualHeight: viewport?.height ?? null,
        mobileLayout: media ? media.matches : window.innerWidth <= 820,
      });
      if (adjustment.appHeight !== null) root.style.setProperty(APP_HEIGHT_VAR, `${adjustment.appHeight}px`);
      else root.style.removeProperty(APP_HEIGHT_VAR);
      root.classList.toggle(KEYBOARD_OPEN_CLASS, adjustment.keyboardOpen);
    };
    apply();
    viewport?.addEventListener("resize", apply);
    viewport?.addEventListener("scroll", apply);
    window.addEventListener("resize", apply);
    window.addEventListener("orientationchange", apply);
    media?.addEventListener?.("change", apply);
    return () => {
      viewport?.removeEventListener("resize", apply);
      viewport?.removeEventListener("scroll", apply);
      window.removeEventListener("resize", apply);
      window.removeEventListener("orientationchange", apply);
      media?.removeEventListener?.("change", apply);
      root.style.removeProperty(APP_HEIGHT_VAR);
      root.classList.remove(KEYBOARD_OPEN_CLASS);
    };
  }, []);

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
    let lastPollAt = 0;
    let hiddenAt: number | null = null;
    const load = async (force: boolean = false) => {
      // Polling is paused while the tab is hidden; `focus`/`visibilitychange`
      // refresh immediately when the user comes back.
      if (!force && document.visibilityState !== "visible") return;
      // While the selected session's stream is open the list poll is only a
      // safety net: skip ticks until its (longer) interval elapsed.
      const now = Date.now();
      const intervalMs = sessionPollIntervalMs({ streamOpen: connRef.current === "open" });
      if (!force && shouldSkipPoll({ now, lastPollAt, intervalMs })) return;
      lastPollAt = now;
      const list = await refreshSessions();
      if (disposed || !list) return;
      setSessionsLoaded(true);
      const current = selectedRef.current;
      if (!current) {
        missing = 0;
        return;
      }
      if (list.some((session) => session.id === current)) {
        missing = 0;
        return;
      }
      // A freshly launched session may take a poll or two to register.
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
      if (document.visibilityState === "hidden") {
        hiddenAt = Date.now();
        return;
      }
      const away = hiddenAt === null ? 0 : Date.now() - hiddenAt;
      hiddenAt = null;
      void load(true);
      // Phones kill idle sockets while the tab is in the background without
      // telling the page: after a long trip away reopen the stream (it resumes
      // from the cached `seq`, or takes a fresh snapshot when the daemon's ring
      // no longer covers it).
      if (shouldReconnectAfterHidden(away)) setStreamEpoch((epoch) => epoch + 1);
    };
    // `online`: the network is back — refresh the list and reopen the stream
    // (a dead socket would otherwise only fail on the browser's own retry).
    const onOnline = () => {
      setOnline(true);
      void load(true);
      setStreamEpoch((epoch) => epoch + 1);
    };
    const onOffline = () => setOnline(false);
    // bfcache restore: effects do not re-run, the socket is gone.
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      void load(true);
      setStreamEpoch((epoch) => epoch + 1);
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [phase, refreshSessions]);

  const selectSession = useCallback(
    (id: string | null, origin: SessionSelectionOrigin = "programmatic") => {
      setSidebarOpen(false);
      // Picking a session always comes back to the session window: the main view
      // is a takeover of that window, not a place to read a conversation.
      setMainViewId(null);
      // Reported before the early return: clicking the already-selected session
      // is another sign of attention (it clears a `done` marker again).
      if (id) void reportWebFocus(id, origin, api.focusSession);
      if (selectedRef.current === id) return;
      // A cached conversation renders immediately; the stream then resumes from
      // its `seq` instead of downloading the whole history again.
      setConv(conversationCache.get(id));
      setConn(id ? "connecting" : "idle");
      setSelectedId(id);
    },
    [],
  );

  // The sidebar's `onSelect` is a user gesture, so it reports web focus.
  const handleUserSelect = useCallback((id: string) => selectSession(id, "user"), [selectSession]);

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
          // A plugin's `ctx.host.openSession` runs inside a user click chain.
          selectSession(target.id, "user");
          return;
        }
        pushToast(sessionNotFoundMessage(agentId), "error");
      })();
    },
    [sessions, selectSession, pushToast, refreshSessions],
  );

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

  // --- main view (`main` slot): replaces the session window ----------------
  // The requested id only takes over while a plugin actually contributes it
  // (`resolveActiveMainView`); otherwise the session window stays.
  const mainViewContributions = useSlotSnapshot("main");
  const activeMainViewId = resolveActiveMainView(mainViewId, mainViewContributions);
  /**
   * The button that opened the main view. It is part of the session window
   * (unmounted while a main view is active), so focus is handed back to it when
   * the session window returns instead of falling to `<body>`.
   */
  const mainViewOpenerRef = useRef<HTMLElement | null>(null);
  const rememberMainViewOpener = useCallback(() => {
    const opener = document.activeElement;
    mainViewOpenerRef.current = opener instanceof HTMLElement && opener !== document.body ? opener : null;
  }, []);
  const viewControls = useMemo<HostViewControls>(
    () => ({
      id: activeMainViewId,
      open: (id: string) => {
        // A main view takes over the whole window: the narrow-layout drawer must
        // not stay on top of it (the button that opened it lives in there).
        setSidebarOpen(false);
        rememberMainViewOpener();
        setMainViewId(id);
      },
      close: () => setMainViewId(null),
      toggle: (id: string) => {
        // `activeMainViewId` is the resolved id, so `!== id` means "this click opens it".
        if (activeMainViewId !== id) rememberMainViewOpener();
        setSidebarOpen(false);
        setMainViewId((current) => toggleMainViewId(current, id));
      },
    }),
    [activeMainViewId, rememberMainViewOpener],
  );
  // Back in the session window: give focus back to the button that opened the
  // main view (skipped when it is gone or off-screen, e.g. the narrow-layout
  // drawer that was closed on open).
  useEffect(() => {
    if (activeMainViewId !== null) return;
    const opener = mainViewOpenerRef.current;
    mainViewOpenerRef.current = null;
    if (!opener || !opener.isConnected) return;
    // Only when focus really fell out of the page (the main view owned it). A
    // click on a session item keeps its own focus and must not be stolen.
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    const rect = opener.getBoundingClientRect();
    if (rect.width === 0 || rect.right <= 0 || rect.left >= window.innerWidth) return;
    opener.focus();
  }, [activeMainViewId]);
  // Escape leaves the main view (same rules as the dock: never from a text
  // field, never while a dropdown or modal owns that key).
  useEffect(() => {
    if (activeMainViewId === null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!escapeIsFree(event)) return;
      setMainViewId(null);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [activeMainViewId]);
  // Escape closes the dock, but only when nothing else owns the key: never from
  // a text field (the composer uses Esc to interrupt), never while a dropdown
  // or a modal is open. Modals/dropdowns close on the same key press.
  useEffect(() => {
    if (rightPanelId === null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!escapeIsFree(event)) return;
      setRightPanelId(null);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [rightPanelId]);

  // Same for the sidebar drawer (narrow layouts: the backdrop tap is the touch
  // equivalent, Escape covers an external keyboard).
  useEffect(() => {
    if (!sidebarOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!escapeIsFree(event)) return;
      setSidebarOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [sidebarOpen]);

  // --- settings page (the only settings entry: sidebar footer + Ctrl+,) -----
  // The dialog owns Escape / focus / Tab (see `SettingsDialog`); while it is
  // open the shell's Escape handlers back off because it renders
  // `[aria-modal="true"]`.
  const openSettings = useCallback(() => setSettingsOpen(true), []);
  const closeSettings = useCallback(() => setSettingsOpen(false), []);
  useEffect(() => {
    if (phase !== "ready") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isSettingsShortcut(event) || event.defaultPrevented) return;
      // Another modal (Start CLI / Import) keeps the screen; a dropdown or the
      // filtered picker keeps the key for itself.
      if (document.querySelector('[role="menu"], [data-slot="popover-content"], [aria-modal="true"]')) return;
      event.preventDefault();
      setSettingsOpen(true);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [phase]);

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
  // Fetched on selection and again once the session is live (a `starting`
  // placeholder has no commands yet).
  useEffect(() => {
    if (phase !== "ready" || !selectedId || selectedStarting) {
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
  }, [phase, selectedId, selectedStarting, convSource]);

  // Single deduped `get_models` request per session: snapshots with an empty
  // model list and the live-source transition funnel through it.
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

  // Fill the model picker once the selected session is live (a resumed stream
  // may deliver only a `session` summary / events, no fresh snapshot).
  useEffect(() => {
    if (phase !== "ready" || !selectedId || selectedStarting || convSource !== "live") return;
    ensureModels(selectedId);
  }, [phase, selectedId, selectedStarting, convSource, ensureModels]);

  // --- session SSE stream --------------------------------------------------
  useEffect(() => {
    // A `starting` launch placeholder cannot be streamed yet (the session route
    // 404s until the launched pi's extension `hello` arrives); wait for the
    // next poll to turn it into a live summary.
    if (phase !== "ready" || !selectedId || selectedStarting) {
      setConv(null);
      setConn(selectedStarting ? "connecting" : "idle");
      return;
    }
    let disposed = false;
    // Cached conversations render immediately and resume from their `seq`;
    // uncached ones start empty and get the daemon's snapshot. Pending local
    // echoes belong to the moment of sending, so they are dropped here (session
    // switch / reconnect): the snapshot or replay then carries the real message.
    // `streamEpoch` is bumped to force this reopen (online / pageshow / long
    // hidden); the daemon then replays from the cached `seq` (`resume`) or sends
    // a fresh snapshot when its ring no longer covers it.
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
          if ((snapshot.models?.length ?? 0) === 0) ensureModels(selectedId);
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
  }, [phase, selectedId, selectedStarting, refreshSessions, selectSession, invalidateOlderPage, ensureModels, streamEpoch]);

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

  const handleCloseSession = useCallback(async () => {
    const id = selectedRef.current;
    if (!id) return;
    try {
      await api.closeSession(id);
      pushToast("Asked the terminal pi to quit", "info");
      void refreshSessions();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return;
      pushToast(describeError(error, "Close session failed"));
    }
  }, [pushToast, refreshSessions]);

  /** `POST /api/cli { cwd }`: start a fresh pi CLI/TUI window in tmux session `pi-web`. */
  const handleStartCli = useCallback(
    async (cwd: string): Promise<ActionResult> => {
      try {
        const session = await api.startCli(cwd);
        if (!isSelectableSession(session)) {
          return { ok: false, error: "The pi CLI connected without a live session yet — check the session list." };
        }
        recentSelectionRef.current = { id: session.id, at: Date.now() };
        await refreshSessions();
        selectSession(session.id);
        setStartCliOpen(false);
        pushToast("Started a pi CLI session", "info");
        return { ok: true };
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          return { ok: false, error: describeError(error) };
        }
        return { ok: false, error: describeError(error, "Could not start the pi CLI") };
      }
    },
    [pushToast, refreshSessions, selectSession],
  );

  /** Opens the Start CLI dialog with recent live/selected directories as suggestions. */
  const handleOpenStartCli = useCallback(() => {
    const known = uniqueCwds([
      selectedSummary?.cwd ?? "",
      ...sessions.filter((session) => session.source === "live").map((session) => session.cwd),
    ]);
    const home = guessHomeDir(known);
    setStartCliSuggestions(uniqueCwds([...(home ? [home] : []), ...known]));
    setStartCliInitialCwd(selectedSummary?.cwd || home || known[0] || "");
    setStartCliOpen(true);
    // Enrich the suggestions with recent on-disk session directories (best effort).
    void api
      .listImportable({ limit: 50 })
      .then((rows) => {
        const more = rows.map((row) => row.cwd);
        const guessed = home ?? guessHomeDir([...known, ...more]);
        setStartCliSuggestions((prev) => uniqueCwds([...(guessed ? [guessed] : []), ...prev, ...more]));
      })
      .catch(() => {
        // Suggestions are optional; the path field still accepts any directory.
      });
  }, [selectedSummary, sessions]);

  const slotHost = useMemo<HostSlotProps>(
    () => ({
      selectedSession: selectedSummary ? { id: selectedSummary.id, pid: selectedSummary.pid ?? null } : null,
      openSession: openSessionForAgent,
      toast: pushToast,
      openImport: openImportDialog,
      openStartCli: handleOpenStartCli,
      panel: panelControls,
      view: viewControls,
    }),
    [selectedSummary, openSessionForAgent, pushToast, openImportDialog, handleOpenStartCli, panelControls, viewControls],
  );

  /**
   * The plugin-facing actions (`ctx.host` / `host.*` slot props). Registered here
   * — after `handleOpenStartCli` — because the bridge carries the two dialog
   * openers the sidebar header's Import / Start CLI buttons call.
   */
  useEffect(() => {
    setHostActions({
      openSession: openSessionForAgent,
      toast: pushToast,
      openImport: openImportDialog,
      openStartCli: handleOpenStartCli,
    });
  }, [openSessionForAgent, pushToast, openImportDialog, handleOpenStartCli]);

  const loadImportable = useCallback(
    (q: string) => api.listImportable({ q: q.trim() || undefined, limit: IMPORTABLE_DIALOG_LIMIT }),
    [],
  );

  /** `POST /api/sessions/import { id }`: resume an on-disk session in a new tmux CLI window. */
  const handleImportSession = useCallback(
    async (row: ImportableSession): Promise<ActionResult> => {
      try {
        const result = await api.importSession(row.id);
        if (!isSelectableSession(result.session)) {
          return { ok: false, error: "The imported pi CLI did not report a live session yet — refresh the list." };
        }
        recentSelectionRef.current = { id: result.session.id, at: Date.now() };
        await refreshSessions();
        selectSession(result.session.id);
        setImportOpen(false);
        pushToast(result.already ? "Session is already live" : "Imported session in a new pi CLI window", "info");
        return { ok: true };
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          return { ok: false, error: describeError(error) };
        }
        return { ok: false, error: describeError(error, "Could not import the session") };
      }
    },
    [pushToast, refreshSessions, selectSession],
  );

  /** `POST /api/sessions/:id/resume-into { target }`: switch a live CLI to the imported session. */
  const handleResumeInto = useCallback(
    async (row: ImportableSession, target: SessionSummary): Promise<ActionResult> => {
      try {
        const result = await api.resumeInto(row.id, target.id);
        if (!isSelectableSession(result.session)) {
          return { ok: false, error: "The switched pi CLI did not report a live session yet — refresh the list." };
        }
        recentSelectionRef.current = { id: result.session.id, at: Date.now() };
        await refreshSessions();
        selectSession(result.session.id);
        setImportOpen(false);
        pushToast(result.already ? "Session is already live" : "Switched the live pi CLI to that session", "info");
        return { ok: true };
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          return { ok: false, error: describeError(error) };
        }
        return { ok: false, error: describeError(error, "Could not switch session") };
      }
    },
    [pushToast, refreshSessions, selectSession],
  );

  /** Opens a session directly from the import dialog (a row flagged `live`). */
  const handleOpenImportableSession = useCallback(
    (id: string) => {
      // The row's "Open" button is a user click, so it reports web focus.
      selectSession(id, "user");
      setImportOpen(false);
      void refreshSessions();
    },
    [selectSession, refreshSessions],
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
      // Sending is a user gesture on this session (clears a `done` marker).
      void reportWebFocus(id, "user", api.focusSession);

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
        // prompt preflight): it WILL be delivered, so the draft stays cleared and
        // no "Send failed" is shown (a retry would send it twice).
        if (api.promptDisposition(result) === "pending") {
          pushToast("Sent — the agent is still busy; your message will be delivered as soon as it is ready", "info");
        }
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
      <div className="flex h-full flex-col items-center justify-center gap-3 text-muted-foreground">
        <LoaderCircle className="size-[22px] animate-spin" aria-hidden="true" />
        <span className="text-[13px]">Connecting to pi-web…</span>
      </div>
    );
  }

  if (phase === "login") {
    return (
      <Login onSubmit={handleLogin} busy={loginBusy} error={loginError} passwordRequired={passwordRequired} />
    );
  }

  const hasSelection = Boolean(selectedId);
  const selectorsModel = conv?.model ?? selectedSummary?.model ?? null;
  const selectorsThinkingLevel = conv?.thinkingLevel ?? selectedSummary?.thinkingLevel ?? null;
  const selectorsModels = conv?.models ?? [];
  // Selectors only make sense for a live, streamed session.
  const selectorsInteractive = conv !== null && conv.source === "live" && !selectedStarting;

  return (
    <div className={`app-shell${sidebarOpen ? " sidebar-open" : ""}`}>
      <Sidebar
        sessions={sessions}
        selectedId={selectedId}
        onSelect={handleUserSelect}
        onToast={pushToast}
        onRefreshSessions={refreshSessions}
        onOpenSettings={openSettings}
        panel={panelControls}
        view={viewControls}
        onImport={openImportDialog}
        onStartCli={handleOpenStartCli}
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
      <main className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        {activeMainViewId !== null ? (
          <MainView
            viewId={activeMainViewId}
            host={slotHost}
            onClose={() => setMainViewId(null)}
            onMenu={() => setSidebarOpen((value) => !value)}
          />
        ) : (
          <>
            <Header
              summary={selectedSummary}
              conv={conv}
              conn={conn}
              offline={!online}
              hasSelection={hasSelection}
              onMenu={() => setSidebarOpen((value) => !value)}
              onStartCli={handleOpenStartCli}
              onImport={() => setImportOpen(true)}
              onCloseSession={() => void handleCloseSession()}
            />
            <div className="relative flex min-h-0 min-w-0 flex-1 flex-col" ref={mainRef}>
              <ChatView
                conv={conv}
                selected={hasSelection}
                starting={selectedStarting}
                conn={conn}
                hasSessions={sessions.length > 0}
                onStartCli={handleOpenStartCli}
                onImport={() => setImportOpen(true)}
                hasMoreOlder={conv && conv.sessionId === selectedId ? conv.hasMoreOlder : false}
                loadingOlder={olderLoading}
                olderError={olderError}
                onLoadOlder={handleLoadOlder}
              />
              {hasSelection && (
                <div className="composer-dock">
                  <Composer
                    conv={conv}
                    starting={selectedStarting}
                    commands={commands}
                    slotHost={slotHost}
                    model={selectorsModel}
                    thinkingLevel={selectorsThinkingLevel}
                    models={selectorsModels}
                    interactive={selectorsInteractive}
                    onSetModel={(provider, modelId) => void handleSetModel(provider, modelId)}
                    onSetThinking={(level) => void handleSetThinking(level)}
                    onRefreshModels={handleRefreshModels}
                    onSend={handleSend}
                    onAbort={handleAbort}
                    onToast={pushToast}
                    keymap={keymap}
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
          </>
        )}
      </main>

      <RightPanel panelId={rightPanelId} host={slotHost} onClose={() => setRightPanelId(null)} />

      {startCliOpen && (
        <StartCliDialog
          initialCwd={startCliInitialCwd}
          suggestions={startCliSuggestions}
          onCancel={() => setStartCliOpen(false)}
          onStart={handleStartCli}
        />
      )}
      {importOpen && (
        <ImportDialog
          liveSessions={liveSessions}
          onClose={() => setImportOpen(false)}
          loadImportable={loadImportable}
          onOpenSession={handleOpenImportableSession}
          onImport={handleImportSession}
          onResumeInto={handleResumeInto}
        />
      )}
      {settingsOpen && (
        <SettingsDialog
          onClose={closeSettings}
          theme={themePref}
          resolvedTheme={resolvedTheme}
          onThemeChange={handleThemeChange}
          keymap={keymap}
          onSetKeybindingOverride={handleSetKeybindingOverride}
          onResetKeybindings={handleResetKeybindings}
          layout={layout}
          onResetLayout={handleResetLayout}
          conn={conn}
          offline={!online}
        />
      )}
    </div>
  );
}
