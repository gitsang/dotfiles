import { useMemo, useState } from "react";
import { Check } from "lucide-react";
import type { ModelRef, ThinkingLevel } from "../types.ts";
import { THINKING_LEVELS } from "../types.ts";
import { formatModelRef, truncate } from "../format.ts";
import { Input } from "@/components/ui/input";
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
            <Input
              className="mb-1 h-7 px-2 text-xs"
              placeholder="Filter models…"
              aria-label="Filter models"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              autoFocus
              spellCheck={false}
            />
          )}
          {filtered.length === 0 && (
            <div className="px-2 py-2 text-xs text-faint">
              {models.length === 0 ? "No models available" : "No matching models"}
            </div>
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
                <span className="truncate font-mono text-xs">{entry.id}</span>
                <span className="shrink-0 text-[11px] text-muted-foreground">{entry.provider}</span>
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
    <Menu label={level ?? "–"} title={`Thinking level: ${level ?? "unknown"}`} disabled={disabled}>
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
                <span className="font-mono text-xs">{option}</span>
                {active && <Check className="size-3 shrink-0 text-primary" aria-hidden="true" />}
              </MenuItem>
            );
          })}
        </>
      )}
    </Menu>
  );
}
