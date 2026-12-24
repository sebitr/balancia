# Menus and dialogs move one way, a saved entry is marked in the list, and empty screens are drawn from the mark

Branch: `claude/loving-clarke-3fdh44`

What Balancia takes from the owner's `webapp-framework`, and what it leaves.
Balancia keeps its own look: Instrument Sans, cream and plum, the quiet
sidebar, the fixed money colours, the homepage. What comes over is behaviour.

**Considered:** taking the framework's look whole (typeface, accent-tinted
greys, its coloured menu), which would have replaced the identity `DESIGN.md`
describes; and copying its components, which are built on Base UI and Vite
where these are Radix and Next. The ideas are rebuilt on the components here.

1. One set of movements for every overlay, in `globals.css`: in on a curve that
   settles, out in less time than in, nothing at all from the keyboard.
2. An entry that was just saved has a line in the accent beside its row for a
   moment. The row, and the amount in it, do not move.
3. A switch, a tick and a button let go with a small spring, and a button that
   is busy changes its content through a blur instead of a jump.
4. The empty screens are drawn from the dot, the rule and the pan.
5. The highlight in a segmented tray slides to the choice.
6. `DESIGN.md` and the design-system pages say so.

Left out on purpose: digits that roll and confetti. An amount never moves, and
owing money is not an achievement.
