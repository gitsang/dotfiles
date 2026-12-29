import { useState } from "react";
import type { ToolItem, ToolStatus } from "../types.ts";
import { formatArgsSummary, formatDuration, truncate } from "../format.ts";
import { ChevronIcon } from "./Icons.tsx";
import { ImageGrid } from "./ImageGrid.tsx";

function prettyJson(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

function StatusGlyph({ status }: { status: ToolStatus }) {
  if (status === "running" || status === "pending") {
    return (
      <span className={`tool-status ${status}`} aria-label={status}>
        <span className="spinner" />
      </span>
    );
  }
  return (
    <span className={`tool-status ${status}`} aria-label={status === "error" ? "error" : "done"}>
      {status === "error" ? "✕" : "✓"}
    </span>
  );
}

/** Collapsible tool call card: name, args summary, live output, result/error, duration. */
export function ToolCard({ item }: { item: ToolItem }) {
  const [open, setOpen] = useState(item.status === "error");
  const argsSummary = formatArgsSummary(item.args, 140);
  const hasArgs = item.args !== undefined && item.args !== null;
  const resultImages = item.resultImages ?? [];
  const partial = item.partial ?? "";
  const resultText = item.resultText ?? "";

  return (
    <div className={`tool-card tool-${item.status}`} data-item-id={item.id}>
      <button
        type="button"
        className="tool-head"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
      >
        <StatusGlyph status={item.status} />
        <span className="tool-name">{item.toolName || "tool"}</span>
        {argsSummary && (
          <span className="tool-args" title={argsSummary}>
            {argsSummary}
          </span>
        )}
        <span className="tool-meta">
          {typeof item.durationMs === "number" && <span className="tool-duration">{formatDuration(item.durationMs)}</span>}
          {item.status === "error" && <span className="tool-error-label">error</span>}
          <ChevronIcon open={open} size={14} />
        </span>
      </button>
      {!open && item.status === "running" && partial && <div className="tool-preview">{truncate(partial, 240)}</div>}
      {!open && item.status === "error" && resultText && (
        <div className="tool-preview tool-preview-error">{truncate(resultText, 240)}</div>
      )}
      {open && (
        <div className="tool-body">
          {hasArgs && (
            <div className="tool-section">
              <div className="tool-section-label">Arguments</div>
              <pre className="tool-pre">{prettyJson(item.args)}</pre>
            </div>
          )}
          {partial && item.status === "running" && (
            <div className="tool-section">
              <div className="tool-section-label">Live output</div>
              <pre className="tool-pre">{partial}</pre>
            </div>
          )}
          {resultText && (
            <div className="tool-section">
              <div className="tool-section-label">{item.status === "error" ? "Error" : "Result"}</div>
              <pre className="tool-pre">{resultText}</pre>
            </div>
          )}
          {resultImages.length > 0 && (
            <div className="tool-section">
              <ImageGrid images={resultImages} />
            </div>
          )}
          {!hasArgs && !resultText && !partial && resultImages.length === 0 && (
            <div className="tool-empty">{item.status === "running" || item.status === "pending" ? "Waiting for output…" : "No output."}</div>
          )}
        </div>
      )}
    </div>
  );
}
