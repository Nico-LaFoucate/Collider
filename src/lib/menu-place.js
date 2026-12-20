// Where a card's menu ("Launch with log…", "Remove…", "Force quit …") opens, in window coordinates.
//
// Opened from a button (▾, or Launch while the app runs) it opens below that button; opened by a right-click it opens at
// the pointer. Either way it stays inside the window: near the right edge it flips to the left, near the bottom it flips
// up. It never covers the card's title row (the app's icon and name) when there is room elsewhere, so you can always see
// which app the menu belongs to (Neutron Discussion #73: the menu used to open over the top of the card).
//
// placeMenu({ anchor, menu, view, avoid, gap, margin }) -> { left, top }
//   anchor: { kind: "button", rect } or { kind: "point", x, y }
//   menu:   { width, height } of the rendered menu
//   view:   { width, height } of the window
//   avoid:  the title row's rect { left, top, right, bottom }, or null
//   gap:    space between a button and its menu; margin: space kept to the window's edges

function overlaps(a, b) {
  return !!b && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

export function placeMenu({ anchor, menu, view, avoid = null, gap = 6, margin = 8 }) {
  const w = menu.width, h = menu.height;
  const maxLeft = Math.max(margin, view.width - margin - w);
  const maxTop = Math.max(margin, view.height - margin - h);
  const clampLeft = (x) => Math.min(Math.max(x, margin), maxLeft);
  const clampTop = (y) => Math.min(Math.max(y, margin), maxTop);
  const fitsX = (x) => x >= margin && x + w <= view.width - margin;
  const fitsY = (y) => y >= margin && y + h <= view.height - margin;

  // Horizontal: the button's left edge (or the pointer); flipped to end at the button's right edge (or the pointer).
  let left;
  if (anchor.kind === "button") {
    const r = anchor.rect;
    left = fitsX(r.left) ? r.left : fitsX(r.right - w) ? r.right - w : clampLeft(r.left);
  } else {
    left = fitsX(anchor.x) ? anchor.x : fitsX(anchor.x - w) ? anchor.x - w : clampLeft(anchor.x);
  }

  // Vertical candidates, in order of preference. The last ones are fallbacks that still keep the title row clear:
  // just below the title row, or pinned to the bottom of the window.
  const tops = anchor.kind === "button"
    ? [anchor.rect.bottom + gap, anchor.rect.top - gap - h]
    : [anchor.y, anchor.y - h];
  if (avoid) tops.push(avoid.bottom + gap);
  tops.push(maxTop);

  const box = (top) => ({ left, top, right: left + w, bottom: top + h });
  const pick = tops.find((t) => fitsY(t) && !overlaps(box(t), avoid))
    ?? tops.find((t) => fitsY(t))
    ?? clampTop(tops[0]);
  return { left: Math.round(left), top: Math.round(pick) };
}
