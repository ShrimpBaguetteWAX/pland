import { Fragment, useEffect, useMemo, useState } from 'react'

import { conqAttack, conqMove, conqRepair } from '@/chain/actions/conq'
import { PAYOUT_HOURS_UTC, PLANETS, ROADS, SECTOR_KINDS, useConquest, useConquestSpend, useConquestWear, type Conquest as CqData, type CqDivision, type CqSpend } from '@/data/conquest'
import { queryClient } from '@/data/queryClient'
import { formatNumber } from '@/lib/format'
import { useSwapPools } from '@/data/market'
import { useNanitePrice } from '@/data/nanites'
import { midPrice, type Pool } from '@/lib/pool'
import { useTransaction } from '@/wallet/useTransaction'

import { ConquestChart } from './ConquestChart'

import '../styles/conquest.css'

/*
 * Conquest: one planet at a time as a war board. Each sector is a tile with its holder apart and one
 * token per division (the alliance tag, or the account without one; yours in gold), faded while on
 * the way with the time left, striped where it cannot attack. Badges mark what needs you, in three
 * levels: minor (a division of yours at 0 integrity), medium (a threat a division of your side on the
 * sector would answer, or a free sector a stronger enemy is already on), critical (anything else).
 * Your divisions are picked on the board; then move (a road, or an orbital jump from a spaceport),
 * take the sector (attack) or repair (at the spaceport), signed with your wallet.
 *
 * Fights follow the Rules: integrity lost = (enemy ATK − own DEF ÷ 2) × 25, at least enemy ATK ÷ 10
 * × 25; the sector falls when the attacker's ATK beats the holder's DEF with its fort (+10 % a level)
 * and the holder loses more, or the holder is worn to 0.
 */

type Lvl = 'crit' | 'med' | 'minor'
interface Div extends CqDivision {
  mine: boolean
  ally: string
  gauge: number
  left: number
  pct: number
  down: boolean
  /** On its way somewhere. */
  moving: boolean
  /** The sector of this planet it counts for: where it stands, or where it is headed here (null: leaving the planet). */
  at: number | null
}
interface Need {
  lvl: Lvl
  k: number
  text: string
}

const TOKEN = [null, 'TLM', 'TLM', 'TLM', 'NANITE', 'NANITE', 'WAX']
const RANK: Record<Lvl, number> = { crit: 0, med: 1, minor: 2 }
const n0 = (v: number) => formatNumber(v, 0)
const fmtMin = (m: number) => (m <= 0 ? 'now' : m < 60 ? `${m} m` : `${Math.floor(m / 60)} h ${m % 60} m`)
const near = (k: number) => ROADS.flatMap(([a, b]) => (a === k ? [b] : b === k ? [a] : []))
const roadMinutes = (move: number) => 120 + Math.floor((17 * move) / 100)
const JUMP_MINUTES = 24 * 60

/** Would `att` take a sector held by `holder` with this fort? The one exchange, rounded as the chain rounds it. */
function exchange(att: Div, holder: Div, fort: number) {
  const fd = Math.floor(holder.def * (1 + 0.1 * fort))
  const hl = Math.min(holder.left, Math.max((att.atk - Math.floor(fd / 2)) * 25, Math.floor(att.atk / 10) * 25))
  const al = Math.min(att.left, Math.max((holder.atk - Math.floor(att.def / 2)) * 25, Math.floor(holder.atk / 10) * 25))
  return { takes: (att.atk > fd && hl > al) || hl >= holder.left, hl, al, fd }
}

/** The clock ticking every second (payout countdown) and every 30 s for the rest. */
function useNow(ms: number) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms)
    return () => clearInterval(id)
  }, [ms])
  return now
}

