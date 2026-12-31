import type { ReactNode } from "react";

export interface SettingsRowProps {
  /** Setting name (row heading). */
  title: string;
  /** One-line explanation shown under the heading. */
  description?: ReactNode;
  /** Current value, right-aligned in the heading row (e.g. `Dark`, `Sidebar 300px`). */
  current?: ReactNode;
  /** The control(s) that change the setting; omitted for read-only rows. */
  children?: ReactNode;
}

/**
 * One setting: heading + current value + description + control. Every row in
 * every settings group (`SettingsAppearance`, `SettingsShortcuts`,
 * `SettingsOther`) uses the same layout so read-only and editable items scan
 * alike. Tailwind + tokens only (`font-mono` keycap for `current`, inline
 * `<code>` on `--code-inline-bg`).
 */
export function SettingsRow({ title, description, current, children }: SettingsRowProps) {
  return (
    <section className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2.5">
        <h3 className="text-[13px] font-semibold text-foreground">{title}</h3>
        {current !== undefined && (
          <span className="min-w-0 flex-[0_1_auto] font-mono text-[11px] break-words text-faint">{current}</span>
        )}
      </div>
      {description !== undefined && (
        <p className="text-xs leading-[1.45] text-muted-foreground [&_code]:rounded [&_code]:border [&_code]:border-border [&_code]:bg-[var(--code-inline-bg)] [&_code]:px-1 [&_code]:py-px [&_code]:font-mono [&_code]:text-[11px]">
          {description}
        </p>
      )}
      {children !== undefined && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </section>
  );
}
