import { useQuery, type UseQueryResult } from '@tanstack/react-query'

import { CONTRACTS } from '@/chain/config'
import { getActions } from '@/chain/history'
import { getRows } from '@/chain/rpc'

/*
 * Conquest (conq.pdef): a season-long fight over six planets of seven sectors each. The season's
 * tables are scoped by the season number (as an account name: season 2 is "............2").
 * Integrity is the nanites wear gauge: (ATK + DEF) × 20 less the division's wear (nanites.pdef).
 *
 * Every planet has the same seven sectors and roads: a spaceport, outposts A1 and A2, a crossroads,
 * mines M1 and M2 and a capital; A1 leads to M1, A2 to M2, the crossroads and both mines to the
 * capital. Spaceports link to each other by orbital jumps.
 */

export const PLANETS = [
  { key: 'naron', name: 'Naron', sectors: ['Port Jaffa', 'North Gate', 'Ridge Post', 'The Switch', 'Deep Cut 4', 'Silt Pit', 'Ariel Hook'] },
  { key: 'kavian', name: 'Kavian', sectors: ['Egressus', 'Bunker One', 'Pod Row', 'Rail Bridge', 'Smelt Pit', 'Sunken Shaft', 'The Citadel'] },
  { key: 'eyeke', name: 'Eyeke', sectors: ['Charter Dock', 'Block Nine', 'Dome Seven', 'Quota Hub', 'Bitter Pit', 'Reed Claim', 'Crown Lift'] },
  { key: 'veles', name: 'Veles', sectors: ['Harbor Bar', 'Dry Dock', 'Buoy Four', 'The Channel', 'Trench Rig', 'Abyss Drill', 'Navalia Magna'] },
  { key: 'magor', name: 'Magor', sectors: ['Ash Landing', 'Tube Gate', 'Vent Watch', 'Union Hub', 'Slag Cut', 'Core Bore #2', 'Obsidian'] },
  { key: 'neri', name: 'Neri', sectors: ['Nexus', 'Wall Post', 'Pylon Six', 'Dry Walk', 'Gas Pit', 'Peat Slip', 'Keel Yard'] }
]

/** The seven kinds of sector, by number: card cap and how many payout shares (points are 4 a share). */
export const SECTOR_KINDS = [
  { kind: 'Spaceport', cap: 0, shares: 0 },
  { kind: 'Outpost A1', cap: 10, shares: 1 },
  { kind: 'Outpost A2', cap: 10, shares: 1 },
  { kind: 'Crossroads', cap: 20, shares: 2 },
  { kind: 'Mine M1', cap: 20, shares: 2 },
  { kind: 'Mine M2', cap: 20, shares: 2 },
  { kind: 'Capital', cap: 40, shares: 5 }
]
export const ROADS: [number, number][] = [[0, 1], [0, 2], [0, 3], [1, 4], [2, 5], [3, 6], [4, 6], [5, 6]]
export const PAYOUT_HOURS_UTC = [2, 8, 14, 20]

/** An unsigned number as an account name, the way the chain spells table scopes. */
export function scopeOf(n: number): string {
  const map = '.12345abcdefghijklmnopqrstuvwxyz'
  let v = BigInt(n)
  const out: string[] = []
  for (let i = 0; i < 13; i++) {
    const bits = i === 0 ? 4n : 5n
    out.unshift(map[Number(v & ((1n << bits) - 1n))])
    v >>= bits
  }
  return out.join('').replace(/\.+$/, '')
}

const t = (s: string) => (s.startsWith('1970') ? null : Date.parse(s + 'Z'))
const asset = (a: string) => { const [v, sym] = a.split(' '); return { amount: Number(v), symbol: sym } }

export interface CqSeason {
  id: number
  /** 0 draft, 1 enrolling, 2 running, 3 closed. */
  status: number
  /** A payout is being worked through on chain (tick_phase not 0): orders are refused until it ends. */
  ticking: boolean
  /** When the fighting starts (ms). */
  opensAt: number
  day: number
  /** When the season was opened (ms): its spending starts here. */
  startAt: number
  endAt: number
  /** DEF the season has burned so far, by the contract's own count. */
  burned: number
  /** What one payout share is worth, per token (TLM, NANITE, WAX). */
  share: Record<string, number>
  /** Seasons on the 40-place boards price a share per planet: index by planet, then token. */
  shareByPlanet: Record<string, number>[] | null
}
/**
 * One place of a 40-place board (season 3 on). Each planet has 40 places in seven halls: the hall
 * numbers are the old seven sectors (0 spaceport, 1-2 outposts, 3 crossroads, 4-5 mines, 6 capital),
 * and one place of each hall is its seat (more shares, more cards). x/y are on a 1530 × 1040 chart.
 */
