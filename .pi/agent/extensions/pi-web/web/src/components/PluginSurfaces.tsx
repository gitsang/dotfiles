/**
 * Plugin UI surfaces (PROTOCOL.md §UI surfaces, WEB_PROTOCOL.md `UiSurfaces`):
 * header/footer blocks, above/below-editor widgets, the status bar and the
 * transient `notice` stack. All lines are rendered as plain text inside `<pre>`
 * (no HTML injection) and ANSI escapes are stripped defensively.
 */

import type { NoticeLevel, UiWidget, WidgetPlacement } from "../types.ts";
import { stripAnsi } from "../format.ts";
import { XIcon } from "./Icons.tsx";

export interface NoticeItem {
  id: number;
  level: NoticeLevel;
  message: string;
}

function cleanLines(lines: string[] | null | undefined): string[] {
  if (!Array.isArray(lines)) return [];
  return lines.map((line) => (typeof line === "string" ? stripAnsi(line) : ""));
}

function hasVisibleLines(lines: string[]): boolean {
  return lines.some((line) => line.trim().length > 0);
}

/** `ui.header` lines rendered above the chat; hidden when null/empty. */
export function UiHeaderSurface({ lines }: { lines: string[] | null | undefined }) {
  const clean = cleanLines(lines);
  if (!hasVisibleLines(clean)) return null;
  return (
    <div className="surface surface-header" aria-label="Plugin header">
      <pre className="surface-inner surface-pre">{clean.join("\n")}</pre>
    </div>
  );
}

/** `ui.widgets` for one placement (`aboveEditor` / `belowEditor`), key hidden. */
export function UiWidgetsSurface({ widgets, placement }: { widgets: UiWidget[]; placement: WidgetPlacement }) {
  const relevant = (Array.isArray(widgets) ? widgets : [])
    .filter((widget) => widget && widget.placement === placement)
    .map((widget) => ({ key: widget.key, lines: cleanLines(widget.lines) }))
    .filter((widget) => hasVisibleLines(widget.lines));
  if (relevant.length === 0) return null;
  return (
    <div className={`surface surface-widgets surface-widgets-${placement}`} aria-label="Plugin widgets">
      <div className="surface-inner">
        {relevant.map((widget) => (
          <pre key={widget.key} className="surface-widget surface-pre">
            {widget.lines.join("\n")}
          </pre>
        ))}
      </div>
    </div>
  );
}

/** `ui.footer` lines rendered below the composer (above the status bar). */
export function UiFooterSurface({ lines }: { lines: string[] | null | undefined }) {
  const clean = cleanLines(lines);
  if (!hasVisibleLines(clean)) return null;
  return (
    <div className="surface surface-footer" aria-label="Plugin footer">
      <pre className="surface-inner surface-pre">{clean.join("\n")}</pre>
    </div>
  );
}

/** `ui.statuses` (`setStatus` map) rendered as `key: text` in insertion order. */
export function UiStatusBar({ statuses }: { statuses: Record<string, string> | null | undefined }) {
  const entries = Object.entries(statuses ?? {})
    .filter(([key, text]) => Boolean(key) && typeof text === "string" && text.trim().length > 0)
    .map(([key, text]) => [key, stripAnsi(text)] as const);
  if (entries.length === 0) return null;
  return (
    <div className="surface surface-statusbar" aria-label="Plugin status">
      <div className="surface-inner surface-status-inner">
        {entries.map(([key, text]) => (
          <span key={key} className="surface-status" title={`${key}: ${text}`}>
            <span className="surface-status-key">{key}</span>
            <span className="surface-status-colon">:</span>
            <span className="surface-status-text">{text}</span>
          </span>
        ))}
      </div>
    </div>
  );
}

/** Transient `notice` stack shown above the composer. */
export function Notices({ notices, onDismiss }: { notices: NoticeItem[]; onDismiss: (id: number) => void }) {
  if (notices.length === 0) return null;
  return (
    <div className="surface-notices" aria-live="polite" aria-label="Notices">
      {notices.map((notice) => (
        <div
          key={notice.id}
          className={`surface-notice notice-${notice.level}`}
          role={notice.level === "error" ? "alert" : "status"}
        >
          <span className="notice-level">{notice.level}</span>
          <span className="notice-text">{stripAnsi(notice.message)}</span>
          <button
            type="button"
            className="notice-close"
            aria-label="Dismiss notice"
            title="Dismiss"
            onClick={() => onDismiss(notice.id)}
          >
            <XIcon size={12} />
          </button>
        </div>
      ))}
    </div>
  );
}
