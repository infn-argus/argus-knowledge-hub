/** What is close together, or close by, on the screen: which badges are one number, and which names are shown. Without
 *  WebGL: points in pixels, from whoever projects them. */

export interface OnScreen { x: number; y: number }

/** The points within `reach` pixels of one another, together: each joins the first group near enough, in the order given,
 *  so the same view always gives the same groups. Indices into `points`. */
export function together(points: OnScreen[], reach: number): number[][] {
  const groups: { x: number; y: number; of: number[] }[] = [];
  points.forEach((p, k) => {
    const g = groups.find((q) => Math.hypot(q.x - p.x, q.y - p.y) < reach);
    if (!g) { groups.push({ x: p.x, y: p.y, of: [k] }); return; }
    g.of.push(k);
    g.x += (p.x - g.x) / g.of.length;
    g.y += (p.y - g.y) / g.of.length;
  });
  return groups.map((g) => g.of);
}

export interface Named extends OnScreen { uid: string; text: string; /** From the eye, metres. */ far: number }

/** How wide a name is drawn, about: enough not to lay one over another. */
export const widthOf = (text: string) => 14 + text.length * 6.6;
const HEIGHT = 20;

/** The names to show: `always` (what is selected) first, then the nearest, none over another. `hidden` is asked of as
 *  few as it takes, `ask` at most: looking behind walls is slow. */
export function namesShown<N extends Named>(all: N[], most: number, always: string | null = null, hidden?: (n: N) => boolean, ask = 16): N[] {
  const out: N[] = [];
  let asked = 0;
  const order = [...all].sort((a, b) => Number(b.uid === always) - Number(a.uid === always) || a.far - b.far);
  for (const n of order) {
    if (out.length >= most) break;
    if (out.some((o) => Math.abs(o.x - n.x) <= (widthOf(o.text) + widthOf(n.text)) / 2 && Math.abs(o.y - n.y) <= HEIGHT)) continue;
    if (hidden && n.uid !== always) {
      if (asked++ >= ask) break;
      if (hidden(n)) continue;
    }
    out.push(n);
  }
  return out;
}

/** A name short enough for the drawing. */
export const short = (text: string, most = 34) => (text.length > most ? `${text.slice(0, most - 1).trimEnd()}…` : text);
