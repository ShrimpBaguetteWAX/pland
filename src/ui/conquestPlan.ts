import { useCallback, useEffect, useState } from 'react'

import type { CqDivision, CqPlace } from '@/data/conquest'

/*
 * Conquest order plans. The contract only takes orders that can run now (a division moves one road at
 * a time, repairs at the spaceport, attacks the place it stands on), so a plan is a queue kept in this
 * browser, per account and season; each step is sent once the division is ready for it.
 */

export type Step =
  | { k: 'move'; planet: number; to: number }
  | { k: 'repair'; full: boolean }
  | { k: 'attack' }
  | { k: 'wait' }

export type Plans = Record<number, Step[]>

/** What the planner needs to know about a division: where it is, how strong, how worn. */
export interface PlanDiv extends CqDivision {
  gauge: number
  left: number
}
export interface Holder {
  cid: number
  owner: string
  team: string
  atk: number
  def: number
  left: number
  fort: number
}

export type Outcome = 'win' | 'ko' | 'draw' | 'loss'
export const OUTCOME: Record<Outcome, string> = { win: 'Win', ko: 'KO Win', draw: 'Draw', loss: 'Loss' }

export interface Planned {
  step: Step
  i: number
  start: number
  end: number
  planet: number
  at: number
  /** integrity points left after this step */
  left: number
  ok: boolean
  why: string
  /** steps after a lost fight or a wait do not run */
  blocked: boolean
  nanites: number
  /** thousandths of a Nanite, as the repair action takes it */
  amount: number
  /** win: takes it · ko: takes it, holder at 0 · draw: both at 0 · loss: holder keeps it */
  fight: { takes: boolean; fd: number; result: Outcome } | null
  holder: Holder | null
}

/**
 * Minutes a move takes: it grows with the length of the road on the chart (places' x, y) and a little
 * with the division's move cost. Fitted to season 3 moves on chain (within a minute): one road of
 * 276 units at move 20 took 89 min, three roads of 651 units took 186 min.
 */
export const travelMinutes = (dist: number, move: number) => Math.round(14.3 + 0.2586 * dist + 0.17 * move)
/** Length of a path through places of one planet, in chart units. */
export const pathLength = (pts: { x: number; y: number }[]) => pts.slice(1).reduce((s, q, i) => s + Math.hypot(q.x - pts[i].x, q.y - pts[i].y), 0)
export const JUMP_MINUTES = 24 * 60

export function fight(att: { atk: number; def: number; left: number }, ho: Holder) {
  const fd = Math.floor(ho.def * (1 + 0.1 * ho.fort))
  const hl = Math.min(ho.left, Math.max((att.atk - Math.floor(fd / 2)) * 25, Math.floor(att.atk / 10) * 25))
  const al = Math.min(att.left, Math.max((ho.atk - Math.floor(att.def / 2)) * 25, Math.floor(ho.atk / 10) * 25))
  return { takes: (att.atk > fd && hl > al) || hl >= ho.left, hl, al, fd }
}

/**
 * How much ATK an attacker needs against a holder (same rules as fight()):
 * beat: ATK above the holder's fort DEF (it also has to deal more integrity than it takes);
 * ko: deals at least the holder's integrity left in one attack, which takes the land whatever it takes back.
 */
export function attackNeeds(ho: { def: number; fort: number; left: number }) {
  const fd = Math.floor(ho.def * (1 + 0.1 * ho.fort))
  const hits = Math.max(1, Math.ceil(ho.left / 25))
  const ko = Math.max(1, Math.min(Math.floor(fd / 2) + hits, 10 * hits))
  return { fd, beat: Math.min(fd + 1, ko), ko }
}

/**
 * Attack again and again with one division until it takes the land (same rules as fight(); integrity on
 * both sides carries over, nothing is repaired in between). n: attacks until it takes the land; ko: the
 * last one left them at 0 %; out: your division hit 0 integrity first (after `done` attacks, `theirs` left);
 * stuck: it cannot hurt them at all.
 */
export function attackRun(att: { atk: number; def: number; left: number }, ho: Holder) {
  let aL = att.left, hL = ho.left, lost = 0
  for (let n = 1; n <= 200; n++) {
    const r = fight({ ...att, left: aL }, { ...ho, left: hL })
    if (r.takes) return { n, ko: r.hl >= hL, lost: lost + r.al, out: false, stuck: false, done: n, theirs: Math.max(0, hL - r.hl) }
    if (r.hl <= 0) return { n: Infinity, ko: false, lost, out: false, stuck: true, done: n - 1, theirs: hL }
    hL -= r.hl; aL -= r.al; lost += r.al
    if (aL <= 0) return { n: Infinity, ko: false, lost, out: true, stuck: false, done: n, theirs: hL }
  }
  return { n: Infinity, ko: false, lost, out: false, stuck: true, done: 200, theirs: hL }
}

