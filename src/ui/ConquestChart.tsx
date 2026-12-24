import { memo, useEffect, useMemo, useRef, useState } from 'react'

import { conqArrive, conqAttack, conqClaim, conqEnroll, conqFortify, conqMove, conqRepair, conqWithdraw } from '@/chain/actions/conq'
import { PAYOUT_HOURS_UTC, PLANETS, SECTOR_KINDS, useConquestMe, useConquestWear, type Conquest as CqData, type CqDivision, type CqPlace } from '@/data/conquest'
import { useArmy, useGameBalance } from '@/data/game'
import { queryClient } from '@/data/queryClient'
import { formatNumber } from '@/lib/format'
import { useTransaction } from '@/wallet/useTransaction'

import { OUTCOME, pathLength, route, routeLength, travelMinutes, schedule, startOf, usePlans, type Holder, type PlanDiv, type Planned, type Step, attackNeeds, attackRun } from './conquestPlan'

import '../styles/conquest-chart.css'

/*
 * The 40-place boards (season 3 on), drawn the way Planetary Defense draws its own Conquest map: one
 * planet as a relief chart, roads dashed until one side holds both ends, a cut-corner pin per place
 * with its kind's glyph, an angular plate naming each hall's seat, the ground each side holds shaded
 * under its places, and the divisions on the way as chevrons along their road. Pins and plates sit
 * in percent of the chart (like theirs), so the lettering stays readable at any width.
 *
 * The planet's 40 places come from conq.pdef `places`: seven halls (the old seven sectors), one seat
 * each. Tap a place to see who is there; pick your own divisions in the panel and order them: move
 * along a road (or jump between spaceports), take the place, or repair at the spaceport.
 */

const W = 1530
const H = 1040
const TOKENS = ['TLM', 'NANITE', 'WAX'] as const
const TOKEN_NAME: Record<string, string> = { TLM: 'TLM', NANITE: 'Nanites', WAX: 'WAX' }
const KIND = ['port', 'outpost', 'outpost', 'cross', 'mine', 'mine', 'capital'] as const
const ACCENT = ['#E58AA0', '#C4835C', '#8CCB45', '#3CCF95', '#FF4D1F', '#E9CF4F']
/** Terrain per planet: the dark ground and the colour the relief is lit in. */
const GROUND: [string, string][] = [
  ['#1d1318', '#b9808d'],
  ['#1f1610', '#b8845f'],
  ['#131c11', '#86a55d'],
  ['#0c1b18', '#4fa58a'],
  ['#22100a', '#c85f2c'],
  ['#1d1b0e', '#bba65e']
]
/** Four sizes by ATK + DEF: under 200, under 1 000, under 3 000, above. */
const sizeTier = (d: { atk: number; def: number }) => { const s = d.atk + d.def; return s < 200 ? 0 : s < 1000 ? 1 : s < 3000 ? 2 : 3 }
/** Divisions on the way: a ringed token (side colour) with a heading arrow, drawn bigger the stronger they are. */
const MARK_SCALE = [1.05, 1.4, 1.8, 2.3]
const SIZE_NAME = ['Small', 'Medium', 'Large', 'Huge']
/**
 * Place codes: one letter per sector (same order on every planet; A is always the spaceport), chosen so
 * no two sound alike when spoken in German (ah, jott, err, uh, iks, üpsilon, tsett), and no O or I that
 * read like 0 or 1. Each sector also has its own colour on the chart.
 */
const CODE_LETTER = 'AJRUXYZ'
const HALL_COLOR = ['#EEF3F6', '#C98A5E', '#8FB8DE', '#3CCF95', '#FF6A3D', '#B48CF2', '#E58AA0']
const codeOf = (all: CqPlace[], pl: CqPlace) => `${CODE_LETTER[pl.hall]}${pl.seat ? 0 : all.filter((x) => x.planet === pl.planet && x.hall === pl.hall && !x.seat && x.id <= pl.id).length}`
const SIDE3 = ['me', 'us', 'foe'] as const
/** Orbit ring on a picked division: orange for yours, a darker shade of the side colour for others. */
const ORBIT_COLOR: Record<string, string> = { me: '#FF8A1F', us: '#1A7F9C', foe: '#A8231B', solo: '#A8231B' }
const SIDE_COLOR: Record<string, string> = { me: '#FFC940', us: '#2FBCD8', foe: '#F0473C', solo: '#F0473C' }
const n0 = (v: number) => formatNumber(v, 0)
const fmtMin = (m: number) => (m <= 0 ? 'now' : m < 60 ? `${m} m` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} m`)

type Side = 'me' | 'us' | 'foe' | 'solo'
interface Div extends CqDivision {
  mine: boolean
  ally: string
  gauge: number
  left: number
  pct: number
  down: boolean
  moving: boolean
}

/** The kind glyphs, on a 24 grid (outlined, like the icon sprite of the game). */
const GLYPH: Record<(typeof KIND)[number], string> = {
  port: 'M12 2.5c3 2.2 4.6 5.8 4.6 9.6l-1.8 3.6H9.2l-1.8-3.6c0-3.8 1.6-7.4 4.6-9.6zM9.2 15.7 7.4 20l2.8-1.1M14.8 15.7 16.6 20l-2.8-1.1M12 8.6v2.2',
  outpost: 'M12 12.5V21M8.5 21h7M8.6 9a4.8 4.8 0 0 1 6.8 0M5.8 6.2a8.8 8.8 0 0 1 12.4 0M12 12.5a.6.6 0 1 0 0-.01',
  cross: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM12 2v5M12 17v5M2 12h5M17 12h5',
  mine: 'M6.5 4h11l4 5.5L12 21 2.5 9.5zM2.5 9.5h19M9.5 4l2.5 5.5L14.5 4M12 21 9 9.5M12 21l3-11.5',
  capital: 'M3.5 8l4.2 4.2L12 5l4.3 7.2L20.5 8l-1.8 11H5.3z'
}
/** Order icons for the planner. */
const ICON = {
  move: 'M5 12h13M13 6l6 6-6 6',
  repair: 'M15 4.5a4.5 4.5 0 0 0-5.6 5.6L3.5 16l4.5 4.5 5.9-5.9A4.5 4.5 0 0 0 19.5 9l-2.7 2.7-2.6-.9-.9-2.6z',
  back: 'M10 5 4 11l6 6M4 11h10a6 6 0 0 1 0 12',
  attack: 'M4 4l10 10M20 4 10 14M6 16l2 2M18 16l-2 2M4.5 19.5l3-3M19.5 19.5l-3-3',
  wait: 'M7 3h10M7 21h10M8 3c0 5 8 5 8 9s-8 4-8 9M16 3c0 5-8 5-8 9s8 4 8 9',
  shield: 'M12 3 4.5 6v5.5c0 4.6 3.2 8.2 7.5 9.5 4.3-1.3 7.5-4.9 7.5-9.5V6z',
  warn: 'M12 3 2 20h20zM12 10v4M12 17v.5',
  x: 'M6 6l12 12M18 6 6 18'
}

function useNow(ms: number) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms)
    return () => clearInterval(id)
  }, [ms])
  return now
}

/** The relief: drawn once per planet in its own layer, so ticking clocks never repaint it. */
/** Topographic contour rings for a planet's ground: a few hills, each a stack of wobbly rings (fixed per planet). */
function contours(planet: number): string[] {
  let seed = planet * 977 + 11
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const out: string[] = []
  for (let k = 0; k < 9; k++) {
    const cx = rnd() * W, cy = rnd() * H, ph = rnd() * 6
    for (let r = 60; r < 420; r += 46) {
      const pts: string[] = []
      for (let a = 0; a <= 40; a++) {
        const th = (a / 40) * Math.PI * 2
        const rr = r * (1 + 0.18 * Math.sin(th * 3 + ph) + 0.08 * Math.cos(th * 5 + ph * 2))
        pts.push(`${(cx + Math.cos(th) * rr).toFixed(0)},${(cy + Math.sin(th) * rr * 0.72).toFixed(0)}`)
      }
      out.push(pts.join(' '))
    }
  }
  return out
}

const Terrain = memo(function Terrain({ planet }: { planet: number }) {
  const [base, lit] = GROUND[planet]
  const id = `cqt-${planet}`
  return (
    <svg className="cqc__terrain" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id={`${id}-ground`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor={base} />
          <stop offset="1" stopColor="#05080C" stopOpacity="0.9" />
        </linearGradient>
        <radialGradient id={`${id}-vig`} cx="50%" cy="50%" r="70%">
          <stop offset="55%" stopColor="#05080C" stopOpacity="0" />
          <stop offset="100%" stopColor="#05080C" stopOpacity="0.85" />
        </radialGradient>
        <pattern id={`${id}-grid`} width="85" height="85" patternUnits="userSpaceOnUse">
          <path d="M85 0H0V85" fill="none" stroke="#EEF3F6" strokeOpacity="0.05" strokeWidth="1.5" />
        </pattern>
      </defs>
      <rect width={W} height={H} fill={base} />
      <rect width={W} height={H} fill={`url(#${id}-ground)`} />
      <g fill="none" stroke={lit} strokeOpacity="0.09" strokeWidth="1.4">
        {contours(planet).map((pts, i) => <polyline key={i} points={pts} />)}
      </g>
      <rect width={W} height={H} fill={`url(#${id}-grid)`} />
      <rect width={W} height={H} fill={`url(#${id}-vig)`} />
    </svg>
  )
})

