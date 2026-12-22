import type { AuthorizationRecord, FlexconInspection, PaperBagInspection } from '../types'
import { selectedInspectionGrade, INSPECTION_GRADES } from './inspectionGrade.ts'
import { isInspectionResultComplete } from './inspectionResult.ts'

export const YIELD_REGIONS = [
  { key: 'tsugaru', label: '青森県津軽地方' },
  { key: 'nanbu', label: '青森県南部・下北地方' },
  { key: 'iwate', label: '岩手県' },
] as const
export type YieldRegion = typeof YIELD_REGIONS[number]['key']
export type StandardYield = { fiscal_year: number } & Record<YieldRegion, number | null>
export type FieldArea = { authorization_id: string; fiscal_year: number; brand: string; region: YieldRegion; area_a: number }
export type PlannedBrands = { authorization_id: string; fiscal_year: number; brands: string[] }
export const HISTORY_GRADES = [...INSPECTION_GRADES, '未検査'] as const
type HistoryGrade = typeof HISTORY_GRADES[number]
export type AnnualBrand = { brand: string; quantities: Record<HistoryGrade, number>; total: number }

const TSUGARU = ['青森市','平内町','今別町','蓬田村','外ヶ浜町','弘前市','黒石市','平川市','西目屋村','藤崎町','大鰐町','田舎館村','五所川原市','つがる市','鰺ヶ沢町','深浦町','板柳町','鶴田町','中泊町']
const NANBU = ['八戸市','三戸町','五戸町','田子町','南部町','階上町','新郷村','十和田市','三沢市','野辺地町','七戸町','六戸町','横浜町','東北町','六ヶ所村','おいらせ町','むつ市','大間町','東通村','風間浦村','佐井村']
const normalizeAddress = (value: string | null | undefined) => (value ?? '').normalize('NFKC').replace(/\s/g, '').replace(/[ケけ]/g, 'ヶ').replace(/鯵/g, '鰺')

export function yieldRegionFromAddress(authorization: Pick<AuthorizationRecord, 'prefecture' | 'municipality' | 'address'>): YieldRegion | '' {
  const prefecture = normalizeAddress(authorization.prefecture)
  const address = normalizeAddress(authorization.address)
  const municipality = normalizeAddress(authorization.municipality)
  if (prefecture === '岩手' || prefecture === '岩手県' || (!prefecture && address.includes('岩手県'))) return 'iwate'
  if (prefecture && !['青森','青森県'].includes(prefecture)) return ''
  if (!prefecture && address.includes('県') && !address.includes('青森県')) return ''
  const classify = (value: string): YieldRegion | '' => {
    if (TSUGARU.some(name => value.includes(name))) return 'tsugaru'
    if (NANBU.some(name => value.includes(name))) return 'nanbu'
    return ''
  }
  return classify(municipality) || classify(address)
}

export function annualInspectionHistory(flexcons: FlexconInspection[], bags: PaperBagInspection[], planned: PlannedBrands[] = []) {
  const years = new Map<number, Map<string, AnnualBrand>>()
  const getBrand = (year: number, brand: string) => {
    const brands = years.get(year) ?? new Map<string, AnnualBrand>()
    years.set(year, brands)
    const row = brands.get(brand) ?? { brand, quantities: { '1等': 0, '2等': 0, '3等': 0, '合格': 0, '未検査': 0 }, total: 0 }
    brands.set(brand, row)
    return row
  }
  for (const plan of planned) for (const brand of plan.brands) getBrand(plan.fiscal_year, brand)
  for (const item of [...flexcons, ...bags]) {
    const year = item.fiscal_year
    const kg = Number('quantity_kg' in item ? item.quantity_kg : item.bag_count * 30)
    if (!year || !Number.isFinite(kg) || kg <= 0) continue
    const brand = item.brand?.trim() || '銘柄未設定'
    const row = getBrand(year, brand)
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
