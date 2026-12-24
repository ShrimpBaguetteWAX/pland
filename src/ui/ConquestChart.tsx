import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { conqArrive, conqResolve, conqAttack, conqClaim, conqEnroll, conqFortify, conqMove, conqRepair, conqWithdraw } from '@/chain/actions/conq'
import { getRows } from '@/chain/rpc'
import { CONTRACTS } from '@/chain/config'
import { PAYOUT_HOURS_UTC, PLANETS, scopeOf, SECTOR_KINDS, useConquestMe, useConquestWear, type Conquest as CqData, type CqDivision, type CqPlace } from '@/data/conquest'
import { useArmy, useGameBalance } from '@/data/game'
import { queryClient } from '@/data/queryClient'
import { formatNumber } from '@/lib/format'
import { useTransaction } from '@/wallet/useTransaction'

import { GH, GW, paintBoard, RES, useBoardFields, VH, VW, VX, VY } from './conquestBoard'
import { outlineOf } from './conquestTrace'
import { OUTCOME, pathLength, route, routeLength, travelMinutes, schedule, startOf, usePlans, type Holder, type PlanDiv, type Planned, type Step, attackNeeds, attackRun } from './conquestPlan'

import '../styles/conquest-board.css'

/*
 * The 40-place boards (season 3 on) as a War Board in a black lacquered box: every land a printed
 * territory on a dark sea, owned lands in their side's colour; armies as plastic pieces (cubes for
 * friends, pyramids for foes) stacked by size, with a strength flag; a cream plate naming each hall's
 * seat. The dock is the box's tray: pewter tools, the division list with what each one does against the
 * picked land, the orders of the picked division and the picked land's card with the ATK ladder.
 *
 * The planet's 40 places come from conq.pdef `places`: seven halls (the old seven sectors), one seat
 * each. Tap a place to see who is there; pick your own divisions in the panel and order them: move
 * along a road (or jump between spaceports), take the place, or repair at the spaceport.
 */

const TOKENS = ['TLM', 'NANITE', 'WAX'] as const
const TOKEN_NAME: Record<string, string> = { TLM: 'TLM', NANITE: 'Nanites', WAX: 'WAX' }
/** Four sizes by ATK + DEF: under 200, under 1 000, under 3 000, above. */
const sizeTier = (d: { atk: number; def: number }) => { const s = d.atk + d.def; return s < 200 ? 0 : s < 1000 ? 1 : s < 3000 ? 2 : 3 }
const SIZE_NAME = ['Small', 'Medium', 'Large', 'Huge']
/**
 * Place codes: one letter per sector (same order on every planet; A is always the spaceport), chosen so
 * no two sound alike when spoken in German (ah, jott, err, uh, iks, üpsilon, tsett), and no O or I that
 * read like 0 or 1.
 */