/** Shortest road route between two places of one planet (place ids, start excluded). */
export function route(places: CqPlace[], planet: number, from: number, to: number): number[] {
  // The contract sends a move along the shortest path by length (travel times on chain match it), so: Dijkstra.
  const pls = new Map(places.filter((x) => x.planet === planet).map((x) => [x.id, x]))
  const dist = new Map<number, number>([[from, 0]])
  const prev = new Map<number, number>()
  const done = new Set<number>()
  while (true) {
    let u = -1
    for (const [k, v] of dist) if (!done.has(k) && (u < 0 || v < dist.get(u)!)) u = k
    if (u < 0 || u === to) break
    done.add(u)
    const pu = pls.get(u)
    if (!pu) continue
    for (const o of pu.steps) {
      const po = pls.get(o)
      if (!po) continue
      const nd = dist.get(u)! + Math.hypot(po.x - pu.x, po.y - pu.y)
      if (!dist.has(o) || nd < dist.get(o)!) { dist.set(o, nd); prev.set(o, u) }
    }
  }
  if (from === to || !prev.has(to)) return []
  const out: number[] = []
  for (let c = to; c !== from; c = prev.get(c)!) out.unshift(c)
  return out
}

/** Length of the shortest path between two places, in chart units (0 when there is none). */
export function routeLength(places: CqPlace[], planet: number, from: number, to: number): number {
  const at = (id: number) => places.find((x) => x.planet === planet && x.id === id)
  const pts = [from, ...route(places, planet, from, to)].map(at).filter((x): x is CqPlace => !!x)
  return pts.length > 1 ? pathLength(pts) : 0
}

/** Where a division stands once it is done with what it is doing now. */
export function startOf(d: PlanDiv, now: number) {
  const moving = d.state === 2
  return { planet: moving ? d.toPlanet : d.planet, at: moving ? d.toSector : d.sector, t: moving ? Math.max(now, d.arriveAt ?? now) : now }
}

/**
 * Lays a plan out in time and checks each step against the board as it is now: holders are today's,
 * fights use the contract's exchange, integrity carries from fight to fight.
 */
export function schedule(d: PlanDiv, plan: Step[], now: number, ctx: { portOf: (planet: number) => number; dist: (planet: number, from: number, to: number) => number; holderAt: (planet: number, place: number) => Holder | null; team: string; capOf: (planet: number, place: number) => number }): Planned[] {
  let { planet, at, t } = startOf(d, now)
  let left = d.left
  let stop = false
  return plan.map((step, i) => {
    const r: Planned = { step, i, start: t, end: t, planet, at, left, ok: true, why: '', blocked: stop, nanites: 0, amount: 0, fight: null, holder: null }
    if (stop) {
      if (step.k === 'move') { planet = step.planet; at = step.to; r.planet = planet; r.at = at }
      return r
    }
    if (step.k === 'move') {
      const jump = step.planet !== planet
      if (jump && at !== ctx.portOf(planet)) { r.ok = false; r.why = 'jumps leave from a spaceport' }
      r.end = t + (jump ? JUMP_MINUTES : travelMinutes(ctx.dist(planet, at, step.to), d.move)) * 60000
      planet = step.planet; at = step.to; t = r.end
      r.planet = planet; r.at = at
    } else if (step.k === 'repair') {
      if (at !== ctx.portOf(planet)) { r.ok = false; r.why = 'not at a spaceport' }
      const wear = d.gauge - left
      const fix = step.full ? wear : left > 0 ? 0 : Math.min(1, wear)
      r.amount = fix * 5
      r.nanites = fix / 200
      if (r.ok) left += fix
    } else if (step.k === 'attack' || step.k === 'wait') {
      const ho = ctx.holderAt(planet, at)
      r.holder = ho
      r.end = t + 60000
      if (at === ctx.portOf(planet)) { r.ok = false; r.why = 'spaceport' }
      else if (left <= 0) { r.ok = false; r.why = '0 integrity' }
      else if (ctx.capOf(planet, at) && d.cards > ctx.capOf(planet, at)) { r.ok = false; r.why = `max ${ctx.capOf(planet, at)} cards` }
      else if (ho && ho.cid !== d.cid && ho.team === ctx.team) { r.ok = false; r.why = 'allied place' }
      else if (step.k === 'wait') { r.end = Infinity; stop = true }
      else if (ho && ho.cid !== d.cid) {
        const f = fight({ atk: d.atk, def: d.def, left }, ho)
        const result: Outcome = !f.takes ? 'loss' : f.al >= left ? 'draw' : f.hl >= ho.left ? 'ko' : 'win'
        r.fight = { takes: f.takes, fd: f.fd, result }
        left = Math.max(0, left - f.al)
        if (result === 'loss' || result === 'draw') stop = true
      }
      else if (!ho && step.k === 'attack') r.fight = { takes: true, fd: 0, result: 'win' }
      if (step.k === 'attack') t = r.end
    }
    r.left = left
    return r
  })
}

/** Plans kept in this browser, per account and season. */
export function usePlans(account: string, season: number) {
  const key = `pd-conq-plans:${account}:${season}`
  const read = useCallback((): Plans => {
    try { return JSON.parse(localStorage.getItem(key) ?? '{}') as Plans } catch { return {} }
  }, [key])
  const [plans, setPlans] = useState<Plans>(read)
  useEffect(() => setPlans(read()), [read])
  const save = useCallback((f: (p: Plans) => Plans) => {
    setPlans((cur) => {
      const next = f(cur)
      for (const k of Object.keys(next)) if (!next[Number(k)]?.length) delete next[Number(k)]
      try { localStorage.setItem(key, JSON.stringify(next)) } catch { /* private mode: plans last for this visit */ }
      return next
    })
  }, [key])
  return [plans, save] as const
}
