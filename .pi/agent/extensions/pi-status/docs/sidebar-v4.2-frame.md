# pi-status sidebar v4.2 — nicer card frame (rounded box-drawing)

The user wants the card's outer frame to look better than `|----|`. Replace the ASCII
frame with a rounded box-drawing frame. Owns ONLY `sidebar.ts`, `sidebar.test.ts`.

New card geometry for width `W` (content width `C = W - 4`, unchanged):

- top:    `╭` + `─`*(W-2) + `╮`
- content line: `│ ` + content padded/clipped to `C` cells + ` │`
- separator (between content and the subagent section): `├` + `─`*(W-2) + `┤`
- bottom: `╰` + `─`*(W-2) + `╯`
- every line of a card must still be exactly `W` terminal cells; focused gray background
  and all hit rules unchanged (border lines keep the card's jump hit; the toggle header
  keeps the toggle hit).

Details:

- Frame glyphs are width 1 (`╭ ╮ ╰ ╯ ├ ┤ ─ │`), so `CARD_CHROME = 4` still holds.
- Colors (`color:true`): frame glyphs in the same comment color, EXCEPT: the top border
  of a **focused** card uses a brighter accent for the frame itself — use
  `\x1b[38;2;122;162;247m` (Tokyo Night blue) on the focused card's `╭─╮` / `╰─╯` /
  `├─┤` lines instead of comment gray, so the focused card is identifiable even without
  relying on the gray background alone. Non-focused cards and the separator of
  unfocused cards stay comment gray (`86;95;137`). Subagent separator stays comment gray
  on unfocused cards.
- Update every golden/width test in `sidebar.test.ts` that asserts `|` prefixes/suffixes
  to the new glyphs (top/bottom/separator differ per line, so assertions must check the
  correct glyph per position: a helper is fine). Keep all other v4/v4.1 invariants: exact
  `W` cells per card line (including CJK/VS16), clipping budget, hits, toggle, gray focus
  wrap, no ANSI with `color:false`.
- README touch-up is NOT owned here; docs untouched.