const CODE_LETTER = 'AJRUXYZ'
const codeOf = (all: CqPlace[], pl: CqPlace) => `${CODE_LETTER[pl.hall]}${pl.seat ? 0 : all.filter((x) => x.planet === pl.planet && x.hall === pl.hall && !x.seat && x.id <= pl.id).length}`
const SIDE3 = ['me', 'us', 'foe'] as const
const SIDE_COLOR: Record<string, string> = { me: '#E8B53A', us: '#3E92D0', foe: '#D2442F', solo: '#D2442F' }
const INK = '#0d0a08'
const CREAM = '#EADFC6'
const n0 = (v: number) => formatNumber(v, 0)
const fmtMin = (m: number) => (m <= 0 ? 'now' : m < 60 ? `${m} m` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} m`)
const fmtShort = (m: number) => fmtMin(m).replace(/ (?=[hm])/g, '')
/** Seat plates on Magor, placed by hand so none sits on a land, a chip or a road; other planets go above or below. */
const PLATE_AT: Record<number, [number, number, 'middle' | 'start']> = { 0: [0, -62, 'middle'], 1: [0, -58, 'middle'], 2: [46, 18, 'start'], 3: [44, 104, 'middle'], 4: [0, 102, 'middle'], 5: [0, 74, 'middle'], 6: [0, -62, 'middle'] }
/** What the frame always shows of the world: every land with room for its labels. */
const VIEW = { x: -20, y: -130, w: 1570, h: 1300 }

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

/** Two-tone order glyphs on a 24 grid: a soft fill under the outline. */
const TOOL: Record<'move' | 'port' | 'repair' | 'back' | 'attack' | 'wait', string> = {
  move: 'M3 9h10V5l8 7-8 7v-4H3z',
  port: 'M12 2c3 2.5 4.5 6 4.5 10.5L14.5 16h-5l-2-3.5C7.5 8 9 4.5 12 2zM9.5 16 7 20l3.5-1.5M14.5 16 17 20l-3.5-1.5M12 8.5v2',
  repair: 'M15.5 3a4.5 4.5 0 0 0-4.2 6.2L3.5 17l3.5 3.5 7.8-7.8A4.5 4.5 0 0 0 21 8.5l-3 3-3-3 3-3a4.5 4.5 0 0 0-2.5-2.5z',
  back: 'M9 4 3 9.5 9 15v-3.5h5a3.5 3.5 0 0 1 0 7h-3V22h3a7 7 0 0 0 0-14H9z',
  attack: 'M14.5 6.5 19 2h3v3l-4.5 4.5M17.5 9.5 7 20M3 17l4 4M9.5 6.5 5 2H2v3l4.5 4.5M6.5 9.5 17 20M21 17l-4 4',
  wait: 'M5 3h14M5 21h14M7 3c0 5 3 6.5 5 9-2 2.5-5 4-5 9M17 3c0 5-3 6.5-5 9 2 2.5 5 4 5 9'
}
const TOOL_FILL: Record<keyof typeof TOOL, string> = {
  move: 'M3 9h10V5l8 7-8 7v-4H3z',
  port: 'M12 2c3 2.5 4.5 6 4.5 10.5L14.5 16h-5l-2-3.5C7.5 8 9 4.5 12 2z',
  repair: 'M15.5 3a4.5 4.5 0 0 0-4.2 6.2L3.5 17l3.5 3.5 7.8-7.8A4.5 4.5 0 0 0 21 8.5l-3 3-3-3 3-3a4.5 4.5 0 0 0-2.5-2.5z',
  back: 'M9 4 3 9.5 9 15v-3.5h5a3.5 3.5 0 0 1 0 7h-3V22h3a7 7 0 0 0 0-14H9z',
  attack: 'M14.5 6.5 19 2h3v3l-4.5 4.5zM9.5 6.5 5 2H2v3l4.5 4.5z',
  wait: 'M7 4h10c0 4-3 6-5 8-2-2-5-4-5-8z'
}
/** Small icons. */
const ICON = {
  repair: TOOL.repair,
  attack: TOOL.attack,
  wait: TOOL.wait,
  move: 'M5 12h13M13 6l6 6-6 6',
  back: TOOL.back,
  shield: 'M12 2 4 5v6c0 5.5 3.4 9.4 8 11 4.6-1.6 8-5.5 8-11V5z',
  warn: 'M12 3 2 20h20zM12 10v4M12 17v.5',
  x: 'M6 6l12 12M18 6 6 18'
}

/** A plastic army cube in 3/4 view (top face lit, sides shaded), centred on its top face. */
function Cube({ c, s }: { c: string; s: number }) {
  const w = s, h = s * 0.5, d = s * 0.62
  return (
    <>
      <path d={`M0 ${-h} ${w} 0 0 ${h} ${-w} 0z`} fill={c} />
      <path d={`M0 ${-h} ${w} 0 0 ${h} ${-w} 0z`} fill="rgba(255,255,255,.32)" />
      <path d={`M${-w} 0 0 ${h} 0 ${h + d} ${-w} ${d}z`} fill={c} />
      <path d={`M${-w} 0 0 ${h} 0 ${h + d} ${-w} ${d}z`} fill="rgba(0,0,0,.12)" />
      <path d={`M${w} 0 0 ${h} 0 ${h + d} ${w} ${d}z`} fill={c} />
      <path d={`M${w} 0 0 ${h} 0 ${h + d} ${w} ${d}z`} fill="rgba(0,0,0,.34)" />
      <path d={`M0 ${-h} ${w} 0 ${w} ${d} 0 ${h + d} ${-w} ${d} ${-w} 0z`} fill="none" stroke={INK} strokeWidth="1.4" strokeLinejoin="round" />
      <path d={`M${-w} 0 0 ${h} ${w} 0M0 ${h}v${d}`} fill="none" stroke="rgba(13,10,8,.6)" strokeWidth="1" />
    </>
  )
}
/** A foe's piece: a pyramid. */
function Pyr({ c, s }: { c: string; s: number }) {
  const w = s, h = s * 0.5, t = s * 1.15
  return (
    <>
      <path d={`M${-w} 0 0 ${h} 0 ${-t}z`} fill={c} />
      <path d={`M${-w} 0 0 ${h} 0 ${-t}z`} fill="rgba(255,255,255,.12)" />
      <path d={`M${w} 0 0 ${h} 0 ${-t}z`} fill={c} />
      <path d={`M${w} 0 0 ${h} 0 ${-t}z`} fill="rgba(0,0,0,.32)" />
      <path d={`M${-w} 0 0 ${h} ${w} 0 0 ${-t}z`} fill="none" stroke={INK} strokeWidth="1.4" strokeLinejoin="round" />
      <path d={`M0 ${h}V${-t}`} stroke="rgba(13,10,8,.6)" />
    </>
  )
}
/** An army on the road: one piece per size step (cubes stacked, pyramids side by side) and a strength flag. */
function Army({ side, tier, atk }: { side: Side; tier: number; atk: number }) {
  const c = SIDE_COLOR[side], n = tier + 1, foe = side === 'foe' || side === 'solo', s = 15, step = foe ? 0 : s * 0.62
  const top = foe ? -s * 1.1 : -(n - 1) * step - s * 0.5
  const v = n0(atk), w = v.length * 10 + 14
  return (
    <>
      <ellipse rx={s + 8} ry={s * 0.55} cy={s * 0.9} fill="#000" opacity=".5" />
      {Array.from({ length: n }, (_, i) => foe
        ? <g key={i} transform={`translate(${(i - (n - 1) / 2) * s * 1.25} ${s * 0.2})`}><Pyr c={c} s={s * 0.8} /></g>
        : <g key={i} transform={`translate(0 ${-i * step})`}><Cube c={c} s={s} /></g>)}
      <path d={`M0 ${top}V${top - 30}`} stroke={INK} strokeWidth="2.2" />
      <path d={`M0 ${top - 30}h${w}v21H0z`} fill={c} stroke={INK} strokeWidth="1.5" />
      <text className="cnt" x={w / 2} y={top - 19.5} style={side === 'me' ? undefined : { fill: '#F6EEDC' }}>{v}</text>
    </>
  )
}
const Crosshair = ({ c }: { c: string }) => (
  <>
    <circle r="16" fill={CREAM} stroke={INK} strokeWidth="2.4" />
    <circle r="9.5" fill="none" stroke={c} strokeWidth="3.4" />
    <path d="M0 -15v8M0 7v8M-15 0h8M7 0h8" stroke={c} strokeWidth="3.4" />
    <circle r="2.6" fill={c} />
  </>
)
const Aim = ({ k }: { k: string }) => (
  <svg viewBox="0 0 24 24" className={`cqc__aim a-${k}`} aria-hidden="true"><circle cx="12" cy="12" r="6.5" /><path d="M12 2v5M12 17v5M2 12h5M17 12h5" /></svg>
)
/** How many mercenaries (cards) a division has. */
const Mercs = ({ n }: { n: number }) => <span className="cqc__mc" title={`${n} mercenaries`}>{n}</span>

function useNow(ms: number) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms)
    return () => clearInterval(id)
  }, [ms])
  return now
}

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
  const [tab, setTab] = useState<'orders' | 'land' | 'incoming' | null>(null)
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
  const who = (d: Div) => (d.ally ? `[${d.ally}]` : d.owner)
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
  /** Fights of yours or your alliance's whose time has come but that the chain has not resolved yet. */
  const toResolve = data.divisions.filter((d) => d.resolveAt !== null && d.resolveAt <= now && (d.owner === account || (!!myAlly && allyOf.get(d.owner) === myAlly)))
  async function resolveFights() {
    if (spectating || !toResolve.length) return
    if (await run((a, pm) => toResolve.map((d) => conqResolve(a, pm, sid, d.cid)), toResolve.length === 1 ? 'Battle resolved' : `${toResolve.length} battles resolved`, 'conq-resolve')) refresh()
  }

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
  const execWhy = spectating ? 'Read-only: not your account' : data.season.ticking ? 'Payout running on chain · retry in a minute' : (balance?.def ?? 0) < needDef ? `Needs ${needDef} DEF in the in-game balance` : ''
  async function execute() {
    if (busy || execWhy) return
    const done = due.filter((x) => x.done).map((x) => x.d.cid)
    if (sends.length) {
      // Read the divisions fresh from the chain (the page's copy can be a few seconds old):
      // on the road (2) → arrive first; already holding its land (1) → an attack is spent, drop it;
      // fight pending (3) → an attack waits until the fight is resolved.
      const chain = new Map<number, number>()
      if (account) {
        try {
          const rows = await getRows<{ cid: number; owner: string; state: number }>({ code: CONTRACTS.CONQUEST, scope: scopeOf(sid), table: 'cdivisions', limit: 1000 })
          for (const r of rows) if (String(r.owner) === account) chain.set(Number(r.cid), Number(r.state))
        } catch { /* fall back to the page's copy */ }
      }
      const stOf = (d: PlanDiv) => chain.get(d.cid) ?? d.state
      const spent = sends.filter(({ d, s }) => s.step.k === 'attack' && stOf(d) === 1)
      const held = sends.filter(({ d, s }) => s.step.k === 'attack' && stOf(d) === 3)
      const go = sends.filter((x) => !spent.includes(x) && !held.includes(x))
      if (go.length) {
        const ok = await run((a, pm) => go.flatMap(({ d, s }) => {
          const pre = stOf(d) === 2 || (d.state === 2 && (d.arriveAt ?? Infinity) <= Date.now()) ? [conqArrive(a, pm, sid, d.cid)] : []
          const st = s.step
          if (st.k === 'move') return [...pre, conqMove(a, pm, sid, d.cid, st.planet, st.to)]
          if (st.k === 'repair') return [...pre, conqRepair(a, pm, sid, d.cid, s.amount)]
          return [...pre, conqAttack(a, pm, sid, d.cid)]
        }), `${go.length} ${go.length === 1 ? 'order' : 'orders'} sent`, 'conq-plan')
        if (!ok) return
        done.push(...go.map((x) => x.d.cid))
        refresh()
      }
      // the land is already theirs: every attack queued next for it is spent
      if (spent.length) savePlans((cur) => { const n = { ...cur }; for (const { d } of spent) { const l = n[d.cid] ?? []; let i = 0; while (l[i]?.k === 'attack') i++; n[d.cid] = l.slice(i) } return n })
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
      const label = res === 'port' ? 'Port' : res === 'own' ? 'Yours' : res === 'ally' ? 'Ally' : res === 'off' ? (hit.why === '0 integrity' ? '0 integrity' : hit.why.replace('max', 'Max')) : ({ win: 'Takes', ko: 'K.O.', draw: 'Draw', loss: 'Loses' } as Record<string, string>)[res]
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

  const view = tab ?? 'orders'
  function pick(id: number) {
    setFocus(null)
    if (picking && cur) { addSteps(cur, routeTo(cur, id)); setPicking(false); return }
    setSel(id)
    const d = rows.find((x) => startOf(x, now).at === id)
    if (d) setSelDiv(d.cid)
    setTab('land')
  }

  // ---- the chart's roads and routes ----
  const roads = useMemo(() => {
    const out: [CqPlace, CqPlace][] = []
    for (const a of places) for (const s of a.steps) { const b = places.find((x) => x.id === s); if (b && a.id < b.id) out.push([a, b]) }
    return out
  }, [places])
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
  const [listH, setListH] = useState(() => { try { const v = Number(localStorage.getItem('pd-conq-listh')); return v >= 96 ? v : 220 } catch { return 220 } })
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


  // ---- the board: printed lands (canvas, repainted when a land changes hands) under one svg ----
  const fields = useBoardFields(p, places)
  /** The picked land's own outline, traced from the owner grid. */
  const selOutline = useMemo(() => {
    if (!fields || sel === null) return ''
    const k = fields.ids.indexOf(sel)
    return k < 0 ? '' : outlineOf(fields.owners, k)
  }, [fields, sel])
  /** The land under the pointer, from the owner grid; null over the sea. */
  const landAt = (e: React.MouseEvent<SVGElement>): number | null => {
    const svg = (e.currentTarget as SVGGraphicsElement).ownerSVGElement, m = svg?.getScreenCTM()
    if (!fields || !m) return null
    const pt = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse())
    const gx = Math.floor((pt.x - VX) / RES), gy = Math.floor((pt.y - VY) / RES)
    if (gx < 0 || gy < 0 || gx >= GW || gy >= GH) return null
    const k = fields.owners[gy * GW + gx]
    return k < 0 ? null : fields.ids[k]
  }
  const sides = useMemo(() => {
    const m = new Map<number, string>()
    for (const pl of places) { const h = holderOf(pl.id); if (h && !h.down) m.set(pl.id, side(h)) }
    return m
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [places, divs, holderCid, myAlly, account])
  const sideKey = [...sides].map(([k, v]) => `${k}${v[0]}`).join('')
  const cvRef = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    if (fields && cvRef.current) paintBoard(cvRef.current, fields, places, sides)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fields, sideKey])
  /** The frame shows all of VIEW and fills the rest of its shape with more board (or sea past the world's edge). */
  const worldRef = useRef<HTMLDivElement>(null)
  const [box, setBox] = useState({ w: 1200, h: 1000 })
  useLayoutEffect(() => {
    const el = worldRef.current
    if (!el) return
    const ro = new ResizeObserver(() => { const r = el.getBoundingClientRect(); if (r.width && r.height) setBox({ w: r.width, h: r.height }) })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  /** The lands' own extent (Voronoi reach around the places), so the board fills the frame. */
  const fit = useMemo(() => {
    if (!places.length) return VIEW
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
    for (const pl of places) { x0 = Math.min(x0, pl.x); y0 = Math.min(y0, pl.y); x1 = Math.max(x1, pl.x); y1 = Math.max(y1, pl.y) }
    const m = 130
    return { x: x0 - m, y: y0 - m - 30, w: x1 - x0 + 2 * m, h: y1 - y0 + 2 * m + 30 }
  }, [places])
  const vb = (() => {
    const a = box.w / box.h
    const V = fit, w = a > V.w / V.h ? V.h * a : V.w, h = w / a
    return { x: V.x + V.w / 2 - w / 2, y: V.y + V.h / 2 - h / 2, w, h }
  })()
  const cvPos = { left: `${((VX - vb.x) / vb.w) * 100}%`, top: `${((VY - vb.y) / vb.h) * 100}%`, width: `${(VW / vb.w) * 100}%`, height: `${(VH / vb.h) * 100}%` }
  // phones: the board scrolls inside its frame; bring the picked land into view when the planet changes
  const panRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const pan = panRef.current, pl = placeOf(sel) ?? places[0]
    if (!pan || !pl || pan.scrollWidth <= pan.clientWidth + 2) return
    pan.scrollLeft = ((pl.x - vb.x) / vb.w) * pan.scrollWidth - pan.clientWidth / 2
    pan.scrollTop = ((pl.y - vb.y) / vb.h) * pan.scrollHeight - pan.clientHeight / 2
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p, box.w > 0])

  /** What each of your divisions would do against the picked land's holder (a foe's, with integrity left). */
  const selFoe = selHolder && !friend(selHolder) && !selHolder.down ? selHolder : null
  const selHo: Holder | null = selFoe && selPlace ? { cid: selFoe.cid, owner: selFoe.owner, team: team(selFoe), atk: selFoe.atk, def: selFoe.def, fort: fortOf(selPlace.id), left: selFoe.left } : null
  const selNeeds = selHo ? attackNeeds(selHo) : null
  const vsOf = (d: { atk: number; def: number; left: number }) => { if (!selHo) return null; const run = attackRun({ atk: d.atk, def: d.def, left: d.left }, selHo); return run.n === 1 ? (run.ko ? 'ko' : 'w') : 'lo' }
  const VS = { ko: 'K.O.', w: 'Takes', lo: 'Wears' } as const
  /** Foes on the way to lands you or your alliance hold on this planet, soonest first. */
  const incoming = routes
    .filter((d) => !friend(d) && !d.down && (d.arriveAt ?? 0) > now)
    .map((d) => {
      const h = holderOf(d.toSector)
      if (!h || !friend(h) || h.down) return null
      const ho: Holder = { cid: h.cid, owner: h.owner, team: team(h), atk: h.atk, def: h.def, fort: fortOf(d.toSector), left: h.left }
      return { d, h, r: attackRun({ atk: d.atk, def: d.def, left: d.left }, ho) }
    })
    .filter((x): x is NonNullable<typeof x> => !!x)
    .sort((a, b) => (a.d.arriveAt ?? 0) - (b.d.arriveAt ?? 0))
  const where = (d: PlanDiv) => {
    const st = startOf(d, now), e = endOf(d)
    if (!arrived(d)) return { cls: 'mv', text: `→${nameAt(d.toPlanet, d.toSector)} ${fmtShort(Math.round(((d.arriveAt ?? now) - now) / 60000))}` }
    const at = `${st.planet !== p ? `${PLANETS[st.planet].name.slice(0, 3)} ` : ''}${nameAt(st.planet, st.at)}`
    if (e.planet === st.planet && e.at !== st.at) return { cls: '', text: `${at}→${nameAt(e.planet, e.at)}` }
    return { cls: d.state === 1 ? 'hold' : '', text: at }
  }
  const plateOf = (pl: CqPlace, full = false) => {
    const fixed = p === 4 && pl.seat ? PLATE_AT[pl.hall] : null
    const [dx, dy, a] = fixed ?? (pl.seat ? (pl.y < 190 ? [0, 78, 'middle'] : [0, -62, 'middle']) : (pl.y > 900 ? [0, -52, 'middle'] : [0, 60, 'middle']))
    const name = fullNameOf(pl), pr = pay(pl)
    const sub = `${SECTOR_KINDS[pl.hall].kind.replace(/ [AM]\d$/, '')}${pr ? ` · ${formatNumber(pr.amount, pr.amount < 1 ? 3 : 2)} ${TOKEN_NAME[pr.tok]}` : ''}${full && pl.cap > 0 ? ` · max ${pl.cap} cards` : ''}`
    const w = Math.max(name.length * 15 + 30, sub.length * 8.2 + 24)
    const x = pl.x + dx, y = pl.y + dy - 8, ax = a === 'start' ? x : x - w / 2
    return { name, sub, w, ax, y }
  }
  const stepLine = (s: Planned) => {
    const st = s.step
    if (st.k === 'move') return { verb: st.planet !== (curPlan[s.i - 1]?.planet ?? (cur ? startOf(cur, now).planet : p)) ? 'Jump to' : 'Move to', what: st.planet !== (curPlan[s.i - 1]?.planet ?? (cur ? startOf(cur, now).planet : p)) ? PLANETS[st.planet].name : nameAt(st.planet, st.to), sub: `arrives ${hm(s.end)} · ${fmtShort(Math.max(0, Math.round((s.end - Math.max(now, s.start)) / 60000)))}` }
    if (st.k === 'repair') return { verb: 'Repair', what: '', sub: `${formatNumber(s.nanites, s.nanites < 0.1 ? 3 : 2)} Nanites` }
    if (st.k === 'wait') return { verb: 'Take', what: nameAt(s.planet, s.at), sub: 'as soon as it is empty' }
    const vsH = s.holder && s.holder.cid !== cur?.cid ? s.holder : null
    return { verb: vsH ? 'Attack' : 'Take', what: nameAt(s.planet, s.at), sub: vsH ? `vs ${vsH.team === vsH.owner ? vsH.owner : `[${vsH.team}]`} · ${n0(Math.floor(vsH.def * (1 + 0.1 * vsH.fort)))} DEF${s.start > now ? ` · ${hm(s.start)}` : ''}` : (s.start > now ? hm(s.start) : 'now') }
  }
  const FIGHT: Record<string, string> = { win: 'Takes', ko: 'K.O.', draw: 'Draw', loss: 'Loses' }
  const sideName = (sd: Side) => (sd === 'me' ? 'You' : sd === 'us' ? myAlly || 'Alliance' : 'Enemy')

  // ---- the picked land's card ----
  const landCard = selPlace && (() => {
    const h = selHolder
    const hs = h ? side(h) : null
    const pr = pay(selPlace)
    const fd = h ? Math.floor(h.def * (1 + 0.1 * fortOf(selPlace.id))) : 0
    const run = selHo && cur ? attackRun({ atk: cur.atk, def: cur.def, left: cur.left }, selHo) : null
    const mineAt = cur ? vsOf(cur) : null
    const one = selNeeds ? selNeeds.beat === selNeeds.ko : false
    const others = groups.filter(([g]) => g !== 'Holding')
    return (
      <div className="cqc__land">
        <div className="cqc__lph">
          <span className="cqc__k"><i style={{ background: hs ? SIDE_COLOR[hs] : selPlace.hall === 0 ? CREAM : '#5c5f66' }} />{SECTOR_KINDS[selPlace.hall].kind.replace(/ [AM]\d$/, '')} · {hallNames[selPlace.hall]}{h ? ` · held by ${h.mine ? 'you' : h.ally ? `[${h.ally}]` : h.owner}` : selPlace.hall === 0 ? '' : ' · free'}</span>
          <h4>{nameOf(selPlace)} · {fullNameOf(selPlace)}</h4>
        </div>
        {run && cur && (
          <div className={`cqc__yv ${Number.isFinite(run.n) ? (run.n === 1 ? 'is-one' : 'is-many') : 'is-no'}`}>
            <span>Your {n0(cur.atk)} ATK</span>
            <b>{run.stuck ? 'Cannot hurt them' : run.out ? `Runs out after ${run.done}` : run.n === 1 ? (run.ko ? 'K.O. in 1 attack' : 'Takes it in 1 attack') : `Takes it in ${run.n} attacks`}</b>
          </div>
        )}
        {h && (
          <div className={`cqc__holder is-${hs}`}>
            <span><b>{h.mine ? 'You' : h.ally ? `[${h.ally}]` : h.owner}</b><small>{n0(h.atk)} ATK · {n0(fd)} DEF{fortOf(selPlace.id) ? ` · fort ${fortOf(selPlace.id)}` : ''}</small></span>
            <em className={h.pct < 34 ? 'is-low' : ''}>{h.pct}%</em>
          </div>
        )}
        {selNeeds && (
          <ol className="cqc__lad" aria-label="ATK you need">
            {selNeeds.beat > 10 && <li className={`lo ${mineAt === 'lo' ? 'is-you' : ''}`}><span className="n">&lt;{n0(selNeeds.beat)}</span><span className="t"><b>Wears</b>needs several attacks</span></li>}
            {!one && <li className={`w ${mineAt === 'w' ? 'is-you' : ''}`}><span className="n">{n0(selNeeds.beat)}+</span><span className="t"><b>Takes</b>they keep some integrity</span></li>}
            <li className={`ko ${mineAt === 'ko' ? 'is-you' : ''}`}><span className="n">{n0(selNeeds.ko)}+</span><span className="t"><b>K.O.</b>{selFoe && selFoe.pct < 100 ? `they are at ${selFoe.pct} %` : 'they drop to 0 %'}</span></li>
          </ol>
        )}
        <dl className="cqc__facts">
          {pr && <div><dt>Pays</dt><dd>{formatNumber(pr.amount, pr.amount < 1 ? 4 : 2)} {TOKEN_NAME[pr.tok]}</dd></div>}
          {selPlace.cap > 0 && <div><dt>Max cards</dt><dd>{selPlace.cap}</dd></div>}
          {h && <div><dt>Supply</dt><dd className={linked(selPlace.id) ? 'ok' : 'bad'}>{linked(selPlace.id) ? 'Linked' : 'Cut off'}</dd></div>}
          {(fortOf(selPlace.id) > 0 || h?.mine) && selPlace.hall > 0 && (
            <div>
              <dt>Fort</dt>
              <dd>
                {fortOf(selPlace.id) ? `${fortOf(selPlace.id)} · +${fortOf(selPlace.id) * 10} %` : 'None'}
                {h?.mine && fortOf(selPlace.id) < 5 && (
                  <button type="button" className="cqc__btn is-sm" disabled={spectating || busy || (balance?.def ?? 0) < 15} title={spectating ? 'Read-only: not your account' : (balance?.def ?? 0) < 15 ? 'Needs 15 DEF in the in-game balance' : 'Raise the fort: +10 % DEF'} onClick={() => void fortify(selPlace.id)}>Raise · 15 DEF</button>
                )}
              </dd>
            </div>
          )}
        </dl>
        {others.filter(([, l]) => l.length).map(([g, l]) => (
          <div key={g} className="cqc__grp">
            <span className="cqc__k">{g} · {l.length}</span>
            <ul>
              {l.map((d) => {
                const m = d.mine ? myDivs.find((x) => x.cid === d.cid) : undefined
                const body = (
                  <>
                    <i style={{ background: SIDE_COLOR[side(d)] }} />
                    <b>{d.mine ? 'You' : d.ally ? `[${d.ally}]` : d.owner}</b>
                    <span>{n0(d.atk)} ATK · {n0(d.def)} DEF{d.moving ? ` · ${fmtShort(minutesTo(d))}` : ''}</span>
                    <em className={d.pct < 34 ? 'is-low' : ''}>{d.pct}%</em>
                  </>
                )
                return <li key={d.cid}>{m ? <button type="button" title="Give this division orders" onClick={() => { setDfilter(onSel(m) ? 'here' : 'all'); pickDiv(m) }}>{body}</button> : <div>{body}</div>}</li>
              })}
            </ul>
          </div>
        ))}
      </div>
    )
  })()

  return (
    <section className="cqc" ref={secRef}>
      <div className="cqc__box">
        <div className="cqc__map">
          {/* ---- top left: planet, lands held, payout ---- */}
          <div className="cqc__hud is-tl">
            <div className="cqc__pm">
              <button type="button" className="cqc__chip cqc__planet" aria-expanded={pmOpen} aria-haspopup="listbox" title="Every planet" onClick={() => setPmOpen(!pmOpen)}>
                {PLANETS[p].name}
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
              </button>
              {pmOpen && (
                <div className="cqc__pl" role="listbox" aria-label="Planet">
                  <div className="cqc__plh is-g"><span /><span>Lands</span><span>Divisions</span></div>
                  <div className="cqc__plh"><span>Planet</span>{[0, 1].map((g) => ['You', 'Ally', 'Foe'].map((l, k) => <span key={g + l} className={SIDE3[k]}>{l}</span>))}</div>
                  {PLANETS.map((pl, i) => {
                    const sm = planetSums[i]
                    return (
                      <button key={pl.key} type="button" role="option" aria-selected={i === p} className={`cqc__plr ${i === p ? 'is-on' : ''}`} onClick={() => pickPlanet(i)}>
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
            <span className="cqc__chip cqc__score" title={control.filter((c) => c.held.length).map((c) => `${c.sd === 'solo' ? 'No alliance' : c.sd === 'foe' ? c.tags.map((t) => `[${t}]`).join(' ') || 'Enemy' : sideName(c.sd)}: ${c.held.length} lands · ${c.on.length} linked${c.seats.length ? ` · seats ${c.seats.join(', ')}` : ''}`).join('\n') || 'Nobody holds a land yet'} aria-label={`Lands held on ${PLANETS[p].name}: you ${planetSums[p].lands[0]}, alliance ${planetSums[p].lands[1]}, enemy ${planetSums[p].lands[2]}`}>
              <small>Lands</small>
              {planetSums[p].lands.map((v, k) => <b key={k} className={SIDE3[k]}>{v}</b>)}
            </span>
            {!ended && (
              <span className="cqc__chip cqc__clock" title={`${notYet ? 'First payout' : 'Next payout'} · you get ${amounts(paySums.me).length ? amounts(paySums.me).map((a) => `${formatNumber(a.v, a.v < 1 ? 3 : 2)} ${a.tok}`).join(' + ') : 'nothing yet'}`}>
                <small>Payout</small>
                <b>{clock(Math.max(0, nextPay - now))}</b>
              </span>
            )}
          </div>

          {/* ---- top right: send what is due ---- */}
          {account && (myDivs.length > 0 || owed.length > 0 || toResolve.length > 0) && (
            <div className="cqc__hud is-tr">
              {toResolve.length > 0 && (
                <button type="button" className="cqc__exec is-claim is-fight" disabled={spectating || busy || data.season.ticking} title={spectating ? 'Read-only: not your account' : data.season.ticking ? 'Payout running on chain · retry in a minute' : 'The battle is due: settle it on chain now'} onClick={() => void resolveFights()}>
                  {busy && pending === 'conq-resolve' ? 'Signing…' : toResolve.length === 1 ? 'Resolve battle' : `Resolve ${toResolve.length} battles`}
                  <small>{toResolve.map((d) => nameAt(d.planet, d.sector)).join(' · ')}</small>
                </button>
              )}
              {owed.length > 0 && (
                <button type="button" className="cqc__exec is-claim" disabled={spectating || busy} title={spectating ? 'Read-only: not your account' : undefined} onClick={() => void claim()}>
                  Claim<small>{owed.map(([k, v]) => `${formatNumber(v, 2)} ${TOKEN_NAME[k] ?? k}`).join(' + ')}</small>
                </button>
              )}
              {myDivs.length > 0 && (
                <>
                  <button type="button" className="cqc__exec" disabled={!due.length || busy || !!execWhy} title={execWhy || (sends.length ? `${needDef} DEF${needNan ? ` · ${formatNumber(needNan, needNan < 0.1 ? 3 : 2)} Nanites` : ''}` : undefined)} onClick={() => void execute()}>
                    {busy && pending === 'conq-plan' ? 'Signing…' : data.season.ticking && due.length ? 'Payout running' : sends.length ? `Execute ${sends.length}` : due.length ? 'Update plans' : 'Nothing due'}
                    {sends.length > 0 && !(busy && pending === 'conq-plan') && <small>{needDef || needNan ? [needDef ? `${needDef} DEF` : '', needNan ? `${formatNumber(needNan, needNan < 0.1 ? 3 : 2)} Nanites` : ''].filter(Boolean).join(' + ') : 'Free'}</small>}
                  </button>
                  <span className="cqc__chip cqc__clock" title={watching > 0 ? `${watching} waiting to take a land` : 'Next order due'}>
                    <small>Next</small>
                    <b>{Number.isFinite(nextAt) ? clock(nextAt - now) : '—'}</b>
                  </span>
                  <label className="cqc__chip cqc__auto" title="Send due orders by themselves while this page is open"><input type="checkbox" checked={auto} disabled={spectating} onChange={(e) => setAuto(e.target.checked)} /><i />Auto</label>
                </>
              )}
            </div>
          )}

          {/* phones: the picked division and the Move tool right above the board, so an order needs no scrolling */}
          {cur && (() => {
            const v = vsOf(cur)
            return (
              <div className="cqc__arm">
                <span className="cqc__armd"><Mercs n={cur.cards} /><b>{n0(cur.atk)}</b><small>ATK</small><em>{nameAt(startOf(cur, now).planet, startOf(cur, now).at)}</em></span>
                {v && selPlace && !picking && <span className={`cqc__vs ${v}`}>{VS[v]} {nameOf(selPlace)}</span>}
                <button type="button" className={picking ? 'cqc__btn is-on' : 'cqc__btn'} onClick={() => setPicking(!picking)}>{picking ? 'Tap a land ×' : 'Move'}</button>
              </div>
            )
          })()}
          <div className="cqc__pan" ref={panRef}>
            <div className="cqc__world" ref={worldRef} role="group" aria-label={`${PLANETS[p].name}: ${places.length} lands`}>
              <canvas ref={cvRef} className="cqc__print" style={cvPos} aria-hidden="true" />
              {!fields && <span className="cqc__loading">Printing the board…</span>}
              <svg className={`cqc__ov${cur ? ' has-pick' : ''}`} viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`} preserveAspectRatio="xMidYMid meet">
                <defs>
                  <marker id="cqc-arw" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="3.2" markerHeight="3.2" orient="auto"><path d="M0 0 10 5 0 10z" fill={SIDE_COLOR.me} stroke={INK} strokeWidth="1" /></marker>
                </defs>
                {/* borders: vector lines traced by the worker, sharp at any size */}
                {fields && (
                  <g className="cqc__borders" aria-hidden="true">
                    <path className="b-land" d={fields.lines.land} />
                    <path className="b-hall" d={fields.lines.hall} />
                    <path className="b-coast" d={fields.lines.coast} />
                  </g>
                )}
                <g className="cqc__roads" aria-hidden="true">
                  {roads.map(([a, b]) => <line key={`${a.id}-${b.id}`} x1={a.x} y1={a.y} x2={b.x} y2={b.y} />)}
                </g>
                {cur && reach.size > 0 && (() => {
                  const a = placeOf(endOf(cur).at)
                  return a ? reachIds.filter((id) => a.steps.includes(id)).map((id) => { const b = placeOf(id)!; return <line key={id} className={`cqc__reach c-${reach.get(id)!.res}`} x1={a.x} y1={a.y} x2={b.x} y2={b.y} /> }) : null
                })()}
                {preview && preview.length > 2 && <polyline className={`cqc__reach is-path c-${reach.get(hover!)!.res}`} points={preview.map((q) => `${q.x},${q.y}`).join(' ')} />}
                {planPath && planPath.length > 1 && (
                  <g className="cqc__planpath">
                    <path className="under" d={planPath.map((q, i) => `${i ? 'L' : 'M'}${q.x} ${q.y}`).join('')} />
                    <path d={planPath.map((q, i) => `${i ? 'L' : 'M'}${q.x} ${q.y}`).join('')} />
                  </g>
                )}

                {/* the picked division: a ground ring under it (on the road, or on its land) */}
                {cur && (() => {
                  const rd = onRoad.find((x) => x.d.cid === cur.cid)
                  let gx: number, gy: number
                  if (rd) { gx = rd.x; gy = rd.y + 12 } else {
                    const at = startOf(cur, now), pl = at.planet === p ? placeOf(at.at) : undefined
                    if (!pl) return null
                    const holds = holderOf(pl.id)?.cid === cur.cid
                    gx = pl.x + (holds ? (pl.seat ? -36 : -24) : 0); gy = pl.y + (holds ? 14 : 4)
                  }
                  return (
                    <g className="cqc__pickring" transform={`translate(${gx} ${gy})`} aria-hidden="true">
                      <ellipse className="r0" rx="50" ry="20" />
                      <ellipse className="r1" rx="40" ry="15" />
                      <ellipse className="r2" rx="50" ry="20" />
                    </g>
                  )
                })()}

                {/* armies on the road; the picked one last, so it draws on top */}
                {[...onRoad].sort((r1, r2) => Number(r1.d.cid === focusCid) - Number(r2.d.cid === focusCid)).map(({ d, pts, seg, x, y }) => (
                  <g key={d.cid} className={`cqc__rt ${focusCid === d.cid ? 'is-focus' : focusCid !== null ? 'is-dim' : ''}${cur?.cid === d.cid ? ' is-pick' : ''}`} style={{ ['--c' as string]: SIDE_COLOR[side(d)] }}>
                    <polyline className="done" points={[...pts.slice(0, seg + 1), { x, y }].map((q) => `${q.x},${q.y}`).join(' ')} />
                    <polyline className="todo" points={[{ x, y }, ...pts.slice(seg + 1)].map((q) => `${q.x},${q.y}`).join(' ')} markerEnd={focusCid === d.cid && d.mine ? 'url(#cqc-arw)' : undefined} />
                    <g transform={`translate(${x} ${y})`}><Army side={side(d)} tier={sizeTier(d)} atk={d.atk} /></g>
                    <text className="cqc__eta" x={x} y={y + 46}>{fmtShort(minutesTo(d))}</text>
                    
                  </g>
                ))}

                {/* lands: a node, its code, and the garrison (a piece and its DEF) when someone holds it */}
                {places.map((pl) => {
                  const h = holderOf(pl.id), sd = h && !h.down ? side(h) : null
                  const n = [...here(pl.id).filter((d) => d !== h), ...coming(pl.id)].filter((d) => !d.down).length
                  const fd = h ? Math.floor(h.def * (1 + 0.1 * fortOf(pl.id))) : 0
                  const gx = pl.seat ? -36 : -24
                  const port = pl.hall === 0
                  return (
                    <g key={pl.id} className={`cqc__node ${hover === pl.id ? 'is-hover' : ''}`} transform={`translate(${pl.x} ${pl.y})`} aria-hidden="true">
                      {port ? (
                        // the spaceport: a square pad with a rocket, not a hall's star
                        <>
                          <rect x="-21" y="-21" width="42" height="42" rx="7" fill={CREAM} stroke={INK} strokeWidth="3" />
                          <rect x="-15" y="-15" width="30" height="30" rx="4" fill={sd ? SIDE_COLOR[sd] : INK} />
                          <path d="M0 -12C4.6 -7.5 5.4 -2 4.6 4.2H-4.6C-5.4 -2 -4.6 -7.5 0 -12ZM-4.4 0 -8.6 7.6 -4.4 6.6ZM4.4 0 8.6 7.6 4.4 6.6ZM-2.6 6.4 0 11.6 2.6 6.4Z" fill={CREAM} />
                          <circle cy="-3.4" r="1.9" fill={sd ? SIDE_COLOR[sd] : INK} />
                        </>
                      ) : pl.seat ? (
                        <>
                          <circle r="21" fill={CREAM} stroke={INK} strokeWidth="3" />
                          <circle r="15" fill={sd ? SIDE_COLOR[sd] : '#55585e'} />
                          <path transform="scale(.62)" d="M0 -17 5 -5 18 -5 8 3 12 16 0 8 -12 16 -8 3 -18 -5 -5 -5z" fill={CREAM} />
                        </>
                      ) : <circle r="7" fill={sd ? CREAM : '#1b1d20'} stroke={sd ? INK : CREAM} strokeWidth="2.4" />}
                      <text className="cqc__code" x={pl.seat ? 26 : 12} y={pl.seat ? -18 : -13}>{nameOf(pl)}</text>
                      {h && sd && (
                        <>
                          <g className={`cqc__gar${cur?.cid === h.cid ? ' is-pick' : ''}`}>
                          <g transform={`translate(${gx} 2)`}><ellipse rx="15" ry="6" cy="13" fill="#000" opacity=".45" /><Cube c={SIDE_COLOR[sd]} s={11} /></g>
                          <g transform={`translate(${gx} 32)`}>
                            <rect x={fd >= 100 ? -19 : -15} y="-11" width={fd >= 100 ? 38 : 30} height="22" rx="11" fill={CREAM} stroke={INK} strokeWidth="2" />
                            <text className="cnt" y="0.5">{kshort(fd)}</text>
                          </g>
                          </g>
                        </>
                      )}
                      {h?.down && <g transform={`translate(${gx} 18)`}><rect x="-15" y="-11" width="30" height="22" rx="11" fill="#1b1d20" stroke={CREAM} strokeWidth="2" /><text className="cnt" y="0.5" style={{ fill: CREAM }}>0</text></g>}
                      {n > 0 && (
                        <g transform={`translate(${pl.seat ? 22 : 12} ${pl.seat ? 22 : 16})`}>
                          <rect x="-2" y="-10" width={n > 9 ? 34 : 26} height="20" rx="10" fill="#1b1d20" stroke={CREAM} strokeWidth="1.6" />
                          <text className="cnt" x={n > 9 ? 15 : 11} y="0.5" style={{ fill: CREAM, fontSize: 14 }}>+{n}</text>
                        </g>
                      )}
                    </g>
                  )
                })}

                {/* lands someone can take: a crosshair in the colour of who can */}
                {places.map((pl) => {
                  const th = threatOf(pl.id)
                  return th && <g key={pl.id} className="cqc__threat" transform={`translate(${pl.x + (pl.seat ? 30 : -28)} ${pl.y + (pl.seat ? -30 : -26)})`}><title>{th.text}</title><Crosshair c={SIDE_COLOR[th.kind]} /></g>
                })}

                {/* while Move is on: what an attack would do one road on */}
                {places.filter((pl) => reach.has(pl.id)).map((pl) => {
                  const r = reach.get(pl.id)!, w = r.label.length * 9 + 18
                  return (
                    <g key={pl.id} className={`cqc__mv c-${r.res}`} transform={`translate(${pl.x} ${pl.y + (pl.seat ? 40 : 30)})`} aria-hidden="true">
                      <rect x={-w / 2} y="-12" width={w} height="24" rx="3" />
                      <text y="1">{r.label}</text>
                    </g>
                  )
                })}

                {/* the picked division's plan, step by step */}
                {cur && curPlan.map((s) => {
                  if (s.blocked || s.planet !== p) return null
                  const q = placeOf(s.at)
                  if (!q) return null
                  const off = curPlan.filter((o) => o.i < s.i && o.planet === p && o.at === s.at && !o.blocked).length
                  return (
                    <g key={s.i} className="cqc__stepdot" transform={`translate(${q.x + 30 + off * 30} ${q.y + 30})`}>
                      <circle r="14" />
                      <text>{s.i + 1}</text>
                    </g>
                  )
                })}
                {selOutline && selPlace && selPlace.planet === p && (() => {
                  const frame = `M${vb.x} ${vb.y}h${vb.w}v${vb.h}h${-vb.w}Z`
                  return (
                    <g className="cqc__selland" aria-hidden="true">
                      <defs>
                        <clipPath id="cqc-selout"><path d={frame + selOutline} clipRule="evenodd" /></clipPath>
                      </defs>
                      {/* raised tile: lighter, a cream edge, a hard shadow on the neighbours */}
                      <><g clipPath="url(#cqc-selout)"><path className="shadow" d={selOutline} transform="translate(10 13)" /></g><path className="lift" d={selOutline} /><path className="edge" d={selOutline} /></>
                    </g>
                  )
                })()}

                {/* who holds: the picked land always, every foe's land with Players on */}
                {places.map((pl) => {
                  const h = holderOf(pl.id)
                  if (!h || h.down || friend(h) || !(players || sel === pl.id)) return null
                  return <text key={pl.id} className="cqc__who" x={pl.x + 20} y={pl.y - 34}>{h.ally ? `[${h.ally}]` : h.owner}</text>
                })}

                {/* printed plates: hall seats (Names on), and the land under the pointer or picked */}
                {places.filter((pl) => (hover === pl.id && !reach.has(pl.id)) || (names && pl.seat && !reach.has(pl.id))).map((pl) => {
                  const h = holderOf(pl.id), sd = h && !h.down ? side(h) : null
                  const pt = plateOf(pl, hover === pl.id)
                  return (
                    <g key={pl.id} className="cqc__plate" aria-hidden="true">
                      <rect x={pt.ax + 3} y={pt.y - 16} width={pt.w} height="50" rx="2" fill="#000" opacity=".45" />
                      <rect x={pt.ax} y={pt.y - 19} width={pt.w} height="50" rx="2" fill={CREAM} stroke={INK} strokeWidth="2" />
                      <rect x={pt.ax} y={pt.y - 19} width="6" height="50" fill={sd ? SIDE_COLOR[sd] : '#55585e'} />
                      <text className="bn" x={pt.ax + pt.w / 2 + 3} y={pt.y + 5}>{pt.name}</text>
                      <text className="bn2" x={pt.ax + pt.w / 2 + 3} y={pt.y + 24}>{pt.sub}</text>
                    </g>
                  )
                })}

                {/* the whole land is clickable: look the land up in the worker's owner grid (nodes and armies sit on top) */}
                {fields && (
                  <rect
                    className="cqc__landhit"
                    x={vb.x} y={vb.y} width={vb.w} height={vb.h}
                    fill="transparent"
                    onClick={(e) => { const id = landAt(e); if (id !== null) pick(id) }}
                    onMouseMove={(e) => { const id = landAt(e); setHover((x) => (x === id ? x : id)) }}
                    onMouseLeave={() => setHover(null)}
                    style={{ cursor: 'pointer' }}
                  />
                )}

                {/* hit areas on top: lands, then armies on the road */}
                {places.map((pl) => {
                  const h = holderOf(pl.id)
                  const n = [...here(pl.id).filter((d) => d !== h), ...coming(pl.id)].filter((d) => !d.down).length
                  return (
                    <circle
                      key={pl.id}
                      className={`cqc__hit ${picking ? 'is-pick' : ''}`}
                      cx={pl.x}
                      cy={pl.y}
                      r={pl.seat ? 40 : 32}
                      role="button"
                      tabIndex={0}
                      aria-pressed={sel === pl.id}
                      aria-label={`${nameOf(pl)}, ${fullNameOf(pl)}, ${SECTOR_KINDS[pl.hall].kind}${n ? `, ${n} ${n === 1 ? 'division' : 'divisions'} here` : ''}${h ? `, held by ${label(h)}` : ''}`}
                      onClick={() => pick(pl.id)}
                      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(pl.id) } }}
                      onMouseEnter={() => setHover(pl.id)}
                      onMouseLeave={() => setHover((x) => (x === pl.id ? null : x))}
                      onFocus={() => setHover(pl.id)}
                      onBlur={() => setHover((x) => (x === pl.id ? null : x))}
                    />
                  )
                })}
                {onRoad.map(({ d, x, y }) => (
                  <circle
                    key={d.cid}
                    className="cqc__hit"
                    cx={x}
                    cy={y - 10}
                    r="30"
                    role="button"
                    tabIndex={0}
                    aria-pressed={focusCid === d.cid}
                    aria-label={`${label(d)} on the way to ${nameOf(placeOf(d.toSector)!)}, ${n0(d.atk)} ATK, ${fmtMin(minutesTo(d))}`}
                    onClick={() => { if (d.mine) { if (cur?.cid === d.cid) { setSelDiv(-1); setPicking(false) } else { setSelDiv(d.cid); setTab('orders') } setFocus(null) } else setFocus((f) => (f === d.cid ? null : d.cid)) }}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); (e.currentTarget as unknown as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true })) } }}
                  >
                    <title>{`${label(d)} → ${nameOf(placeOf(d.toSector)!)} · ${n0(d.atk)} ATK · ${n0(d.def)} DEF · ${fmtMin(minutesTo(d))}`}</title>
                  </circle>
                ))}
              </svg>
            </div>
          </div>

          {/* ---- bottom right: season and view switches ---- */}
          <div className="cqc__hud is-br">
            <span className="cqc__chip cqc__season" title={`${season} · ${status}`}>S{String(data.season.id).padStart(2, '0')} · {notYet ? 'starts in ' : ''}{dhm(Math.max(0, notYet ? data.season.opensAt - now : data.season.endAt - now))}</span>
            <button type="button" className={`cqc__chip cqc__tog ${names ? 'is-on' : ''}`} aria-pressed={names} title="Seat names on the board" onClick={toggleNames}>Names</button>
            <button type="button" className={`cqc__chip cqc__tog ${players ? 'is-on' : ''}`} aria-pressed={players} title="Show who holds lands and who is on the way" onClick={togglePlayers}>Players</button>
            <button type="button" className="cqc__chip cqc__ic" disabled={!cur && focus === null} title="Deselect all divisions" aria-label="Deselect all divisions" onClick={deselect}><svg viewBox="0 0 24 24" aria-hidden="true"><path d={ICON.x} /></svg></button>
            <button type="button" className="cqc__chip cqc__ic" title="Spent & earned" aria-label="Spent and earned" onClick={onSpent}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h11l3 3v13H5zM9 10h6M9 14h6M9 18h4" /></svg></button>
            <button type="button" className="cqc__chip cqc__ic cqc__fullbtn" aria-pressed={full} title={full ? 'Back to the site (Esc)' : 'Full screen'} aria-label={full ? 'Exit full screen' : 'Full screen'} onClick={() => setFull(!full)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d={full ? 'M9 4v5H4M15 4v5h5M20 15h-5v5M4 15h5v5' : 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5'} /></svg></button>
          </div>
          {/* ---- bottom left: the key ---- */}
          <div className="cqc__hud is-bl" aria-label="Key">
            <span className="cqc__lg"><i className="me" />You</span>
            <span className="cqc__lg"><i className="us" />Alliance</span>
            <span className="cqc__lg"><i className="foe" />Enemy</span>
            <span className="cqc__lg" title="A crosshair marks a land someone can take: gold you, blue your alliance, red an enemy (one of yours)"><Aim k="me" /><Aim k="us" /><Aim k="foe" />Can be taken</span>
          </div>
        </div>

        <aside className="cqc__dock" aria-live="polite">
          <div className="cqc__tabs" role="tablist">
            <button type="button" role="tab" aria-selected={view === 'orders'} className={view === 'orders' ? 'is-on' : ''} onClick={() => setTab('orders')}>Orders</button>
            <button type="button" role="tab" aria-selected={view === 'land'} className={view === 'land' ? 'is-on' : ''} onClick={() => setTab('land')}>Land{selPlace && <b className="cqc__landtag">{nameOf(selPlace)}</b>}</button>
            <button type="button" role="tab" aria-selected={view === 'incoming'} className={view === 'incoming' ? 'is-on' : ''} onClick={() => setTab('incoming')}>Incoming{incoming.length > 0 && <b className="cqc__inc">{incoming.length}</b>}</button>
          </div>

          {view === 'land' && (landCard || <p className="cqc__empty">Pick a land on the board.</p>)}

          {view === 'incoming' && (
            <div className="cqc__incoming">
              {incoming.length ? (
                <ul>
                  {incoming.map(({ d, h, r }) => (
                    <li key={d.cid}>
                      <button type="button" className={focusCid === d.cid ? 'is-on' : ''} onClick={() => { setSel(d.toSector); setFocus(d.cid) }}>
                        <Mercs n={d.cards} />
                        <span className="cqc__inw"><b>{d.ally ? `[${d.ally}]` : d.owner}</b><small>{n0(d.atk)} ATK → {nameOf(placeOf(d.toSector)!)} · {h.mine ? 'yours' : `[${h.ally}]`}</small></span>
                        <span className={`cqc__vs ${Number.isFinite(r.n) ? (r.ko ? 'ko' : 'w') : 'safe'}`}>{Number.isFinite(r.n) ? (r.n === 1 ? (r.ko ? 'K.O.' : 'Takes') : `Takes in ${r.n}`) : 'Holds'}</span>
                        <span className="cqc__ineta">{fmtShort(minutesTo(d))}<small>{hm(d.arriveAt ?? now)}</small></span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : <p className="cqc__empty">Nothing on the way to your lands or your alliance's on {PLANETS[p].name}.</p>}
            </div>
          )}

          {view === 'orders' && (
            <>
              {cur && (
                <div className="cqc__tools" role="toolbar" aria-label="Add a step for the selected division">
                  <button type="button" className={picking ? 'is-on' : ''} title="Move: tap a land on the board" onClick={() => setPicking(!picking)}><svg viewBox="0 0 24 24" aria-hidden="true"><path className="g2" d={TOOL_FILL.move} /><path d={TOOL.move} /></svg><span>Move</span></button>
                  {(['port', 'repair', 'back', 'attack', 'wait'] as const).map((k) => (
                    <button key={k} type="button" title={{ port: 'Route to the spaceport', repair: 'Repair at the spaceport (Min or Full on the step)', back: 'Route back to where it is now', attack: 'Attack or take the land it stands on', wait: 'Take the land as soon as it is empty' }[k]} onClick={() => tool(k)}>
                      <svg viewBox="0 0 24 24" aria-hidden="true"><path className="g2" d={TOOL_FILL[k]} /><path d={TOOL[k]} /></svg>
                      <span>{k}</span>
                    </button>
                  ))}
                </div>
              )}
              {myDivs.length > 0 && (
                <div className="cqc__filt" role="tablist" aria-label="Which divisions">
                  {([['all', 'All'], ['here', 'Here'], ['idle', 'Idle'], ['zero', 'Broken']] as const).map(([k, l]) => (
                    <button key={k} type="button" role="tab" aria-selected={dfilter === k} className={`${dfilter === k ? 'is-on' : ''} ${k === 'zero' && lists.zero.length ? 'is-warn' : ''}`} title={k === 'all' ? `Your divisions on ${PLANETS[p].name}` : k === 'here' ? `Standing on ${selPlace ? nameOf(selPlace) : 'the picked land'}` : k === 'idle' ? 'Doing nothing: not moving, not holding, no orders (all planets)' : 'No integrity left (all planets)'} onClick={() => setDfilter(k)}>
                      {l}<b>{lists[k].length}</b>
                    </button>
                  ))}
                </div>
              )}
              {myDivs.length > 0 && !shown.length && (
                <p className="cqc__empty">{dfilter === 'here' ? 'None of yours on this land.' : dfilter === 'idle' ? 'No idle divisions.' : dfilter === 'zero' ? 'None at 0 integrity.' : `None of yours on ${PLANETS[p].name}.`}</p>
              )}
              {shown.length > 0 && (
                <div className="cqc__lh" aria-hidden="true"><span title="Mercenaries">Mer</span><span>ATK</span><span>DEF</span><span>Integrity</span><span title={selNeeds ? `What each one does attacking ${selPlace ? nameOf(selPlace) : ''}` : 'Pick an enemy land to compare'}>{selNeeds && selPlace ? `vs ${nameOf(selPlace)}` : 'vs —'}</span><span>Where</span></div>
              )}
              {shown.length > 0 && (
                <ul className="cqc__list" aria-label="Your divisions" style={{ maxHeight: listH }}>
                  {shown.map((d) => {
                    const pc = (d.left / d.gauge) * 100
                    const t = sizeTier(d), v = vsOf(d), wh = where(d)
                    return (
                      <li key={d.cid}>
                        <button type="button" className={`cqc__row t${t} ${cur?.cid === d.cid ? 'is-on' : ''} ${dfilter === 'all' && onSel(d) ? 'is-here' : ''}`} aria-pressed={cur?.cid === d.cid} title={`${SIZE_NAME[t]} division · ${PLANETS[startOf(d, now).planet].name} ${nameAt(startOf(d, now).planet, startOf(d, now).at)}${d.state === 2 && !arrived(d) ? ` · arrives ${hm(d.arriveAt ?? now)}` : ''}${plans[d.cid]?.length ? ' · orders planned' : ''}`} onClick={() => pickDiv(d)}>
                          <Mercs n={d.cards} />
                          <span className="a">{n0(d.atk)}</span>
                          <span className="d">{n0(d.def)}</span>
                          <span className={`cqc__ig ${pc < 34 ? 'low' : pc < 67 ? 'mid' : ''}`}>
                            <span className="cqc__bar" aria-hidden="true">{Array.from({ length: 10 }, (_, k) => <i key={k} className={k < Math.ceil(pc / 10) ? 'o' : ''} />)}</span>
                            <em className={d.left <= 0 ? 'z' : ''}>{pctOf(d.left, d.gauge)}%</em>
                          </span>
                          <span>{v && <span className={`cqc__vs ${v}`}>{VS[v]}</span>}</span>
                          <span className={`cqc__w ${wh.cls}`}>{wh.cls === 'hold' && <svg viewBox="0 0 24 24" aria-hidden="true"><path d={ICON.shield} /></svg>}{wh.text}</span>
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
                <div className="cqc__plan">
                  <header className="cqc__ph">
                    <div className="cqc__phl">
                      <span className="cqc__k">{cur.state === 2 && !arrived(cur) ? `On the way · arrives ${hm(cur.arriveAt ?? now)} at ${nameAt(startOf(cur, now).planet, startOf(cur, now).at)}` : `Selected · at ${nameAt(startOf(cur, now).planet, startOf(cur, now).at)}`}</span>
                      <h3><Mercs n={cur.cards} />{n0(cur.atk)} <small>ATK</small> · {n0(cur.def)} <small>DEF</small></h3>
                    </div>
                    <span className="cqc__phb">
                      <button type="button" className="cqc__btn" title="Deselect all divisions" onClick={deselect}>Deselect</button>
                      <button type="button" className="cqc__btn is-warn" disabled={spectating || busy || cur.state === 2} title={cur.state === 2 ? 'Not while on the way' : 'Take this division out of the season'} onClick={() => void withdraw(cur)}>Withdraw</button>
                    </span>
                  </header>
                  {leaveNote && <p className="cqc__pw"><svg viewBox="0 0 24 24" aria-hidden="true"><path d={ICON.warn} /></svg>{leaveNote}</p>}
                  <ol className="cqc__steps">
                    {curPlan.length ? curPlan.map((s) => {
                      const k = s.step.k
                      const isNow = s.i === 0 && ready(cur) && s.ok && k !== 'wait'
                      const ln = stepLine(s)
                      return (
                        <li key={s.i} className={`k-${k} ${isNow ? 'is-now' : ''} ${s.blocked ? 'is-off' : ''}`}>
                          <span className="i">{s.i + 1}</span>
                          <span className="tx">
                            {ln.verb}{ln.what && <> <b>{ln.what}</b></>}
                            <small>{s.blocked ? 'does not run' : ln.sub}</small>
                          </span>
                          <span className="cqc__sr">
                            {!s.blocked && s.fight && <span className={`cqc__tag ${s.fight.result}`}>{FIGHT[s.fight.result] ?? OUTCOME[s.fight.result]}</span>}
                            {!s.blocked && s.step.k === 'repair' && s.ok && (
                              <span className="cqc__seg2">
                                <button type="button" className={(s.step as { full: boolean }).full ? '' : 'is-on'} onClick={() => setRepair(cur, s.i, false)}>Min</button>
                                <button type="button" className={(s.step as { full: boolean }).full ? 'is-on' : ''} onClick={() => setRepair(cur, s.i, true)}>Full</button>
                              </span>
                            )}
                            {!s.blocked && !s.ok && <span className="cqc__tag loss">{s.why}</span>}
                            <button type="button" className="cqc__rm" aria-label={`Remove step ${s.i + 1}`} title="Remove this step" onClick={() => removeStep(cur, s.i)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d={ICON.x} /></svg></button>
                          </span>
                        </li>
                      )
                    }) : <li className="is-empty">{picking ? 'Tap a land on the board' : 'No orders planned'}</li>}
                  </ol>
                  {picking && endOf(cur).at === portOf(endOf(cur).planet) && (
                    <div className="cqc__jumps">
                      <span>Jump · 24 h</span>
                      {PLANETS.map((pl, i) => i !== endOf(cur).planet && (
                        <button key={pl.key} type="button" className="cqc__btn is-sm" onClick={() => { addSteps(cur, [{ k: 'move', planet: i, to: portOf(i) }]); setPicking(false) }}>{pl.name}</button>
                      ))}
                    </div>
                  )}
                  {curPlan.length > 0 && (
                    <div className="cqc__sum">
                      <span><b>{curPlan.filter((s) => !s.blocked && s.step.k === 'move').length}</b> DEF</span>
                      {curPlan.some((s) => !s.blocked && s.nanites > 0) && <span><b>{formatNumber(curPlan.reduce((t, s) => t + (s.blocked ? 0 : s.nanites), 0), 2)}</b> Nanites</span>}
                      <span>{(() => { const l = curPlan[curPlan.length - 1]; return l.blocked || l.end === Infinity ? 'open end' : <>done <b>{hm(l.end)}</b></> })()}</span>
                      <button type="button" className="cqc__lnk" onClick={() => savePlans((c) => ({ ...c, [cur.cid]: [] }))}>Clear</button>
                    </div>
                  )}
                  {planned > 0 && (
                    <div className="cqc__clrall">
                      {armClear ? (
                        <>
                          <span>{planned === 1 ? 'Clear the orders of 1 division?' : `Clear the orders of all ${planned} divisions?`}</span>
                          <button type="button" className="cqc__btn is-warn is-sm" onClick={() => { savePlans(() => ({})); setPicking(false); setArmClear(false) }}>Yes, clear all</button>
                          <button type="button" className="cqc__btn is-sm" onClick={() => setArmClear(false)}>Keep</button>
                        </>
                      ) : (
                        <button type="button" className="cqc__lnk" onClick={() => setArmClear(true)}>Clear all orders</button>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <p className="cqc__empty">{!account ? 'Connect a wallet to plan orders.' : selDiv === -1 && rows.length ? 'No division selected. Pick one in the list or on the board.' : `No division of yours on ${PLANETS[p].name}.`}</p>
              )}

              {account && open && free.length > 0 && (
                <details className="cqc__enrol" open={!rows.length}>
                  <summary>Enrol on {PLANETS[p].name} · {free.length} free · 10 DEF each</summary>
                  <ul>
                    {free.map((d) => (
                      <li key={d.id}>
                        <label>
                          <input type="checkbox" checked={enrolPick.has(d.id)} onChange={() => setEnrolPick((s0) => { const x = new Set(s0); if (x.has(d.id)) x.delete(d.id); else x.add(d.id); return x })} />
                          <span>{n0(d.atk)} <small>ATK</small></span>
                          <span>{n0(d.def)} <small>DEF</small></span>
                        </label>
                      </li>
                    ))}
                  </ul>
                  <button type="button" className="cqc__exec is-wide" disabled={!!enrolWhy || !enrolList.length || busy} title={enrolWhy || undefined} onClick={() => void enrol()}>
                    {busy && pending === 'conq-enroll' ? 'Signing…' : enrolList.length ? `Enrol ${enrolList.length} · ${enrolCost} DEF` : 'Pick divisions to enrol'}
                  </button>
                  {enrolWhy && <p className="cqc__bad">{enrolWhy}</p>}
                </details>
              )}

            </>
          )}
        </aside>
      </div>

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
    </section>
  )
}

export default ConquestChart
