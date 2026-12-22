import { memo, useEffect, useMemo, useState } from 'react'

import { conqAttack, conqClaim, conqEnroll, conqFortify, conqMove, conqRepair, conqWithdraw } from '@/chain/actions/conq'
import { PAYOUT_HOURS_UTC, PLANETS, SECTOR_KINDS, useConquestMe, useConquestWear, type Conquest as CqData, type CqDivision, type CqPlace } from '@/data/conquest'
import { useArmy, useGameBalance } from '@/data/game'
import { queryClient } from '@/data/queryClient'
import { formatNumber } from '@/lib/format'
import { useTransaction } from '@/wallet/useTransaction'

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
const SIDE_COLOR: Record<string, string> = { me: '#FFC940', us: '#2FBCD8', foe: '#F0473C', solo: '#8C99A6' }
const n0 = (v: number) => formatNumber(v, 0)
const fmtMin = (m: number) => (m <= 0 ? 'now' : m < 60 ? `${m} m` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} m`)
const roadMinutes = (move: number) => 120 + Math.floor((17 * move) / 100)
const JUMP_MINUTES = 24 * 60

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

function exchange(att: Div, holder: Div, fort: number) {
  const fd = Math.floor(holder.def * (1 + 0.1 * fort))
  const hl = Math.min(holder.left, Math.max((att.atk - Math.floor(fd / 2)) * 25, Math.floor(att.atk / 10) * 25))
  const al = Math.min(att.left, Math.max((holder.atk - Math.floor(att.def / 2)) * 25, Math.floor(holder.atk / 10) * 25))
  return { takes: (att.atk > fd && hl > al) || hl >= holder.left, hl, al, fd }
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
const Terrain = memo(function Terrain({ planet }: { planet: number }) {
  const [base, lit] = GROUND[planet]
  const id = `cqt-${planet}`
  return (
    <svg className="cqc__terrain" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <filter id={`${id}-relief`} x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB">
          <feTurbulence type="fractalNoise" baseFrequency="0.0026" numOctaves="6" seed={planet * 7 + 3} result="n" />
          <feDiffuseLighting in="n" surfaceScale="16" diffuseConstant="1.15" lightingColor={lit} result="l">
            <feDistantLight azimuth="235" elevation="30" />
          </feDiffuseLighting>
          <feComposite in="l" in2="SourceGraphic" operator="in" />
        </filter>
        <radialGradient id={`${id}-vig`} cx="50%" cy="50%" r="70%">
          <stop offset="55%" stopColor="#05080C" stopOpacity="0" />
          <stop offset="100%" stopColor="#05080C" stopOpacity="0.85" />
        </radialGradient>
        <pattern id={`${id}-grid`} width="85" height="85" patternUnits="userSpaceOnUse">
          <path d="M85 0H0V85" fill="none" stroke="#EEF3F6" strokeOpacity="0.05" strokeWidth="1.5" />
        </pattern>
      </defs>
      <rect width={W} height={H} fill={base} />
      <rect width={W} height={H} fill="#000" filter={`url(#${id}-relief)`} opacity="0.85" />
            <rect width={W} height={H} fill={`url(#${id}-grid)`} />
      <rect width={W} height={H} fill={`url(#${id}-vig)`} />
    </svg>
  )
})

