import { useMemo, useState } from "react";
import type {
  ConnectionState,
  ConversationState,
  ModelRef,
  SessionSource,
  SessionState,
  SessionSummary,
  ThinkingLevel,
} from "../types.ts";
import { THINKING_LEVELS } from "../types.ts";
import {
  formatContextUsage,
  formatCost,
  formatModelRef,
  formatTokens,
  shortCwd,
  sourceLabel,
  truncate,
} from "../format.ts";
import { Menu, MenuItem } from "./Menu.tsx";
import { MenuIcon, StopIcon } from "./Icons.tsx";

export interface HeaderProps {
  summary: SessionSummary | null;
  conv: ConversationState | null;
  conn: ConnectionState;
  hasSelection: boolean;
  onMenu: () => void;
  onAbort: () => void;
  onSetModel: (provider: string, modelId: string) => void;
  onSetThinking: (level: ThinkingLevel) => void;
  onStopDaemon: () => void;
  onRefreshModels: () => void;
}

function ModelMenu({
  model,
  models,
  disabled,
  onSelect,
  onRefresh,
}: {
  model: ModelRef | null;
  models: ModelRef[];
  disabled: boolean;
  onSelect: (provider: string, modelId: string) => void;
  onRefresh: () => void;
}) {
  const [filter, setFilter] = useState("");
  const filtered = useMemo(() => {
    const query = filter.trim().toLowerCase();
    if (!query) return models;
    return models.filter((entry) => `${entry.provider}/${entry.id}`.toLowerCase().includes(query));
  }, [models, filter]);

  return (
    <Menu
      className="model-menu"
      label={model ? truncate(model.id || model.provider, 26) : "Model"}
      title={model ? `Model: ${formatModelRef(model)}` : "Select model"}
      disabled={disabled}
      onOpenChange={(open) => {
        if (!open) return;
        setFilter("");
        if (models.length === 0) onRefresh();
      }}
    >
      {(close) => (
        <>
          {models.length > 8 && (
            <input
              className="menu-filter"
              placeholder="Filter models…"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              autoFocus
              spellCheck={false}
            />
          )}
          {filtered.length === 0 && (
            <div className="menu-empty">{models.length === 0 ? "No models available" : "No matching models"}</div>
          )}
          {filtered.map((entry) => {
            const active = Boolean(model && model.provider === entry.provider && model.id === entry.id);
            return (
              <MenuItem
                key={`${entry.provider}/${entry.id}`}
                active={active}
                title={`${entry.provider}/${entry.id}`}
                onClick={() => {
                  close();
                  if (!active) onSelect(entry.provider, entry.id);
                }}
              >
                <span className="menu-item-main">{entry.id}</span>
                <span className="menu-item-sub">{entry.provider}</span>
              </MenuItem>
            );
          })}
        </>
      )}
    </Menu>
  );
}

function ThinkingMenu({
  level,
  disabled,
  onSelect,
}: {
  level: string | null;
  disabled: boolean;
  onSelect: (level: ThinkingLevel) => void;
}) {
  return (
    <Menu
      className="thinking-menu"
      label={`thinking: ${level ?? "–"}`}
      title={`Thinking level: ${level ?? "unknown"}`}
      disabled={disabled}
    >
      {(close) => (
        <>
          {THINKING_LEVELS.map((option) => {
            const active = level === option;
            return (
              <MenuItem
                key={option}
                active={active}
                onClick={() => {
                  close();
                  if (!active) onSelect(option);
                }}
              >
                <span className="menu-item-main">{option}</span>
                {active && <span className="menu-item-check">✓</span>}
              </MenuItem>
            );
          })}
        </>
      )}
    </Menu>
  );
}

export function Header({
  summary,
  conv,
  conn,
  hasSelection,
  onMenu,
  onAbort,
  onSetModel,
  onSetThinking,
  onStopDaemon,
  onRefreshModels,
}: HeaderProps) {
  if (!hasSelection && !conv && !summary) {
    return (
      <header className="main-header main-header-empty">
        <button type="button" className="icon-btn menu-btn" aria-label="Open sidebar" onClick={onMenu}>
          <MenuIcon size={18} />
        </button>
        <div className="header-info">
          <div className="header-title-row">
            <h1 className="header-title">pi-web</h1>
          </div>
          <div className="header-sub">No session selected</div>
        </div>
      </header>
    );
  }

  const state: SessionState = conv?.state ?? summary?.state ?? "offline";
  const compaction = conv?.compaction ?? summary?.compaction ?? null;
  const source: SessionSource = conv?.source ?? summary?.source ?? "history";
  const title = conv?.title || summary?.title || "Untitled session";
  const cwd = conv?.cwd || summary?.cwd || "";
  const model = conv?.model ?? summary?.model ?? null;
  const thinkingLevel = conv?.thinkingLevel ?? summary?.thinkingLevel ?? null;
  const contextUsage = conv?.contextUsage ?? summary?.contextUsage ?? null;
  const models = conv?.models ?? [];
  const usage = conv?.usage ?? null;
  const offline = state === "offline";
  // History sessions are woken transparently by the first command (prompt /
  // set_model / set_thinking / ...): no explicit Resume button, selectors stay usable.
  const history = source === "history";
  const interactive = conv !== null && (!offline || history);

  return (
    <header className="main-header">
      <button type="button" className="icon-btn menu-btn" aria-label="Open sidebar" onClick={onMenu}>
        <MenuIcon size={18} />
      </button>
      <div className="header-info">
        <div className="header-title-row">
          <h1 className="header-title" title={title}>
            {title}
          </h1>
          <span
            className={`badge source-${source}`}
            title={history ? "History session — send a message to wake it automatically" : undefined}
          >
            {sourceLabel(source)}
          </span>
          <span className={`badge state-badge state-${state}`}>
            {(state === "busy" || compaction) && <span className="spinner spinner-xs" />}
            {compaction ? "compacting" : state}
          </span>
          {conn === "reconnecting" && <span className="badge conn-warn">reconnecting…</span>}
          {conn === "connecting" && <span className="badge conn-warn">connecting…</span>}
        </div>
        <div className="header-sub" title={cwd}>
          {cwd ? shortCwd(cwd) : "No working directory"}
        </div>
      </div>
      <div className="header-controls">
        <ModelMenu
          model={model}
          models={models}
          disabled={!interactive}
          onSelect={onSetModel}
          onRefresh={onRefreshModels}
        />
        <ThinkingMenu level={thinkingLevel} disabled={!interactive} onSelect={onSetThinking} />
        {contextUsage && (
          <span className="chip ctx-chip" title={`Context usage: ${formatContextUsage(contextUsage)}`}>
            {formatContextUsage(contextUsage)}
          </span>
        )}
        {usage && (usage.totalTokens > 0 || usage.costTotal > 0) && (
          <span className="chip usage-chip" title="Session usage: total tokens · cost">
            {formatTokens(usage.totalTokens)} · {formatCost(usage.costTotal)}
          </span>
        )}
        {state === "busy" && (
          <button type="button" className="btn btn-danger-ghost btn-sm" onClick={onAbort} title="Stop the agent (abort)">
            <StopIcon size={12} /> Stop
          </button>
        )}
        {source === "daemon" && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={onStopDaemon} title="Stop the daemon-owned pi process">
            Stop daemon
          </button>
        )}
      </div>
    </header>
  );
}
