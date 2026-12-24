import { GH, GW, RES, VX, VY } from './conquestBoardGrid'

/*
 * Vector lines from the War Board's owner grid: walk the cell edges where the owner changes, chain them
 * into polylines, straighten the grid's stair steps (Douglas–Peucker) and round them off (Chaikin).
 * Used by the worker for all borders, and on the main thread for one land's outline.
 */

/**
 * Trace the edges between cells of owner a and b into SVG path data, one string per kind.
 * kindOf(a, b) says which kind an edge is, or -1 to skip it (a, b: owner indexes, -1 = sea).
 */
export function trace(o: Int16Array, kindOf: (a: number, b: number) => number, kinds: number): string[] {
  const adj: Map<number, number[]>[] = Array.from({ length: kinds }, () => new Map())
  const segs: [number, number, number, number][][] = Array.from({ length: kinds }, () => [])
  const W1 = GW + 1
  const add = (k: number, x0: number, y0: number, x1: number, y1: number) => {
    const id = segs[k].length
    segs[k].push([x0, y0, x1, y1])
    for (const v of [y0 * W1 + x0, y1 * W1 + x1]) { const l = adj[k].get(v); if (l) l.push(id); else adj[k].set(v, [id]) }
  }
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= GW || y >= GH ? -1 : o[y * GW + x])
  for (let y = 0; y <= GH; y++) for (let x = 0; x <= GW; x++) {
    if (y < GH) { const a = at(x - 1, y), b = at(x, y); if (a !== b) { const k = kindOf(a, b); if (k >= 0) add(k, x, y, x, y + 1) } }
    if (x < GW) { const a = at(x, y - 1), b = at(x, y); if (a !== b) { const k = kindOf(a, b); if (k >= 0) add(k, x, y, x + 1, y) } }
  }
  const out: string[] = []
  for (let k = 0; k < kinds; k++) {
    const m = adj[k], sg = segs[k], used = new Uint8Array(sg.length)
    const walk = (start: number, id: number) => {
      let v = start
      const pts = [v % W1, Math.floor(v / W1)]
      while (id >= 0 && !used[id]) {
        used[id] = 1
        const [x0, y0, x1, y1] = sg[id]
        v = y0 * W1 + x0 === v ? y1 * W1 + x1 : y0 * W1 + x0
        pts.push(v % W1, Math.floor(v / W1))
        const nx = m.get(v)!
        id = nx.length === 2 ? (nx[0] === id ? nx[1] : nx[0]) : -1
      }
      return pts
    }
    const chains: number[][] = []
    // open chains first (from ends and junctions), then the closed loops left over
    for (const [v, l] of m) if (l.length !== 2) for (const id of l) if (!used[id]) chains.push(walk(v, id))
    for (let id = 0; id < sg.length; id++) if (!used[id]) chains.push(walk(sg[id][1] * W1 + sg[id][0], id))
    let d = ''
    for (const c of chains) {
      const closed = c.length > 4 && c[0] === c[c.length - 2] && c[1] === c[c.length - 1]
      const p = chaikin(chaikin(chaikin(simplify(c, 0.9), closed), closed), closed)
      d += 'M' + (p[0] * RES + VX).toFixed(1) + ' ' + (p[1] * RES + VY).toFixed(1)
      for (let i = 2; i < p.length; i += 2) d += 'L' + (p[i] * RES + VX).toFixed(1) + ' ' + (p[i + 1] * RES + VY).toFixed(1)
      if (closed) d += 'Z'
    }
    out.push(d)
  }
  return out
}

/** One land's outline (owner index k) as closed SVG path data. */
export const outlineOf = (o: Int16Array, k: number) => trace(o, (a, b) => ((a === k) !== (b === k) ? 0 : -1), 1)[0]

/** Douglas–Peucker on a flat [x,y,…] list: turns the grid's stair steps into straight runs. */
function simplify(p: number[], tol: number): number[] {
  const n = p.length / 2
  if (n < 3) return p
  const keep = new Uint8Array(n)
  keep[0] = keep[n - 1] = 1
  const stack: [number, number][] = [[0, n - 1]]
  while (stack.length) {
    const [a, b] = stack.pop()!
    const ax = p[a * 2], ay = p[a * 2 + 1], bx = p[b * 2], by = p[b * 2 + 1]
    const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy) || 1
    let far = -1, fd = tol
    for (let i = a + 1; i < b; i++) {
      const dd = dx === 0 && dy === 0 ? Math.hypot(p[i * 2] - ax, p[i * 2 + 1] - ay) : Math.abs(dy * (p[i * 2] - ax) - dx * (p[i * 2 + 1] - ay)) / len
      if (dd > fd) { fd = dd; far = i }
    }
    if (far >= 0) { keep[far] = 1; stack.push([a, far], [far, b]) }
  }
  const r: number[] = []
  for (let i = 0; i < n; i++) if (keep[i]) r.push(p[i * 2], p[i * 2 + 1])
  return r
}

/** One round of Chaikin corner cutting (ends kept on open lines). */
function chaikin(p: number[], closed: boolean): number[] {
  const n = p.length / 2
  if (n < 3) return p
  const r: number[] = closed ? [] : [p[0], p[1]]
  for (let i = 0; i < n - 1; i++) {
    const ax = p[i * 2], ay = p[i * 2 + 1], bx = p[i * 2 + 2], by = p[i * 2 + 3]
    r.push(ax * 0.75 + bx * 0.25, ay * 0.75 + by * 0.25, ax * 0.25 + bx * 0.75, ay * 0.25 + by * 0.75)
  }
  if (closed) r.push(r[0], r[1])
  else r.push(p[n * 2 - 2], p[n * 2 - 1])
  return r
}
