export const SHORTCUT_GROUPS: { title: string; items: [string, string][] }[] = [
  {
    title: "Navigation & Review",
    items: [
      ["Next / Previous Page", "PageDown / PageUp"],
      ["Quick Page Flip (Anytime)", "Alt + ← / →"],
      ["Quick Page Flip (No Box)", "← / →"],
      ["Mark Reviewed & Next Page", "Ctrl + Enter"],
      ["Edit Selected Bubble Text", "Enter"],
      ["Step Next / Prev Bubble", "Tab / Shift + Tab"],
      ["Exit Input / Deselect Box", "Esc"],
      ["Find & Replace in Chapter", "Ctrl + H"],
    ],
  },
  {
    title: "View & Zoom",
    items: [
      ["Translated / Orig / Clean / Split", "1 / 2 / 3 / 4"],
      ["Peek Original English", "Hold O or 0"],
      ["Hide / Show Box Outlines", "H"],
      ["Fit Page to Viewport", "F or Ctrl + 0"],
      ["Toggle Zen Canvas (Hide Sidebars)", "Ctrl + \\"],
      ["Zoom In / Out", "+ / - or Pinch"],
      ["Pan Canvas", "Space + Drag"],
    ],
  },
  {
    title: "Tools, Cleanup & Actions",
    items: [
      ["Select / Add Box / Clean Up", "V / A / B"],
      ["Re-Clean Selected Box", "R"],
      ["Cleanup Brush Size", "[ / ]"],
      ["Temporary Restore Brush", "Hold Alt"],
      ["Selected Font Size ±2px", "Ctrl + ] / ["],
      ["Nudge Selected Box", "Arrows / Shift+Arrows"],
      ["Delete Box & Restore Art", "Delete"],
      ["Translate Current Page", "Ctrl + T"],
      ["Open Export Modal", "Ctrl + E"],
      ["Undo / Redo", "Ctrl + Z / Ctrl + Y"],
      ["Toggle This Cheat Sheet", "?"],
    ],
  },
];