export interface CqPlace {
  planet: number
  id: number
  hall: number
  seat: boolean
  shares: number
  cap: number
  x: number
  y: number
  steps: number[]
}
export interface CqSector {
  planet: number
  sector: number
  holder: number | null
  owner: string
  fort: number
  streak: number
  united: boolean
}
export interface CqDivision {
  cid: number
  owner: string
  id: number
  atk: number
  def: number
  move: number
  cards: number
  /** 0 at a spaceport, 1 holding, 2 on the way, 5 standing on a sector it does not hold; other values are busy (a fight). */
  state: number
  planet: number
  sector: number
  toPlanet: number
  toSector: number
  arriveAt: number | null
  /** When its fight is due to be resolved (ms), null when it has none. */
  resolveAt: number | null
}
export interface CqAlliance {
  id: number
  tag: string
  name: string
  members: string[]
}
export interface Conquest {
  season: CqSeason
  sectors: CqSector[]
  divisions: CqDivision[]
  alliances: CqAlliance[]
  /** The 40-place boards, when the contract has them (empty on the old seven-sector boards). */
  places: CqPlace[]
  /** Which token each hall pays (index into TLM, NANITE, WAX). */
  hallToken: number[]
  /** Points per payout share, and the cards over which nobody may attack a sector, by sector number. */
  ptsShare: number
}

async function fetchConquest(): Promise<Conquest | null> {
  const code = CONTRACTS.CONQUEST
  const [seasons, config] = await Promise.all([
    getRows<{ season_id: number; status: number; day: number; tick_phase?: number; start_at: string; created_at: string; end_at: string; burned_def: string; share_value: string[] }>({ code, scope: code, table: 'seasons' }),
    getRows<{ pts_share: number; sector_token: number[] }>({ code, scope: code, table: 'config', limit: 1 })
  ])
  const placeRows = await getRows<{ continent: number; id: number; hall: number; seat: number; shares: number; max_cards: number; x: number; y: number; steps: number[] }>({ code, scope: code, table: 'places', limit: 1000 }).catch(() => [])
  // The running season (status 2), else the newest that is not closed (enrolling), else the latest.
  const byNew = [...seasons].sort((a, b) => Number(b.season_id) - Number(a.season_id))
  const s = byNew.find((x) => Number(x.status) === 2) ?? byNew.find((x) => Number(x.status) !== 3) ?? byNew[0]
  if (!s) return null
  const id = Number(s.season_id), scope = scopeOf(id)
  const [sectors, divisions, alliances] = await Promise.all([
    getRows<{ key: number; occupant: number; owner: string; fort: number; streak: number; united: number }>({ code, scope, table: 'sectors' }),
    getRows<Record<string, string | number>>({ code, scope, table: 'cdivisions' }),
    getRows<{ alliance_id: number; tag: string; ally_name: string; members: string[] }>({ code, scope, table: 'alliances' })
  ])
  const places: CqPlace[] = placeRows.map((p) => ({ planet: Number(p.continent), id: Number(p.id), hall: Number(p.hall), seat: !!Number(p.seat), shares: Number(p.shares), cap: Number(p.max_cards), x: Number(p.x), y: Number(p.y), steps: p.steps.map(Number) }))
  const divs = divisions.map((d) => ({
    cid: Number(d.cid), owner: String(d.owner), id: Number(d.division_id), atk: Number(d.atk), def: Number(d.def), move: Number(d.move), cards: Number(d.cards),
    state: Number(d.state), planet: Number(d.continent), sector: Number(d.sector), toPlanet: Number(d.to_continent), toSector: Number(d.to_sector), arriveAt: t(String(d.arrive_at)), resolveAt: d.resolve_at ? t(String(d.resolve_at)) : null
  }))
  // Share values: one per token, or one per token and planet on the 40-place seasons (planet-major).
  const shares = s.share_value.map(asset)
  const shareByPlanet = shares.length >= 18 ? PLANETS.map((_, i) => Object.fromEntries(shares.slice(i * 3, i * 3 + 3).map((a) => [a.symbol, a.amount]))) : null
  // Where a sector is: on the 40-place boards, read from the division holding it (the key packs the
  // planet and the place; the occupant says it plainly), else the old key planet × 8 + sector.
  const where = (key: number, occupant: number) => {
    const d = places.length ? divs.find((x) => x.cid === occupant) : undefined
    return d ? { planet: d.planet, sector: d.sector } : places.length ? { planet: Math.floor(key / 64), sector: key % 64 } : { planet: Math.floor(key / 8), sector: key % 8 }
  }
  return {
    season: { id, status: Number(s.status), ticking: Number(s.tick_phase ?? 0) !== 0, opensAt: t(s.start_at) ?? 0, day: Number(s.day), startAt: t(s.created_at) ?? 0, burned: parseFloat(String(s.burned_def)) || 0, endAt: t(s.end_at) ?? 0, share: Object.fromEntries(shares.slice(0, 3).map((a) => [a.symbol, a.amount])), shareByPlanet },
    sectors: sectors.map((x) => ({ ...where(Number(x.key), Number(x.occupant)), holder: Number(x.occupant) || null, owner: x.owner, fort: Number(x.fort), streak: Number(x.streak), united: !!Number(x.united) })),
    divisions: divs,
    places,
    hallToken: (config[0]?.sector_token ?? [0, 0, 0, 0, 1, 1, 2]).map(Number),
    alliances: alliances.map((a) => ({ id: Number(a.alliance_id), tag: a.tag, name: a.ally_name, members: a.members })),
    ptsShare: Number(config[0]?.pts_share ?? 4)
  }
}