export function ConquestChart({ data, account, spectating, onSpent }: { data: CqData; account: string; spectating: boolean; onSpent: () => void }) {
  const { run, runSequence, pending } = useTransaction()
  const now = useNow(1000)
  const [planet, setPlanet] = useState<number | null>(null)
  const [sel, setSel] = useState<number>(0)
  const [picked, setPicked] = useState<Set<number>>(() => new Set())
  const [mode, setMode] = useState<'move' | 'take' | 'repair' | null>(null)
  const [dest, setDest] = useState<{ planet: number; place: number } | null>(null)
  const [hover, setHover] = useState<number | null>(null)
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
  const port = places.find((x) => x.hall === 0)?.id ?? 0

  const onPlanet = useMemo(() => data.divisions.filter((d) => d.planet === p || (d.state === 2 && d.toPlanet === p)), [data.divisions, p])
  const wear = useConquestWear(onPlanet.map((d) => d.owner))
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
  const here = (id: number) => divs.filter((d) => !d.moving && d.planet === p && d.sector === id)
  const coming = (id: number) => divs.filter((d) => d.moving && d.toPlanet === p && d.toSector === id)
  const minutesTo = (d: Div) => (d.arriveAt ? Math.max(0, Math.round((d.arriveAt - now) / 60000)) : 0)

  const hallNames = PLANETS[p].sectors
  /** Seats keep the planet's sector names; the other places are numbered within their hall. */
  const nameOf = (pl: CqPlace) => {
    if (pl.seat) return hallNames[pl.hall]
    const n = places.filter((x) => x.hall === pl.hall && !x.seat && x.id <= pl.id).length
    return `${hallNames[pl.hall]} ${n}`
  }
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
  const noAttack = (d: Div, id: number) => {
    const pl = placeOf(id)
    if (!pl || pl.hall === 0) return ''
    if (d.down) return '0 integrity'
    if (pl.cap && d.cards > pl.cap) return `${d.cards} ${d.cards === 1 ? 'card' : 'cards'}, max ${pl.cap}`
    const h = holderOf(id)
    if (h && h !== d && team(h) === team(d)) return 'allied place'
    return ''
  }

  // ---- orders ----
  const picks = divs.filter((d) => picked.has(d.cid) && d.mine)
  const toggle = (cid: number) => {
    setPicked((s) => { const x = new Set(s); if (x.has(cid)) x.delete(cid); else x.add(cid); return x })
    setMode(null)
    setDest(null)
  }
  const from = new Set(picks.map((d) => d.sector))
  const still = picks.length > 0 && picks.every((d) => !d.moving && d.planet === p && [0, 1, 5].includes(d.state)) && from.size === 1
  const at = still ? picks[0].sector : null
  const targets = mode === 'move' && at !== null ? (placeOf(at)?.steps ?? []) : []
  const canJump = mode === 'move' && at === port
  const canTake = picks.length === 1 && at !== null && placeOf(at)!.hall > 0 && holderOf(at) !== picks[0] && !noAttack(picks[0], at)
  const atPort = still && picks.every((d) => d.sector === port && d.state === 0)
  const worn = picks.reduce((t, d) => t + (d.gauge - d.left), 0)
  const busy = !!pending && pending.startsWith('conq')
  const travel = dest ? (dest.planet === p ? Math.max(...picks.map((d) => roadMinutes(d.move))) : JUMP_MINUTES) : 0
  const destName = dest ? (dest.planet === p ? nameOf(placeOf(dest.place)!) : `${PLANETS[dest.planet].name}'s spaceport`) : ''
  const reset = () => { setPicked(new Set()); setMode(null); setDest(null) }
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
  async function withdraw() {
    const list = picks.filter((d) => !d.moving)
    if (!list.length || spectating) return
    const ok = (await runSequence(list.map((d) => ({ build: (a: string, pm: string) => [conqWithdraw(a, pm, sid, d.cid)], success: 'Division withdrawn' })), 'conq-withdraw', `Withdrawing ${list.length}`)) === list.length
    if (ok) { reset(); refresh() }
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
  async function send() {
    if (spectating) return
    let ok = false
    if (mode === 'move' && dest) {
      ok = picks.length === 1
        ? await run((a, pm) => [conqMove(a, pm, sid, picks[0].cid, dest.planet, dest.place)], `On the way to ${destName}`, 'conq-move')
        : (await runSequence(picks.map((d) => ({ build: (a: string, pm: string) => [conqMove(a, pm, sid, d.cid, dest.planet, dest.place)], success: `On the way to ${destName}` })), 'conq-move', `Moving ${picks.length} to ${destName}`)) === picks.length
    } else if (mode === 'take' && canTake) {
      const name = nameOf(placeOf(at!)!)
      ok = await run((a, pm) => [conqAttack(a, pm, sid, picks[0].cid)], holderOf(at!) ? `Attack on ${name} ordered: fought in a minute` : `${name} taken`, 'conq-attack')
    } else if (mode === 'repair' && atPort) {
      const list = picks.filter((d) => d.left < d.gauge)
      ok = await run((a, pm) => list.map((d) => conqRepair(a, pm, sid, d.cid, (d.gauge - d.left) * 5)), `${list.length} repaired`, 'conq-repair')
    }
    if (ok) { reset(); refresh() }
  }

  // ---- clocks ----
  const notYet = data.season.status < 2 && data.season.opensAt > now
  const clock = (ms: number) => `${Math.floor(ms / 86400000) ? `${Math.floor(ms / 86400000)}d ` : ''}${String(Math.floor((ms % 86400000) / 3600000)).padStart(2, '0')}:${String(Math.floor((ms % 3600000) / 60000)).padStart(2, '0')}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}`
  // ---- the next payout, over every planet ----
  const tickAfter = (ms: number) => {
    const d = new Date(ms)
    const h = d.getUTCHours() + d.getUTCMinutes() / 60 + d.getUTCSeconds() / 3600
    const nh = PAYOUT_HOURS_UTC.find((x) => x > h) ?? PAYOUT_HOURS_UTC[0] + 24
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), nh)
  }
  const nextPay = tickAfter(notYet ? data.season.opensAt : now)
  const prevPay = nextPay - (24 / PAYOUT_HOURS_UTC.length) * 3600000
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
  const hhmm = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  const dayTicks = PAYOUT_HOURS_UTC.map((h) => { const d = new Date(nextPay); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h) })

  /** Who holds how much of this planet: places, linked places, seats and what the linked ones pay. */
  const control = (['me', 'us', 'foe', 'solo'] as Side[]).map((sd) => {
    const held = places.filter((pl) => { const h = holderOf(pl.id); return h && side(h) === sd })
    const on = held.filter((pl) => linked(pl.id))
    const pays = TOKENS.map((tok) => [tok, on.reduce((s, pl) => s + (pay(pl)?.tok === tok ? pay(pl)!.amount : 0), 0)] as const).filter(([, v]) => v > 0)
    const tags = sd === 'foe' ? [...new Set(held.map((pl) => holderOf(pl.id)!.ally))] : []
    return { sd, held, on, pays, seats: held.filter((pl) => pl.seat).map(nameOf), tags }
  })
  const anyHeld = control.some((c) => c.held.length > 0)
  const ctrlName = { me: 'You', us: myAlly ? `${myAlly} · your alliance` : 'Your alliance', foe: 'Other alliances', solo: 'No alliance' }
  const kshort = (v: number) => (v >= 10000 ? `${Math.round(v / 1000)}k` : v >= 1000 ? `${(v / 1000).toFixed(1).replace('.0', '')}k` : String(v))

  // ---- the chart's roads and routes ----
  const roads = useMemo(() => {
    const out: [CqPlace, CqPlace][] = []
    for (const a of places) for (const s of a.steps) { const b = places.find((x) => x.id === s); if (b && a.id < b.id) out.push([a, b]) }
    return out
  }, [places])
  const pct = (pl: { x: number; y: number }) => ({ left: `${(pl.x / W) * 100}%`, top: `${(pl.y / H) * 100}%` })
  const routes = divs.filter((d) => d.moving && d.planet === p && d.toPlanet === p)
  const chevrons = (a: CqPlace, b: CqPlace, n: number) => {
    const ang = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI
    return Array.from({ length: n }, (_, i) => {
      const f = (i + 1) / (n + 1)
      return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, ang }
    })
  }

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
    <section className="cqc" style={{ ['--accent' as string]: ACCENT[p] }}>
      <header className="cqc__head">
        <div className="cqc__title">
          <h2>Conquest</h2>
          <span className="cqc__strip"><i />{season} · {status}</span>
        </div>
        <div className="cqc__clock">
          <span>{notYet ? 'Starts in' : 'Season ends in'}</span>
          <b>{clock(Math.max(0, notYet ? data.season.opensAt - now : data.season.endAt - now))}</b>
        </div>
        {owed.length > 0 && (
          <button type="button" className="cqc__claim" disabled={spectating || busy} title={spectating ? 'Read-only: not your account' : undefined} onClick={() => void claim()}>
            Claim {owed.map(([k, v]) => `${formatNumber(v, k === 'WAX' ? 2 : 2)} ${TOKEN_NAME[k] ?? k}`).join(' + ')}
          </button>
        )}
        <button type="button" className="cqc__ghost" onClick={onSpent}>Spent &amp; earned</button>
      </header>

      <nav className="cqc__planets" aria-label="Planets">
        {PLANETS.map((pl, i) => {
          const mine = data.divisions.filter((d) => d.owner === account && (d.planet === i || (d.state === 2 && d.toPlanet === i))).length
          const foes = data.divisions.filter((d) => d.owner !== account && (d.planet === i || (d.state === 2 && d.toPlanet === i))).length
          return (
            <button key={pl.key} type="button" className={i === p ? 'is-on' : ''} style={{ ['--pc' as string]: ACCENT[i] }} aria-pressed={i === p} onClick={() => { setPlanet(i); setSel(data.places.find((x) => x.planet === i && x.hall === 0)?.id ?? 0); reset() }}>
              <b>{pl.name}</b>
              <small>{mine} mine · {foes} others</small>
            </button>
          )
        })}
      </nav>

      {!ended && (
        <section className="cqc__pay" aria-label="Next payout">
          <div className="cqc__payClock">
            <span>{notYet ? 'First payout' : 'Next payout'}</span>
            <b>{clock(Math.max(0, nextPay - now))}</b>
            <small>{String(new Date(nextPay).getUTCHours()).padStart(2, '0')}:00 UTC · {hhmm(nextPay)} your time{notYet ? ' · expected' : ''}</small>
          </div>
          <ol className="cqc__ticks" aria-label="Payouts each day">
            {dayTicks.map((tk) => {
              const on = tk === nextPay
              const fill = on && !notYet ? Math.min(100, Math.max(0, ((now - prevPay) / (nextPay - prevPay)) * 100)) : 0
              return (
                <li key={tk} className={on ? 'is-next' : tk < nextPay ? 'is-done' : ''}>
                  <i><b style={{ width: `${on ? fill : tk < nextPay ? 100 : 0}%` }} /></i>
                  <span>{String(new Date(tk).getUTCHours()).padStart(2, '0')}:00</span>
                </li>
              )
            })}
          </ol>
          <div className="cqc__payYou">
            <span>You get</span>
            {amounts(paySums.me).length
              ? <b>{amounts(paySums.me).map((a) => <em key={a.tok}>{formatNumber(a.v, a.v < 1 ? 3 : 2)} <small>{a.tok}</small></em>)}</b>
              : <b className="is-none">Nothing yet</b>}
            <small>
              {paySums.places ? `${paySums.places} linked ${paySums.places === 1 ? 'place' : 'places'} on all planets` : notYet ? 'Hold places linked to a spaceport to earn' : 'You hold no linked place'}
              {myAlly && amounts(paySums.us).length ? ` · ${myAlly} together: ${amounts(paySums.us).map((a) => `${formatNumber(a.v, a.v < 1 ? 3 : 2)} ${a.tok}`).join(' + ')}` : ''}
            </small>
          </div>
        </section>
      )}

      {anyHeld && (
        <div className="cqc__ctrl" aria-label={`Control of ${PLANETS[p].name}`}>
          {control.filter((c) => c.held.length || c.sd === 'me').map((c) => (
            <div key={c.sd} style={{ ['--c' as string]: SIDE_COLOR[c.sd] }}>
              <b>{ctrlName[c.sd]}{c.tags.length ? ` (${c.tags.join(', ')})` : ''}</b>
              <span>{c.held.length} <small>{c.held.length === 1 ? 'place' : 'places'} · {c.on.length} linked</small></span>
              <small>
                {c.seats.length ? `Seats: ${c.seats.join(', ')}` : 'No seat'}
                {c.held.length ? (c.pays.length ? ` · pays ${c.pays.map(([k, v]) => `${formatNumber(v, 3)} ${TOKEN_NAME[k]}`).join(' + ')}` : ' · cut off, pays nothing') : ''}
              </small>
            </div>
          ))}
        </div>
      )}

      <div className="cqc__body">
        <div className="cqc__scroll">
          <div className="cqc__chart" role="group" aria-label={`${PLANETS[p].name}: 40 places`}>
            <Terrain planet={p} />
            <svg className="cqc__over" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
              {(['me', 'us', 'foe', 'solo'] as Side[]).map((sd) => (
                <g key={sd} fill={SIDE_COLOR[sd]} opacity="0.2">
                  {places.filter((pl) => { const h = holderOf(pl.id); return h && side(h) === sd }).map((pl) => <circle key={pl.id} cx={pl.x} cy={pl.y} r={pl.seat ? 96 : 74} />)}
                </g>
              ))}
              {roads.map(([a, b]) => {
                const ha = holderOf(a.id), hb = holderOf(b.id)
                const held = ha && hb && side(ha) === side(hb) ? side(ha) : a.hall === 0 && hb ? side(hb) : b.hall === 0 && ha ? side(ha) : null
                const lit = targets.length && ((a.id === at && targets.includes(b.id)) || (b.id === at && targets.includes(a.id)))
                return (
                  <g key={`${a.id}-${b.id}`}>
                    <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} className="cqc__road-under" />
                    <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} className={`cqc__road ${held ? `is-${held}` : ''} ${lit ? 'is-lit' : ''}`} />
                    {!held && (() => {
                      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2, ang = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI
                      return (
                        <g transform={`translate(${mx} ${my}) rotate(${ang})`} className="cqc__pass">
                          <path d="M5 -6 11 0 5 6M-5 -6 -11 0 -5 6" />
                        </g>
                      )
                    })()}
                  </g>
                )
              })}
              {routes.map((d) => {
                const a = placeOf(d.sector), b = placeOf(d.toSector)
                if (!a || !b) return null
                return (
                  <g key={d.cid} className="cqc__route" stroke={SIDE_COLOR[side(d)]}>
                    {chevrons(a, b, 4).map((c, i) => (
                      <path key={i} transform={`translate(${c.x} ${c.y}) rotate(${c.ang})`} d="M-6 -8 4 0 -6 8" />
                    ))}
                  </g>
                )
              })}
            </svg>

            {places.map((pl) => {
              const h = holderOf(pl.id)
              const kind = KIND[pl.hall]
              const n = here(pl.id).filter((d) => d !== h).length + coming(pl.id).length
              const mineHere = [...here(pl.id), ...coming(pl.id)].some((d) => d.mine)
              const isTarget = targets.includes(pl.id)
              const showPlate = pl.seat || hover === pl.id || sel === pl.id || isTarget
              const pr = pay(pl)
              const flip = pl.y < 150
              return (
                <div
                  key={pl.id}
                  className={`cqc__pin is-${kind} ${pl.seat ? 'is-seat' : ''} ${h ? `held-${side(h)}` : ''} ${sel === pl.id ? 'is-sel' : ''} ${isTarget ? 'is-target' : ''} ${flip ? 'is-below' : ''} ${pl.x > 1180 ? 'is-left' : ''} ${pl.y > 930 ? 'is-up' : ''}`}
                  style={pct(pl)}
                >
                  <button
                    type="button"
                    className="cqc__mark"
                    aria-label={`${nameOf(pl)}, ${SECTOR_KINDS[pl.hall].kind}${h ? `, held by ${label(h)}` : ''}`}
                    aria-pressed={sel === pl.id}
                    onClick={() => { if (isTarget) setDest({ planet: p, place: pl.id }); setSel(pl.id) }}
                    onMouseEnter={() => setHover(pl.id)}
                    onMouseLeave={() => setHover((x) => (x === pl.id ? null : x))}
                    onFocus={() => setHover(pl.id)}
                    onBlur={() => setHover((x) => (x === pl.id ? null : x))}
                  >
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d={GLYPH[kind]} /></svg>
                    {n > 0 && <span className={`cqc__count ${mineHere ? 'is-me' : ''}`}>+{n}</span>}
                    {h?.down && <span className="cqc__zero">0</span>}
                    {h && !h.mine && <span className="cqc__tag">{h.ally || '—'}</span>}
                  </button>
                  {h && (() => {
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
                      <b>{nameOf(pl)}</b>
                      <small>
                        {SECTOR_KINDS[pl.hall].kind}
                        {pr ? ` · ${formatNumber(pr.amount, pr.amount < 1 ? 3 : 2)} ${TOKEN_NAME[pr.tok]}` : ''}
                        {h && !pl.seat ? ` · ${label(h)}` : ''}
                      </small>
                    </span>
                  )}
                </div>
              )
            })}
          </div>
        </div>

        <aside className="cqc__side" aria-live="polite">
          {selPlace && (() => {
            const pr = pay(selPlace)
            return (
              <div className="cqc__plateBox">
                <span className="cqc__kicker" style={{ ['--k' as string]: `var(--k-${KIND[selPlace.hall]})` }}>{SECTOR_KINDS[selPlace.hall].kind}{selPlace.seat && selPlace.hall ? ' · seat' : ''}</span>
                <h3>{nameOf(selPlace)}</h3>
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
                  <dt>Roads to</dt>
                  <dd className="cqc__links">
                    {selPlace.steps.map((s) => { const o = placeOf(s); return o ? <button key={s} type="button" onClick={() => setSel(s)}>{nameOf(o)}</button> : null })}
                  </dd>
                </dl>
              </div>
            )
          })()}

          <div className="cqc__plateBox">
            {groups.every(([, l]) => !l.length) ? (
              <p className="cqc__empty">{selPlace?.hall === 0 ? 'Nobody at the spaceport.' : 'Nobody holds this place, and nobody is on the way.'}</p>
            ) : (
              groups.filter(([, l]) => l.length).map(([g, l]) => (
                <div key={g} className="cqc__grp">
                  <span className="cqc__kicker">{g} · {l.length}</span>
                  <ul>
                    {l.map((d) => {
                      const why = g === 'Holding' || d.moving ? '' : noAttack(d, d.sector)
                      return (
                        <li key={d.cid} className={`${d.mine ? 'is-me' : ''} ${picked.has(d.cid) ? 'is-picked' : ''} ${why ? 'is-off' : ''}`}>
                          {d.mine ? <input type="checkbox" checked={picked.has(d.cid)} onChange={() => toggle(d.cid)} aria-label="Pick this division" /> : <span className="cqc__dot" style={{ background: SIDE_COLOR[side(d)] }} />}
                          <span className="cqc__who">
                            <b style={{ color: d.mine ? SIDE_COLOR.me : undefined }}>{label(d)}</b>
                            <small>
                              {n0(d.atk)} ATK · {n0(g === 'Holding' ? Math.floor(d.def * (1 + 0.1 * fortOf(d.sector))) : d.def)} DEF · {d.cards} cards
                              {d.moving ? ` · arrives in ${fmtMin(minutesTo(d))}` : ''}
                              {why ? ` · cannot attack: ${why}` : ''}
                            </small>
                          </span>
                          <span className={`cqc__int ${d.pct < 34 ? 'low' : d.pct < 67 ? 'mid' : ''}`} title="Integrity">{d.pct}%</span>
                        </li>
                      )
                    })}
                  </ul>
                </div>
              ))
            )}
          </div>

          <div className="cqc__plateBox cqc__orders">
            {!picks.length ? (
              <p className="cqc__empty">Tick your divisions above to give orders.</p>
            ) : (
              <>
                <span className="cqc__kicker">{picks.length} picked · {n0(picks.reduce((s, d) => s + d.atk, 0))} ATK · {n0(picks.reduce((s, d) => s + d.def, 0))} DEF</span>
                <div className="cqc__btns">
                  <button type="button" className={mode === 'move' ? 'is-on' : ''} disabled={!still} title={still ? undefined : 'Pick divisions standing on the same place'} onClick={() => { setMode(mode === 'move' ? null : 'move'); setDest(null) }}>Move</button>
                  <button type="button" className={mode === 'take' ? 'is-on' : ''} disabled={!canTake} title={canTake ? undefined : 'Pick one division standing on a place it can attack'} onClick={() => setMode(mode === 'take' ? null : 'take')}>Take</button>
                  <button type="button" className={mode === 'repair' ? 'is-on' : ''} disabled={!atPort || worn <= 0} title={atPort ? undefined : 'Repairs happen at the spaceport'} onClick={() => setMode(mode === 'repair' ? null : 'repair')}>Repair</button>
                  <button type="button" disabled={spectating || busy || picks.some((d) => d.moving)} title={picks.some((d) => d.moving) ? 'Not while on the way' : 'Take the picked divisions out of the season'} onClick={() => void withdraw()}>Withdraw</button>
                  <button type="button" onClick={reset}>Clear</button>
                </div>
                {mode === 'move' && (
                  <p className="cqc__plan">
                    {dest ? `${destName}: arrives in about ${fmtMin(travel)} · ${picks.length} DEF from the in-game balance.` : 'Tap a highlighted place on the chart.'}
                  </p>
                )}
                {mode === 'move' && canJump && (
                  <div className="cqc__jumps">
                    <span>Orbital jump · 24 h</span>
                    {PLANETS.map((pl, i) => i !== p && (
                      <button key={pl.key} type="button" className={dest?.planet === i ? 'is-on' : ''} onClick={() => setDest({ planet: i, place: data.places.find((x) => x.planet === i && x.hall === 0)?.id ?? 0 })}>{pl.name}</button>
                    ))}
                  </div>
                )}
                {mode === 'take' && canTake && (() => {
                  const h = holderOf(at!)
                  if (!h) return <p className="cqc__plan ok">Empty: yours at once, no fight.</p>
                  const f = exchange(picks[0], h, fortOf(at!))
                  return <p className={`cqc__plan ${f.takes ? 'ok' : 'bad'}`}>{f.takes ? 'Takes it' : 'Fails'}: holder −{n0(f.hl)}, yours −{n0(f.al)}{!f.takes && picks[0].atk <= f.fd ? ` (ATK ${n0(picks[0].atk)} not above DEF ${n0(f.fd)})` : ''}. Fought a minute after the order.</p>
                })()}
                {mode === 'repair' && <p className="cqc__plan">Repair {picks.length}: {n0(worn)} wear = {formatNumber(worn / 200, 2)} Nanites, back to 100 %.</p>}
                {mode && (mode !== 'move' || dest) && (
                  <button type="button" className="cqc__go" disabled={spectating || busy} title={spectating ? 'Read-only: not your account' : undefined} onClick={() => void send()}>
                    {busy ? 'Signing…' : 'Send order'}
                  </button>
                )}
              </>
            )}
          </div>

          {account && open && (
            <div className="cqc__plateBox">
              <span className="cqc__kicker">Enrol on {PLANETS[p].name} · 10 DEF each · in-game balance {n0(balance?.def ?? 0)} DEF</span>
              {!army ? (
                <p className="cqc__empty">Reading your divisions…</p>
              ) : !free.length ? (
                <p className="cqc__empty">No free division: every built division is on a mission or already in this season.</p>
              ) : (
                <>
                  <ul className="cqc__enrol">
                    {free.map((d) => (
                      <li key={d.id}>
                        <label>
                          <input type="checkbox" checked={enrolPick.has(d.id)} onChange={() => setEnrolPick((s0) => { const x = new Set(s0); if (x.has(d.id)) x.delete(d.id); else x.add(d.id); return x })} />
                          <span className="cqc__who">
                            <b>Division {d.id}</b>
                            <small>{n0(d.atk)} ATK · {n0(d.def)} DEF · {d.units.length} units</small>
                          </span>
                        </label>
                      </li>
                    ))}
                  </ul>
                  <button type="button" className="cqc__go" disabled={!!enrolWhy || !enrolList.length || busy} title={enrolWhy || undefined} onClick={() => void enrol()}>
                    {busy && pending === 'conq-enroll' ? 'Signing…' : enrolList.length ? `Enrol ${enrolList.length} · ${enrolCost} DEF` : 'Pick divisions to enrol'}
                  </button>
                  {enrolWhy && <p className="cqc__plan bad">{enrolWhy}</p>}
                </>
              )}
            </div>
          )}

          <details className="cqc__legend">
            <summary>Legend</summary>
            <ul>
              <li><i style={{ background: SIDE_COLOR.me }} />You</li>
              <li><i style={{ background: SIDE_COLOR.us }} />Your alliance</li>
              <li><i style={{ background: SIDE_COLOR.foe }} />Other alliances</li>
              <li><i style={{ background: SIDE_COLOR.solo }} />No alliance</li>
              <li>Big pins are each hall's seat; <b>+n</b> divisions there or on the way</li>
              <li>Dashed road: open · solid: one side holds both ends</li>
            </ul>
          </details>
        </aside>
      </div>
    </section>
  )
}

export default ConquestChart
