import { useMemo, useState } from "react";
import { Check } from "lucide-react";
import type { ModelRef, ThinkingLevel } from "../types.ts";
import { THINKING_LEVELS } from "../types.ts";
import { formatModelRef, truncate } from "../format.ts";
import { CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { KitMenu, KitMenuItem } from "./kit/Menu.tsx";
import { Menu } from "./Menu.tsx";

export interface ModelMenuProps {
  model: ModelRef | null;
  models: ModelRef[];
  disabled: boolean;
  onSelect: (provider: string, modelId: string) => void;
  onRefresh: () => void;
}

/**
 * Model picker: the filtered combo (`components/Menu.tsx` = Radix `Popover` +
 * cmdk `Command`, shadcn's Combobox recipe). The filter only renders when the
 * list is long enough to need it (`models.length > 8`) and is the cmdk
 * `CommandInput` (its own `role="combobox"`, `spellCheck={false}` built in), so
 * arrow keys / Enter are cmdk's while it has focus; the panel stays a named,
 * portaled, `collisionPadding={10}` surface whose listbox is the cmdk list.
 */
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
            <CommandInput
              className="h-7 text-xs"
              placeholder="Filter models…"
              aria-label="Filter models"
              value={filter}
              onValueChange={setFilter}
              autoFocus
            />
          )}
          <CommandList label="Models" className="max-h-none p-0">
            {/* The empty state is one disabled `option`: a bare `div` (or cmdk's
                `CommandEmpty`, which is pinned to `role="presentation"`) leaves
                the `listbox` with no required children (axe
                `aria-required-children`), while dropping the list would dangle
                the filter input's `aria-controls`. It carries no `cmdk-item`,
                so arrows/Enter can never select it. */}
            {filtered.length === 0 && (
              <div
                role="option"
                aria-disabled="true"
                aria-selected={false}
                data-empty="true"
                className="px-2 py-2 text-xs text-faint"
              >
                {models.length === 0 ? "No models available" : "No matching models"}
              </div>
            )}
            {filtered.map((entry) => {
              const active = Boolean(model && model.provider === entry.provider && model.id === entry.id);
              // `data-active` / `aria-current` mark the current model; cmdk's own
              // check (`data-checked`) is the visible marker.
              return (
                <CommandItem
                  key={`${entry.provider}/${entry.id}`}
                  value={`${entry.provider}/${entry.id}`}
                  data-active={active ? "true" : undefined}
                  aria-current={active ? "true" : undefined}
                  data-checked={active ? "true" : undefined}
                  className="kit-menu-item justify-between gap-2.5 text-[12.5px]"
                  title={`${entry.provider}/${entry.id}`}
                  onSelect={() => {
                    close();
                    if (!active) onSelect(entry.provider, entry.id);
                  }}
                >
                  <span className="truncate font-mono text-xs">{entry.id}</span>
                  <span className="shrink-0 text-[11px] text-muted-foreground">{entry.provider}</span>
                </CommandItem>
              );
            })}
          </CommandList>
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

/**
 * Thinking-level picker: no filter field, so it is the kit `KitMenu` (Radix
 * `DropdownMenu`) — `role="menu"` / `role="menuitem"` come from Radix, the
 * current level is marked with `data-active` + `aria-current` and a lucide
 * check, and the item steps up to the ≥40px touch target (`.kit-menu-item`).
 */
export function ThinkingMenu({ level, disabled, onSelect }: ThinkingMenuProps) {
  return (
    <KitMenu label={level ?? "–"} title={`Thinking level: ${level ?? "unknown"}`} disabled={disabled}>
      {(close) => (
        <>
          {THINKING_LEVELS.map((option) => {
            const active = level === option;
            return (
              <KitMenuItem
                key={option}
                active={active}
                current={active}
                onClick={() => {
                  close();
                  if (!active) onSelect(option);
                }}
              >
                <span className="font-mono text-xs">{option}</span>
                {active && <Check className="ml-auto size-3 shrink-0 text-primary" aria-hidden="true" />}
              </KitMenuItem>
            );
          })}
        </>
      )}
    </KitMenu>
  );
}