/** The running season's map, read again every 30 s. */
export function useConquest(): UseQueryResult<Conquest | null> {
  return useQuery({ queryKey: ['conquest'], queryFn: fetchConquest, staleTime: 20_000, refetchInterval: 30_000 })
}

/** The wear of these owners' divisions (nanites.pdef integrity), keyed "owner:division". */
export function useConquestWear(owners: string[]): UseQueryResult<Map<string, number>> {
  const list = [...new Set(owners)].sort()
  return useQuery({
    queryKey: ['conquest-wear', list.join(',')],
    enabled: list.length > 0,
    staleTime: 20_000,
    refetchInterval: 30_000,
    queryFn: async () => {
      const all = await Promise.all(
        list.map((o) =>
          getRows<{ division_id: number; worn: number }>({ code: CONTRACTS.NANITES, scope: o, table: 'integrity' })
            .then((rows) => rows.map((r) => [`${o}:${Number(r.division_id)}`, Number(r.worn)] as const))
            .catch(() => [] as (readonly [string, number])[])
        )
      )
      return new Map(all.flat())
    }
  })
}

export type SpendKind = 'enroll' | 'move' | 'fort' | 'ally'
export interface CqSpend {
  owner: string
  total: number
  by: Record<SpendKind, number>
  /** How many orders it paid for, per kind. */
  count: Record<SpendKind, number>
  /** Earned this season, claimed or not, and the part still unclaimed: TLM, NANITE, WAX. */
  earned: Record<string, number>
  unclaimed: Record<string, number>
  /** Nanites spent repairing divisions enrolled in Conquest (repairs of mission divisions not counted), and how many repairs. */
  repairNanites: number
  repairs: number
}

/**
 * DEF each player spent in this season. Every Conquest fee is paid from the in-game balance through
 * core.pdef::spendbal to conq.pdef, with the memo "<kind>:<season>" (enroll, move, fort, ally); summed
 * they match the season's burned_def.
 */
