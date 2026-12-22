import type { FlexconInspection, PaperBagInspection } from '../types'
import { selectedInspectionGrade, INSPECTION_GRADES } from './inspectionGrade.ts'
import { isInspectionResultComplete } from './inspectionResult.ts'

export const YIELD_REGIONS = [
  { key: 'tsugaru', label: '青森県津軽地方' },
  { key: 'nanbu', label: '青森県南部地方' },
  { key: 'iwate', label: '岩手県' },
] as const
export type YieldRegion = typeof YIELD_REGIONS[number]['key']
export type StandardYield = { fiscal_year: number } & Record<YieldRegion, number | null>
export type FieldArea = { authorization_id: string; fiscal_year: number; region: YieldRegion; area_a: number }
export const HISTORY_GRADES = [...INSPECTION_GRADES, '未検査'] as const
type HistoryGrade = typeof HISTORY_GRADES[number]
export type AnnualBrand = { brand: string; quantities: Record<HistoryGrade, number>; total: number }

export function annualInspectionHistory(flexcons: FlexconInspection[], bags: PaperBagInspection[]) {
  const years = new Map<number, Map<string, AnnualBrand>>()
  for (const item of [...flexcons, ...bags]) {
    const year = item.fiscal_year
    const kg = Number('quantity_kg' in item ? item.quantity_kg : item.bag_count * 30)
    if (!year || !Number.isFinite(kg) || kg <= 0) continue
    const brands = years.get(year) ?? new Map<string, AnnualBrand>()
    years.set(year, brands)
    const brand = item.brand?.trim() || '銘柄未設定'
    const row = brands.get(brand) ?? { brand, quantities: { '1等': 0, '2等': 0, '3等': 0, '合格': 0, '未検査': 0 }, total: 0 }
    brands.set(brand, row)
    const grade = (isInspectionResultComplete(item) ? selectedInspectionGrade(item.grade) : '未検査') as HistoryGrade
    row.quantities[grade] += kg
    row.total += kg
  }
  return years
}

export function expectedHarvestBales(area: FieldArea | undefined, standard: StandardYield | undefined): number | null {
  if (!area || !standard || standard[area.region] == null) return null
  return Number(area.area_a) * Number(standard[area.region]) / 10 / 60
}

export function formatBales(bales: number) {
  return bales.toLocaleString('ja-JP', { maximumFractionDigits: 2 })
}
