import { useMemo, useState } from "react";
import type { ModelRef, ThinkingLevel } from "../types.ts";
import { THINKING_LEVELS } from "../types.ts";
import { formatModelRef, truncate } from "../format.ts";
import { Menu, MenuItem } from "./Menu.tsx";

export interface ModelMenuProps {
  model: ModelRef | null;
  models: ModelRef[];
  disabled: boolean;
  onSelect: (provider: string, modelId: string) => void;
  onRefresh: () => void;
}

export function ModelMenu({ model, models, disabled, onSelect, onRefresh }: ModelMenuProps) {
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

export interface ThinkingMenuProps {
  level: string | null;
  disabled: boolean;
  onSelect: (level: ThinkingLevel) => void;
}

export function ThinkingMenu({ level, disabled, onSelect }: ThinkingMenuProps) {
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
