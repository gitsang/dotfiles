# pi-status sidebar v4.1 fix — terminal-cell width for wide characters

Observed in the v4 card renderer (`~/.pi/agent/extensions/pi-status/sidebar.ts`):
`visibleWidth` counts Unicode codepoints (`Array.from(stripSgr(line)).length`) and
`tokenize` adds 1 per codepoint. CJK titles (e.g. `o11y 时间选择器与日志表改造`) and
emoji therefore make card lines wider than the terminal cell budget (observed 77 cells
for a 66-column card), so the right border does not line up and the focused gray
background stops short.

Fix (owns ONLY `sidebar.ts` and `sidebar.test.ts`):

- Implement a terminal cell width helper `charWidth(cp: number, prevCp?: number): number`
  and use it in `visibleWidth`, `tokenize` and `fitToWidth` (clipping + padding):
  - 0: combining marks (Unicode general category M via `/\p{M}/u` test), zero-width
    controls/format (`\u200B`..`\u200F`, `\uFEFF`, `\uFE0E`, `\uFE0F`), ZWJ `\u200D`.
  - 2: East Asian Wide/Fullwidth ranges (0x1100–0x115F, 0x2329–0x232A, 0x2E80–0xA4CF,
    0xAC00–0xD7A3, 0xF900–0xFAFF, 0xFE30–0xFE4F, 0xFF00–0xFF60, 0xFFE0–0xFFE6,
    0x1F300–0x1FAFF, 0x20000–0x3FFFD) and any codepoint immediately followed by
    U+FE0F (emoji presentation) counted as 2 in total (the base + VS16).
  - 1: everything else, including Nerd Font private-use glyphs (0xE000–0xF8FF) and
    box-drawing characters.
- Clip rule: never emit a wide (2-cell) character when only 1 cell remains — replace with
  `…` (width 1) so the line never exceeds the budget; keep the existing ANSI-aware
  clipping (SGR sequences copied through, styles reset at the end as today).
- Padding must use cell width, not length. Every card line must be exactly `W` cells
  (the border lines are exact by construction).
- Export `visibleWidth` (and `charWidth` if convenient) for tests.
- Tests (add to `sidebar.test.ts`): `visibleWidth` of CJK / emoji / VS16 / Nerd Font
  private use / combining accent / plain ASCII; a card with a CJK statusline line and a
  CJK title has every line exactly `W` cells (compute cell width in the test with an
  independent table for these samples, not by calling the implementation); clipping at an
  odd width with wide characters produces `…` and exact `W` cells; focused gray background
  lines are still exactly `W` cells with `color: true`.

Do not change any other file. Keep existing exports and the v4 layout contract
(`docs/sidebar-v4-statusline-cards.md`).
