/*
 * The War Board's heavy fields, worked out off the main thread once per planet:
 * - owners: which land each cell of the board belongs to (nearest land under a warped metric, so borders
 *   wander like real ones; far from every land it is sea, -1);
 * - shade: the planet's relief lit from the north-west, as a grey multiply layer for the printed lands.
 * The world is the chart (0..1530 x 0..1040) padded on every side, so the board fills wide and tall frames.
 */

import { GH, GW, RES, SH, SRES, SW, VH, VW, VX, VY, type BoardIn, type BoardLines, type BoardOut } from './conquestBoardGrid'
import { trace } from './conquestTrace'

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

/** The borders as vector lines, by kind: inside a hall, between halls, coast. */
function lines(o: Int16Array, places: BoardIn['places']): BoardLines {
  const [land, hall, coast] = trace(o, (a, b) => (a < 0 || b < 0 ? 2 : places[a].hall !== places[b].hall ? 1 : 0), 3)
  return { land, hall, coast }
}

self.onmessage = (e: MessageEvent<BoardIn>) => {
  const { planet, places } = e.data
  seed = planet === 4 ? 0 : planet + 1
  const o = owners(places)
  const shade = relief(planet)
  const out: BoardOut = { planet, ids: places.map((p) => p.id), owners: o, shade, lines: lines(o, places) }
  ;(self as unknown as Worker).postMessage(out, [o.buffer, shade.buffer])
}
