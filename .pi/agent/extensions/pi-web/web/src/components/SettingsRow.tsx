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
 * alike.
 */
export function SettingsRow({ title, description, current, children }: SettingsRowProps) {
  return (
    <section className="settings-row">
      <div className="settings-row-head">
        <h3 className="settings-row-title">{title}</h3>
        {current !== undefined && <span className="settings-row-current">{current}</span>}
      </div>
      {description !== undefined && <p className="settings-row-desc">{description}</p>}
      {children !== undefined && <div className="settings-row-control">{children}</div>}
    </section>
  );
}