async function fetchSpend(seasonId: number, startAt: number): Promise<CqSpend[]> {
  // What each commander earned (claimed or not) and still has to claim, by the contract's own count.
  const commanders = await getRows<{ owner: string; earned: string[]; claimable: string[] }>({ code: CONTRACTS.CONQUEST, scope: scopeOf(seasonId), table: 'commanders', limit: 1000 })
  const byToken = (list: string[]) => Object.fromEntries(list.map((v) => { const a = asset(v); return [a.symbol, a.amount] }))
  const after = new Date(startAt - 60_000).toISOString()
  // Conquest repairs: conq.pdef::repair calls nanites.pdef::restorefor, then logrestore logs what was
  // really charged. Mission repairs go through restore and never through restorefor, so matching the
  // logs to restorefor (same transaction, owner and division) keeps only the Conquest ones.
  const [acts, fors, logs] = await Promise.all([
    getActions('core.pdef', { filter: 'core.pdef:spendbal', after }, 60),
    getActions(CONTRACTS.NANITES, { filter: `${CONTRACTS.NANITES}:restorefor`, after }, 20),
    getActions(CONTRACTS.NANITES, { filter: `${CONTRACTS.NANITES}:logrestore`, after }, 60)
  ])
  const keyOf = (trx: string, d: Record<string, unknown>) => `${trx}:${String(d.owner)}:${String(d.division_id)}`
  const conquestRepairs = new Set(fors.map((a) => keyOf(a.trx_id, a.act.data)))
  const per = new Map<string, CqSpend>()
  for (const a of acts) {
    const d = a.act.data as { owner?: string; quantity?: string; recipient?: string; memo?: string }
    if (d.recipient !== CONTRACTS.CONQUEST || !d.owner) continue
    const [kind, sid] = String(d.memo ?? '').split(':')
    if (Number(sid) !== seasonId) continue
    const k = (['enroll', 'move', 'fort', 'ally'].includes(kind) ? kind : 'move') as SpendKind
    const amt = parseFloat(String(d.quantity)) || 0
    const p = per.get(d.owner) ?? blank(d.owner)
    p.total += amt
    p.by[k] += amt
    p.count[k]++
    per.set(d.owner, p)
  }
  for (const a of logs) {
    const d = a.act.data as { owner?: string; amount?: string | number }
    if (!d.owner || !conquestRepairs.has(keyOf(a.trx_id, a.act.data))) continue
    const p = per.get(d.owner) ?? blank(d.owner)
    p.repairNanites += Number(d.amount) / 1000
    p.repairs++
    per.set(d.owner, p)
  }
  for (const c of commanders) {
    const p = per.get(c.owner) ?? blank(c.owner)
    p.earned = byToken(c.earned)
    p.unclaimed = byToken(c.claimable)
    per.set(c.owner, p)
  }
  return [...per.values()].sort((a, b) => b.total - a.total || a.owner.localeCompare(b.owner))
}

const blank = (owner: string): CqSpend => ({ owner, total: 0, by: { enroll: 0, move: 0, fort: 0, ally: 0 }, count: { enroll: 0, move: 0, fort: 0, ally: 0 }, earned: {}, unclaimed: {}, repairNanites: 0, repairs: 0 })

/** Read again every 5 minutes while the page is open. */
export function useConquestSpend(season: CqSeason | undefined): UseQueryResult<CqSpend[]> {
  return useQuery({
    queryKey: ['conquest-spend', 3, season?.id],
    enabled: !!season?.startAt,
    staleTime: 2 * 60_000,
    refetchInterval: 5 * 60_000,
    queryFn: () => fetchSpend(season!.id, season!.startAt)
  })
}

export interface CqMe {
  /** May this account enrol: the entry gate is 0 nobody, 1 testers only, 2 everyone. */
  allowed: boolean
  gate: number
  /** What the season owes you right now, by token. */
  claimable: Record<string, number>
  points: number
}

/** Your commander row in the season and whether the entry gate lets you in. */
export function useConquestMe(seasonId: number | undefined, account: string | null): UseQueryResult<CqMe> {
  return useQuery({
    queryKey: ['conquest-me', seasonId, account],
    enabled: !!seasonId && !!account,
    staleTime: 20_000,
    refetchInterval: 30_000,
    queryFn: async () => {
      const code = CONTRACTS.CONQUEST
      const [access, tester, me] = await Promise.all([
        getRows<{ mode: number }>({ code, scope: code, table: 'access', limit: 1 }).catch(() => []),
        getRows<{ account: string }>({ code, scope: code, table: 'testers', lower_bound: account!, upper_bound: account!, limit: 1 }).catch(() => []),
        getRows<{ owner: string; points: number; claimable: string[] }>({ code, scope: scopeOf(seasonId!), table: 'commanders', lower_bound: account!, upper_bound: account!, limit: 1 }).catch(() => [])
      ])
      const gate = access[0] ? Number(access[0].mode) : 1
      const row = me.find((r) => r.owner === account)
      return {
        gate,
        allowed: gate === 2 || (gate === 1 && tester.some((r) => r.account === account)),
        claimable: Object.fromEntries((row?.claimable ?? []).map((v) => { const x = asset(v); return [x.symbol, x.amount] })),
        points: Number(row?.points ?? 0)
      }
    }
  })
}
