import type { AnyAction } from '@wharfkit/session'

import { CONTRACTS } from '@/chain/config'

/*
 * Conquest orders (conq.pdef). Each is one action signed by the player; the move fee (1 DEF) and the
 * enrollment fee come from the in-game balance, repairs from the nanite stock. Arrivals and fights are
 * settled by the contract's own operator (arrive, resolve), not by the player.
 */

const order = (name: string, account: string, permission: string, data: Record<string, unknown>): AnyAction => ({
  account: CONTRACTS.CONQUEST,
  name,
  authorization: [{ actor: account, permission }],
  data: { owner: account, ...data }
})

/** Walks a division one road to an adjacent sector, or jumps from a spaceport to another planet's spaceport. */
export const conqMove = (a: string, p: string, seasonId: number, cid: number, planet: number, sector: number) =>
  order('move', a, p, { season_id: seasonId, cid, continent: planet, sector })

/** Attacks the sector the division stands on: an empty one is taken at once, a held one is fought a minute later. */
export const conqAttack = (a: string, p: string, seasonId: number, cid: number) => order('attack', a, p, { season_id: seasonId, cid })

/** Repairs a division at a spaceport: `amount` in thousandths of a nanite; the contract takes only what the wear needs. */
export const conqRepair = (a: string, p: string, seasonId: number, cid: number, amount: number) =>
  order('repair', a, p, { season_id: seasonId, cid, amount })
