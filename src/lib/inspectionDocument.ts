import { incompleteInspectionFields } from './inspectionResult'
import type { InspectionDocument } from '../components/InspectionPrintStatus'
import type { AuthorizationRecord, FlexconInspection, PaperBagInspection } from '../types'

export function inspectionDocumentFailure(items: Array<FlexconInspection | PaperBagInspection>, title: string) {
  if (items.length === 0) {
    return {
      summary: `${title}の対象となる検査記録がありません。`,
      reasons: ['フレコンまたは紙袋を登録してください。'],
    }
  }
  const missingCounts = new Map<string, number>()
  items.forEach((item) => incompleteInspectionFields(item).forEach((field) => (
    missingCounts.set(field, (missingCounts.get(field) ?? 0) + 1)
  )))
  return {
    summary: `検査完了と判定できる行がないため、${title}を作成できません。`,
    reasons: missingCounts.size > 0
      ? [...missingCounts].map(([field, count]) => `${field}：未完了 ${count}行`)
      : ['検査記録の入力内容を確認してください。'],
  }
}
export async function buildInspectionDocument(kind: InspectionDocument, authorization: AuthorizationRecord, targetFlexcons: FlexconInspection[], targetPaperBags: PaperBagInspection[]) {
  if (kind === 'inspection_ledger') {
    const { generateInspectionLedgerPdf } = await import('./inspectionLedgerPdf')
    const commonRecord = (item: FlexconInspection | PaperBagInspection) => ({
      fiscalYear: item.fiscal_year,
      purchaseDate: item.purchase_date,
      inspectionDate: item.inspection_date ?? '',
      inspectorName: item.inspector_name ?? '',
      inspectionLocation: item.inspection_location ?? '',
      origin: authorization.prefecture ?? '',
      brand: item.brand ?? '',
      grade: item.grade ?? '',
      reason: item.reason ?? '',
      moisture: item.moisture,
    })
    const records = [
      ...targetFlexcons.map((item) => ({
        ...commonRecord(item),
        kind: 'flexcon' as const,
        quantityCount: 1,
        quantityKg: item.quantity_kg,
        weightKg: item.quantity_kg,
      })),
      ...targetPaperBags.map((item) => ({
        ...commonRecord(item),
        kind: 'paper_bag' as const,
        quantityCount: item.bag_count,
        quantityKg: item.bag_count * 30,
        weightKg: 30,
      })),
    ]
    return generateInspectionLedgerPdf({
      authorization: {
        authorizationNo: authorization.authorization_no,
        fullName: authorization.full_name,
        address: authorization.address ?? '',
        feedRiceVariety: authorization.feed_rice_variety ?? '',
      },
      records,
    })
  }
  const { generateGradingNoticePdf } = await import('./gradingNoticePdf')
  const commonRecord = (item: FlexconInspection | PaperBagInspection) => ({
    authorizationNo: authorization.authorization_no,
    fullName: authorization.full_name,
    prefecture: authorization.prefecture ?? '',
    municipality: authorization.municipality ?? '',
    feedRiceVariety: authorization.feed_rice_variety ?? '',
    inspectionDate: item.inspection_date ?? '',
    inspectionLocation: item.inspection_location ?? '',
    fiscalYear: item.fiscal_year,
    brand: item.brand ?? '',
    grade: item.grade ?? '',
    reason: item.reason ?? '',
    moisture: item.moisture,
  })
  return generateGradingNoticePdf([
    ...targetFlexcons.map(item => ({ ...commonRecord(item), kind: 'flexcon' as const, quantity: item.quantity_kg })),
    ...targetPaperBags.map(item => ({ ...commonRecord(item), kind: 'paper_bag' as const, quantity: item.bag_count })),
  ])
}
