import { useCallback, useRef, useState } from "react";
import { ApiError, describeError, getEntryFull } from "../api.ts";
import type { ToolItem, ToolStatus } from "../types.ts";
import { formatArgsSummary, formatBytes, formatDuration, truncate } from "../format.ts";
import { fullOutputCache, fullOutputKey, loadFullToolOutput } from "../fulloutput.ts";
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

/**
 * Collapsible tool call card: name, args summary, live output, result/error, duration.
 *
 * When the server capped this entry's output (`item.truncated`) the result starts
 * collapsed as a one-line hint; clicking it (or retrying after a failure) loads
 * the full output once via `GET /api/sessions/:id/entries/:entryRef/full` and
 * renders it in place.
 */
export function ToolCard({ item, sessionId }: { item: ToolItem; sessionId: string }) {
  const [open, setOpen] = useState(item.status === "error");
  const truncation = item.truncated;
  const entryRef = truncation?.entryRef ?? "";
  const cacheKey = entryRef ? fullOutputKey(sessionId, entryRef) : "";
  const [loadedText, setLoadedText] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const loadingRef = useRef(false);
  const argsSummary = formatArgsSummary(item.args, 140);
  const hasArgs = item.args !== undefined && item.args !== null;
  const resultImages = item.resultImages ?? [];
  const partial = item.partial ?? "";
  // A previous expand (or the shared cache) already has the full output.
  const fullText = loadedText ?? (cacheKey ? fullOutputCache.get(cacheKey) : null);
  const showTruncatedHint = Boolean(truncation) && fullText === null;
  const resultText = fullText ?? item.resultText ?? "";

  const handleLoadFull = useCallback(() => {
    if (!entryRef || loadingRef.current) return;
    loadingRef.current = true;
    setLoading(true);
    setLoadError(null);
    void loadFullToolOutput({ sessionId, entryRef, fetchEntry: getEntryFull })
      .then((text) => {
        loadingRef.current = false;
        setLoading(false);
        setLoadedText(text);
      })
      .catch((error: unknown) => {
        loadingRef.current = false;
        setLoading(false);
        if (error instanceof ApiError && error.status === 401) return;
        setLoadError(describeError(error, "Could not load full output"));
      });
  }, [entryRef, sessionId]);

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
          {showTruncatedHint && truncation ? (
            <div className="tool-section">
              <div className="tool-section-label">{item.status === "error" ? "Error" : "Result"}</div>
              <div className="tool-truncated">
                <span className="tool-truncated-note">
                  output truncated — {formatBytes(truncation.originalBytes)} total, {formatBytes(truncation.keptBytes)}{" "}
                  kept
                </span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm tool-truncated-btn"
                  onClick={handleLoadFull}
                  disabled={loading}
                >
                  {loading ? (
                    <>
                      <span className="spinner" /> Loading full output…
                    </>
                  ) : loadError ? (
                    "Retry loading full output"
                  ) : (
                    "Click to load full output"
                  )}
                </button>
                {loadError && (
                  <span className="tool-truncated-error" role="alert">
                    {loadError}
                  </span>
                )}
              </div>
            </div>
          ) : (
            resultText && (
              <div className="tool-section">
                <div className="tool-section-label">{item.status === "error" ? "Error" : "Result"}</div>
                <pre className="tool-pre">{resultText}</pre>
              </div>
            )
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
