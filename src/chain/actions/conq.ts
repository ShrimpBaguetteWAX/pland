import type { AnyAction } from '@wharfkit/session'

import { CONTRACTS } from '@/chain/config'

/*
 * Conquest orders (conq.pdef). Each is one action signed by the player; the move fee (1 DEF) and the
 * enrollment fee come from the in-game balance, repairs from the nanite stock. Arrivals and fights are
 * settled by the contract's operator (arrive, resolve); a player may send arrive too, which the site does
 * for a division whose arrival time has passed but is not settled yet.
 */

const order = (name: string, account: string, permission: string, data: Record<string, unknown>): AnyAction => ({
  account: CONTRACTS.CONQUEST,
  name,
  authorization: [{ actor: account, permission }],
  data: { owner: account, ...data }
})

/** Settles a division that has reached its destination (anyone may send it; it has no owner field). */
export const conqArrive = (a: string, p: string, seasonId: number, cid: number): AnyAction => ({
  account: CONTRACTS.CONQUEST,
  name: 'arrive',
  authorization: [{ actor: a, permission: p }],
  data: { season_id: seasonId, cid }
})

/** Resolves a division's fight once its time has come (anyone may send it; it has no owner field). */
export const conqResolve = (a: string, p: string, seasonId: number, cid: number): AnyAction => ({
  account: CONTRACTS.CONQUEST,
  name: 'resolve',
  authorization: [{ actor: a, permission: p }],
  data: { season_id: seasonId, cid }
})

/** Walks a division one road to an adjacent sector, or jumps from a spaceport to another planet's spaceport. */
export const conqMove = (a: string, p: string, seasonId: number, cid: number, planet: number, sector: number) =>
  order('move', a, p, { season_id: seasonId, cid, continent: planet, sector })

/** Attacks the sector the division stands on: an empty one is taken at once, a held one is fought a minute later. */
export const conqAttack = (a: string, p: string, seasonId: number, cid: number) => order('attack', a, p, { season_id: seasonId, cid })

/** Repairs a division at a spaceport: `amount` in thousandths of a nanite; the contract takes only what the wear needs. */
export const conqRepair = (a: string, p: string, seasonId: number, cid: number, amount: number) =>
  order('repair', a, p, { season_id: seasonId, cid, amount })

/** Enrolls a division at a planet's spaceport (10 DEF from the in-game balance); the division stays locked for the season. */
export const conqEnroll = (a: string, p: string, seasonId: number, divisionId: number, planet: number) =>
  order('enroll', a, p, { season_id: seasonId, division_id: divisionId, continent: planet })

/** Takes a division out of the season, back to the army. */
export const conqWithdraw = (a: string, p: string, seasonId: number, cid: number) => order('withdraw', a, p, { season_id: seasonId, cid })

/** Raises the fort of a place you hold by one level (15 DEF): +10 % DEF a level for its holder. */
export const conqFortify = (a: string, p: string, seasonId: number, planet: number, sector: number) =>
  order('fortify', a, p, { season_id: seasonId, continent: planet, sector })

/** Claims everything the season owes you: TLM and WAX to the in-game balance, Nanites to the stock. */
export const conqClaim = (a: string, p: string, seasonId: number) => order('claim', a, p, { season_id: seasonId })
