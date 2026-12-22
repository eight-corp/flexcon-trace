import { selectedInspectionGrade } from './inspectionGrade.ts'
import type { FlexconInspection, PaperBagInspection } from '../types'

export function isGradeAllowedForBrand(brand: string, grade: string) {
  if (!grade) return true
  const selectedGrade = selectedInspectionGrade(grade)
  return Boolean(selectedGrade) && (brand.trim() === '飼料用玄米' ? selectedGrade === '合格' : selectedGrade !== '合格')
}
export function isInspectionResultComplete(item: FlexconInspection | PaperBagInspection) {
  const grade = selectedInspectionGrade(item.grade)
  const reasonOptional = grade === '1等' || grade === '合格'
  const quantity = 'quantity_kg' in item ? item.quantity_kg : item.bag_count
  return item.fiscal_year > 0
    && Boolean(item.purchase_date)
    && Boolean(item.inspection_date)
    && Boolean(item.inspector_name?.trim())
    && Boolean(item.inspection_location?.trim())
    && Boolean(item.brand?.trim())
    && quantity > 0
    && item.moisture !== null
    && Boolean(grade)
    && isGradeAllowedForBrand(item.brand ?? '', grade)
    && (reasonOptional || Boolean(item.reason?.trim()))
}
export function incompleteInspectionFields(item: FlexconInspection | PaperBagInspection) {
  const fields: string[] = []
  const grade = selectedInspectionGrade(item.grade)
  const quantity = 'quantity_kg' in item ? item.quantity_kg : item.bag_count
  if (item.fiscal_year <= 0) fields.push('年度')
  if (!item.purchase_date) fields.push('仕入日')
  if (!item.inspection_date) fields.push('検査日')
  if (!item.inspector_name?.trim()) fields.push('検査員')
  if (!item.inspection_location?.trim()) fields.push('検査場所')
  if (!item.brand?.trim()) fields.push('銘柄')
  if (quantity <= 0) fields.push('数量')
  if (item.moisture === null) fields.push('水分')
  if (!grade) {
    fields.push('等級')
  } else if (!isGradeAllowedForBrand(item.brand ?? '', grade)) {
    fields.push('銘柄に対応する等級')
  }
  if (grade && grade !== '1等' && grade !== '合格' && !item.reason?.trim()) fields.push('理由')
  return fields
}
