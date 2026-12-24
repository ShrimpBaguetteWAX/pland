/*
 * The War Board's heavy fields, worked out off the main thread once per planet:
 * - owners: which land each cell of the board belongs to (nearest land under a warped metric, so borders
 *   wander like real ones; far from every land it is sea, -1);
 * - shade: the planet's relief lit from the north-west, as a grey multiply layer for the printed lands.
 * The world is the chart (0..1530 x 0..1040) padded on every side, so the board fills wide and tall frames.
 */

import { GH, GW, RES, SH, SRES, SW, VH, VW, VX, VY, type BoardIn, type BoardLines, type BoardOut } from './conquestBoardGrid'

let seed = 1
function hash(x: number, y: number) {
  let h = (x * 374761393 + y * 668265263 + seed * 2246822519) | 0
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295
}
function vnoise(x: number, y: number) {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf)
  const a = hash(xi, yi), b = hash(xi + 1, yi), c = hash(xi, yi + 1), d = hash(xi + 1, yi + 1)
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v
}
function fbm(x: number, y: number, o = 5) { let s = 0, a = 0.5, f = 1; for (let i = 0; i < o; i++) { s += a * vnoise(x * f, y * f); f *= 2.02; a *= 0.5 } return s }
function ridged(x: number, y: number) { let s = 0, a = 0.55, f = 1, w = 1; for (let i = 0; i < 5; i++) { let r = 1 - Math.abs(vnoise(x * f, y * f) * 2 - 1); r *= r; s += r * a * w; w = Math.min(1, r * 1.6); f *= 2.1; a *= 0.5 } return s }

/** Craters and one rift per planet: Magor keeps the ones the board was designed on, the others are seeded. */
function features(planet: number) {
  if (planet === 4) {
    return {
      craters: [[300, 650, 130], [1010, 410, 170], [700, 1010, 100], [1390, 250, 120], [100, 300, 90], [880, 770, 80], [1600, 760, 150], [-60, 980, 120], [560, -40, 110]],
      rift: [[-260, 760], [80, 930], [420, 1000], [820, 1080], [1180, 1010], [1500, 1090], [1800, 1000]]
    }
  }
  let s = planet * 7919 + 17
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647
  const craters = Array.from({ length: 9 }, () => [VX + rnd() * VW, VY + rnd() * VH, 80 + rnd() * 100])
  const y0 = 150 + rnd() * 900, rift: number[][] = []
  for (let k = 0; k < 7; k++) rift.push([VX - 20 + (k * (VW + 40)) / 6, y0 + (rnd() - 0.5) * 260])
  return { craters, rift }
}

function relief(planet: number) {
  const { craters, rift } = features(planet)
  const rd = (X: number, Y: number) => {
    let best = 1e9
    for (let i = 0; i < rift.length - 1; i++) {
      const [ax, ay] = rift[i], [bx, by] = rift[i + 1], dx = bx - ax, dy = by - ay
      const t = Math.max(0, Math.min(1, ((X - ax) * dx + (Y - ay) * dy) / (dx * dx + dy * dy)))
      const wob = (fbm(X / 120, Y / 120, 3) - 0.5) * 90
      best = Math.min(best, Math.hypot(X - ax - dx * t, Y - ay - dy * t + wob))
    }
    return best
  }
  const f = new Float32Array(SW * SH)
  for (let y = 0; y < SH; y++) for (let x = 0; x < SW; x++) {
    const X = x * SRES + VX, Y = y * SRES + VY
    const wx = X + (fbm(X / 400, Y / 400, 3) - 0.5) * 260, wy = Y + (fbm(X / 400 + 9, Y / 400 + 4, 3) - 0.5) * 260
    let v = fbm(wx / 520, wy / 520, 4) * 0.75 + ridged(wx / 300 + 3, wy / 300 + 7) * 0.55 + fbm(X / 60, Y / 60, 3) * 0.06
    for (const [cx, cy, r] of craters) {
      const d0 = Math.hypot(X - cx, Y - cy) / r
      if (d0 > 2.2) continue
      const d = d0 * (1 + (fbm(X / 90 + cx, Y / 90 + cy, 3) - 0.5) * 0.55)
      if (d < 1.6) v += d < 0.85 ? -0.2 * (1 - (d / 0.85) ** 2) + 0.03 : d < 1.08 ? 0.15 * fbm(X / 40, Y / 40, 2) * 1.6 * Math.cos(((d - 0.85) / 0.23 - 0.5) * Math.PI * 0.9) : 0.1 * Math.max(0, 1 - (d - 1.08) / 0.52) ** 2
    }
    const r = rd(X, Y)
    v -= 0.28 * Math.exp(-((r / 46) ** 2)) - 0.06 * Math.exp(-(((r - 70) / 30) ** 2))
    f[y * SW + x] = v
  }
  let lo = 1e9, hi = -1e9
  for (const v of f) { if (v < lo) lo = v; if (v > hi) hi = v }
  for (let i = 0; i < f.length; i++) f[i] = (f[i] - lo) / (hi - lo)
  // lit from the north-west: a grey multiply layer (ambient .66, diffuse .5)
  const L = [-0.62, -0.62, 0.48], k = (7 * 60) / (SRES / 2)
  const out = new Uint8ClampedArray(SW * SH * 4)
  for (let y = 0; y < SH; y++) for (let x = 0; x < SW; x++) {
    const i = y * SW + x
    const dx = (f[i + (x < SW - 1 ? 1 : 0)] - f[i - (x > 0 ? 1 : 0)]) * k, dy = (f[i + (y < SH - 1 ? SW : 0)] - f[i - (y > 0 ? SW : 0)]) * k
    const lam = Math.max(0, (-dx * L[0] - dy * L[1] + L[2]) / Math.hypot(dx, dy, 1))
    const g = Math.min(255, 255 * (0.66 + lam * 0.5))
    out[i * 4] = g; out[i * 4 + 1] = g; out[i * 4 + 2] = g; out[i * 4 + 3] = 255
  }
  return out
}