export function ConquestChart({ data, account, spectating, onSpent }: { data: CqData; account: string; spectating: boolean; onSpent: () => void }) {
  const { run, runSequence, pending } = useTransaction()
  const now = useNow(1000)
  const [planet, setPlanet] = useState<number | null>(null)
  const [pmOpen, setPmOpen] = useState(false)
  /*
   * Scrolled down into the map: the site bar and menu slide away so the whole map fits on screen;
   * scrolling up brings them back. Only while this page is the one shown.
   */
  const secRef = useRef<HTMLElement>(null)
  useEffect(() => {
    const root = document.documentElement
    let last = window.scrollY
    const onScroll = () => {
      const el = secRef.current, y = window.scrollY
      if (!el || el.offsetParent === null) { root.classList.remove('cqc-hidebars'); last = y; return }
      const top = el.getBoundingClientRect().top + y
      if (y < top - 8) root.classList.remove('cqc-hidebars')
      else if (y > last + 2) root.classList.add('cqc-hidebars')
      else if (y < last - 2) root.classList.remove('cqc-hidebars')
      last = y
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    // another page shown (this one hidden): bring the bars back
    const ro = new ResizeObserver(() => { if (secRef.current?.offsetParent === null) root.classList.remove('cqc-hidebars') })
    if (secRef.current) ro.observe(secRef.current)
    return () => { window.removeEventListener('scroll', onScroll); ro.disconnect(); root.classList.remove('cqc-hidebars') }
  }, [])
  useEffect(() => {
    if (!pmOpen) return
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setPmOpen(false) }
    const down = (e: PointerEvent) => { if (!(e.target as Element).closest?.('.cqc__pm')) setPmOpen(false) }
    window.addEventListener('keydown', key)
    window.addEventListener('pointerdown', down)
    return () => { window.removeEventListener('keydown', key); window.removeEventListener('pointerdown', down) }
  }, [pmOpen])
  const [sel, setSel] = useState<number>(0)
  const [tab, setTab] = useState<'orders' | 'place' | null>(null)
  // Full screen (desktop): hides the site's top bar and menu; also asks the browser for full screen.
  const [full, setFull] = useState(false)
  useEffect(() => {
    const root = document.documentElement
    root.classList.toggle('cqc-full', full)
    if (full) root.requestFullscreen?.().catch(() => {})
    else if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setFull(false) }
    const left = () => { if (!document.fullscreenElement) setFull(false) }
    window.addEventListener('keydown', key)
    document.addEventListener('fullscreenchange', left)
    return () => { root.classList.remove('cqc-full'); window.removeEventListener('keydown', key); document.removeEventListener('fullscreenchange', left) }
  }, [full])
  const [selDiv, setSelDiv] = useState<number | null>(null)
  /** Which of your divisions the Orders list shows: this planet, the selected land, idle ones (any planet), or ones at 0 integrity. */
  const [dfilter, setDfilter] = useState<'all' | 'here' | 'idle' | 'zero'>('all')
  const [picking, setPicking] = useState(false)
  const [hover, setHover] = useState<number | null>(null)
  /** A division on the way whose path is highlighted (clicked marker, or the selected own division). */
  const [focus, setFocus] = useState<number | null>(null)
  const [enrolPick, setEnrolPick] = useState<Set<number>>(() => new Set())
  const me = useConquestMe(data.season.id, account || null).data
  const army = useArmy(account || null).data
  const balance = useGameBalance(account || null).data

  const allyOf = useMemo(() => {
    const m = new Map<string, string>()
    for (const a of data.alliances) for (const o of a.members) m.set(o, a.tag)
    return m
  }, [data])
  const myAlly = allyOf.get(account) ?? ''
  // Open on the planet where you have most divisions, else Magor.
  const p = planet ?? (() => {
    const counts = PLANETS.map((_, i) => data.divisions.filter((d) => d.owner === account && (d.planet === i || d.toPlanet === i)).length)
    const best = counts.indexOf(Math.max(...counts))
    return counts[best] > 0 ? best : 4
  })()
  const places = useMemo(() => data.places.filter((x) => x.planet === p).sort((a, b) => a.id - b.id), [data.places, p])
  const placeOf = (id: number) => places.find((x) => x.id === id)

  const wear = useConquestWear([...data.divisions.map((d) => d.owner), ...(account ? [account] : [])])
  /** Enemy divisions knocked to 0 integrity don't matter: they are left out everywhere (pins, roads, lands, counts). */
  const isFriend = (o: string) => o === account || (!!myAlly && allyOf.get(o) === myAlly)
  const deadFoe = (d: { owner: string; id: number; atk: number; def: number }) =>
    !isFriend(d.owner) && !!wear.data && (d.atk + d.def) * 20 - (wear.data.get(`${d.owner}:${d.id}`) ?? 0) <= 0
  const onPlanet = useMemo(
    () => data.divisions.filter((d) => (d.planet === p || (d.state === 2 && d.toPlanet === p)) && !deadFoe(d)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data.divisions, p, wear.data, account, myAlly, allyOf]
  )
  const divs: Div[] = useMemo(
    () =>
      onPlanet.map((d) => {
        const gauge = (d.atk + d.def) * 20
        const left = Math.max(0, gauge - (wear.data?.get(`${d.owner}:${d.id}`) ?? 0))
        return { ...d, mine: d.owner === account, ally: allyOf.get(d.owner) ?? '', gauge, left, pct: gauge ? Math.ceil((left / gauge) * 100) : 0, down: left === 0, moving: d.state === 2 }
      }),
    [onPlanet, wear.data, account, allyOf]
  )
  const holderCid = useMemo(() => new Map(data.sectors.filter((s) => s.planet === p && s.holder).map((s) => [s.sector, s.holder!])), [data.sectors, p])
  const fortOf = (id: number) => data.sectors.find((s) => s.planet === p && s.sector === id)?.fort ?? 0
  const holderOf = (id: number) => { const c = holderCid.get(id); return c ? (divs.find((d) => d.cid === c) ?? null) : null }
  const team = (d: Div) => d.ally || d.owner
  const friend = (d: Div) => d.mine || (!!myAlly && d.ally === myAlly)
  const side = (d: Div): Side => (d.mine ? 'me' : friend(d) ? 'us' : d.ally ? 'foe' : 'solo')
  const label = (d: Div) => (d.mine ? 'You' : d.ally || d.owner)
  /** Who a foe is, on the map: "[TAG] account", or just the account without an alliance. */
  const who = (d: Div) => (d.ally ? `[${d.ally}] ${d.owner}` : d.owner)
  const here = (id: number) => divs.filter((d) => !d.moving && d.planet === p && d.sector === id)
  const coming = (id: number) => divs.filter((d) => d.moving && d.toPlanet === p && d.toSector === id)
  /**
   * A land under threat: a division that can take it (in one attack or several, with the integrity both
   * sides have now) is on the way there or already standing on it. Red over your or an ally's land when it
   * is a foe; over a foe's land gold when one of yours can, else blue when an ally's can.
   */
  const threatOf = (id: number) => {
    const h = holderOf(id)
    if (!h || h.down) return null
    const ho = { cid: h.cid, owner: h.owner, team: team(h), atk: h.atk, def: h.def, fort: fortOf(id), left: h.left }
    const ours = friend(h)
    const hits = [...coming(id), ...here(id).filter((d) => d.cid !== h.cid)]
      .filter((d) => !d.down && (ours ? !friend(d) : friend(d)))
      .map((d) => ({ d, r: attackRun({ atk: d.atk, def: d.def, left: d.left }, ho) }))
      .filter((x) => Number.isFinite(x.r.n))
    if (!hits.length) return null
    const kind = ours ? 'foe' : hits.some((x) => x.d.mine) ? 'me' : 'us'
    const text = hits.map(({ d, r }) => `${d.mine ? 'You' : who(d)} · ${n0(d.atk)} ATK · ${d.moving ? `arrives ${hm(d.arriveAt ?? now)}` : 'is there'} · takes it ${r.n === 1 ? 'in one attack' : `in ${r.n} attacks`}`).join('\n')
    return { kind, text }
  }
  const minutesTo = (d: Div) => (d.arriveAt ? Math.max(0, Math.round((d.arriveAt - now) / 60000)) : 0)

  const hallNames = PLANETS[p].sectors
  /** Full names: seats keep the planet's sector names; the other places are numbered within their hall. */
  const fullNameOf = (pl: CqPlace) => {
    if (pl.seat) return hallNames[pl.hall]
    const n = places.filter((x) => x.hall === pl.hall && !x.seat && x.id <= pl.id).length
    return `${hallNames[pl.hall]} ${n}`
  }
  /** What players call a place: its sector's letter and its number in the sector (0 = the seat), e.g. U3. */
  const nameOf = (pl: CqPlace) => codeOf(data.places, pl)
  const tokenOf = (pl: CqPlace) => TOKENS[data.hallToken[pl.hall] ?? 0]
  const pay = (pl: CqPlace) => {
    if (!pl.shares) return null
    const tok = tokenOf(pl)
    const per = data.season.shareByPlanet?.[p]?.[tok] ?? data.season.share[tok] ?? 0
    return { amount: pl.shares * per, tok }
  }
  /** A place pays only when a chain of places of the same side joins it to the spaceport. */
  const linked = (id: number) => {
    const h = holderOf(id); if (!h) return false
    const tm = team(h), seen = new Set([id]), todo = [id]
    while (todo.length) {
      const cur = placeOf(todo.pop()!)
      for (const o of cur?.steps ?? []) {
        if (seen.has(o)) continue
        if (placeOf(o)?.hall === 0) return true
        const oh = holderOf(o)
        if (oh && team(oh) === tm) { seen.add(o); todo.push(o) }
      }
    }
    return false
  }
  // ---- clocks ----
  const notYet = data.season.status < 2 && data.season.opensAt > now
  const clock = (ms: number) => `${Math.floor(ms / 86400000) ? `${Math.floor(ms / 86400000)}d ` : ''}${String(Math.floor((ms % 86400000) / 3600000)).padStart(2, '0')}:${String(Math.floor((ms % 3600000) / 60000)).padStart(2, '0')}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}`
  /** Short duration for the season chip: 13d 10h, 5h 20m, 12m. */
  const dhm = (ms: number) => { const d = Math.floor(ms / 86400000), h = Math.floor((ms % 86400000) / 3600000), m = Math.floor((ms % 3600000) / 60000); return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m` }
  // ---- the next payout, over every planet ----
  const tickAfter = (ms: number) => {
    const d = new Date(ms)
    const h = d.getUTCHours() + d.getUTCMinutes() / 60 + d.getUTCSeconds() / 3600
    const nh = PAYOUT_HOURS_UTC.find((x) => x > h) ?? PAYOUT_HOURS_UTC[0] + 24
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), nh)
  }
  const nextPay = tickAfter(notYet ? data.season.opensAt : now)
  const ended = data.season.endAt > 0 && nextPay > data.season.endAt
  const paySums = useMemo(() => {
    const teamOf = (o: string) => allyOf.get(o) || o
    const cidOwner = new Map(data.divisions.map((d) => [d.cid, d.owner]))
    const sum = { me: {} as Record<number, number>, us: {} as Record<number, number>, places: 0, ourPlaces: 0 }
    for (let pi = 0; pi < PLANETS.length; pi++) {
      const pls = data.places.filter((x) => x.planet === pi)
      const own = new Map<number, string>()
      for (const s of data.sectors) if (s.planet === pi && s.holder) { const o = cidOwner.get(s.holder); if (o) own.set(s.sector, o) }
      const isLinked = (id: number) => {
        const tm = teamOf(own.get(id)!), seen = new Set([id]), todo = [id]
        while (todo.length) {
          const cur = todo.pop()
          for (const o of pls.find((x) => x.id === cur)?.steps ?? []) {
            if (seen.has(o)) continue
            if (pls.find((x) => x.id === o)?.hall === 0) return true
            const oo = own.get(o)
            if (oo && teamOf(oo) === tm) { seen.add(o); todo.push(o) }
          }
        }
        return false
      }
      for (const pl of pls) {
        const o = own.get(pl.id)
        if (!o || !pl.shares) continue
        const mine = o === account, ours = mine || (!!myAlly && allyOf.get(o) === myAlly)
        if (!ours || !isLinked(pl.id)) continue
        const tok = data.hallToken[pl.hall] ?? 0
        const amt = pl.shares * (data.season.shareByPlanet?.[pi]?.[TOKENS[tok]] ?? data.season.share[TOKENS[tok]] ?? 0)
        sum.us[tok] = (sum.us[tok] ?? 0) + amt; sum.ourPlaces++
        if (mine) { sum.me[tok] = (sum.me[tok] ?? 0) + amt; sum.places++ }
      }
    }
    return sum
  }, [data, account, allyOf, myAlly])
  const amounts = (m: Record<number, number>) => Object.entries(m).filter(([, v]) => v > 0).map(([k, v]) => ({ tok: TOKEN_NAME[TOKENS[Number(k)]] ?? TOKENS[Number(k)], v }))

  /** Who holds how much of this planet: places, linked places, seats and what the linked ones pay. */
  const control = (['me', 'us', 'foe', 'solo'] as Side[]).map((sd) => {
    const held = places.filter((pl) => { const h = holderOf(pl.id); return h && side(h) === sd })
    const on = held.filter((pl) => linked(pl.id))
    const pays = TOKENS.map((tok) => [tok, on.reduce((s, pl) => s + (pay(pl)?.tok === tok ? pay(pl)!.amount : 0), 0)] as const).filter(([, v]) => v > 0)
    const tags = sd === 'foe' ? [...new Set(held.map((pl) => holderOf(pl.id)!.ally))] : []
    return { sd, held, on, pays, seats: held.filter((pl) => pl.seat).map(nameOf), tags }
  })
  const anyHeld = control.some((c) => c.held.length > 0)
  /** Per planet: lands held and divisions there or on the way, for you, your alliance and everyone else. */
  const planetSums = PLANETS.map((_, i) => {
    const who = (o: string) => (o === account ? 0 : myAlly && allyOf.get(o) === myAlly ? 1 : 2)
    const lands = [0, 0, 0], divsN = [0, 0, 0]
    for (const sc of data.sectors) {
      if (sc.planet !== i || !sc.holder) continue
      const d = data.divisions.find((x) => x.cid === sc.holder)
      if (d && !deadFoe(d)) lands[who(d.owner)]++
    }
    for (const d of data.divisions) if ((d.planet === i || (d.state === 2 && d.toPlanet === i)) && !deadFoe(d)) divsN[who(d.owner)]++
    return { lands, divs: divsN, total: data.places.filter((x) => x.planet === i).length || 40 }
  })
  const pickPlanet = (i: number) => { setPlanet(i); setSel(data.places.find((x) => x.planet === i && x.hall === 0)?.id ?? 0); setPicking(false); setPmOpen(false) }
  const kshort = (v: number) => (v >= 10000 ? `${Math.round(v / 1000)}k` : v >= 1000 ? `${(v / 1000).toFixed(1).replace('.0', '')}k` : String(v))

  // ---- orders: plans per division, sent when due ----
  const busy = !!pending && pending.startsWith('conq')
  const refresh = () => {
    for (const k of ['conquest', 'conquest-wear', 'conquest-me', 'game-balance', 'army']) void queryClient.invalidateQueries({ queryKey: [k] })
  }
  const sid = data.season.id
  const open = data.season.status === 1 || data.season.status === 2
  const enrolled = new Set(data.divisions.filter((d) => d.owner === account).map((d) => d.id))
  /** Divisions that can enrol: built, not in a mission or another season, not already in this one. */
  const free = (army?.divisions ?? []).filter((d) => d.units.length > 0 && !enrolled.has(d.id) && !(d.lock && Date.parse(d.lock.locked_until + 'Z') > now))
  const enrolList = free.filter((d) => enrolPick.has(d.id))
  const enrolCost = enrolList.length * 10
  const enrolWhy = spectating ? 'Read-only: not your account' : !open ? 'The season is not open for enrolment' : me && !me.allowed ? (me.gate === 1 ? 'Only testers may enrol in this season for now' : 'Enrolment is closed') : (balance?.def ?? 0) < enrolCost ? `Needs ${enrolCost} DEF in the in-game balance` : ''
  async function enrol() {
    if (enrolWhy || !enrolList.length) return
    const ok = (await runSequence(enrolList.map((d) => ({ build: (a: string, pm: string) => [conqEnroll(a, pm, sid, d.id, p)], success: `Division ${d.id} enrolled on ${PLANETS[p].name}` })), 'conq-enroll', `Enrolling ${enrolList.length} on ${PLANETS[p].name}`)) === enrolList.length
    if (ok) { setEnrolPick(new Set()); refresh() }
  }
  async function fortify(id: number) {
    if (spectating) return
    if (await run((a, pm) => [conqFortify(a, pm, sid, p, id)], `Fort raised on ${nameOf(placeOf(id)!)}`, 'conq-fortify')) refresh()
  }
  async function claim() {
    if (spectating) return
    if (await run((a, pm) => [conqClaim(a, pm, sid)], 'Season rewards claimed', 'conq-claim')) refresh()
  }
  const owed = Object.entries(me?.claimable ?? {}).filter(([, v]) => v > 0)

  const [plans, savePlans] = usePlans(account, sid)
  /** Divisions with at least one planned step (for "Clear all orders"). */
  const planned = Object.values(plans).filter((s) => s.length > 0).length
  const portOf = (pi: number) => data.places.find((x) => x.planet === pi && x.hall === 0)?.id ?? 0
  const placeAt = (pi: number, id: number) => data.places.find((x) => x.planet === pi && x.id === id)
  const nameAt = (pi: number, id: number) => {
    const pl = placeAt(pi, id)
    return pl ? codeOf(data.places, pl) : '?'
  }
  const myDivs: PlanDiv[] = useMemo(
    () => data.divisions.filter((d) => d.owner === account).map((d) => {
      const gauge = (d.atk + d.def) * 20
      return { ...d, gauge, left: Math.max(0, gauge - (wear.data?.get(`${d.owner}:${d.id}`) ?? 0)) }
    }).sort((a, b) => a.id - b.id),
    [data.divisions, account, wear.data]
  )
  const holderAt = (pi: number, place: number): Holder | null => {
    const s = data.sectors.find((x) => x.planet === pi && x.sector === place)
    const d = s?.holder ? data.divisions.find((x) => x.cid === s.holder) : undefined
    if (!s || !d) return null
    const gauge = (d.atk + d.def) * 20
    return { cid: d.cid, owner: d.owner, team: allyOf.get(d.owner) || d.owner, atk: d.atk, def: d.def, fort: s.fort, left: Math.max(0, gauge - (wear.data?.get(`${d.owner}:${d.id}`) ?? 0)) }
  }
  const ctx = { portOf, holderAt, dist: (pi: number, a: number, b: number) => routeLength(data.places, pi, a, b), team: myAlly || account, capOf: (pi: number, id: number) => placeAt(pi, id)?.cap ?? 0 }
  const sched = new Map(myDivs.map((d) => [d.cid, schedule(d, plans[d.cid] ?? [], now, ctx)]))
  const ready = (d: PlanDiv) => (d.state === 2 ? (d.arriveAt ?? Infinity) <= now : [0, 1, 5].includes(d.state))
  /** The first step of each division that can go now: an action to send, or a step that is already done. */
  const due = myDivs.flatMap((d) => {
    const s = sched.get(d.cid)?.[0]
    if (!s || !ready(d) || !s.ok || s.blocked) return []
    if (s.step.k === 'repair' && s.amount <= 0) return [{ d, s, done: true }]
    if (s.step.k === 'wait') {
      if (s.holder?.cid === d.cid) return [{ d, s, done: true }]
      if (s.holder) return []
    }
    return [{ d, s, done: false }]
  })
  const sends = due.filter((x) => !x.done)
  const needDef = sends.filter((x) => x.s.step.k === 'move').length
  const needNan = sends.reduce((t, x) => t + x.s.nanites, 0)
  const nextAt = myDivs.reduce((m, d) => {
    const s = sched.get(d.cid)?.[0]
    return s && !s.blocked && s.step.k !== 'wait' && s.start > now ? Math.min(m, s.start) : m
  }, Infinity)
  const watching = myDivs.filter((d) => sched.get(d.cid)?.[0]?.step.k === 'wait').length
  const execWhy = spectating ? 'Read-only: not your account' : (balance?.def ?? 0) < needDef ? `Needs ${needDef} DEF in the in-game balance` : ''
  async function execute() {
    if (busy || execWhy) return
    const done = due.filter((x) => x.done).map((x) => x.d.cid)
    if (sends.length) {
      const ok = await run((a, pm) => sends.flatMap(({ d, s }) => {
        // Arrived but not settled yet: settle it first, or the contract still sees it on the road.
        const pre = d.state === 2 && (d.arriveAt ?? Infinity) <= Date.now() ? [conqArrive(a, pm, sid, d.cid)] : []
        const st = s.step
        if (st.k === 'move') return [...pre, conqMove(a, pm, sid, d.cid, st.planet, st.to)]
        if (st.k === 'repair') return [...pre, conqRepair(a, pm, sid, d.cid, s.amount)]
        return [...pre, conqAttack(a, pm, sid, d.cid)]
      }), `${sends.length} ${sends.length === 1 ? 'order' : 'orders'} sent`, 'conq-plan')
      if (!ok) return
      done.push(...sends.map((x) => x.d.cid))
      refresh()
    }
    if (done.length) savePlans((cur) => { const n = { ...cur }; for (const c of done) n[c] = (n[c] ?? []).slice(1); return n })
  }
  // Auto: send what is due while this page is open, at most once a minute.
  const [auto, setAuto] = useState(false)
  const [lastAuto, setLastAuto] = useState(0)
  useEffect(() => {
    if (!auto || !due.length || busy || execWhy || now - lastAuto < 60000) return
    setLastAuto(now)
    void execute()
  })

  const rows = myDivs.filter((d) => startOf(d, now).planet === p)
  const arrived = (d: PlanDiv) => d.state !== 2 || (d.arriveAt ?? Infinity) <= now
  /** Standing on the selected land (not just heading there). */
  const onSel = (d: PlanDiv) => arrived(d) && startOf(d, now).planet === p && startOf(d, now).at === sel
  /** Doing nothing: not on the way, not holding a land, no orders planned, still has integrity. */
  const isIdle = (d: PlanDiv) => d.left > 0 && arrived(d) && d.state !== 1 && !(plans[d.cid]?.length)
  const lists = { all: rows, here: rows.filter(onSel), idle: myDivs.filter(isIdle), zero: myDivs.filter((d) => d.left <= 0) }
  const shown = lists[dfilter]
  /** selDiv -1: nothing picked on purpose (Deselect). */
  const cur = selDiv === -1 ? null : rows.find((d) => d.cid === selDiv) ?? shown.find((d) => startOf(d, now).planet === p) ?? rows[0] ?? null
  /** Select one of your divisions, switching to its planet if it is elsewhere. */
  const pickDiv = (d: PlanDiv) => {
    // clicking the selected one again deselects it
    if (cur && cur.cid === d.cid && selDiv !== -1) { setSelDiv(-1); setFocus(null); setPicking(false); return }
    const pl = startOf(d, now).planet
    if (pl !== p) setPlanet(pl)
    setSelDiv(d.cid)
    setPicking(false)
    setTab('orders')
  }
  const curPlan = cur ? (sched.get(cur.cid) ?? []) : []
  const endOf = (d: PlanDiv) => { const sc = sched.get(d.cid) ?? []; const l = sc[sc.length - 1]; const st = startOf(d, now); return l ? { planet: l.planet, at: l.at } : { planet: st.planet, at: st.at } }
  const addSteps = (d: PlanDiv, steps: Step[]) => { if (steps.length) savePlans((c) => ({ ...c, [d.cid]: [...(c[d.cid] ?? []), ...steps] })) }
  /** One move order straight to the destination: the contract walks the shortest path itself, for 1 DEF. */
  const routeTo = (d: PlanDiv, to: number): Step[] => { const e = endOf(d); return e.planet === p && e.at !== to && route(data.places, p, e.at, to).length ? [{ k: 'move', planet: p, to }] : [] }
  function tool(k: 'port' | 'repair' | 'back' | 'attack' | 'wait') {
    if (!cur) return
    setPicking(false)
    const e = endOf(cur)
    if (k === 'port') addSteps(cur, e.planet === p ? routeTo(cur, portOf(p)) : [])
    else if (k === 'repair') addSteps(cur, [{ k: 'repair', full: true }])
    else if (k === 'back') { const st = startOf(cur, now); if (e.planet === st.planet && e.at !== st.at) addSteps(cur, [{ k: 'move', planet: st.planet, to: st.at }]) }
    else addSteps(cur, [{ k }])
  }
  const removeStep = (d: PlanDiv, i: number) => savePlans((c) => ({ ...c, [d.cid]: (c[d.cid] ?? []).filter((_, j) => j !== i) }))
  const setRepair = (d: PlanDiv, i: number, full: boolean) => savePlans((c) => ({ ...c, [d.cid]: (c[d.cid] ?? []).map((s, j) => (j === i && s.k === 'repair' ? { ...s, full } : s)) }))
  async function withdraw(d: PlanDiv) {
    if (spectating || busy || d.state === 2) return
    if (await run((a, pm) => [conqWithdraw(a, pm, sid, d.cid)], 'Division withdrawn', 'conq-withdraw')) {
      savePlans((c) => ({ ...c, [d.cid]: [] }))
      refresh()
    }
  }
  const stepName = (s: Planned) => {
    const st = s.step
    if (st.k === 'move') return st.planet !== (curPlan[s.i - 1]?.planet ?? (cur ? startOf(cur, now).planet : p)) ? `Jump to ${PLANETS[st.planet].name}` : nameAt(st.planet, st.to)
    if (st.k === 'repair') return 'Repair'
    if (st.k === 'wait') return 'Take when empty'
    return s.holder && s.holder.cid !== cur?.cid ? 'Attack' : 'Take'
  }
  const pctOf = (left: number, gauge: number) => (left > 0 && left < gauge / 100 ? '<1' : String(Math.floor((left / gauge) * 100)))
  const hm = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  // the selected division's plan on this planet's chart
  const planPath = (() => {
    if (!cur) return null
    const st = startOf(cur, now)
    if (st.planet !== p) return null
    const pts = [st.at]
    for (const s of curPlan) { if (s.blocked || s.step.k !== 'move' || s.step.planet !== p) break; pts.push(...route(data.places, p, pts[pts.length - 1], s.step.to)) }
    return pts.map((id) => placeOf(id)).filter((x): x is CqPlace => !!x)
  })()
  /** While Move is on: each place one road on from where the plan ends, and what an attack there would do. */
  const reach = new Map<number, { res: string; label: string; arrive: number }>()
  if (picking && cur && endOf(cur).planet === p) {
    const e = endOf(cur), base = plans[cur.cid] ?? []
    const far = hover !== null && hover !== e.at && !(placeOf(e.at)?.steps ?? []).includes(hover) ? [hover] : []
    for (const id of [...(placeOf(e.at)?.steps ?? []), ...far]) {
      const pl = placeOf(id)
      const sc = schedule(cur, [...base, { k: 'move', planet: p, to: id }, { k: 'attack' }], now, ctx)
      const mv = sc[sc.length - 2], hit = sc[sc.length - 1]
      if (!pl || mv.blocked) continue
      const res = pl.hall === 0 ? 'port' : hit.holder?.owner === account ? 'own' : hit.why === 'allied place' ? 'ally' : !hit.ok ? 'off' : (hit.fight?.result ?? 'win')
      const label = res === 'port' ? 'Port' : res === 'own' ? 'Yours' : res === 'ally' ? 'Ally' : res === 'off' ? (hit.why === '0 integrity' ? '0 integrity' : hit.why.replace('max', 'Max')) : OUTCOME[res as keyof typeof OUTCOME]
      reach.set(id, { res, label, arrive: mv.end })
    }
  }
  const reachIds = [...reach.keys()]
  /** While Move is on and the pointer is on a land further away: the path the move would take. */
  const preview = picking && cur && hover !== null && reach.has(hover) && endOf(cur).planet === p
    ? [endOf(cur).at, ...route(data.places, p, endOf(cur).at, hover)].map((id) => placeOf(id)).filter((x): x is CqPlace => !!x)
    : null
  // payouts a division misses after leaving a place it holds
  const leaveNote = (() => {
    if (!cur || cur.state !== 1 || curPlan[0]?.step.k !== 'move') return ''
    const back = curPlan.find((s) => s.i > 0 && !s.blocked && s.step.k === 'move' && s.step.planet === cur.planet && s.step.to === cur.sector)
    const name = nameAt(cur.planet, cur.sector)
    if (!back) return `Leaves ${name}: gives it up`
    const step = (24 / PAYOUT_HOURS_UTC.length) * 3600000
    let n = 0
    for (let t = tickAfter(curPlan[0].start); t < back.end; t += step) n++
    return n ? `Leaves ${name} · misses ${n} ${n === 1 ? 'payout' : 'payouts'}` : ''
  })()

  const view = tab ?? (account ? 'orders' : 'place')
  function pick(id: number) {
    setFocus(null)
    if (picking && cur) { addSteps(cur, routeTo(cur, id)); setPicking(false); return }
    setSel(id)
    const d = rows.find((x) => startOf(x, now).at === id)
    if (d) { setSelDiv(d.cid); setTab('orders') } else setTab('place')
  }

  // ---- the chart's roads and routes ----
  const roads = useMemo(() => {
    const out: [CqPlace, CqPlace][] = []
    for (const a of places) for (const s of a.steps) { const b = places.find((x) => x.id === s); if (b && a.id < b.id) out.push([a, b]) }
    return out
  }, [places])
  const pct = (pl: { x: number; y: number }) => ({ left: `${(pl.x / W) * 100}%`, top: `${(pl.y / H) * 100}%` })
  const routes = divs.filter((d) => d.moving && d.planet === p && d.toPlanet === p)
  /**
   * Where a division on the way is: a move can cross several roads (the shortest path), each taking
   * its road time, and it ends at arriveAt. Past arriveAt it waits at the end until the chain settles.
   */
  const onRoad = routes.flatMap((d) => {
    // Arrived (only waiting for the chain to settle it): no longer on the road.
    if (d.arriveAt && d.arriveAt <= now) return []
    const ids = [d.sector, ...route(data.places, p, d.sector, d.toSector)]
    const pts = ids.map((id) => placeOf(id)).filter((x): x is CqPlace => !!x)
    if (pts.length < 2) return []
    const lens = pts.slice(1).map((q, i) => Math.hypot(q.x - pts[i].x, q.y - pts[i].y))
    const total = travelMinutes(pathLength(pts), d.move) * 60000
    const f = d.arriveAt ? Math.min(1, Math.max(0, 1 - (d.arriveAt - now) / total)) : 0
    // where along the path, by length
    let rest = f * lens.reduce((s, v) => s + v, 0), seg = 0
    while (seg < lens.length - 1 && rest > lens[seg]) { rest -= lens[seg]; seg++ }
    const g = lens[seg] ? Math.min(1, rest / lens[seg]) : 0
    const s0 = pts[seg], s1 = pts[seg + 1]
    const x = s0.x + (s1.x - s0.x) * g, y = s0.y + (s1.y - s0.y) * g
    return [{ d, pts, seg, x, y, f, ang: (Math.atan2(s1.y - s0.y, s1.x - s0.x) * 180) / Math.PI }]
  })
  const focusCid = (() => {
    if (focus !== null && onRoad.some((r) => r.d.cid === focus)) return focus
    return cur && onRoad.some((r) => r.d.cid === cur.cid) ? cur.cid : null
  })()
  // Seat names on the chart: shown by default, can be hidden (kept in this browser).
  const [names, setNames] = useState(() => { try { return localStorage.getItem('pd-conq-names') !== 'off' } catch { return true } })
  // foes' alliance tag / wallet on the map
  /** Height of the division list in the dock; drag the bar under it (or use the arrow keys on it). */
  const [listH, setListH] = useState(() => { try { const v = Number(localStorage.getItem('pd-conq-listh')); return v >= 96 ? v : 340 } catch { return 340 } })
  useEffect(() => { try { localStorage.setItem('pd-conq-listh', String(Math.round(listH))) } catch { /* private mode */ } }, [listH])
  const clampH = (h: number) => Math.max(96, Math.min(900, h))
  const dragList = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault()
    const y0 = e.clientY, h0 = listH
    const move = (ev: PointerEvent) => setListH(clampH(h0 + ev.clientY - y0))
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  const [players, setPlayers] = useState(() => { try { return localStorage.getItem('pd-conq-players') !== 'off' } catch { return true } })
  const togglePlayers = () => setPlayers((v) => { try { localStorage.setItem('pd-conq-players', v ? 'off' : 'on') } catch { /* ignore */ } return !v })
  const [armClear, setArmClear] = useState(false)
  const deselect = () => { setSelDiv(-1); setFocus(null); setPicking(false) }
  const toggleNames = () => setNames((v) => { try { localStorage.setItem('pd-conq-names', v ? 'off' : 'on') } catch { /* ignore */ } return !v })

  const selPlace = placeOf(sel) ?? places[0]
  const selHolder = selPlace ? holderOf(selPlace.id) : null
  const rank = { me: 0, us: 1, foe: 2, solo: 3 }
  const ord = (a: Div, b: Div) => rank[side(a)] - rank[side(b)] || b.atk - a.atk
  const groups: [string, Div[]][] = selPlace
    ? [
        ['Holding', selHolder ? [selHolder] : []],
        ['Here', here(selPlace.id).filter((d) => d !== selHolder).sort(ord)],
        ['On the way', coming(selPlace.id).sort((a, b) => (a.arriveAt ?? 0) - (b.arriveAt ?? 0))]
      ]
    : []

  const season = `Season ${String(data.season.id).padStart(2, '0')}`
  const status = ['Draft', 'Enrolment open', 'Running', 'Closed'][data.season.status] ?? ''

  return (
    <section className="cqc" ref={secRef} style={{ ['--accent' as string]: ACCENT[p] }}>


      <div className="cqc__stage">
        <div className="cqc__scroll">
          <div className="cqc__chart" role="group" aria-label={`${PLANETS[p].name}: 40 places`}>
            <Terrain planet={p} />
            <div className="cqc__tlg">
              <div className="cqc__pm">
                <button type="button" className="cqc__pp" style={{ ['--pc' as string]: ACCENT[p] }} aria-expanded={pmOpen} aria-haspopup="listbox" title="Every planet" onClick={() => setPmOpen(!pmOpen)}>
                  <b>{PLANETS[p].name}</b>
                  <span className="cqc__ppn" aria-label="Lands held: you, alliance, others">
                    {planetSums[p].lands.map((v, k) => v > 0 && <span key={k} className={SIDE3[k]}>{v}</span>)}
                  </span>
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
                </button>
                {pmOpen && (
                  <div className="cqc__pl" role="listbox" aria-label="Planet">
                    <div className="cqc__plh is-g"><span /><span>Lands</span><span>Divisions</span></div>
                    <div className="cqc__plh"><span>Planet</span>{[0, 1].map((g) => ['You', 'Ally', 'Foe'].map((l, k) => <span key={g + l} className={SIDE3[k]}>{l}</span>))}</div>
                    {PLANETS.map((pl, i) => {
                      const sm = planetSums[i]
                      return (
                        <button key={pl.key} type="button" role="option" aria-selected={i === p} className={`cqc__plr ${i === p ? 'is-on' : ''}`} style={{ ['--pc' as string]: ACCENT[i] }} onClick={() => pickPlanet(i)}>
                          <span className="cqc__pln">
                            <span>{pl.name}</span>
                            <span className="cqc__plbar">{sm.lands.map((v, k) => <i key={k} className={SIDE3[k]} style={{ width: `${(v / sm.total) * 100}%` }} />)}</span>
                          </span>
                          {[...sm.lands, ...sm.divs].map((v, k) => <span key={k} className={`${SIDE3[k % 3]} ${v ? '' : 'is-z'}`}>{v || '–'}</span>)}
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
            {!ended && (
              <div className="cqc__paytag" aria-label="Next payout">
                <span>{notYet ? 'First payout' : 'Next payout'}</span>
                <b>{clock(Math.max(0, nextPay - now))}</b>
                <em className={amounts(paySums.me).length ? '' : 'is-none'}>{amounts(paySums.me).length ? amounts(paySums.me).map((a) => `${formatNumber(a.v, a.v < 1 ? 3 : 2)} ${a.tok}`).join(' + ') : 'nothing yet'}</em>
              </div>
            )}
            </div>
            <div className="cqc__tr">
              {anyHeld && (
                <div className="cqc__hold" aria-label={`Who holds ${PLANETS[p].name}`}>
                  <div className="cqc__sbar">
                    {control.filter((c) => c.held.length).map((c) => (
                      <i key={c.sd} style={{ ['--c' as string]: SIDE_COLOR[c.sd], width: `${(c.held.length / places.length) * 100}%` }}>
                        <u style={{ width: `${(c.on.length / c.held.length) * 100}%` }} />
                      </i>
                    ))}
                  </div>
                  <div className="cqc__skeys">
                    {control.filter((c) => c.held.length).map((c) => (
                      <span key={c.sd} style={{ ['--c' as string]: SIDE_COLOR[c.sd] }} title={`${c.held.length} lands · ${c.on.length} linked · ${c.pays.length ? `pays ${c.pays.map(([k, v]) => `${formatNumber(v, 3)} ${TOKEN_NAME[k]}`).join(' + ')}` : 'cut off, pays nothing'}`}>
                        <i />{c.sd === 'me' ? 'You' : c.sd === 'us' ? myAlly || 'Alliance' : c.sd === 'foe' ? c.tags.join(', ') : 'No alliance'} <b>{c.held.length}</b>
                        {c.seats.length > 0 && <em>{c.seats.join(',')}</em>}
                      </span>
                    ))}
                    <span className="is-free">{places.length - control.reduce((a, c) => a + c.held.length, 0)} free</span>
                  </div>
                </div>
              )}
                <span className="cqc__season" title={`${season} · ${status}`}>S{String(data.season.id).padStart(2, '0')} · {notYet ? 'starts in ' : ''}{dhm(Math.max(0, notYet ? data.season.opensAt - now : data.season.endAt - now))}</span>
  <button type="button" className={`cqc__names ${names ? 'is-on' : ''}`} aria-pressed={names} onClick={toggleNames}>Names</button>
              <button type="button" className={`cqc__names ${players ? 'is-on' : ''}`} aria-pressed={players} title="Show who holds lands and who is on the way" onClick={togglePlayers}>Players</button>
              <button type="button" className="cqc__names" disabled={!cur && focus === null} title="Deselect all divisions" onClick={deselect}>Deselect</button>
              <button type="button" className="cqc__ic" title="Spent & earned" aria-label="Spent and earned" onClick={onSpent}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h11l3 3v13H5zM9 10h6M9 14h6M9 18h4" /></svg></button>
              <button type="button" className="cqc__ic cqc__fullbtn" aria-pressed={full} title={full ? 'Back to the site (Esc)' : 'Full screen'} aria-label={full ? 'Exit full screen' : 'Full screen'} onClick={() => setFull(!full)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d={full ? "M9 4v5H4M15 4v5h5M20 15h-5v5M4 15h5v5" : "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"} /></svg></button>
            </div>
            {account && (myDivs.length > 0 || owed.length > 0) && (
              <div className="cqc__cmd">
                {owed.length > 0 && (
                  <button type="button" className="cqc__claim" disabled={spectating || busy} title={spectating ? 'Read-only: not your account' : undefined} onClick={() => void claim()}>
                    Claim {owed.map(([k, v]) => `${formatNumber(v, 2)} ${TOKEN_NAME[k] ?? k}`).join(' + ')}
                  </button>
                )}
                {myDivs.length > 0 && (
                  <>
                    <button type="button" className="cqc__execgo" disabled={!due.length || busy || !!execWhy} title={execWhy || undefined} onClick={() => void execute()}>
                      {busy && pending === 'conq-plan' ? 'Signing…' : sends.length ? <>Execute {sends.length}<small>{needDef} DEF{needNan ? ` · ${formatNumber(needNan, needNan < 0.1 ? 3 : 2)} Nanites` : ''}</small></> : due.length ? 'Update plans' : 'Nothing due'}
                    </button>
                    <span className="cqc__due" title={watching > 0 ? `${watching} waiting` : undefined}>
                      <span>Next</span>
                      <b>{Number.isFinite(nextAt) ? clock(nextAt - now) : '—'}</b>
                    </span>
                    <label className="cqc__auto" title="Send due orders by themselves while this page is open"><input type="checkbox" checked={auto} disabled={spectating} onChange={(e) => setAuto(e.target.checked)} /><i />Auto</label>
                  </>
                )}
              </div>
            )}
            <svg className="cqc__over" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
              {(['me', 'us', 'foe', 'solo'] as Side[]).map((sd) => (
                <g key={sd} fill={SIDE_COLOR[sd]} opacity="0.2">
                  {places.filter((pl) => { const h = holderOf(pl.id); return h && side(h) === sd }).map((pl) => <circle key={pl.id} cx={pl.x} cy={pl.y} r={pl.seat ? 96 : 74} />)}
                </g>
              ))}
              {roads.map(([a, b]) => {
                const ha = holderOf(a.id), hb = holderOf(b.id)
                const held = ha && hb && side(ha) === side(hb) ? side(ha) : a.hall === 0 && hb ? side(hb) : b.hall === 0 && ha ? side(ha) : null
                return (
                  <g key={`${a.id}-${b.id}`}>
                    <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} className="cqc__road-under" />
                    <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} className={`cqc__road ${held ? `is-${held}` : ''}`} />
                  </g>
                )
              })}
              {/* the selected division's route last, so it draws on top of the others */}
              {[...onRoad].sort((r1, r2) => Number(r1.d.cid === focusCid) - Number(r2.d.cid === focusCid)).map(({ d, pts, seg, x, y, ang }) => (
                <g key={d.cid} className={`cqc__route ${focusCid === d.cid ? 'is-focus' : focus !== null ? 'is-dim' : ''}`} stroke={SIDE_COLOR[side(d)]} style={{ ['--sel' as string]: SIDE_COLOR[side(d)], ['--orb' as string]: ORBIT_COLOR[side(d)] }}>
                  {/* hairline path: travelled part faint, the rest dashed; the division itself is a ringed token */}
                  <polyline className="done" points={[...pts.slice(0, seg + 1), { x, y }].map((q) => `${q.x},${q.y}`).join(' ')} />
                  <polyline className="todo" points={[{ x, y }, ...pts.slice(seg + 1)].map((q) => `${q.x},${q.y}`).join(' ')} />
                  {(() => {
                    const r = 11 * MARK_SCALE[sizeTier(d)]
                    return (
                      <>
                        <g className="tok" transform={`translate(${x} ${y})`}>
                          <circle className="sh" r={r + 4} />
                          {focusCid === d.cid && <circle className="orb" r={r + 9} />}
                          <circle className="rg" r={r} />
                          <path transform={`rotate(${ang}) scale(${r / 11})`} d="M-8 -8 11 0 -8 8 -3 0z" className="hd" style={{ fill: focusCid === d.cid ? 'var(--sel)' : SIDE_COLOR[side(d)] }} />
                        </g>
                        {(d.mine || side(d) === 'us' || focusCid === d.cid) && <text className="cqc__tketa" x={x} y={y + r + 20} style={{ fill: focusCid === d.cid ? 'var(--sel)' : SIDE_COLOR[side(d)] }}>{fmtMin(minutesTo(d)).replace(/ (?=[hm])/g, '')}</text>}
                        {players && !d.mine && <text className="cqc__mktag" x={x} y={y - r - 12}>{who(d)}</text>}
                      </>
                    )
                  })()}
                </g>
              ))}
              {cur && reach.size > 0 && (() => {
                const a = placeOf(endOf(cur).at)
                return a ? reachIds.filter((id) => a.steps.includes(id)).map((id) => { const b = placeOf(id)!; return <line key={id} className={`cqc__reach c-${reach.get(id)!.res}`} x1={a.x} y1={a.y} x2={b.x} y2={b.y} /> }) : null
              })()}
              {preview && preview.length > 2 && (
                <polyline className={`cqc__reach is-path c-${reach.get(hover!)!.res}`} points={preview.map((q) => `${q.x},${q.y}`).join(' ')} />
              )}
              {planPath && planPath.length > 1 && (
                <g className="cqc__planpath">
                  <path className="under" d={planPath.map((q, i) => `${i ? 'L' : 'M'}${q.x} ${q.y}`).join('')} />
                  <path d={planPath.map((q, i) => `${i ? 'L' : 'M'}${q.x} ${q.y}`).join('')} />
                </g>
              )}
              {cur && curPlan.map((s) => {
                if (s.blocked || s.planet !== p) return null
                const q = placeOf(s.at)
                if (!q) return null
                const off = curPlan.filter((o) => o.i < s.i && o.planet === p && o.at === s.at && !o.blocked).length
                return (
                  <g key={s.i} className="cqc__stepdot" transform={`translate(${q.x + 28 + off * 30} ${q.y - 30})`}>
                    <circle r="15" />
                    <text>{s.i + 1}</text>
                  </g>
                )
              })}
              {/* picked division standing on a land: the same orbit as a moving one, around that land */}
              {(() => {
                if (!cur || focusCid === cur.cid) return null
                const at = startOf(cur, now)
                const pl = at.planet === p ? placeOf(at.at) : undefined
                return pl ? <g className="cqc__standorb" transform={`translate(${pl.x} ${pl.y})`} style={{ ['--orb' as string]: ORBIT_COLOR.me }}><circle className="orb" r={pl.seat ? 50 : 38} /></g> : null
              })()}
              {/* corner brackets on the selected land */}
              {selPlace && selPlace.planet === p && <path className="cqc__ret" transform={`translate(${selPlace.x} ${selPlace.y})`} d="M-36 -22V-36H-22M22 -36H36V-22M36 22V36H22M-22 36H-36V22" />}
            </svg>

            {onRoad.map(({ d, x, y }) => (
              <span key={d.cid} className={`cqc__mkhit ${focus === d.cid ? 'is-on' : ''}`} style={pct({ x, y })} tabIndex={0} role="button" aria-pressed={focusCid === d.cid} onClick={() => { if (d.mine) { if (cur?.cid === d.cid) { setSelDiv(-1); setPicking(false) } else { setSelDiv(d.cid); setTab('orders') } setFocus(null) } else setFocus((f) => (f === d.cid ? null : d.cid)) }} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); (e.currentTarget as HTMLElement).click() } }} aria-label={`${label(d)} on the way to ${nameOf(placeOf(d.toSector)!)}`}>
                <span className="cqc__mktip" style={{ ['--sc' as string]: SIDE_COLOR[side(d)] }}>
                  <b>{label(d)} → {nameOf(placeOf(d.toSector)!)}</b>
                  {n0(d.atk)} ATK · {n0(d.def)} DEF · {fmtMin(minutesTo(d))}
                </span>
              </span>
            ))}
            {places.map((pl) => {
              const h = holderOf(pl.id)
              const kind = KIND[pl.hall]
              const n = [...here(pl.id).filter((d) => d !== h), ...coming(pl.id)].filter((d) => !d.down).length
              const mineHere = [...here(pl.id), ...coming(pl.id)].some((d) => d.mine)
              // Names off: no plates at all, only the one under the pointer.
              const showPlate = hover === pl.id || (names && (pl.seat || sel === pl.id || reach.has(pl.id)))
              const pr = pay(pl)
              const flip = pl.y < 150
              return (
                <div
                  key={pl.id}
                  className={`cqc__pin is-${kind} ${pl.seat ? 'is-seat' : ''} ${h ? `held-${side(h)}` : ''} ${sel === pl.id ? 'is-sel' : ''} ${picking ? 'is-pickable' : ''} ${reach.has(pl.id) ? 'is-reach' : ''} ${flip ? 'is-below' : ''} ${pl.x > 1180 ? 'is-left' : ''} ${pl.y > 930 ? 'is-up' : ''}`}
                  style={{ ...pct(pl), ['--pin' as string]: HALL_COLOR[pl.hall] }}
                >
                  <button
                    type="button"
                    className="cqc__mark"
                    aria-label={`${nameOf(pl)}, ${fullNameOf(pl)}, ${SECTOR_KINDS[pl.hall].kind}${n ? `, ${n} ${n === 1 ? 'division' : 'divisions'} here` : ''}${h ? `, held by ${label(h)}` : ''}`}
                    aria-pressed={sel === pl.id}
                    onClick={() => pick(pl.id)}
                    onMouseEnter={() => setHover(pl.id)}
                    onMouseLeave={() => setHover((x) => (x === pl.id ? null : x))}
                    onFocus={() => setHover(pl.id)}
                    onBlur={() => setHover((x) => (x === pl.id ? null : x))}
                  >
                    <b className="cqc__code" aria-hidden="true">{nameOf(pl)}</b>
                  </button>
                  {n > 0 && (
                    <span className={`cqc__pips ${mineHere ? 'is-me' : ''}`} aria-hidden="true">
                      {Array.from({ length: Math.min(n, 4) }, (_, k) => <i key={k} />)}
                      {n > 4 && <em>+</em>}
                    </span>
                  )}
                  {h?.down && <span className="cqc__zero">0</span>}
                  {players && h && !h.mine && <span className="cqc__tag is-who">{who(h)}</span>}
                  {(() => { const th = threatOf(pl.id); return th && <span className={`cqc__threat is-${th.kind}`} title={th.text} aria-label={`Under threat: ${th.text}`}><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="6.5" /><path d="M12 2v5M12 17v5M2 12h5M17 12h5" /><circle className="f" cx="12" cy="12" r="2" /></svg></span> })()}
                  {reach.has(pl.id) && <span className={`cqc__mv c-${reach.get(pl.id)!.res}`} style={{ ['--d' as string]: `${reachIds.indexOf(pl.id) * 70}ms` }}>{reach.get(pl.id)!.label}</span>}
                  {h && !reach.has(pl.id) && (() => {
                    const fd = Math.floor(h.def * (1 + 0.1 * fortOf(pl.id)))
                    return (
                      <span className={`cqc__str ${fortOf(pl.id) ? 'is-fort' : ''}`} title={`DEF with fort ${n0(fd)} · ATK ${n0(h.atk)} · integrity ${h.pct} %${fortOf(pl.id) ? ` · fort ${fortOf(pl.id)}` : ''}`}>
                        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 4.5 6v5.5c0 4.6 3.2 8.2 7.5 9.5 4.3-1.3 7.5-4.9 7.5-9.5V6z" /></svg>
                        {kshort(fd)}
                        <i><b className={h.pct < 34 ? 'is-low' : h.pct < 67 ? 'is-mid' : ''} style={{ width: `${h.pct}%` }} /></i>
                      </span>
                    )
                  })()}
                  {showPlate && (
                    <span className="cqc__plate" aria-hidden="true">
                      <b>{fullNameOf(pl)}</b>
                      <small>
                        {SECTOR_KINDS[pl.hall].kind}
                        {pr ? ` · ${formatNumber(pr.amount, pr.amount < 1 ? 3 : 2)} ${TOKEN_NAME[pr.tok]}` : ''}
                        {h && !pl.seat ? ` · ${label(h)}` : ''}
                        {n > 0 && hover === pl.id ? ` · ${n} ${n === 1 ? 'division' : 'divisions'} here` : ''}
                        {reach.has(pl.id) ? ` · arrives ${hm(reach.get(pl.id)!.arrive)} · 1 DEF` : ''}
                      </small>
                    </span>
                  )}
                </div>
              )
            })}
          </div>
        </div>

        <aside className="cqc__dock" aria-live="polite">
          <div className="cqc__dockin">
            <div className="cqc__tabs" role="tablist">
              <button type="button" role="tab" aria-selected={view === 'orders'} className={view === 'orders' ? 'is-on' : ''} onClick={() => setTab('orders')}>Orders</button>
              <button type="button" role="tab" aria-selected={view === 'place'} className={view === 'place' ? 'is-on' : ''} onClick={() => setTab('place')}>{selPlace ? `${nameOf(selPlace)} · ${fullNameOf(selPlace)}` : 'Place'}</button>
            </div>

            {view === 'orders' && cur && (
              <div className="cqc__tools is-top" role="toolbar" aria-label={`Add a step for the selected division`}>
                <button type="button" className={picking ? 'is-on' : ''} title="Move: tap a place on the chart" onClick={() => setPicking(!picking)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d={ICON.move} /></svg><span>{picking ? 'Tap map' : 'Move'}</span></button>
                <button type="button" title="Route to the spaceport" onClick={() => tool('port')}><svg viewBox="0 0 24 24" aria-hidden="true"><path d={GLYPH.port} /></svg><span>Port</span></button>
                <button type="button" title="Repair at the spaceport (Min or Full on the step)" onClick={() => tool('repair')}><svg viewBox="0 0 24 24" aria-hidden="true"><path d={ICON.repair} /></svg><span>Repair</span></button>
                <button type="button" title="Route back to where it is now" onClick={() => tool('back')}><svg viewBox="0 0 24 24" aria-hidden="true"><path d={ICON.back} /></svg><span>Back</span></button>
                <button type="button" title="Attack or take the place it stands on" onClick={() => tool('attack')}><svg viewBox="0 0 24 24" aria-hidden="true"><path d={ICON.attack} /></svg><span>Attack</span></button>
                <button type="button" title="Take the place as soon as it is empty" onClick={() => tool('wait')}><svg viewBox="0 0 24 24" aria-hidden="true"><path d={ICON.wait} /></svg><span>Wait</span></button>
              </div>
            )}
            {view === 'orders' && (
              <>
                {myDivs.length > 0 && (
                  <div className="cqc__dfil" role="tablist" aria-label="Which divisions">
                    {([['all', PLANETS[p].name.slice(0, 3)], ['here', selPlace ? nameOf(selPlace) : 'Here'], ['idle', 'Idle'], ['zero', '0 %']] as const).map(([k, l]) => (
                      <button key={k} type="button" role="tab" aria-selected={dfilter === k} className={`${dfilter === k ? 'is-on' : ''} ${k === 'zero' && lists.zero.length ? 'is-warn' : ''}`} title={k === 'all' ? `Your divisions on ${PLANETS[p].name}` : k === 'here' ? 'Standing on the selected land' : k === 'idle' ? 'Doing nothing: not moving, not holding, no orders (all planets)' : 'No integrity left (all planets)'} onClick={() => setDfilter(k)}>
                        {l}<b>{lists[k].length}</b>
                      </button>
                    ))}
                  </div>
                )}
                {myDivs.length > 0 && !shown.length && (
                  <p className="cqc__dnone">{dfilter === 'here' ? 'None of yours on this land.' : dfilter === 'idle' ? 'No idle divisions.' : dfilter === 'zero' ? 'None at 0 integrity.' : `None of yours on ${PLANETS[p].name}.`}</p>
                )}
                {shown.length > 0 && <div className="cqc__lh" aria-hidden="true"><span /><span>ATK</span><span>DEF</span><span>Integrity</span><span /><span>{dfilter === 'all' ? 'ETA' : 'Where'}</span></div>}
                {shown.length > 0 && (
                  <ul className="cqc__divs" aria-label="Your divisions" style={{ maxHeight: listH }}>
                    {shown.map((d) => {
                      const pc = (d.left / d.gauge) * 100
                      return (
                        <li key={d.cid}>
                          <button type="button" className={`${cur?.cid === d.cid ? 'is-on' : ''} ${dfilter === 'all' && onSel(d) ? 'is-here' : ''}`} aria-pressed={cur?.cid === d.cid} title={`${PLANETS[startOf(d, now).planet].name} ${nameAt(startOf(d, now).planet, startOf(d, now).at)}${d.state === 2 && !arrived(d) ? ` · arrives ${hm(d.arriveAt ?? now)}` : ''}`} onClick={() => pickDiv(d)}>
                            <span className={`cqc__sz t${sizeTier(d)} ${plans[d.cid]?.length ? 'has' : ''}`} title={`${SIZE_NAME[sizeTier(d)]} division${plans[d.cid]?.length ? ' · orders planned' : ''}`} aria-hidden="true"><i /></span>
                            <span className="cqc__sv"><svg viewBox="0 0 24 24" aria-label="ATK"><path d={ICON.attack} /></svg>{n0(d.atk)}</span>
                            <span className="cqc__sv"><svg viewBox="0 0 24 24" aria-label="DEF"><path d={ICON.shield} /></svg>{n0(d.def)}</span>
                            <span className={`cqc__seg ${pc < 34 ? 'low' : pc < 67 ? 'mid' : ''}`} aria-hidden="true">{Array.from({ length: 10 }, (_, k) => <i key={k} className={k < Math.ceil(pc / 10) ? 'on' : ''} />)}</span>
                            <span className={`cqc__dp ${d.left <= 0 ? 'z' : ''}`}>{pctOf(d.left, d.gauge)}%</span>
                            <span className={`cqc__de ${arrived(d) ? 'is-at' : ''} ${d.state === 1 ? 'is-hold' : ''}`} title={d.state === 1 ? 'Holding this land' : undefined}>{d.state === 1 && <svg className="cqc__shd" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z" /></svg>}{!arrived(d) ? fmtMin(Math.round(((d.arriveAt ?? now) - now) / 60000)) : `${startOf(d, now).planet !== p ? `${PLANETS[startOf(d, now).planet].name.slice(0, 3)} ` : ''}${nameAt(startOf(d, now).planet, startOf(d, now).at)}`}</span>
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                )}
                {shown.length > 0 && (
                  <div className="cqc__grip" role="separator" aria-orientation="horizontal" aria-label="Resize the division list" aria-valuenow={Math.round(listH)} aria-valuemin={96} aria-valuemax={900} tabIndex={0} title="Drag to resize the list" onPointerDown={dragList} onDoubleClick={() => setListH(340)} onKeyDown={(e) => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setListH((h) => clampH(h + (e.key === 'ArrowDown' ? 32 : -32))) } }}><i /></div>
                )}

                {cur ? (
                  <div className="cqc__planbox">
                    <header className="cqc__ph">
                      <div>
                        <span className="cqc__kk">{cur.state === 2 ? `Arrives in ${fmtMin(Math.max(0, Math.round(((cur.arriveAt ?? now) - now) / 60000)))} · ${hm(cur.arriveAt ?? now)} at` : 'Orders for'}</span>
                        <b>{nameAt(startOf(cur, now).planet, startOf(cur, now).at)}</b>
                        <span className={`cqc__phsz t${sizeTier(cur)}`}><span className="cqc__sz"><i /></span><b>{n0(cur.atk)}</b> ATK <b>{n0(cur.def)}</b> DEF</span>
                      </div>
                      <span className="cqc__phb">
                        <button type="button" className="cqc__desel" title="Deselect all divisions" onClick={deselect}>Deselect</button>
                        <button type="button" className="cqc__lnk" disabled={spectating || busy || cur.state === 2} title={cur.state === 2 ? 'Not while on the way' : 'Take this division out of the season'} onClick={() => void withdraw(cur)}>Withdraw</button>
                      </span>
                    </header>
                    {leaveNote && <p className="cqc__pw"><svg viewBox="0 0 24 24" aria-hidden="true"><path d={ICON.warn} /></svg>{leaveNote}</p>}
                    <ol className="cqc__rail">
                      {curPlan.length ? curPlan.map((s) => {
                        const k = s.step.k
                        const isNow = s.i === 0 && ready(cur) && s.ok && k !== 'wait'
                        return (
                          <li key={s.i} className={`k-${k} ${isNow ? 'is-now' : ''} ${s.blocked ? 'is-off' : ''} ${s.fight?.result === 'loss' ? 'is-lose' : ''}`}>
                            <span className="cqc__nd"><svg viewBox="0 0 24 24" aria-hidden="true"><path d={ICON[k === 'wait' ? 'wait' : k]} /></svg></span>
                            <span className="cqc__tx">
                              <b>{stepName(s)}</b>
                              {!s.blocked && s.fight && <span className={`cqc__tg ${s.fight.result}`}>{OUTCOME[s.fight.result]}</span>}
                              {!s.blocked && s.step.k === 'repair' && s.ok && (
                                <>
                                  <span className="cqc__seg">
                                    <button type="button" className={(s.step as { full: boolean }).full ? '' : 'is-on'} onClick={() => setRepair(cur, s.i, false)}>Min</button>
                                    <button type="button" className={(s.step as { full: boolean }).full ? 'is-on' : ''} onClick={() => setRepair(cur, s.i, true)}>Full</button>
                                  </span>
                                  <span className="cqc__mu">{formatNumber(s.nanites, s.nanites < 0.1 ? 3 : 2)} N</span>
                                </>
                              )}
                              {!s.blocked && !s.ok && <span className="cqc__tg loss">{s.why}</span>}
                            </span>
                            <time>{s.blocked ? '' : k === 'wait' ? 'waits' : k === 'move' ? hm(s.end) : s.start <= now ? 'now' : hm(s.start)}</time>
                            <button type="button" className="cqc__rm" aria-label={`Remove step ${s.i + 1}`} onClick={() => removeStep(cur, s.i)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d={ICON.x} /></svg></button>
                          </li>
                        )
                      }) : <li className="is-empty">{picking ? 'Tap a place on the chart' : 'No orders planned'}</li>}
                    </ol>
                    {picking && endOf(cur).at === portOf(endOf(cur).planet) && (
                      <div className="cqc__jumps">
                        <span>Jump · 24 h</span>
                        {PLANETS.map((pl, i) => i !== endOf(cur).planet && (
                          <button key={pl.key} type="button" onClick={() => { addSteps(cur, [{ k: 'move', planet: i, to: portOf(i) }]); setPicking(false) }}>{pl.name}</button>
                        ))}
                      </div>
                    )}
                    <footer className="cqc__pf">
                      <div className="cqc__sum">
                        {curPlan.length ? (
                          <>
                            <span><b>{curPlan.filter((s) => !s.blocked && s.step.k === 'move').length}</b> DEF</span>
                            {curPlan.some((s) => !s.blocked && s.nanites > 0) && <span><b>{formatNumber(curPlan.reduce((t, s) => t + (s.blocked ? 0 : s.nanites), 0), 2)}</b> Nanites</span>}
                            <span>{(() => { const l = curPlan[curPlan.length - 1]; return l.blocked || l.end === Infinity ? 'open end' : <>done <b>{hm(l.end)}</b></> })()}</span>
                            <button type="button" className="cqc__lnk" onClick={() => savePlans((c) => ({ ...c, [cur.cid]: [] }))}>Clear orders</button>
                          </>
                        ) : <span>Add a step to start</span>}
                      </div>
                    </footer>
                    {planned > 0 && (
                      <div className="cqc__clrall">
                        {armClear ? (
                          <>
                            <span>{planned === 1 ? 'Clear the orders of 1 division?' : `Clear the orders of all ${planned} divisions?`}</span>
                            <button type="button" className="is-yes" onClick={() => { savePlans(() => ({})); setPicking(false); setArmClear(false) }}>Yes, clear all</button>
                            <button type="button" onClick={() => setArmClear(false)}>Keep</button>
                          </>
                        ) : (
                          <button type="button" onClick={() => setArmClear(true)}>Clear all orders · {planned} division{planned === 1 ? '' : 's'}</button>
                        )}
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="cqc__empty">{!account ? 'Connect a wallet to plan orders.' : selDiv === -1 && rows.length ? 'No division selected. Pick one in the list or on the map.' : `No division of yours on ${PLANETS[p].name}.`}</p>
                )}

                {account && open && free.length > 0 && (
                  <details className="cqc__enrolbox" open={!rows.length}>
                    <summary>Enrol on {PLANETS[p].name} · {free.length} free · 10 DEF each</summary>
                    <ul className="cqc__enrol">
                      {free.map((d) => (
                        <li key={d.id}>
                          <label>
                            <input type="checkbox" checked={enrolPick.has(d.id)} onChange={() => setEnrolPick((s0) => { const x = new Set(s0); if (x.has(d.id)) x.delete(d.id); else x.add(d.id); return x })} />
                            <span className="cqc__sv"><svg viewBox="0 0 24 24" aria-label="ATK"><path d={ICON.attack} /></svg>{n0(d.atk)}</span>
                            <span className="cqc__sv"><svg viewBox="0 0 24 24" aria-label="DEF"><path d={ICON.shield} /></svg>{n0(d.def)}</span>
                          </label>
                        </li>
                      ))}
                    </ul>
                    <button type="button" className="cqc__go" disabled={!!enrolWhy || !enrolList.length || busy} title={enrolWhy || undefined} onClick={() => void enrol()}>
                      {busy && pending === 'conq-enroll' ? 'Signing…' : enrolList.length ? `Enrol ${enrolList.length} · ${enrolCost} DEF` : 'Pick divisions to enrol'}
                    </button>
                    {enrolWhy && <p className="cqc__plan bad">{enrolWhy}</p>}
                  </details>
                )}
              </>
            )}

            {view === 'place' && selPlace && (() => {
              const pr = pay(selPlace)
              return (
                <div className="cqc__placebox">
                  <span className="cqc__kicker" style={{ ['--k' as string]: `var(--k-${KIND[selPlace.hall]})` }}>{SECTOR_KINDS[selPlace.hall].kind}{selPlace.seat && selPlace.hall ? ' · seat' : ''}</span>
                  <dl className="cqc__facts">
                    {pr && <><dt>Per payout</dt><dd>{formatNumber(pr.amount, pr.amount < 1 ? 4 : 2)} {TOKEN_NAME[pr.tok]} · {selPlace.shares * data.ptsShare} pts</dd></>}
                    {selPlace.cap > 0 && <><dt>Max cards</dt><dd>{selPlace.cap}</dd></>}
                    {selHolder && <><dt>Supply</dt><dd className={linked(selPlace.id) ? 'ok' : 'bad'}>{linked(selPlace.id) ? 'Linked: pays' : 'Cut off: pays nothing'}</dd></>}
                    {(fortOf(selPlace.id) > 0 || selHolder?.mine) && selPlace.hall > 0 && (
                      <>
                        <dt>Fort</dt>
                        <dd>
                          {fortOf(selPlace.id) ? `Level ${fortOf(selPlace.id)} · +${fortOf(selPlace.id) * 10} % DEF` : 'None'}
                          {selHolder?.mine && fortOf(selPlace.id) < 5 && (
                            <button type="button" className="cqc__inline" disabled={spectating || busy || (balance?.def ?? 0) < 15} title={spectating ? 'Read-only: not your account' : (balance?.def ?? 0) < 15 ? 'Needs 15 DEF in the in-game balance' : undefined} onClick={() => void fortify(selPlace.id)}>
                              Raise · 15 DEF
                            </button>
                          )}
                        </dd>
                      </>
                    )}
                  </dl>
                  {groups.every(([, l]) => !l.length) ? (
                    <p className="cqc__empty">{selPlace.hall === 0 ? 'Nobody at the spaceport.' : 'Nobody here, nobody on the way.'}</p>
                  ) : (
                    groups.filter(([, l]) => l.length).map(([g, l]) => (
                      <div key={g} className="cqc__grp">
                        <span className="cqc__kicker">{g} · {l.length}</span>
                        <ul>
                          {l.map((d) => (
                            <li key={d.cid} className={d.mine ? 'is-me' : ''}>
                              {d.mine && <button type="button" className="cqc__rowbtn" aria-label="Give this division orders" title="Give orders" onClick={() => { const m = myDivs.find((x) => x.cid === d.cid); if (m) { setDfilter(onSel(m) ? 'here' : 'all'); pickDiv(m) } }} />}
                              <span className="cqc__dot" style={{ background: SIDE_COLOR[side(d)] }} />
                              <span className="cqc__who">
                                <b style={{ color: d.mine ? SIDE_COLOR.me : undefined }}>{label(d)}</b>
                                <small>
                                  {n0(d.atk)} ATK · {n0(g === 'Holding' ? Math.floor(d.def * (1 + 0.1 * fortOf(d.sector))) : d.def)} DEF
                                  {d.moving ? ` · arrives in ${fmtMin(minutesTo(d))}` : ''}
                                </small>
                              </span>
                              <span className={`cqc__int ${d.pct < 34 ? 'low' : d.pct < 67 ? 'mid' : ''}`} title="Integrity">{d.pct}%</span>
                              {g === 'Holding' && !isFriend(d.owner) && (() => {
                                const ho = { cid: d.cid, owner: d.owner, team: d.ally || d.owner, atk: d.atk, def: d.def, fort: fortOf(d.sector), left: d.left }
                                const n = attackNeeds(ho)
                                const one = n.beat === n.ko
                                const mineAt = cur ? (cur.atk >= n.ko ? 'ko' : cur.atk >= n.beat ? 'w' : 'lo') : null
                                const run = cur ? attackRun({ atk: cur.atk, def: cur.def, left: cur.left }, ho) : null
                                const you = cur && run && (
                                  <span className="cqc__yours">
                                    ▲ Your {n0(cur.atk)} ATK: {run.stuck ? 'cannot hurt them' : run.out ? `runs out after ${run.done} attack${run.done === 1 ? '' : 's'}, they keep ${Math.ceil((run.theirs / Math.max(1, d.gauge)) * 100)} %` : run.n === 1 ? (run.ko ? 'takes it in one attack, them at 0 %' : 'takes it in one attack') : `takes it after ${run.n} attacks${run.ko ? ', them at 0 %' : ''} (you lose ${n0(run.lost)} integrity)`}
                                  </span>
                                )
                                return (
                                  <ol className="cqc__ladder" aria-label="ATK you need">
                                    {n.beat > 10 && (
                                      <li className={`lo ${mineAt === 'lo' ? 'is-you' : ''}`}>
                                        <span className="num">&lt;{n0(n.beat)}<small>ATK</small></span>
                                        <span className="tx"><b>Wears them down</b>Takes some integrity each time; several attacks can still win.{mineAt === 'lo' && you}</span>
                                      </li>
                                    )}
                                    {!one && (
                                      <li className={`w ${mineAt === 'w' ? 'is-you' : ''}`}>
                                        <span className="num">{n0(n.beat)}+<small>ATK</small></span>
                                        <span className="tx"><b>Takes it</b>They drop out with integrity left.{mineAt === 'w' && you}</span>
                                      </li>
                                    )}
                                    <li className={`ko ${mineAt === 'ko' ? 'is-you' : ''}`}>
                                      <span className="num">{n0(n.ko)}+<small>ATK</small></span>
                                      <span className="tx"><b>Takes it · 0 %</b>{d.pct < 100 ? `They are at ${d.pct} %, so it takes less.` : 'They are out of the fight.'}{mineAt === 'ko' && you}</span>
                                    </li>
                                  </ol>
                                )
                              })()}
                            </li>
                          ))}
                        </ul>
                      </div>
                    ))
                  )}
                </div>
              )
            })()}
          </div>
        </aside>
        {rows.length > 0 && (() => {
          const T0 = now - 30 * 60000, T1 = now + 24 * 3600000, X = (v: number) => ((Math.min(Math.max(v, T0), T1) - T0) / (T1 - T0)) * 100
          const ticks: number[] = []
          for (let v = tickAfter(T0); v < T1; v += (24 / PAYOUT_HOURS_UTC.length) * 3600000) ticks.push(v)
          return (
            <details className="cqc__tl">
              <summary>Timeline</summary>
              <div className="cqc__scrollx">
                <div className="cqc__lanes">
                  {rows.map((d) => {
                    const sc = sched.get(d.cid) ?? []
                    return (
                      <div key={d.cid} className="cqc__lane">
                        <b>{kshort(d.atk)} / {kshort(d.def)}</b>
                        <div className="cqc__track">
                          {d.state === 2 && <span className="cqc__blk mv" style={{ left: `${X(now)}%`, width: `${X(d.arriveAt ?? now) - X(now)}%` }}>→ {nameAt(d.toPlanet, d.toSector)}</span>}
                          {sc.filter((s) => !s.blocked).map((s) => s.step.k === 'wait'
                            ? <span key={s.i} className="cqc__blk wt" style={{ left: `${X(s.start)}%`, right: 0 }}>waits</span>
                            : <span key={s.i} className={`cqc__blk ${s.step.k === 'move' ? 'mv' : s.step.k === 'repair' ? 'rp' : s.fight && (s.fight.result === 'loss' || s.fight.result === 'draw') ? 'tk lose' : 'tk'}`} style={{ left: `${X(s.start)}%`, width: `${Math.max(1.4, X(s.end) - X(s.start))}%` }} title={stepName(s)}>{s.step.k === 'move' ? `→ ${nameAt(s.planet, s.at)}` : ''}</span>)}
                        </div>
                      </div>
                    )
                  })}
                  <div className="cqc__marks">
                    {ticks.map((v) => <span key={v} className="cqc__tick" style={{ left: `${X(v)}%` }}><span>{hm(v)}</span></span>)}
                    <span className="cqc__nowl" style={{ left: `${X(now)}%` }}><span>now</span></span>
                  </div>
                </div>
              </div>
            </details>
          )
        })()}
      </div>
    </section>
  )
}

export default ConquestChart