export function Conquest({ account, spectating }: { account: string; spectating: boolean }) {
  const q = useConquest()
  const { run, runSequence, pending } = useTransaction()
  const now = useNow(1000)
  const data = q.data
  const [planet, setPlanet] = useState<number | null>(null)
  const [open, setOpen] = useState(0)
  const [picked, setPicked] = useState<Set<number>>(() => new Set())
  const [mode, setMode] = useState<'move' | 'take' | 'repair' | null>(null)
  const [dest, setDest] = useState<{ planet: number; sector: number } | null>(null)
  const [view, setView] = useState<'board' | 'spent'>('board')

  const allyOf = useMemo(() => {
    const m = new Map<string, string>()
    for (const a of data?.alliances ?? []) for (const o of a.members) m.set(o, a.tag)
    return m
  }, [data])
  const myAlly = allyOf.get(account) ?? ''
  // Start on the planet with most of your divisions.
  const p = planet ?? (() => {
    const counts = PLANETS.map((_, i) => (data?.divisions ?? []).filter((d) => d.owner === account && (d.planet === i || d.toPlanet === i)).length)
    const best = counts.indexOf(Math.max(...counts))
    return best >= 0 && counts[best] > 0 ? best : 4
  })()

  const onPlanet = useMemo(() => (data?.divisions ?? []).filter((d) => d.planet === p || d.toPlanet === p), [data, p])
  const wear = useConquestWear(onPlanet.map((d) => d.owner))
  const divs: Div[] = useMemo(
    () =>
      onPlanet.map((d) => {
        const gauge = (d.atk + d.def) * 20
        const left = Math.max(0, gauge - (wear.data?.get(`${d.owner}:${d.id}`) ?? 0))
        const moving = d.state === 2
        const at = moving ? (d.toPlanet === p ? d.toSector : d.planet === p ? d.sector : null) : d.sector
        return { ...d, mine: d.owner === account, ally: allyOf.get(d.owner) ?? '', gauge, left, pct: Math.ceil((left / gauge) * 100), down: left === 0, moving, at }
      }),
    [onPlanet, wear.data, account, allyOf, p]
  )
  const sectors = useMemo(() => (data?.sectors ?? []).filter((s) => s.planet === p), [data, p])
  const sectorOf = (k: number) => sectors.find((s) => s.sector === k)
  const holderOf = (k: number) => { const s = sectorOf(k); return s?.holder ? (divs.find((d) => d.cid === s.holder) ?? null) : null }
  const team = (d: Div) => d.ally || d.owner
  const friend = (d: Div) => d.mine || (!!myAlly && d.ally === myAlly)
  const side = (d: Div) => (d.mine ? 'me' : friend(d) ? 'us' : d.ally ? 'foe' : 'solo')
  const label = (d: Div) => (d.mine ? 'You' : d.ally || d.owner)
  const minutesTo = (d: Div) => (d.arriveAt ? Math.max(0, Math.round((d.arriveAt - now) / 60000)) : 0)
  const arrived = (d: Div) => !d.moving || (d.arriveAt ?? 0) <= now
  const here = (k: number) => divs.filter((d) => !d.moving && d.at === k)
  const coming = (k: number) => divs.filter((d) => d.moving && d.at === k && d.toPlanet === p)
  const leaving = (k: number) => divs.filter((d) => d.moving && d.planet === p && d.sector === k && d.toPlanet !== p)

  /** Why a division cannot attack sector k (the spaceport is never flagged), or ''. */
  const noAttack = (d: Div, k: number | null) => {
    if (k === 0 || k === null) return ''
    if (d.down) return '0 integrity'
    const cap = SECTOR_KINDS[k].cap
    if (cap && d.cards > cap) return `${d.cards} cards, max ${cap}`
    const h = holderOf(k)
    if (h && h !== d && team(h) === team(d)) return 'allied sector'
    return ''
  }
  const fight = (att: Div, k: number) => { const h = holderOf(k); return h ? exchange(att, h, sectorOf(k)?.fort ?? 0) : { takes: true, hl: 0, al: 0, fd: 0 } }
  /** A sector pays only when joined to the spaceport by sectors of the same side. */
  const linked = (k: number) => {
    const h = holderOf(k); if (!h) return false
    const tm = team(h), seen = new Set([k]), todo = [k]
    while (todo.length) for (const o of near(todo.pop()!)) {
      if (seen.has(o)) continue
      if (o === 0) return true
      const oh = holderOf(o); if (oh && team(oh) === tm) { seen.add(o); todo.push(o) }
    }
    return false
  }
  const pay = (k: number) => { const tok = TOKEN[k]; return tok ? { amount: SECTOR_KINDS[k].shares * (data?.season.share[tok] ?? 0), tok: tok === 'NANITE' ? 'Nanites' : tok } : null }

  // ---- what needs you, per sector ----
  const needs: Need[] = useMemo(() => {
    if (!data || data.places.length) return []
    const out: Need[] = []
    for (let k = 1; k < 7; k++) {
      const h = holderOf(k)
      if (!h || !friend(h)) continue
      const beat = [...here(k), ...coming(k)].filter((d) => d !== h && !friend(d) && team(d) !== team(h) && !noAttack(d, k) && fight(d, k).takes).sort((a, b) => (a.arriveAt ?? 0) - (b.arriveAt ?? 0))
      if (!beat.length) continue
      const ours = here(k).filter((d) => d !== h && friend(d) && d.left > 0 && !(SECTOR_KINDS[k].cap && d.cards > SECTOR_KINDS[k].cap))
      const covered = beat.every((f) => ours.some((d) => exchange(d, f, 0).takes))
      out.push({ lvl: covered ? 'med' : 'crit', k, text: `${beat.length} ${beat.length === 1 ? label(beat[0]) : 'enemies'} would take it${covered ? ', yours there would retake' : ''}${arrived(beat[0]) ? '' : ` · ${fmtMin(minutesTo(beat[0]))}`}` })
    }
    for (const d of divs.filter((x) => x.mine && x.at !== null && x.at > 0 && !holderOf(x.at) && !noAttack(x, x.at))) {
      const k = d.at!
      const rivals = divs.filter((r) => !friend(r) && r.at === k && (arrived(r) || (!arrived(d) && (r.arriveAt ?? 0) < (d.arriveAt ?? 0))) && exchange(r, d, 0).takes)
      out.push({ lvl: rivals.length ? 'med' : 'crit', k, text: `free${arrived(d) ? ', you are on it' : `, you in ${fmtMin(minutesTo(d))}`}${rivals.length ? `, stronger ${label(rivals[0])} there` : ''}` })
    }
    for (const d of divs.filter((x) => x.mine && x.down)) out.push({ lvl: 'minor', k: d.at ?? 0, text: `repair${(d.at ?? 0) === 0 ? '' : ': walk to the spaceport'}` })
    return out
    // the helpers read divs and sectors
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [divs, sectors, data, Math.floor(now / 30000)])

  // ---- picking and orders ----
  const sel = divs.filter((d) => picked.has(d.cid) && d.mine)
  const toggle = (cid: number) => {
    setPicked((s) => { const x = new Set(s); if (x.has(cid)) x.delete(cid); else x.add(cid); return x })
    setMode(null)
    setDest(null)
  }
  const still = sel.length > 0 && sel.every((d) => !d.moving && d.planet === p && [0, 1, 5].includes(d.state))
  const fromSectors = new Set(sel.map((d) => d.sector))
  const reach = mode === 'move' && still ? [0, 1, 2, 3, 4, 5, 6].filter((k) => sel.every((d) => near(d.sector).includes(k))) : []
  const canJump = mode === 'move' && still && fromSectors.size === 1 && fromSectors.has(0)
  const one = still && fromSectors.size === 1 ? sel[0].sector : null
  const canTake = sel.length === 1 && one !== null && one > 0 && holderOf(one) !== sel[0] && !noAttack(sel[0], one)
  const atPort = still && sel.every((d) => d.sector === 0 && d.state === 0)
  const worn = sel.reduce((t, d) => t + (d.gauge - d.left), 0)
  const busy = !!pending && pending.startsWith('conq')
  const done = () => {
    setPicked(new Set())
    setMode(null)
    setDest(null)
    void queryClient.invalidateQueries({ queryKey: ['conquest'] })
    void queryClient.invalidateQueries({ queryKey: ['conquest-wear'] })
  }
  async function send() {
    if (!data || spectating) return
    const sid = data.season.id
    let ok = false
    if (mode === 'move' && dest) {
      const where = dest.planet === p ? PLANETS[p].sectors[dest.sector] : `${PLANETS[dest.planet].name}'s spaceport`
      ok = sel.length === 1
        ? await run((a, pm) => [conqMove(a, pm, sid, sel[0].cid, dest.planet, dest.sector)], `On the way to ${where}`, 'conq-move')
        : (await runSequence(sel.map((d) => ({ build: (a: string, pm: string) => [conqMove(a, pm, sid, d.cid, dest.planet, dest.sector)], success: `On the way to ${where}` })), 'conq-move', `Moving ${sel.length} to ${where}`)) === sel.length
    } else if (mode === 'take' && canTake) {
      ok = await run((a, pm) => [conqAttack(a, pm, sid, sel[0].cid)], holderOf(one!) ? `Attack on ${PLANETS[p].sectors[one!]} ordered: fought in a minute` : `${PLANETS[p].sectors[one!]} taken`, 'conq-attack')
    } else if (mode === 'repair' && atPort) {
      const list = sel.filter((d) => d.left < d.gauge)
      ok = await run((a, pm) => list.map((d) => conqRepair(a, pm, sid, d.cid, (d.gauge - d.left) * 5)), `${list.length} repaired`, 'conq-repair')
    }
    if (ok) done()
  }

  // ---- payout clock ----
  const t = new Date(now)
  const hourNow = t.getUTCHours() + t.getUTCMinutes() / 60 + t.getUTCSeconds() / 3600
  const nextH = PAYOUT_HOURS_UTC.find((h) => h > hourNow) ?? PAYOUT_HOURS_UTC[0] + 24
  const toPay = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate(), nextH) - now
  const mineHeld = sectors.filter((s) => s.sector > 0 && holderOf(s.sector)?.mine && linked(s.sector))

  if (q.isLoading) return <section className="cq"><p className="cq__note">Reading the season from conq.pdef…</p></section>
  if (!data) return <section className="cq"><p className="cq__note">No Conquest season is running.</p></section>

  const tile = (k: number, cls: string) => {
    const sec = sectorOf(k), h = holderOf(k), kind = SECTOR_KINDS[k]
    const mine = needs.filter((x) => x.k === k)
    const worst = mine.length ? mine.reduce<Lvl>((w, a) => (RANK[a.lvl] < RANK[w] ? a.lvl : w), 'minor') : null
    const list = [...here(k).filter((d) => d !== h).sort((a, b) => b.atk - a.atk), ...coming(k).sort((a, b) => (a.arriveAt ?? 0) - (b.arriveAt ?? 0)), ...leaving(k)]
    const pr = pay(k)
    const target = reach.includes(k)
    return (
      <div key={k} className={`cq__tile ${cls} ${h ? `held-${side(h)}` : ''} ${open === k ? 'is-open' : ''} ${target ? 'is-target' : ''}`}>
        {worst && <span className={`cq__badge ${worst}`} title={mine.map((x) => x.text).join(' · ')}>{mine.length}</span>}
        <button type="button" className="cq__th" onClick={() => setOpen(k)} aria-expanded={open === k}>
          <b>{PLANETS[p].sectors[k]}</b>
          <small>{kind.kind}{kind.cap ? ` · max ${kind.cap} cards` : ''}</small>
        </button>
        <span className="cq__pay">
          {pr ? <>per payout <b className="num">{formatNumber(pr.amount, 2)} {pr.tok}</b> · {kind.shares * data.ptsShare} pts{h && (linked(k) ? <em className="ok"> pays</em> : <em className="cut"> cut</em>)}</> : 'repairs · orbital jumps'}
        </span>
        {target && (
          <button type="button" className={`cq__moveto ${dest?.planet === p && dest.sector === k ? 'is-on' : ''}`} onClick={() => setDest({ planet: p, sector: k })}>
            Move here · {fmtMin(Math.max(...sel.map((d) => roadMinutes(d.move))))} · {sel.length} DEF
          </button>
        )}
        {h ? (
          <Holder d={h} fort={sec?.fort ?? 0} side={side(h)} label={label(h)} picked={picked.has(h.cid)} onPick={h.mine ? () => toggle(h.cid) : undefined} />
        ) : k > 0 ? (
          <span className="cq__empty">Nobody holds it</span>
        ) : null}
        {list.length > 0 && (
          <span className="cq__stk">
            {list.map((d) => {
              const out = d.moving && d.toPlanet !== p
              const why = out ? '' : noAttack(d, d.at)
              const body = (
                <>
                  <b>{label(d)}</b>
                  <small className="num">{n0(d.atk)} / {n0(d.def)}</small>
                  {d.moving && <small className="num cq__eta">→ {out ? `${PLANETS[d.toPlanet].name} · ` : ''}{fmtMin(minutesTo(d))}</small>}
                  {why && <small className="cq__why">no attack: {why}</small>}
                  {d.down && <i className="cq__z">0</i>}
                </>
              )
              const c = `cq__tok ${side(d)} ${d.moving ? 'moving' : ''} ${why ? 'off' : ''} ${d.down ? 'nil' : ''} ${picked.has(d.cid) ? 'picked' : ''}`
              return d.mine ? (
                <button key={d.cid} type="button" className={c} aria-pressed={picked.has(d.cid)} onClick={() => toggle(d.cid)}>{body}</button>
              ) : (
                <span key={d.cid} className={c}>{body}</span>
              )
            })}
          </span>
        )}
      </div>
    )
  }

  const openList = (() => {
    const h = holderOf(open)
    const rank = { me: 0, us: 1, foe: 2, solo: 3 } as Record<string, number>
    const ord = (a: Div, b: Div) => rank[side(a)] - rank[side(b)] || a.cid - b.cid
    return [['Holding', h ? [h] : []], ['On the sector', here(open).filter((d) => d !== h).sort(ord)], ['On the way', coming(open).sort((a, b) => (a.arriveAt ?? 0) - (b.arriveAt ?? 0))], ['Leaving', leaving(open)]] as [string, Div[]][]
  })()

  if (data.places.length && view === 'board') return <ConquestChart data={data} account={account} spectating={spectating} onSpent={() => setView('spent')} />

  return (
    <section className="cq">
      <nav className="cq__views" aria-label="Conquest views">
        <button type="button" className={view === 'board' ? 'is-on' : ''} aria-pressed={view === 'board'} onClick={() => setView('board')}>Board</button>
        <button type="button" className={view === 'spent' ? 'is-on' : ''} aria-pressed={view === 'spent'} onClick={() => setView('spent')}>Spent &amp; earned</button>
      </nav>
      {view === 'spent' ? <Spent data={data} account={account} /> : (<>
      <header className="cq__top">
        <nav className="cq__planets" aria-label="Planets">
          {PLANETS.map((pl, i) => {
            const mine = (data.divisions ?? []).filter((d) => d.owner === account && (d.planet === i || (d.state === 2 && d.toPlanet === i))).length
            return (
              <button key={pl.key} type="button" className={i === p ? 'is-on' : ''} onClick={() => { setPlanet(i); setOpen(0); setPicked(new Set()); setMode(null); setDest(null) }}>
                {pl.name}
                {mine > 0 && <small className="num">{mine}</small>}
              </button>
            )
          })}
        </nav>
        <div className="cq__clock num" aria-live="off">
          <small>Next payout · {String(nextH % 24).padStart(2, '0')}:00 UTC</small>
          <b>{Math.floor(toPay / 3600000)} h {String(Math.floor((toPay % 3600000) / 60000)).padStart(2, '0')} m {String(Math.floor((toPay % 60000) / 1000)).padStart(2, '0')} s</b>
          <span>{mineHeld.length ? `Yours here: ${mineHeld.map((s) => { const x = pay(s.sector)!; return `${formatNumber(x.amount, 2)} ${x.tok}` }).join(' + ')}` : 'None of your sectors here pays'}</span>
        </div>
      </header>

      <div className="cq__board">
        {tile(0, 'at-port')}
        {tile(1, 'at-n1')}
        {tile(4, 'at-n2')}
        {tile(3, 'at-c1')}
        {tile(2, 'at-s1')}
        {tile(5, 'at-s2')}
        {tile(6, 'at-cap')}
      </div>

      <div className="cq__box cq__list">
        <h3>
          {PLANETS[p].sectors[open]} <small>{SECTOR_KINDS[open].kind}</small>
        </h3>
        <table className="cq__table">
          <thead>
            <tr><th /><th>Side</th><th>Status</th><th className="r">ATK / DEF</th><th className="r">Cards</th><th>Integrity</th></tr>
          </thead>
          <tbody>
            {openList.filter(([, l]) => l.length).map(([g, l]) => [
              <tr key={g} className="grp"><td colSpan={6}>{g} · {l.length}</td></tr>,
              ...l.map((d) => {
                const why = g === 'Holding' || (d.moving && d.toPlanet !== p) ? '' : noAttack(d, d.at)
                return (
                  <tr key={d.cid} className={`${d.mine ? 'me' : ''} ${picked.has(d.cid) ? 'sel' : ''} ${d.moving ? 'moving' : ''} ${why ? 'off' : ''}`}>
                    <td>{d.mine && <input type="checkbox" className="cq__pick" checked={picked.has(d.cid)} onChange={() => toggle(d.cid)} aria-label="Pick this division" />}</td>
                    <td><span className={`cq__tag ${side(d)}`}>{label(d)}</span>{g === 'Holding' && <span className="cq__holds">HOLDS</span>}</td>
                    <td>
                      {d.moving ? (d.toPlanet !== p ? `To ${PLANETS[d.toPlanet].name}` : d.planet !== p ? `From ${PLANETS[d.planet].name}` : `From ${PLANETS[p].sectors[d.sector]}`) : g === 'Holding' ? 'Holding' : d.state === 0 ? 'At the spaceport' : 'Standing'}
                      {d.moving && <small className="num"> · {fmtMin(minutesTo(d))}</small>}
                      {why && <span className="cq__whyrow">cannot attack here: {why}</span>}
                    </td>
                    <td className="r num"><span className="a">{n0(d.atk)}</span> / <span className="d">{n0(d.def)}</span></td>
                    <td className="r num">{d.cards}</td>
                    <td className="num"><Meter pct={d.pct} /> {d.pct} %{d.down && <span className="cq__zero">0</span>}</td>
                  </tr>
                )
              })
            ])}
            {openList.every(([, l]) => !l.length) && <tr><td colSpan={6} className="cq__note">Nobody here or on the way.</td></tr>}
          </tbody>
        </table>
      </div>

      <details className="cq__legend">
        <summary>Legend</summary>
        <div>
          <span><span className="cq__tag me">You</span> <span className="cq__tag us">ally</span> <span className="cq__tag foe">enemy</span> a division; tap yours to pick</span>
          <span>dashed: on the way</span><span>striped: cannot attack there</span>
          <span><i className="cq__badge crit">1</i> critical <i className="cq__badge med">1</i> medium <i className="cq__badge minor">1</i> minor</span>
        </div>
      </details>

      <div className="cq__dock" aria-live="polite">
        {!sel.length ? (
          <div className="row"><b>Nothing picked</b><small>Tap your gold tokens on the map, then choose an order.</small></div>
        ) : (
          <>
            <div className="row">
              <b className="num">{sel.length} picked</b>
              <small className="num">{n0(sel.reduce((s, d) => s + d.atk, 0))} ATK · {n0(sel.reduce((s, d) => s + d.def, 0))} DEF</small>
              <span className="sp" />
              <button type="button" className={`cq__btn ${mode === 'move' ? 'is-on' : ''}`} disabled={!still} title={still ? undefined : 'Some are on the way or busy'} onClick={() => { setMode(mode === 'move' ? null : 'move'); setDest(null) }}>Move</button>
              <button type="button" className={`cq__btn ${mode === 'take' ? 'is-on' : ''}`} disabled={!canTake} title={canTake ? undefined : 'Pick one division standing on a sector it can attack'} onClick={() => setMode(mode === 'take' ? null : 'take')}>Take sector</button>
              <button type="button" className={`cq__btn ${mode === 'repair' ? 'is-on' : ''}`} disabled={!atPort || worn <= 0} title={atPort ? undefined : 'Repairs happen at the spaceport only'} onClick={() => setMode(mode === 'repair' ? null : 'repair')}>Repair</button>
              <button type="button" className="cq__btn" onClick={() => { setPicked(new Set()); setMode(null); setDest(null) }}>Clear</button>
            </div>
            {mode && (
              <div className="cq__plan num">
                {mode === 'move' && (
                  <>
                    <span>{dest ? `Move ${sel.length} to ${dest.planet === p ? PLANETS[p].sectors[dest.sector] : `${PLANETS[dest.planet].name}'s spaceport`}: arrives in ${fmtMin(dest.planet === p ? Math.max(...sel.map((d) => roadMinutes(d.move))) : JUMP_MINUTES)} · ${sel.length} DEF from the in-game balance.` : 'Pick a green sector on the map.'}</span>
                    {canJump && (
                      <span className="cq__jumps">
                        Orbital jump (24 h):
                        {PLANETS.map((pl, i) => i !== p && (
                          <button key={pl.key} type="button" className={`cq__btn sm ${dest?.planet === i ? 'is-on' : ''}`} onClick={() => setDest({ planet: i, sector: 0 })}>{pl.name}</button>
                        ))}
                      </span>
                    )}
                  </>
                )}
                {mode === 'take' && canTake && (() => {
                  const f = fight(sel[0], one!)
                  return holderOf(one!) ? <span className={f.takes ? 'w' : 'l'}>{f.takes ? 'Takes it' : 'Fails'}: holder −{n0(f.hl)}, yours −{n0(f.al)}{!f.takes && sel[0].atk <= f.fd ? ` (ATK ${n0(sel[0].atk)} not above DEF ${n0(f.fd)})` : ''}. Fought a minute after the order.</span> : <span className="w">Empty: yours at once, no fight.</span>
                })()}
                {mode === 'repair' && <span>Repair {sel.length}: {n0(worn)} wear = {formatNumber(worn / 200, 2)} Nanites from your stock, back to 100 %.</span>}
                {(mode !== 'move' || dest) && (
                  <button type="button" className="cq__btn go" disabled={spectating || busy} title={spectating ? 'Read-only: not your account' : undefined} onClick={() => void send()}>
                    {busy ? 'Signing…' : 'Send order'}
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </div>
      </>)}
    </section>
  )
}

const EARN = [['WAX', 'WAX', 2], ['TLM', 'TLM', 2], ['NANITE', 'Nanites', 0]] as const
type SpendSort = 'net' | 'def' | 'nan' | 'WAX' | 'TLM' | 'NANITE'

/** Today's rates into TLM: WAX and DEF from the Alcor pools, Nanites at the cheapest refinery listing. */
interface Rates { wax: number; def: number; nanite: number; waxPerNanite: number }
function useRates(): Rates | null {
  const pools = useSwapPools().data
  const { price } = useNanitePrice()
  if (!pools || !price) return null
  const waxPer = (pool: Pool, sym: string) => (pool.a.symbol === sym ? midPrice(pool) : 1 / midPrice(pool))
  const wax = 1 / waxPer(pools.tlm, 'TLM')
  const def = pools.tlmdef.a.symbol === 'DEF' ? midPrice(pools.tlmdef) : 1 / midPrice(pools.tlmdef)
  return { wax, def, nanite: price.waxPerNanite * wax, waxPerNanite: price.waxPerNanite }
}

/** Per player this season: DEF and Nanites paid in against what it earned (claimed or not), all in TLM at today's rates. */
function Spent({ data, account }: { data: CqData; account: string }) {
  const q = useConquestSpend(data.season)
  const r8 = useRates()
  const [sort, setSort] = useState<SpendSort>('net')
  const tagOf = new Map<string, string>()
  for (const a of data.alliances) for (const o of a.members) tagOf.set(o, a.tag)
  const mine = tagOf.get(account) ?? ''
  const side = (o: string) => (o === account ? 'me' : mine && tagOf.get(o) === mine ? 'us' : tagOf.get(o) ? 'foe' : 'solo')
  const earnedTlm = (r: CqSpend) => (r8 ? (r.earned?.TLM ?? 0) + (r.earned?.WAX ?? 0) * r8.wax + (r.earned?.NANITE ?? 0) * r8.nanite : 0)
  const spentTlm = (r: CqSpend) => (r8 ? r.total * r8.def + (r.repairNanites ?? 0) * r8.nanite : 0)
  const net = (r: CqSpend) => earnedTlm(r) - spentTlm(r)
  const val = (r: CqSpend, k: SpendSort) => (k === 'net' ? net(r) : k === 'def' ? r.total : k === 'nan' ? (r.repairNanites ?? 0) : (r.earned?.[k] ?? 0))
  const rows = [...(q.data ?? [])].sort((x, y) => val(y, sort) - val(x, sort) || x.owner.localeCompare(y.owner))
  const sum = (k: SpendSort) => rows.reduce((t, r) => t + val(r, k), 0)
  const parts = (r: CqSpend) => (['enroll', 'move', 'fort', 'ally'] as const).filter((k) => r.by[k]).map((k) => `${n0(r.by[k])} ${{ enroll: 'enrol', move: 'moves', fort: 'forts', ally: 'alliance' }[k]}`).join(' · ')
  const signed = (v: number) => `${v >= 0 ? '+' : '−'}${n0(Math.abs(v))}`
  const head = (k: SpendSort, text: string) => (
    <th className="r" aria-sort={sort === k ? 'descending' : 'none'}>
      <button type="button" className={`cq__sort ${sort === k ? 'is-on' : ''}`} onClick={() => setSort(k)}>{text}{sort === k ? ' ↓' : ''}</button>
    </th>
  )
  if (q.isLoading) return <p className="cq__note">Reading the season's payments and repairs…</p>
  if (q.isError) return <p className="cq__note">History nodes did not answer. It tries again in a few minutes.</p>
  const total = sum('net')
  return (
    <div className="cq__box cq__spent">
      <div className="cq__spenthead num">
        <span><small>Season {data.season.id} · all players, in TLM</small><b className={total >= 0 ? 'cq__plus' : 'cq__minus'}>{r8 ? `${signed(total)} TLM` : '…'}</b></span>
        <span><small>spent</small><b>{n0(sum('def'))} DEF · {formatNumber(sum('nan'), 1)} Nanites</b></span>
        <span><small>earned</small><b>{EARN.map(([k, name, dp]) => `${formatNumber(sum(k), dp)} ${name}`).join(' · ')}</b></span>
      </div>
      <div className="cq__scroll">
        <table className="cq__table cq__spendtab">
          <thead>
            <tr>
              <th className="r">#</th><th>Player</th>{head('net', 'Profit (TLM)')}
              {head('def', 'DEF spent')}{head('nan', 'Nanites spent')}
              {EARN.map(([k, name]) => <Fragment key={k}>{head(k, `${name} earned`)}</Fragment>)}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const n = net(r)
              return (
                <tr key={r.owner} className={r.owner === account ? 'me' : ''}>
                  <td className="r num">{i + 1}</td>
                  <td><span className={`cq__tag ${side(r.owner)}`}>{tagOf.get(r.owner) ?? '–'}</span> {r.owner}</td>
                  <td className="r num">
                    {r8 ? <b className={n >= 0 ? 'cq__plus' : 'cq__minus'}>{signed(n)}</b> : '…'}
                    {r8 && <small className="cq__sub">{n0(earnedTlm(r))} in · {n0(spentTlm(r))} out</small>}
                  </td>
                  <td className="r num">{r.total ? n0(r.total) : <span className="cq__nil">–</span>}{r.total > 0 && <small className="cq__sub">{parts(r)}</small>}</td>
                  <td className="r num">{r.repairNanites ? formatNumber(r.repairNanites, 1) : <span className="cq__nil">–</span>}{r.repairs > 0 && <small className="cq__sub">{r.repairs} {r.repairs === 1 ? 'repair' : 'repairs'}</small>}</td>
                  {EARN.map(([k, , dp]) => {
                    const e = r.earned?.[k] ?? 0, open = r.unclaimed?.[k] ?? 0
                    return (
                      <td key={k} className="r num">
                        {e ? formatNumber(e, dp) : <span className="cq__nil">–</span>}
                        {open > 0 && <small className="cq__sub cq__open">{open >= e ? 'all unclaimed' : `${formatNumber(open, dp)} unclaimed`}</small>}
                      </td>
                    )
                  })}
                </tr>
              )
            })}
            {!rows.length && <tr><td colSpan={8} className="cq__note">Nobody has paid or earned anything yet this season.</td></tr>}
          </tbody>
        </table>
      </div>
      <p className="cq__foot num">
        Profit = everything earned this season, claimed or not, minus the DEF and Nanites paid in, all in TLM at today's rates
        {r8 && <>: 1 WAX = {formatNumber(r8.wax, 2)} TLM and 1 DEF = {formatNumber(r8.def, 3)} TLM on Alcor; 1 Nanite = {formatNumber(r8.waxPerNanite, 3)} WAX at the cheapest refinery listing, so {formatNumber(r8.nanite, 2)} TLM</>}.
        {' '}Nanites spent counts repairs of Conquest divisions only, not of mission divisions.
      </p>
    </div>
  )
}

function Meter({ pct }: { pct: number }) {
  return (
    <span className="cq__meter">
      <i className={pct < 34 ? 'low' : pct < 67 ? 'mid' : ''} style={{ width: `${pct}%` }} />
    </span>
  )
}

function Holder({ d, fort, side, label, picked, onPick }: { d: Div; fort: number; side: string; label: string; picked: boolean; onPick?: () => void }) {
  const fd = Math.floor(d.def * (1 + 0.1 * fort))
  const inner = (
    <>
      <span className="lbl">HOLDS<span>{label}</span></span>
      <b className="num">{n0(d.atk)} / {n0(fd)}{fort ? ` · fort ${fort}` : ''}</b>
      <small className="num"><Meter pct={d.pct} /> {d.pct} %{d.down && <span className="cq__zero">0</span>}</small>
    </>
  )
  const c = `cq__hold ${side} ${d.down ? 'nil' : ''} ${picked ? 'picked' : ''}`
  return onPick ? <button type="button" className={c} aria-pressed={picked} onClick={onPick}>{inner}</button> : <span className={c}>{inner}</span>
}

export default Conquest