function owners(places: BoardIn['places']) {
  const reach = 150
  const o = new Int16Array(GW * GH).fill(-1)
  for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) {
    const X = x * RES + VX, Y = y * RES + VY
    const wx = X + (fbm(X / 170, Y / 170, 4) - 0.5) * 120, wy = Y + (fbm(X / 170 + 31, Y / 170 + 17, 4) - 0.5) * 120
    let best = 1e12, bi = -1
    for (let k = 0; k < places.length; k++) { const p = places[k], dd = (wx - p.x) ** 2 + (wy - p.y) ** 2; if (dd < best) { best = dd; bi = k } }
    if (bi >= 0 && best < (places[bi].seat ? reach * 1.35 : reach) ** 2) o[y * GW + x] = bi
  }
  return o
}

/**
 * The borders as vector lines: walk the cell edges where the owner changes, chain them into polylines
 * (per kind: inside a hall, between halls, coast), straighten the grid's stair steps and round them off.
 */
function lines(o: Int16Array, places: BoardIn['places']): BoardLines {
  const kinds: Map<number, number[]>[] = [new Map(), new Map(), new Map()]
  const segs: [number, number, number, number][][] = [[], [], []]
  const kindOf = (a: number, b: number) => (a < 0 || b < 0 ? 2 : places[a].hall !== places[b].hall ? 1 : 0)
  const add = (k: number, x0: number, y0: number, x1: number, y1: number) => {
    const id = segs[k].length
    segs[k].push([x0, y0, x1, y1])
    for (const v of [y0 * (GW + 1) + x0, y1 * (GW + 1) + x1]) { const m = kinds[k]; const l = m.get(v); if (l) l.push(id); else m.set(v, [id]) }
  }
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= GW || y >= GH ? -1 : o[y * GW + x])
  for (let y = 0; y <= GH; y++) for (let x = 0; x <= GW; x++) {
    // edge between (x-1,y) and (x,y): vertical, from vertex (x,y) to (x,y+1)
    if (y < GH) { const a = at(x - 1, y), b = at(x, y); if (a !== b) add(kindOf(a, b), x, y, x, y + 1) }
    // edge between (x,y-1) and (x,y): horizontal, from vertex (x,y) to (x+1,y)
    if (x < GW) { const a = at(x, y - 1), b = at(x, y); if (a !== b) add(kindOf(a, b), x, y, x + 1, y) }
  }
  const out: string[] = []
  for (let k = 0; k < 3; k++) {
    const m = kinds[k], sg = segs[k], used = new Uint8Array(sg.length)
    const key = (x: number, y: number) => y * (GW + 1) + x
    const walk = (start: number, id: number) => {
      const pts: number[] = []
      let v = start
      pts.push(v % (GW + 1), Math.floor(v / (GW + 1)))
      while (id >= 0 && !used[id]) {
        used[id] = 1
        const [x0, y0, x1, y1] = sg[id]
        v = key(x0, y0) === v ? key(x1, y1) : key(x0, y0)
        pts.push(v % (GW + 1), Math.floor(v / (GW + 1)))
        const nx = m.get(v)!
        id = nx.length === 2 ? (nx[0] === id ? nx[1] : nx[0]) : -1
      }
      return pts
    }
    const chains: number[][] = []
    // open chains first (from ends and junctions), then the closed loops left over
    for (const [v, l] of m) if (l.length !== 2) for (const id of l) if (!used[id]) chains.push(walk(v, id))
    for (let id = 0; id < sg.length; id++) if (!used[id]) chains.push(walk(key(sg[id][0], sg[id][1]), id))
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
  return { land: out[0], hall: out[1], coast: out[2] }
}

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

self.onmessage = (e: MessageEvent<BoardIn>) => {
  const { planet, places } = e.data
  seed = planet === 4 ? 0 : planet + 1
  const o = owners(places)
  const shade = relief(planet)
  const out: BoardOut = { planet, ids: places.map((p) => p.id), owners: o, shade, lines: lines(o, places) }
  ;(self as unknown as Worker).postMessage(out, [o.buffer, shade.buffer])
}
