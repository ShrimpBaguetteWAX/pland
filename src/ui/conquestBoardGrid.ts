/** The War Board's world: the chart (0..1530 x 0..1040) padded on every side, and its grids. */
export const VX = -240
export const VY = -130
export const VW = 2010
export const VH = 1300
export const RES = 2
export const GW = VW / RES
export const GH = VH / RES
/** The relief is coarser: it is only a soft multiply under the print. */
export const SRES = 3
export const SW = Math.floor(VW / SRES)
export const SH = Math.floor(VH / SRES)

export interface BoardIn { planet: number; places: { id: number; seat: boolean; hall: number; x: number; y: number }[] }
/** Borders as SVG path data in world units: between lands of one hall, between halls, and the coast. */
export interface BoardLines { land: string; hall: string; coast: string }
export interface BoardOut { planet: number; ids: number[]; owners: Int16Array; shade: Uint8ClampedArray; lines: BoardLines }
