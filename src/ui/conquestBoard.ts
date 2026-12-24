import { useEffect, useState } from 'react'

import type { CqPlace } from '@/data/conquest'

import { GH, GW, SH, SW, VH, VW, VX, VY, type BoardOut } from './conquestBoardGrid'

/*
 * The War Board, night edition: every land a printed territory on a dark sea, owned lands in their side's
 * colour, the rest slate. The worker works out which land each cell belongs to and the planet's relief once
 * per planet; painting the print is cheap and runs again only when a land changes hands.
 */

export { VH, VW, VX, VY }

const cache = new Map<number, BoardOut>()
const waiting = new Map<number, ((b: BoardOut) => void)[]>()

/** The planet's board fields, from the worker (kept for the session). */
export function useBoardFields(planet: number, places: CqPlace[]) {
  const [fields, setFields] = useState<BoardOut | null>(() => cache.get(planet) ?? null)
  useEffect(() => {
    if (!places.length) return
    const hit = cache.get(planet)
    if (hit) { setFields(hit); return }
    setFields(null)
    let live = true
    const done = (b: BoardOut) => { if (live) setFields(b) }
    const q = waiting.get(planet)
    if (q) { q.push(done); return () => { live = false } }
    waiting.set(planet, [done])
    const w = new Worker(new URL('./conquestBoard.worker.ts', import.meta.url), { type: 'module' })
    w.onmessage = (e: MessageEvent<BoardOut>) => {
      cache.set(planet, e.data)
      for (const f of waiting.get(planet) ?? []) f(e.data)
      waiting.delete(planet)
      w.terminate()
    }
    w.postMessage({ planet, places: places.map((p) => ({ id: p.id, seat: p.seat, x: p.x, y: p.y })) })
    return () => { live = false }
    // the places of a planet never move during a season
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planet, places.length])
  return fields?.planet === planet ? fields : null
}

/** Printed colours: owned lands saturated, everyone else dark slate (a shade per hall), the spaceport darker. */
export const PRINT: Record<string, [number, number, number]> = { me: [214, 160, 48], us: [52, 118, 172], foe: [178, 58, 42], solo: [178, 58, 42], port: [78, 80, 84] }
const SLATE: [number, number, number][] = [[62, 64, 68], [58, 62, 68], [64, 62, 62], [60, 62, 64], [58, 64, 66], [64, 64, 62], [60, 60, 66]]

const make = (w: number, h: number) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c }
/** A 1-cell mask scaled up to the world and filled with one colour (optionally softened). */
function stamp(mask: HTMLCanvasElement, color: string, blur: number) {
  const c = make(VW, VH), x = c.getContext('2d')!
  if (blur) x.filter = `blur(${blur}px)`
  x.imageSmoothingEnabled = true
  x.drawImage(mask, 0, 0, VW, VH)
  x.filter = 'none'
  x.globalCompositeOperation = 'source-in'
  x.fillStyle = color
  x.fillRect(0, 0, VW, VH)
  return c
}

/**
 * Paint the board. sides: per place id, who holds it ('me' | 'us' | 'foe' | 'solo'), or nothing.
 * places: the planet's places in the order the worker got them (fields.ids).
 */
export function paintBoard(cv: HTMLCanvasElement, f: BoardOut, places: CqPlace[], sides: Map<number, string>) {
  cv.width = VW
  cv.height = VH
  const ctx = cv.getContext('2d')!
  const byId = new Map(places.map((p) => [p.id, p]))
  const pl = f.ids.map((id) => byId.get(id))
  // night sea: deep navy with engraved hatching
  ctx.fillStyle = '#0f1d24'
  ctx.fillRect(0, 0, VW, VH)
  ctx.strokeStyle = 'rgba(150,190,200,.07)'
  ctx.lineWidth = 1.4
  for (let y = -VW; y < VH; y += 11) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(VW, y + VW * 0.35); ctx.stroke() }

  const o = f.owners
  const colorOf = pl.map((p) => {
    if (!p) return SLATE[0]
    const s = sides.get(p.id)
    return s ? PRINT[s] : p.hall === 0 ? PRINT.port : SLATE[p.hall % SLATE.length]
  })
  const fill = make(GW, GH), ln = make(GW, GH), hb = make(GW, GH)
  const fx = fill.getContext('2d')!, lx = ln.getContext('2d')!, hx = hb.getContext('2d')!
  const img = fx.createImageData(GW, GH), li = lx.createImageData(GW, GH), hi = hx.createImageData(GW, GH)
  const d = img.data
  for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) {
    const i = y * GW + x, k = o[i]
    if (k < 0) continue
    const c = colorOf[k]
    d[i * 4] = c[0]; d[i * 4 + 1] = c[1]; d[i * 4 + 2] = c[2]; d[i * 4 + 3] = 255
    const nb = [x < GW - 1 ? i + 1 : -1, y < GH - 1 ? i + GW : -1, x > 0 ? i - 1 : -1, y > 0 ? i - GW : -1]
    for (const j of nb) {
      if (j < 0 || o[j] < 0) { hi.data[i * 4 + 3] = 255; continue }
      if (o[j] !== k) (pl[o[j]]?.hall !== pl[k]?.hall ? hi : li).data[i * 4 + 3] = 255
    }
  }
  fx.putImageData(img, 0, 0); lx.putImageData(li, 0, 0); hx.putImageData(hi, 0, 0)
  // the print casts a soft shadow on the sea
  ctx.save(); ctx.globalAlpha = 0.7; ctx.filter = 'blur(7px)'; ctx.drawImage(fill, 7, 7, VW, VH); ctx.restore()
  ctx.imageSmoothingEnabled = true
  ctx.drawImage(fill, 0, 0, VW, VH)
  // relief, multiplied into the print only
  const sh = make(SW, SH)
  sh.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(f.shade), SW, SH), 0, 0)
  const t = make(VW, VH), tx = t.getContext('2d')!
  tx.imageSmoothingQuality = 'high'
  tx.drawImage(sh, 0, 0, VW, VH)
  tx.globalCompositeOperation = 'destination-in'
  tx.drawImage(fill, 0, 0, VW, VH)
  ctx.save(); ctx.globalCompositeOperation = 'multiply'; ctx.globalAlpha = 0.5; ctx.drawImage(t, 0, 0); ctx.restore()
  // printed speckle (seeded, so a repaint looks the same)
  const sp = make(VW, VH), sx = sp.getContext('2d')!
  let s = 12345
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647
  for (let i = 0; i < 30000; i++) { sx.fillStyle = rnd() < 0.5 ? 'rgba(0,0,0,.08)' : 'rgba(255,245,225,.05)'; sx.fillRect(rnd() * VW, rnd() * VH, 2, 2) }
  sx.globalCompositeOperation = 'destination-in'
  sx.drawImage(fill, 0, 0, VW, VH)
  ctx.drawImage(sp, 0, 0)
  // land borders thin, coast and hall borders heavy
  ctx.drawImage(stamp(ln, 'rgba(10,8,6,.6)', 0.5), 0, 0)
  const th = stamp(hb, '#0b0908', 0.9)
  ctx.drawImage(th, 0, 0); ctx.drawImage(th, 0, 0); ctx.drawImage(th, 0, 0)
}
