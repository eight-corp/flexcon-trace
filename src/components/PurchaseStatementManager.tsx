import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from 'react'
import { FunctionsFetchError, FunctionsRelayError } from '@supabase/supabase-js'
import { ArrowLeft, Camera, Check, ChevronDown, ChevronUp, FileImage, GripVertical, Keyboard, Pencil, Plus, RefreshCw, Save, Search, Trash2, X } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useCalendarMode } from '../lib/calendarMode'
import { JapaneseCropYearInput, JapaneseDateInput } from './JapaneseDateInput'
import { PurchaseStatementImageViewer } from './PurchaseStatementImageViewer'
import { statementInvoiceExemptionErrors, statementReviewWarnings } from '../../supabase/functions/_shared/statement-review-warnings'

type Mode = 'reader' | 'list' | 'new' | 'rice-total' | 'master'
type Props = { mode: Mode; workerId: string; canOperate: boolean; isAdmin: boolean; onPhotoPendingChange?: (pending: boolean) => void; masterTab?: MasterTab; onMasterBusyChange?: (busy: boolean) => void; onReturnToList?: () => void }
type SourceType = 'camera' | 'manual'
type ProductDrop = { sourceId: string; targetId: string; after: boolean }
type ProductDrag = ProductDrop & { pointerId: number; clientY: number; table: HTMLTableElement; frame: number }
type TaxTreatment = '' | 'exclusive' | 'inclusive'
type StatementFilters = {
  from: string
  to: string
  recipient: string
  issuer: string
  documentNumber: string
  content: string
  status: 'all' | 'pending'
}
const emptyStatementFilters: StatementFilters = { from: '', to: '', recipient: '', issuer: '', documentNumber: '', content: '', status: 'all' }
type HeaderForm = {
  statementDate: string
  documentNumber: string
  recipient: string
  issuer: string
  paymentMethod: '' | 'cash' | 'transfer'
  taxTreatment: TaxTreatment
  taxRate: string
  taxAmount: string
  totalAmount: string
  invoiceNumber: string
  storageLocationId: string
}
type ItemForm = {
  cropYear: string
  origin: string
  productName: string
  quantity: string
  unit: string
  unitPrice: string
  amount: string
}
type Editor = { id: string | null; submissionId: string; pending: boolean; readerName: string; sourceType: SourceType; header: HeaderForm; items: ItemForm[]; imageBase64: string; warnings: string[] }
type StoredItem = {
  id: string
  line_no: number
  crop_year: number | null
  origin: string
  product_name: string
  quantity: number | null
  unit: string
  unit_price: number | null
  amount: number | null
}
type StoredStatement = {
  id: string
  statement_date: string
  document_number: string
  recipient: string
  issuer: string
  payment_method: '' | 'cash' | 'transfer'
  tax_treatment: TaxTreatment
  tax_rate: number | null
  tax_amount: number | null
  total_amount: number | null
  invoice_number: string
  storage_location_id?: string | null
  storage_location_name?: string
  source_type: SourceType
  image_path: string
  created_by_worker_name: string
  created_at: string
  updated_at: string
  items: StoredItem[]
  pending?: boolean
  created_by_worker_id?: string
  confirmed_by_worker_name?: string | null
  confirmed_at?: string | null
  warnings?: string[]
}
const isStatementOverviewItem = (item: StoredItem) => item.product_name?.trim() !== '免税'

type MasterType = 'recipient' | 'origin' | 'product' | 'category' | 'storage_location' | 'customer'
export const masterTabs = [
  { id: 'recipient', label: '社員管理' },
  { id: 'product', label: '在庫商品管理' },
  { id: 'purchaseInventory', label: '仕入商品管理' },
  { id: 'storage_location', label: '保管場所管理' },
  { id: 'customer', label: '販売先管理' },
  { id: 'origin', label: '産地' },
] as const
export type MasterTab = typeof masterTabs[number]['id']
type MasterValue = {
  id: string
  value_type: MasterType
  name: string
  recipient_surname?: string | null
  active: boolean
  sort_order: number
  product_category_id: string | null
  product_category_name: string
  is_variety_rice: boolean
  unit?: string
}
type PurchaseInventoryMaster = {
  id: string
  name: string
  inventory_product_id: string
  inventory_product_name: string
  scrap_type_product_id: string | null
  scrap_type_product_name: string
  is_scrap_rice?: boolean
  statement_keywords: string[]
  sort_order: number
}
type RiceTotal = { quantity: number; amount: number; incompleteAmount: boolean }

function ricePurchaseTotals(statements: StoredStatement[], masters: MasterValue[], purchaseMasters: PurchaseInventoryMaster[]) {
  const products = masters.filter(master => master.value_type === 'product' && master.product_category_name?.trim() === '米')
  const productsByName = new Map(products.map(product => [product.name, product]))
  const productsById = new Map(products.map(product => [product.id, product]))
  const purchaseProducts = new Map(purchaseMasters.map(master => [master.name, master.inventory_product_id]))
  const rows = new Map<string, Map<string, Map<string, RiceTotal>>>()
  const usedProducts = new Set<string>()
  for (const statement of statements) {
    if (statement.pending) continue
    for (const item of statement.items) {
      const name = item.product_name?.trim()
      const inventoryProductId = purchaseProducts.get(name)
      const product = inventoryProductId ? productsById.get(inventoryProductId) : productsByName.get(name)
      if (!product || item.quantity == null || Number(item.quantity) <= 0) continue
      const recipient = statement.recipient?.trim() || '未設定'
      const unit = item.unit?.trim().normalize('NFKC') || '単位未設定'
      if (!rows.has(recipient)) rows.set(recipient, new Map())
      const cells = rows.get(recipient)!
      if (!cells.has(product.id)) cells.set(product.id, new Map())
      const units = cells.get(product.id)!
      const total = units.get(unit) ?? { quantity: 0, amount: 0, incompleteAmount: false }
      total.quantity += Number(item.quantity)
      if (item.amount == null) total.incompleteAmount = true
      else total.amount += Number(item.amount)
      units.set(unit, total)
      usedProducts.add(product.id)
    }
  }
  return {
    products: products.filter(product => usedProducts.has(product.id)).sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name, 'ja')),
    rows: [...rows].sort(([a], [b]) => a.localeCompare(b, 'ja')),
  }
}

function RicePurchaseSummary({ statements, masters, purchaseMasters }: { statements: StoredStatement[]; masters: MasterValue[]; purchaseMasters: PurchaseInventoryMaster[] }) {
  const { products, rows } = useMemo(() => ricePurchaseTotals(statements, masters, purchaseMasters), [statements, masters, purchaseMasters])
  const metrics = ['数量', '金額', '単価'] as const
  const format = (value: number) => value.toLocaleString('ja-JP', { maximumFractionDigits: 3 })
  if (!products.length) return <div className="empty-state">確認済みの米の仕入情報はありません。</div>
  return <section aria-label="合計(米)">
    <p className="purchase-statement-list-count">確認済みのみ　単価は数量加重平均（明細金額÷数量）</p>
    <div className="purchase-statement-table-wrap rice-purchase-summary"><table>
      <thead><tr><th>担当者</th><th></th>{products.map(product => <th key={product.id}>{product.name}</th>)}</tr></thead>
      {rows.map(([recipient, cells]) => <tbody key={recipient}>
        {metrics.map((metric, index) => <tr key={metric}>
          {index === 0 && <th scope="rowgroup" rowSpan={metrics.length}>{recipient}</th>}
          <th scope="row">{metric}</th>
          {products.map(product => <td key={product.id}>
            {cells.get(product.id) ? [...cells.get(product.id)!].map(([unit, total]) => <div key={unit}>
              {metric === '数量' ? `${format(total.quantity)} ${unit}` : total.incompleteAmount ? '―' : metric === '金額' ? `${format(total.amount)} 円${cells.get(product.id)!.size > 1 ? ` (${unit})` : ''}` : `${format(total.amount / total.quantity)} 円/${unit}`}
            </div>) : '―'}
          </td>)}
        </tr>)}
      </tbody>)}
    </table></div>
  </section>
}
type PurchaseInventoryEdit = {
  name: string
  inventoryProductId: string
  isScrapRice: boolean
  keywords: string
}
const emptyPurchaseInventoryEdit: PurchaseInventoryEdit = { name: '', inventoryProductId: '', isScrapRice: false, keywords: '' }
type DuplicateStatement = { id: string; document_number: string; statement_date: string; issuer: string }
type CaptureJob = { id: string; status: 'uploading' | 'queued' | 'processing' | 'succeeded' | 'failed' | 'cancelled'; reader_id: string; reader_name: string; created_at: string; attempts: number; error: string; document_number: string }
type PhotoUpload = { jobId: string; image: Awaited<ReturnType<typeof resizePhoto>> & { productMasterNames: string[]; originMasterNames: string[] } }
const jobStatusLabels: Record<CaptureJob['status'], string> = { uploading: '画像保存待ち', queued: '解析待ち', processing: '解析中', succeeded: '確認待ち', failed: '解析失敗', cancelled: '取消済み' }
const photoRetryReasons = new Set(['missing_image', 'invalid_format', 'invalid_image', 'image_too_large'])
const queueRequestReasons = new Set([...photoRetryReasons, 'service_configuration', 'session_expired', 'session_unavailable', 'access_denied', 'queue_update', 'image_upload', 'payload_upload', 'image_open'])
const retryableQueueReasons = new Set(['session_unavailable', 'queue_update', 'image_upload', 'payload_upload'])
const retryableQueueStatuses = new Set([408, 429, 500, 502, 503, 504])

function captureFailureReason(message: string) {
  const reason = message?.trim()
  return !reason || /^解析を完了できませんでした。(?:時間をおいて再試行してください。)?$/.test(reason)
    ? 'この解析では詳しい原因が記録されていません。再試行すると、新しい結果を確認できます。'
    : reason
}

async function queueRequestFailure(error: { context?: unknown }) {
  const response = error.context
  if (response instanceof Response) {
    const data = await response.clone().json().catch(() => null) as { reason?: string; error?: string } | null
    if (data?.reason && queueRequestReasons.has(data.reason) && typeof data.error === 'string' && data.error.length <= 300) {
      return { cause: data.error, retake: photoRetryReasons.has(data.reason), retryable: retryableQueueReasons.has(data.reason) }
    }
    if (response.status === 413) return { cause: '画像データが大きすぎます。小さめの画像を選び直してください。', retake: true, retryable: false }
    if (response.status === 401 || response.status === 403) return { cause: 'ログイン状態か仕切書の利用権限を確認できませんでした。再ログイン後にお試しください。', retake: false, retryable: false }
    if (response.status === 408 || response.status === 504) return { cause: '仕切書サーバーから時間内に応答がありませんでした。再試行してください。', retake: false, retryable: true }
    return { cause: `仕切書サーバーが処理を完了できませんでした（HTTP ${response.status}）。再試行してください。`, retake: false,
      retryable: retryableQueueStatuses.has(response.status) || (response.ok && error instanceof FunctionsRelayError) }
  }
  return { cause: '仕切書サーバーと通信できませんでした。接続を確認して再試行してください。', retake: false, retryable: error instanceof FunctionsFetchError }
}
const masterLabels: Record<MasterType, string> = { recipient: '社員', origin: '産地', product: '在庫商品管理', category: '種別', storage_location: '保管場所', customer: '販売先管理' }
const masterFieldLabels: Record<MasterType, string> = { recipient: '社員名', origin: '産地', product: '品名', category: '種別', storage_location: '保管場所名', customer: '販売先名' }

function parseStatementKeywords(value: string) {
  return [...new Set(value.split(/[\n,、]+/).map((keyword) => keyword.trim()).filter(Boolean))]
}

function today() {
  const date = new Date()
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset())
  return date.toISOString().slice(0, 10)
}

function isReadDateOutsideRange(date: string, sourceType: SourceType, currentYear: number) {
  const year = date.match(/^(\d{4})-\d{2}-\d{2}$/)?.[1]
  return sourceType === 'camera' && year !== undefined && Math.abs(Number(year) - currentYear) > 1
}

function emptyHeader(): HeaderForm {
  return { statementDate: today(), documentNumber: '', recipient: '', issuer: '', paymentMethod: '', taxTreatment: '', taxRate: '', taxAmount: '', totalAmount: '', invoiceNumber: '', storageLocationId: '' }
}

function emptyItem(): ItemForm {
  return { cropYear: '', origin: '', productName: '', quantity: '', unit: '', unitPrice: '', amount: '' }
}

function newManualEditor(): Editor {
  return { id: null, submissionId: crypto.randomUUID(), pending: false, readerName: '', sourceType: 'manual', header: emptyHeader(), items: [emptyItem()], imageBase64: '', warnings: [] }
}

function groupedNumber(value: string | number) {
  const raw = String(value)
  if (!raw) return ''
  const negative = raw.startsWith('-')
  const unsigned = negative ? raw.slice(1) : raw
  const [integer, decimal] = unsigned.split('.', 2)
  const groupedInteger = (integer || '0').replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${negative ? '-' : ''}${groupedInteger}${raw.includes('.') ? `.${decimal ?? ''}` : ''}`
}

function detailFieldSize(value: string | null | undefined, minimum: number): CSSProperties {
  const textWidth = Array.from(value ?? '').reduce((width, character) => width + (character.charCodeAt(0) > 127 ? 2 : /[MW@%]/.test(character) ? 1.5 : 1), 0)
  return { '--statement-detail-input-width': `${Math.max(minimum, textWidth)}ch`, '--statement-detail-input-minimum': `${minimum}ch` } as CSSProperties
}

function MoneyInput({ value, onChange, readOnly = false, required = false, ariaLabel, compact = false }: { value: string | number; onChange: (value: string) => void; readOnly?: boolean; required?: boolean; ariaLabel?: string; compact?: boolean }) {
  const [focused, setFocused] = useState(false)
  const raw = String(value)
  return <input
    type="text"
    inputMode="decimal"
    aria-label={ariaLabel}
    style={compact ? detailFieldSize(groupedNumber(raw), 5) : undefined}
    value={focused && !readOnly ? raw : groupedNumber(raw)}
    onFocus={() => setFocused(true)}
    onBlur={() => setFocused(false)}
    onChange={(event) => {
      const next = event.target.value.replaceAll(',', '').trim()
      if (/^-?\d*(?:\.\d*)?$/.test(next)) onChange(next)
    }}
    readOnly={readOnly}
    required={required}
  />
}

function nullableNumber(value: string) {
  return value.trim() === '' ? null : Number(value)
}

function statementPayload(editor: Editor) {
  return {
    header: {
      statement_date: editor.header.statementDate, document_number: editor.header.documentNumber.trim(),
      recipient: editor.header.recipient.trim(), issuer: editor.header.issuer.trim(),
      payment_method: editor.header.paymentMethod, tax_treatment: editor.header.taxTreatment,
      tax_rate: nullableNumber(editor.header.taxRate), tax_amount: nullableNumber(editor.header.taxAmount),
      total_amount: editor.sourceType === 'manual' ? calculatedTotal(editor.items, editor.header.taxAmount, editor.header.taxTreatment) : nullableNumber(editor.header.totalAmount),
      invoice_number: editor.header.invoiceNumber.trim(),
      ...(editor.pending && editor.header.storageLocationId ? { storage_location_id: editor.header.storageLocationId } : {}),
    },
    items: editor.items.map((item) => ({
      crop_year: item.cropYear.trim() || null, origin: item.origin.trim(), product_name: item.productName.trim(),
      quantity: nullableNumber(item.quantity), unit: item.unit.trim(),
      unit_price: nullableNumber(item.unitPrice), amount: nullableNumber(item.amount),
    })),
  }
}

function formatMoney(value: number | null) {
  return value == null ? '' : `${Number(value).toLocaleString('ja-JP')}円`
}

function paymentMethodLabel(value: StoredStatement['payment_method']) {
  return value === 'cash' ? '現金' : value === 'transfer' ? '振込' : '―'
}

function taxTreatmentLabel(value: TaxTreatment) {
  return value === 'exclusive' ? '税抜' : value === 'inclusive' ? '税込' : '―'
}

function roundedMoney(value: number) {
  const absolute = Math.abs(value)
  return Math.sign(value) * Math.round((absolute + absolute * Number.EPSILON) * 100) / 100
}

function calculatedLineAmount(productName: string, quantity: number | null, unitPrice: number | null) {
  if (productName.trim() === '免税') return null
  if (quantity == null || unitPrice == null || quantity <= 0 || unitPrice < 0 || !Number.isFinite(quantity * unitPrice)) return null
  return roundedMoney(quantity * unitPrice)
}

function calculatedItemAmount(item: ItemForm) {
  return calculatedLineAmount(item.productName, nullableNumber(item.quantity), nullableNumber(item.unitPrice))
}

function calculatedTotal(items: Array<{ amount: string | number | null }>, taxAmount: string | number | null, taxTreatment: TaxTreatment) {
  const detailTotal = items.reduce((sum, item) => sum + (Number(item.amount) || 0), 0)
  return roundedMoney(detailTotal + (taxTreatment === 'inclusive' ? 0 : (Number(taxAmount) || 0)))
}

function calculatedTaxReference(items: Array<{ productName: string; amount: number | null }>, taxRate: number | null, treatment: TaxTreatment) {
  if (!treatment || taxRate == null || !Number.isFinite(taxRate) || taxRate <= 0 || items.length === 0
    || items.some(item => item.productName.trim() === '免税' || item.amount == null || !Number.isFinite(item.amount) || item.amount <= 0)) return ''
  const detailTotal = items.reduce((sum, item) => sum + (item.amount ?? 0), 0)
  const expected = detailTotal * taxRate / (treatment === 'inclusive' ? 100 + taxRate : 100)
  const minimum = Math.floor(expected)
  const maximum = Math.ceil(expected)
  return minimum === maximum ? groupedNumber(minimum) : `${groupedNumber(minimum)}～${groupedNumber(maximum)}`
}

function CalculationValue({ value, label = '自動計算' }: { value: string | number | null; label?: string }) {
  return <span className="purchase-statement-calculation-value"><small>{label}</small><span>{value == null || value === '' ? '―' : typeof value === 'number' ? groupedNumber(value) : value}</span></span>
}

function itemAmountMismatch(item: ItemForm) {
  const expected = calculatedItemAmount(item)
  const amount = nullableNumber(item.amount)
  return expected != null && (amount == null || !Number.isFinite(amount) || roundedMoney(amount) !== expected)
}

function importedTotalMismatch(editor: Editor) {
  if (editor.sourceType !== 'camera' || !editor.header.taxTreatment) return false
  if (editor.items.some((item) => item.amount.trim() === '' || !Number.isFinite(Number(item.amount)))) return false
  const total = nullableNumber(editor.header.totalAmount)
  const expected = calculatedTotal(editor.items, editor.header.taxAmount, editor.header.taxTreatment)
  return total == null || !Number.isFinite(total) || roundedMoney(total) !== expected
}

function statementCalculationError(editor: Editor) {
  const mismatchIndex = editor.items.findIndex(itemAmountMismatch)
  if (mismatchIndex >= 0) {
    const amount = calculatedItemAmount(editor.items[mismatchIndex])
    return `${mismatchIndex + 1}行目の金額が数量×単価（${groupedNumber(amount ?? '')}円）と一致しません。`
  }
  if (importedTotalMismatch(editor)) {
    return `税込合計金額が明細と消費税区分に基づく計算結果（${groupedNumber(calculatedTotal(editor.items, editor.header.taxAmount, editor.header.taxTreatment))}円）と一致しません。`
  }
  return ''
}

function editorReviewLines(editor: Editor) {
  return editor.items.map(item => ({ product_name: item.productName, quantity: item.quantity, unit_price: item.unitPrice, amount: item.amount }))
}

function statementRequiredFieldError(editor: Editor) {
  return statementInvoiceExemptionErrors(editor.header.invoiceNumber, editorReviewLines(editor), editor.warnings)[0] ?? ''
}

function withCalculatedTotal(editor: Editor): Editor {
  return { ...editor, header: { ...editor.header, totalAmount: String(calculatedTotal(editor.items, editor.header.taxAmount, editor.header.taxTreatment)) } }
}

async function canvasJpegBase64(canvas: HTMLCanvasElement, quality: number, maximumBase64Length: number) {
  const maximumBytes = Math.floor(maximumBase64Length / 4) * 3
  const encode = (image: HTMLCanvasElement, jpegQuality: number) => new Promise<Blob>((resolve, reject) => image.toBlob((result) => result ? resolve(result) : reject(new Error('撮影画像を変換できませんでした。')), 'image/jpeg', jpegQuality))
  let image = canvas
  let blob = await encode(image, quality)
  // Preserve the resolution and high JPEG quality whenever the upload size permits it.
  for (const lowerQuality of [0.92, 0.88, 0.84]) {
    if (blob.size <= maximumBytes) break
    if (lowerQuality < quality) blob = await encode(image, lowerQuality)
  }
  while (blob.size > maximumBytes) {
    const scale = Math.min(0.9, Math.sqrt(maximumBytes / blob.size) * 0.96)
    const smaller = document.createElement('canvas')
    smaller.width = Math.max(1, Math.floor(image.width * scale))
    smaller.height = Math.max(1, Math.floor(image.height * scale))
    const context = smaller.getContext('2d')
    if (!context) throw new Error('撮影画像を処理できませんでした。')
    context.imageSmoothingQuality = 'high'
    context.drawImage(image, 0, 0, smaller.width, smaller.height)
    image = smaller
    blob = await encode(image, 0.9)
  }
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000))
  return btoa(binary)
}

async function resizePhoto(file: File) {
  const objectUrl = URL.createObjectURL(file)
  try {
    const source = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image()
      image.onload = () => resolve(image)
      image.onerror = () => reject(new Error('選択したファイルを画像として開けません。撮影し直すか、別の画像を選んでください。'))
      image.src = objectUrl
    })
    const maxDimension = 3200
    const scale = Math.min(1, maxDimension / Math.max(source.naturalWidth, source.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(source.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(source.naturalHeight * scale))
    const context = canvas.getContext('2d')
    if (!context) throw new Error('撮影画像を処理できませんでした。')
    context.imageSmoothingQuality = 'high'
    context.drawImage(source, 0, 0, canvas.width, canvas.height)
    const imageBase64 = await canvasJpegBase64(canvas, 0.96, 8_000_000)
    canvas.width = 1
    canvas.height = 1

    const cropRegion = async (x: number, y: number, width: number, height: number, targetWidth: number, maximumBase64Length: number, filter = 'none') => {
      const cropX = Math.min(source.naturalWidth - 1, Math.round(source.naturalWidth * x))
      const cropY = Math.min(source.naturalHeight - 1, Math.round(source.naturalHeight * y))
      const cropWidth = Math.max(1, Math.min(source.naturalWidth - cropX, Math.round(source.naturalWidth * width)))
      const cropHeight = Math.max(1, Math.min(source.naturalHeight - cropY, Math.round(source.naturalHeight * height)))
      const cropScale = Math.min(2.5, targetWidth / cropWidth, 3200 / Math.max(cropWidth, cropHeight))
      const regionCanvas = document.createElement('canvas')
      regionCanvas.width = Math.max(1, Math.round(cropWidth * cropScale))
      regionCanvas.height = Math.max(1, Math.round(cropHeight * cropScale))
      const regionContext = regionCanvas.getContext('2d')
      if (!regionContext) throw new Error('仕切書の拡大画像を処理できませんでした。')
      regionContext.imageSmoothingEnabled = true
      regionContext.imageSmoothingQuality = 'high'
      regionContext.filter = filter
      regionContext.drawImage(source, cropX, cropY, cropWidth, cropHeight, 0, 0, regionCanvas.width, regionCanvas.height)
      try {
        return await canvasJpegBase64(regionCanvas, 0.96, maximumBase64Length)
      } finally {
        regionCanvas.width = 1
        regionCanvas.height = 1
      }
    }

    const [headerRegionBase64, taxRegionBase64, paymentRegionBase64, detailRegionBase64, recipientRegionBase64, lowerDetailRegionBase64] = await Promise.all([
      cropRegion(0.45, 0.02, 0.55, 0.40, 1800, 2_000_000),
      cropRegion(0.6, 0.27, 0.38, 0.16, 1400, 1_400_000, 'grayscale(1) contrast(1.5)'),
      cropRegion(0.02, 0.7, 0.58, 0.22, 1200, 1_400_000),
      cropRegion(0.05, 0.3, 0.9, 0.43, 2200, 3_000_000),
      cropRegion(0, 0.02, 0.83, 0.37, 2000, 2_000_000),
      cropRegion(0.02, 0.43, 0.96, 0.43, 1800, 1_600_000),
    ])
    return { imageBase64, headerRegionBase64, taxRegionBase64, paymentRegionBase64, detailRegionBase64, recipientRegionBase64, lowerDetailRegionBase64, mimeType: 'image/jpeg' }
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

export function PurchaseStatementManager({ mode, workerId, canOperate, isAdmin, onPhotoPendingChange, masterTab = 'recipient', onMasterBusyChange, onReturnToList }: Props) {
  const { formatDate: formatJapaneseDate, formatCropYear: formatJapaneseCropYear } = useCalendarMode()
  const currentYear = Number(new Intl.DateTimeFormat('ja-JP-u-ca-gregory', { year: 'numeric', timeZone: 'Asia/Tokyo' }).formatToParts(new Date()).find((part) => part.type === 'year')?.value)
  const dateWarning = '仕切書の日付が現在の年の前後1年を超えています。原画像を確認してください。'
  const renderStatementDate = (statement: StoredStatement) => {
    if (!statement.statement_date) return '未読取'
    const date = formatJapaneseDate(statement.statement_date)
    return isReadDateOutsideRange(statement.statement_date, statement.source_type, currentYear)
      ? <span className="purchase-statement-date-warning" title={dateWarning}>{date}</span>
      : date
  }
  const cameraRef = useRef<HTMLInputElement>(null)
  const [statements, setStatements] = useState<StoredStatement[]>([])
  const [masters, setMasters] = useState<MasterValue[]>([])
  const productDrag = useRef<ProductDrag | null>(null)
  const [productDrop, setProductDrop] = useState<ProductDrop | null>(null)
  useEffect(() => () => {
    if (productDrag.current) cancelAnimationFrame(productDrag.current.frame)
    productDrag.current = null
  }, [])
  useEffect(() => {
    if (productDrag.current) {
      cancelAnimationFrame(productDrag.current.frame)
      productDrag.current = null
      setProductDrop(null)
    }
  }, [masterTab])
  const [mastersLoaded, setMastersLoaded] = useState(false)
  const [masterDrafts, setMasterDrafts] = useState<Record<MasterType, string>>({ recipient: '', origin: '', product: '', category: '', storage_location: '', customer: '' })
  const [productCategoryId, setProductCategoryId] = useState('')
  const [productIsVarietyRice, setProductIsVarietyRice] = useState(false)
  const [productUnit, setProductUnit] = useState('')
  const [productEdits, setProductEdits] = useState<Record<string, { categoryId: string; isVarietyRice: boolean; unit: string }>>({})
  const [masterNameEdits, setMasterNameEdits] = useState<Record<string, string>>({})
  const [masterSurnameEdits, setMasterSurnameEdits] = useState<Record<string, string>>({})
  const [recipientSurnameDraft, setRecipientSurnameDraft] = useState('')
  const [purchaseInventoryMasters, setPurchaseInventoryMasters] = useState<PurchaseInventoryMaster[]>([])
  const [purchaseInventoryDraft, setPurchaseInventoryDraft] = useState<PurchaseInventoryEdit>(emptyPurchaseInventoryEdit)
  const [purchaseInventoryEditId, setPurchaseInventoryEditId] = useState<string | null>(null)
  const [purchaseInventorySearch, setPurchaseInventorySearch] = useState('')
  const [editor, setEditor] = useState<Editor | null>(() => mode === 'new' ? newManualEditor() : null)
  const [selectedStatement, setSelectedStatement] = useState<StoredStatement | null>(null)
  const [duplicateStatement, setDuplicateStatement] = useState<DuplicateStatement | null>(null)
  const [filterDraft, setFilterDraft] = useState<StatementFilters>(emptyStatementFilters)
  const [filters, setFilters] = useState<StatementFilters>(emptyStatementFilters)
  const [filterError, setFilterError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!onMasterBusyChange) return
    onMasterBusyChange(busy)
    return () => onMasterBusyChange(false)
  }, [busy, onMasterBusyChange])
  const [loadingStatements, setLoadingStatements] = useState(mode === 'list' || mode === 'rice-total')
  const [captureRetry, setCaptureRetry] = useState<Editor | null>(null)
  const [captureCount, setCaptureCount] = useState(0)
  const [captureJobs, setCaptureJobs] = useState<CaptureJob[]>([])
  const [uploadRetry, setUploadRetry] = useState<PhotoUpload | null>(null)
  const [queueError, setQueueError] = useState('')
  const [updatingJob, setUpdatingJob] = useState('')
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null)
  const [confirmationError, setConfirmationError] = useState('')
  const confirmationErrorDialogRef = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = confirmationErrorDialogRef.current
    if (confirmationError && dialog && !dialog.open) dialog.showModal()
  }, [confirmationError])
  const [statementPreview, setStatementPreview] = useState<{ id: string; url: string; failed: boolean } | null>(null)
  const [viewingImageUrl, setViewingImageUrl] = useState('')
  const [imageDisplayFailed, setImageDisplayFailed] = useState(false)
  const [imageLoading, setImageLoading] = useState(false)
  const imageRequest = useRef(0)
  const previewRequest = useRef(0)
  const imageDialogRef = useRef<HTMLDialogElement>(null)
  const imageTriggerRef = useRef<HTMLButtonElement | null>(null)
  const statementsRequest = useRef(0)
  const statementsManualLoading = useRef(false)
  const confirmedStatements = useRef<StoredStatement[]>([])
  const lastPendingIds = useRef<string | null>(null)
  const captureRequest = useRef(0)

  const closeImage = useCallback((restoreFocus = true) => {
    imageRequest.current += 1
    setViewingImageUrl('')
    setImageDisplayFailed(false)
    setImageLoading(false)
    if (restoreFocus) imageTriggerRef.current?.focus({ preventScroll: true })
    imageTriggerRef.current = null
  }, [])

  useEffect(() => {
    const dialog = imageDialogRef.current
    if (viewingImageUrl && dialog && !dialog.open) dialog.showModal()
  }, [viewingImageUrl])

  const loadStatements = useCallback(async (background = false, refreshConfirmed = !background) => {
    if (background && statementsManualLoading.current) return
    const request = ++statementsRequest.current
    if (!background) {
      statementsManualLoading.current = true
      setLoadingStatements(true)
    }
    const pendingResult = await supabase.rpc('flexcon_list_pending_purchase_statements', { p_worker_id: workerId })
    if (request !== statementsRequest.current) return
    const pending = (pendingResult.data ?? []) as StoredStatement[]
    const pendingIds = pending.map(statement => statement.id).sort().join(',')
    // A changed pending set may mean another operator has just confirmed a statement.
    // Refresh the confirmed list in the same update, but avoid retrieving all history every five seconds.
    const confirmedResult = !pendingResult.error && (refreshConfirmed || pendingIds !== lastPendingIds.current)
      ? await supabase.rpc('flexcon_list_purchase_statements', { p_worker_id: workerId }) : null
    if (request !== statementsRequest.current) return
    if (!background) {
      statementsManualLoading.current = false
      setLoadingStatements(false)
    }
    const error = pendingResult.error ?? confirmedResult?.error
    if (error) {
      if (!background) setNotice({ type: 'error', text: error.message })
      return
    }
    if (confirmedResult) confirmedStatements.current = (confirmedResult.data ?? []) as StoredStatement[]
    lastPendingIds.current = pendingIds
    setStatements([...pending, ...confirmedStatements.current])
  }, [workerId])

  const loadMasters = useCallback(async () => {
    const [masterResult, purchaseInventoryResult] = await Promise.all([
      supabase.rpc('flexcon_list_purchase_statement_master', { p_worker_id: workerId }),
      supabase.rpc('flexcon_list_purchase_inventory_master', { p_worker_id: workerId }),
    ])
    if (masterResult.error) return setNotice({ type: 'error', text: masterResult.error.message })
    if (purchaseInventoryResult.error) return setNotice({ type: 'error', text: purchaseInventoryResult.error.message })
    const loaded = (masterResult.data ?? []) as MasterValue[]
    const loadedPurchaseInventory = (purchaseInventoryResult.data ?? []) as PurchaseInventoryMaster[]
    setMasters(loaded)
    setMastersLoaded(true)
    setMasterNameEdits(Object.fromEntries(loaded.map((item) => [item.id, item.name])))
    setMasterSurnameEdits(Object.fromEntries(loaded.filter((item) => item.value_type === 'recipient').map((item) => [item.id, item.recipient_surname ?? ''])))
    setProductEdits(Object.fromEntries(loaded.filter((item) => item.value_type === 'product').map((item) => [item.id, {
      categoryId: item.product_category_id ?? '',
      isVarietyRice: Boolean(item.is_variety_rice),
      unit: item.unit ?? '',
    }])))
    setPurchaseInventoryMasters(loadedPurchaseInventory)
  }, [workerId])

  const loadCaptureJobs = useCallback(async () => {
    const request = ++captureRequest.current
    const { data, error } = await supabase.rpc('flexcon_list_purchase_statement_jobs', { p_worker_id: workerId })
    if (request !== captureRequest.current) return
    if (error) { setQueueError(error.message); return }
    setQueueError('')
    setCaptureJobs((data ?? []) as CaptureJob[])
  }, [workerId])

  useEffect(() => {
    if (mode !== 'reader' && mode !== 'list') return
    // Polling also catches work submitted from another terminal without a Realtime grant.
    let refreshing = false
    const refresh = (refreshConfirmed = false) => {
      if (document.hidden || refreshing) return
      refreshing = true
      void Promise.all([loadCaptureJobs(), mode === 'list' ? loadStatements(true, refreshConfirmed) : null])
        .finally(() => { refreshing = false })
    }
    void loadCaptureJobs()
    const timer = window.setInterval(() => refresh(), 5000)
    const refreshOnFocus = () => refresh(true)
    window.addEventListener('focus', refreshOnFocus)
    return () => { window.clearInterval(timer); window.removeEventListener('focus', refreshOnFocus) }
  }, [loadCaptureJobs, loadStatements, mode])

  useEffect(() => {
    if (!uploadRetry) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [uploadRetry])

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- RPC results synchronize this view with Supabase.
    if (mode === 'list' || mode === 'rice-total') void loadStatements()
    void loadMasters()
  }, [loadMasters, loadStatements, mode])

  const suggestions = (type: MasterType) => [...new Set([
    ...masters.filter((item) => item.value_type === type && item.active).map((item) => item.name),
    ...(type === 'product' ? purchaseInventoryMasters.map(item => item.name) : []),
  ])]
  const filterRecipients = useMemo(() => [...new Set([
    ...statements.map(statement => statement.recipient),
    ...masters.filter(item => item.value_type === 'recipient' && item.active).map(item => item.name),
    filterDraft.recipient,
  ].map(name => name?.trim()).filter(Boolean))].sort((left, right) => left.localeCompare(right, 'ja')), [statements, masters, filterDraft.recipient])

  const displayedStatements = useMemo(() => {
    const normalize = (value: string | null | undefined) => (value ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, '')
    const recipient = normalize(filters.recipient)
    const issuer = normalize(filters.issuer)
    const documentNumber = normalize(filters.documentNumber)
    const content = normalize(filters.content)
    const filtered = statements.filter(statement => {
      if (filters.status === 'pending' && !statement.pending) return false
      if ((filters.from || filters.to) && !statement.statement_date) return false
      if (filters.from && statement.statement_date < filters.from) return false
      if (filters.to && statement.statement_date > filters.to) return false
      if (recipient && normalize(statement.recipient) !== recipient) return false
      if (issuer && !normalize(statement.issuer).includes(issuer)) return false
      if (documentNumber && normalize(statement.document_number) !== documentNumber) return false
      if (content && !statement.items.some(item => isStatementOverviewItem(item) && normalize(`${item.origin ?? ''} ${item.product_name ?? ''}`).includes(content))) return false
      return true
    })
    return [...filtered].sort((left, right) => {
      const statusOrder = Number(Boolean(right.pending)) - Number(Boolean(left.pending))
      if (statusOrder) return statusOrder
      if (left.pending) return right.created_at.localeCompare(left.created_at) || right.id.localeCompare(left.id)
      return right.statement_date.localeCompare(left.statement_date)
        || (right.created_at ?? '').localeCompare(left.created_at ?? '')
        || right.document_number.localeCompare(left.document_number, 'ja', { numeric: true })
    })
  }, [filters, statements])

  const startManual = () => {
    setNotice(null)
    setEditor(newManualEditor())
  }

  const submitDraft = async (capture: Editor) => {
    const payload = statementPayload(capture)
    const { error } = await supabase.rpc('flexcon_submit_purchase_statement', {
      p_worker_id: workerId, p_draft_id: capture.submissionId, p_source_type: capture.sourceType,
      p_header: payload.header, p_items: payload.items, p_warnings: capture.warnings,
    })
    if (error) throw error
    if (capture.imageBase64) {
      const { data, error: imageError } = await supabase.functions.invoke('purchase-statement-image', {
        body: { action: 'upload', statementId: capture.submissionId, imageBase64: capture.imageBase64, mimeType: 'image/jpeg' },
      })
      if (imageError || !(data as { imagePath?: string } | null)?.imagePath) throw imageError ?? new Error('読取画像を保存できませんでした。')
    }
    setCaptureRetry(null)
    setEditor(mode === 'new' ? newManualEditor() : null)
    setCaptureCount((count) => count + 1)
    setNotice({ type: 'success', text: capture.sourceType === 'camera' ? '読み取り成功。確認を依頼してください。' : '確認待ちに保存しました。別の担当者に確認を依頼してください。' })
  }

  const retryCapture = async () => {
    if (!captureRetry || busy) return
    setBusy(true)
    try { await submitDraft(captureRetry) } catch (error) {
      setNotice({ type: 'error', text: `保存を完了できませんでした。再試行してください。${error instanceof Error ? error.message : ''}` })
    } finally { setBusy(false) }
  }

  const preparePhoto = async (file: File) => {
    setBusy(true)
    onPhotoPendingChange?.(true)
    setNotice(null)
    let prepared = false
    try {
      const image = await resizePhoto(file)
      const productMasterNames = masters.filter((item) => item.value_type === 'product' && item.active).map((item) => item.name)
      const originMasterNames = masters.filter((item) => item.value_type === 'origin' && item.active).map((item) => item.name)
      const upload: PhotoUpload = { jobId: crypto.randomUUID(), image: { ...image, productMasterNames, originMasterNames } }
      setUploadRetry(upload)
      prepared = true
      await enqueuePhoto(upload, true)
    } catch (error) {
      if (!prepared) onPhotoPendingChange?.(false)
      const message = error instanceof Error ? error.message : '再試行してください。'
      setNotice({ type: 'error', text: prepared ? message : `画像の準備に失敗しました。原因：${message}` })
    } finally {
      setBusy(false)
      if (cameraRef.current) cameraRef.current.value = ''
    }
  }

  const enqueuePhoto = async (upload: PhotoUpload, autoRetry = false) => {
    let receipt: { jobId: string; status?: string }
    for (let attempt = 0; ; attempt++) {
      const { data, error } = await supabase.functions.invoke<{ jobId: string; status?: string }>('purchase-statement-queue', { body: { action: 'enqueue', ...upload } })
      if (!error && data?.jobId === upload.jobId) {
        receipt = data
        break
      }
      const failure = error ? await queueRequestFailure(error) : { cause: '受付結果が返りませんでした。「画像保存を再試行」でお試しください。', retake: false, retryable: true }
      if (autoRetry && attempt === 0 && failure.retryable) {
        // Reuse the original ID and bytes even when the first response was lost after saving.
        await new Promise(resolve => window.setTimeout(resolve, 1000))
        continue
      }
      if (failure.retake) {
        setUploadRetry(null)
        onPhotoPendingChange?.(false)
      }
      throw new Error(`画像を保存できませんでした。原因：${failure.cause}`)
    }
    setUploadRetry(null)
    onPhotoPendingChange?.(false)
    if (receipt.status === 'cancelled') {
      setNotice({ type: 'error', text: 'この読取は取り消されています。撮影し直してください。' })
      await loadCaptureJobs()
      return
    }
    setCaptureCount(count => count + 1)
    setNotice({ type: 'success', text: '画像を保存し、解析待ちに追加しました。' })
    await loadCaptureJobs()
  }

  const retryPhotoUpload = async () => {
    if (!uploadRetry || busy) return
    setBusy(true)
    try { await enqueuePhoto(uploadRetry) } catch (error) {
      setNotice({ type: 'error', text: error instanceof Error ? error.message : '画像を保存できませんでした。' })
    } finally { setBusy(false) }
  }

  const retryJob = async (job: CaptureJob) => {
    if (updatingJob) return
    setUpdatingJob(job.id)
    const { error } = await supabase.rpc('flexcon_retry_purchase_statement_job', { p_worker_id: workerId, p_job_id: job.id })
    if (error) setNotice({ type: 'error', text: error.message })
    else await loadCaptureJobs()
    setUpdatingJob('')
  }

  const dismissFailedJob = async (job: CaptureJob) => {
    if (!canOperate || (!isAdmin && job.reader_id !== workerId) || job.status !== 'failed' || updatingJob) return
    if (!window.confirm('この失敗画像を待ち行列から外しますか？\n画像ファイルは残り、直前の操作として取り消せます。')) return
    setUpdatingJob(job.id)
    const { error } = await supabase.rpc('flexcon_dismiss_failed_purchase_statement_job', { p_worker_id: workerId, p_job_id: job.id })
    if (error) setNotice({ type: 'error', text: error.message })
    else {
      setCaptureJobs(current => current.filter(row => row.id !== job.id))
      setNotice({ type: 'success', text: '失敗画像を待ち行列から外しました。' })
    }
    await loadCaptureJobs()
    setUpdatingJob('')
  }

  const openJobImage = async (job: CaptureJob) => {
    const { data, error } = await supabase.functions.invoke('purchase-statement-queue', { body: { action: 'signed-url', jobId: job.id } })
    if (error) {
      const { cause } = await queueRequestFailure(error as { context?: unknown })
      return setNotice({ type: 'error', text: `保存画像を開けませんでした。原因：${cause}` })
    }
    if (!(data as { signedUrl?: string } | null)?.signedUrl) return setNotice({ type: 'error', text: '保存画像を開けませんでした。原因：画像の表示リンクが返りませんでした。' })
    setViewingImageUrl((data as { signedUrl: string }).signedUrl)
  }

  const canEditStatement = (statement: StoredStatement) => statement.pending ? canOperate : isAdmin

  const editStatement = (statement: StoredStatement) => {
    if (!canEditStatement(statement)) return
    setNotice(null)
    if (mode === 'list') window.scrollTo(0, 0)
    setEditor({
      id: statement.id,
      submissionId: statement.id, pending: Boolean(statement.pending), readerName: statement.created_by_worker_name,
      sourceType: statement.source_type,
      imageBase64: '',
      warnings: statement.warnings ?? [],
      header: {
        statementDate: statement.statement_date,
        documentNumber: statement.document_number,
        recipient: statement.recipient,
        issuer: statement.issuer,
        paymentMethod: statement.payment_method ?? '',
        taxTreatment: statement.tax_treatment ?? '',
        taxRate: statement.tax_rate == null ? '' : String(statement.tax_rate),
        taxAmount: statement.tax_amount == null ? '' : String(statement.tax_amount),
        totalAmount: statement.total_amount == null ? '' : String(statement.total_amount),
        invoiceNumber: statement.invoice_number,
        storageLocationId: statement.storage_location_id ?? '',
      },
      items: statement.items.map((item) => ({
        cropYear: item.crop_year == null ? '' : String(item.crop_year),
        origin: item.origin ?? '',
        productName: item.product_name,
        quantity: item.quantity == null ? '' : String(item.quantity),
        unit: item.unit ?? '',
        unitPrice: item.unit_price == null ? '' : String(item.unit_price),
        amount: item.amount == null ? '' : String(item.amount),
      })),
    })
  }

  const updateHeader = (key: keyof HeaderForm, value: string) => setEditor((current) => {
    if (!current) return current
    const updated = { ...current, header: { ...current.header, [key]: value } }
    return key === 'taxAmount' || key === 'taxTreatment' ? withCalculatedTotal(updated) : updated
  })
  const updateItem = (index: number, key: keyof ItemForm, value: string) => setEditor((current) => {
    if (!current) return current
    const previous = current.items[index]
    const item = { ...previous, [key]: value }
    const changedExemption = key === 'productName' && (previous.productName.trim() === '免税') !== (item.productName.trim() === '免税')
    const operandsChanged = key === 'quantity' || key === 'unitPrice'
    if (changedExemption || (operandsChanged && item.productName.trim() !== '免税')) {
      item.amount = String(calculatedItemAmount(item) ?? '')
    }
    const updated = { ...current, items: current.items.map((entry, itemIndex) => itemIndex === index ? item : entry) }
    return key === 'amount' || changedExemption || (operandsChanged && item.productName.trim() !== '免税') ? withCalculatedTotal(updated) : updated
  })
  const addItem = () => setEditor((current) => current ? { ...current, items: [...current.items, { ...emptyItem(), cropYear: current.items.at(-1)?.cropYear ?? '' }] } : current)
  const removeItem = (index: number) => setEditor((current) => current && current.items.length > 1 ? withCalculatedTotal({ ...current, items: current.items.filter((_, itemIndex) => itemIndex !== index) }) : current)

  const canConfirmPending = canOperate && selectedStatement?.pending && selectedStatement.created_by_worker_id !== workerId
  const canDeleteStatement = (statement: StoredStatement) => isAdmin || Boolean(statement.pending && canOperate && statement.created_by_worker_id === workerId)
  const storageLocations = masters.filter((item) => item.value_type === 'storage_location' && item.active)
  const selectedWarehouseId = storageLocations.some(location => location.id === editor?.header.storageLocationId) ? editor?.header.storageLocationId ?? '' : ''

  const savePendingChanges = async () => {
    if (!canOperate || !editor?.pending || !selectedStatement?.pending || busy) return
    const calculationError = statementCalculationError(editor) || statementRequiredFieldError(editor)
    if (calculationError) return setNotice({ type: 'error', text: calculationError })
    setNotice(null)
    setBusy(true)
    const payload = statementPayload(editor)
    const { error } = await supabase.rpc('flexcon_save_pending_purchase_statement', {
      p_worker_id: workerId, p_draft_id: editor.id, p_expected_updated_at: selectedStatement.updated_at,
      p_header: payload.header, p_items: payload.items,
    })
    setBusy(false)
    if (error) return setNotice({ type: 'error', text: error.message })
    closeImage(false)
    setEditor(null)
    setSelectedStatement(null)
    setNotice({ type: 'success', text: '修正を保存しました。仕切書は確認待ちです。' })
    await loadStatements()
  }

  const persistStatement = async (statementId: string | null) => {
    if (!editor || busy || (editor.pending && !canConfirmPending)) return
    if (!isAdmin && (!editor.pending || (statementId && statementId !== editor.id))) {
      return reportSaveError('確認済みの仕切書を編集または上書きできるのは管理者のみです。')
    }
    setDuplicateStatement(null)
    setNotice(null)
    setBusy(true)
    const payload = statementPayload(editor)
    const { data: savedStatementId, error } = editor.pending
      ? await supabase.rpc('flexcon_confirm_purchase_statement', {
        p_worker_id: workerId, p_draft_id: editor.id, p_header: payload.header, p_items: payload.items,
        p_replace_statement_id: statementId === editor.id ? null : statementId,
        p_expected_updated_at: selectedStatement?.updated_at,
      })
      : await supabase.rpc('flexcon_save_purchase_statement', {
        p_worker_id: workerId, p_statement_id: statementId, p_source_type: editor.sourceType,
        p_header: payload.header, p_items: payload.items,
      })
    if (error) {
      setBusy(false)
      return reportSaveError(error.message)
    }
    if (!editor.pending && editor.imageBase64) {
      const { data: imageData, error: imageError } = await supabase.functions.invoke('purchase-statement-image', {
        body: { action: 'upload', statementId: savedStatementId, imageBase64: editor.imageBase64, mimeType: 'image/jpeg' },
      })
      if (imageError || !(imageData as { imagePath?: string } | null)?.imagePath) {
        let message = imageError?.message ?? '画像を保存できませんでした。'
        const context = (imageError as { context?: Response } | null)?.context
        if (context) try { message = ((await context.clone().json()) as { error?: string }).error ?? message } catch {}
        setEditor((current) => current ? { ...current, id: String(savedStatementId) } : current)
        setBusy(false)
        return setNotice({ type: 'error', text: `仕切書は保存しましたが、画像を保存できませんでした。もう一度保存してください。${message}` })
      }
    }
    setBusy(false)
    closeImage(false)
    setEditor(null)
    setSelectedStatement(null)
    setNotice({ type: 'success', text: editor.pending ? '仕切書を確認し、確定しました。' : statementId && statementId !== editor.id ? '同じ仕切書№の登録を上書きしました。' : '仕切書を保存しました。' })
    if (mode === 'list') await loadStatements()
  }

  const reportSaveError = (text: string) => {
    setNotice({ type: 'error', text })
    if (editor?.pending) setConfirmationError(text)
  }

  const runStatementSave = async (action: () => Promise<void>) => {
    try { await action() } catch (error) {
      setBusy(false)
      reportSaveError(error instanceof Error ? error.message : '仕切書の保存処理が完了できませんでした。')
    }
  }

  const saveStatement = async () => {
    if (!editor || busy || (editor.pending && !canConfirmPending)) return
    if (!editor.pending && editor.id && !isAdmin) return
    const calculationError = statementCalculationError(editor) || statementRequiredFieldError(editor)
    if (calculationError) return reportSaveError(calculationError)
    if ((mode === 'reader' || mode === 'new') && !editor.id) {
      if (mode === 'new') {
        if (!editor.header.statementDate) return reportSaveError('日付を入力してください。')
        if (!editor.header.documentNumber.trim()) return reportSaveError('仕切書№を入力してください。')
        if (!editor.header.taxTreatment) return reportSaveError('消費税区分を選択してください。')
        if (editor.items.some(item => !item.productName.trim() || (item.productName.trim() !== '免税' && (!(Number(item.quantity) > 0) || !item.unitPrice.trim() || !(Number(item.unitPrice) >= 0))))) return reportSaveError('明細の品名・数量・単価を確認してください。')
      }
      setBusy(true)
      if (mode === 'reader') setCaptureRetry(editor)
      try { await submitDraft(editor) } catch (error) {
        setNotice({ type: 'error', text: error && typeof error === 'object' && 'message' in error ? String(error.message) : '確認待ちに保存できませんでした。' })
      } finally { setBusy(false) }
      return
    }
    if (!editor.header.statementDate) return reportSaveError('日付を入力してください。')
    if (!editor.header.documentNumber.trim()) return reportSaveError('仕切書№を入力してください。')
    if (editor.pending && !storageLocations.some((location) => location.id === editor.header.storageLocationId)) {
      return reportSaveError('保管先倉庫を選択してください。')
    }
    if (!editor.header.taxTreatment) return reportSaveError('右上の「金額（税抜・税込）」の丸印を確認し、消費税区分を選択してください。')
    if (editor.items.some((item) => {
      if (!item.productName.trim()) return true
      if (item.productName.trim() === '免税') {
        const invalidQuantity = item.quantity.trim() !== '' && (!Number.isFinite(Number(item.quantity)) || Number(item.quantity) <= 0)
        return invalidQuantity || nullableNumber(item.amount) == null || Number(item.amount) >= 0
      }
      return !Number.isFinite(Number(item.quantity)) || Number(item.quantity) <= 0 || (nullableNumber(item.amount) != null && Number(item.amount) < 0)
    })) return reportSaveError('各明細の数量と金額を確認してください。免税行は金額をマイナスで入力し、数量を空欄にできます。')
    setBusy(true)
    const { data, error } = await supabase.rpc('flexcon_find_purchase_statement_by_number', {
      p_worker_id: workerId,
      p_document_number: editor.header.documentNumber.trim(),
      p_exclude_statement_id: editor.pending ? null : editor.id,
    })
    setBusy(false)
    if (error) {
      return reportSaveError(error.message)
    }
    if (data) {
      if (!isAdmin) return reportSaveError('同じ仕切書№が登録されています。確認済みの仕切書を上書きできるのは管理者のみです。')
      setDuplicateStatement(data as DuplicateStatement)
      return
    }
    await persistStatement(editor.id)
  }

  const requestStatementImageUrl = async (statementId: string) => {
    const { data, error } = await supabase.functions.invoke('purchase-statement-image', { body: { action: 'signed-url', statementId } })
    if (error) {
      let message = error.message
      const context = (error as { context?: Response }).context
      if (context) try { message = ((await context.clone().json()) as { error?: string }).error ?? message } catch {}
      throw new Error(message)
    }
    const signedUrl = (data as { signedUrl?: string } | null)?.signedUrl
    if (!signedUrl) throw new Error('仕切書画像を開けませんでした。')
    return signedUrl
  }

  const loadStatementPreview = async (statement: StoredStatement) => {
    const request = ++previewRequest.current
    setStatementPreview({ id: statement.id, url: '', failed: false })
    if (!statement.image_path) return
    try {
      const url = await requestStatementImageUrl(statement.id)
      if (request === previewRequest.current) setStatementPreview({ id: statement.id, url, failed: false })
    } catch {
      if (request === previewRequest.current) setStatementPreview({ id: statement.id, url: '', failed: true })
    }
  }

  const openStatementImage = async (statement: StoredStatement) => {
    if (!statement.image_path || busy || imageLoading) return
    const imageTab = window.open('about:blank', '_blank')
    if (!imageTab) return setNotice({ type: 'error', text: '画像を表示する別タブを開けませんでした。ブラウザのポップアップ設定を確認してください。' })
    const request = ++imageRequest.current
    setImageLoading(true)
    setNotice(null)
    try {
      imageTab.opener = null
      imageTab.document.title = '仕切書画像'
      if (imageTab.document.body) imageTab.document.body.textContent = '画像を読み込んでいます...'
      const url = await requestStatementImageUrl(statement.id)
      if (!imageTab.closed) {
        const viewerUrl = new URL('statement-image.html', window.location.href)
        viewerUrl.hash = encodeURIComponent(url)
        imageTab.location.replace(viewerUrl.href)
      }
    } catch (error) {
      if (!imageTab.closed) imageTab.close()
      if (request === imageRequest.current) setNotice({ type: 'error', text: error instanceof Error ? error.message : '仕切書画像を開けませんでした。' })
    } finally {
      if (request === imageRequest.current) setImageLoading(false)
    }
  }

  const openOverviewStatement = (statement: StoredStatement) => {
    if (busy) return
    window.scrollTo(0, 0)
    setSelectedStatement(statement)
    setNotice(null)
    if (selectedStatement?.id !== statement.id) void loadStatementPreview(statement)
    if (statement.pending && canOperate) editStatement(statement)
  }

  const deleteStatement = async (statement: StoredStatement) => {
    if (!canDeleteStatement(statement) || busy || !window.confirm(statement.pending
      ? `確認待ちの仕切書№「${statement.document_number || '未読取'}」を削除しますか？`
      : `仕切書№「${statement.document_number}」を削除しますか？`)) return
    setBusy(true)
    const { error } = statement.pending
      ? await supabase.rpc('flexcon_delete_pending_purchase_statement', {
        p_worker_id: workerId, p_draft_id: statement.id, p_expected_updated_at: statement.updated_at,
      })
      : await supabase.rpc('flexcon_delete_purchase_statement', { p_worker_id: workerId, p_statement_id: statement.id })
    if (error) {
      setBusy(false)
      return setNotice({ type: 'error', text: error.message })
    }
    let imageWarning = ''
    if (!statement.pending && statement.image_path) {
      const { error: imageError } = await supabase.functions.invoke('purchase-statement-image', { body: { action: 'delete', imagePath: statement.image_path } })
      if (imageError) imageWarning = ' 画像ファイルだけ削除できなかったため、管理者へ確認してください。'
    }
    setBusy(false)
    closeImage(false)
    setEditor(null)
    setSelectedStatement(null)
    setNotice({ type: imageWarning ? 'error' : 'success', text: `仕切書を削除しました。${imageWarning}` })
    await loadStatements()
  }

  const saveMaster = async (type: MasterType) => {
    const name = masterDrafts[type].trim()
    if (!name || busy) return
    setBusy(true)
    const { error } = type === 'recipient' ? await supabase.rpc('flexcon_save_purchase_statement_recipient', {
      p_worker_id: workerId,
      p_name: name,
      p_recipient_surname: recipientSurnameDraft.trim(),
    }) : type === 'product' ? await supabase.rpc('flexcon_save_purchase_statement_product', {
      p_worker_id: workerId,
      p_name: name,
      p_product_category_id: productCategoryId || null,
      p_is_variety_rice: productIsVarietyRice,
      p_unit: productUnit.trim(),
    }) : await supabase.rpc('flexcon_save_purchase_statement_master', {
      p_worker_id: workerId,
      p_value_id: null,
      p_value_type: type,
      p_name: name,
      p_product_category_id: null,
      p_is_variety_rice: false,
    })
    setBusy(false)
    if (error) return setNotice({ type: 'error', text: error.message })
    setMasterDrafts((current) => ({ ...current, [type]: '' }))
    if (type === 'recipient') setRecipientSurnameDraft('')
    if (type === 'product') {
      setProductCategoryId('')
      setProductIsVarietyRice(false)
      setProductUnit('')
    }
    setNotice({ type: 'success', text: `${masterLabels[type]}を追加しました。` })
    await loadMasters()
  }

  const saveMasterGroup = async (type: MasterType) => {
    if (busy) return
    const items = masters.filter((item) => item.value_type === type)
    if (items.some((item) => !(masterNameEdits[item.id] ?? item.name).trim())) {
      return setNotice({ type: 'error', text: `${masterLabels[type]}の名称をすべて入力してください。` })
    }
    if (type === 'recipient' && items.some((item) => !masterSurnameEdits[item.id]?.trim())) {
      return setNotice({ type: 'error', text: '社員の名字をすべて入力してください。' })
    }
    setBusy(true)
    const rows = items.map((item, index) => {
      const settings = productEdits[item.id] ?? { categoryId: item.product_category_id ?? '', isVarietyRice: item.is_variety_rice, unit: item.unit ?? '' }
      return {
        id: item.id,
        name: (masterNameEdits[item.id] ?? item.name).trim(),
        ...(type === 'recipient' ? { recipient_surname: masterSurnameEdits[item.id]?.trim() } : {}),
        sort_order: index + 1,
        product_category_id: type === 'product' ? settings.categoryId || null : null,
        is_variety_rice: type === 'product' ? settings.isVarietyRice : false,
        ...(type === 'product' ? { unit: settings.unit.trim() } : {}),
      }
    })
    const { error } = type === 'recipient'
      ? await supabase.rpc('flexcon_save_purchase_statement_recipient_group', { p_worker_id: workerId, p_items: rows })
      : type === 'product' ? await supabase.rpc('flexcon_save_purchase_statement_product_group', { p_worker_id: workerId, p_items: rows })
      : await supabase.rpc('flexcon_save_purchase_statement_master_group', { p_worker_id: workerId, p_value_type: type, p_items: rows })
    if (error) {
      setBusy(false)
      return setNotice({ type: 'error', text: error.message })
    }
    setNotice({ type: 'success', text: `${masterLabels[type]}の変更をまとめて保存しました。` })
    await loadMasters()
    setBusy(false)
  }

  const moveMaster = (item: MasterValue, direction: -1 | 1) => {
    if (busy) return
    setMasters((current) => {
      const items = current.filter((candidate) => candidate.value_type === item.value_type)
      const index = items.findIndex((candidate) => candidate.id === item.id)
      const targetIndex = index + direction
      if (index < 0 || targetIndex < 0 || targetIndex >= items.length) return current
      const reordered = [...items]
      ;[reordered[index], reordered[targetIndex]] = [reordered[targetIndex], reordered[index]]
      let nextIndex = 0
      return current.map((candidate) => candidate.value_type === item.value_type ? reordered[nextIndex++] : candidate)
    })
  }

  const reorderProducts = (reorder: (items: MasterValue[]) => MasterValue[]) => {
    if (busy) return
    setMasters(current => {
      const products = reorder(current.filter(item => item.value_type === 'product'))
      let index = 0
      return current.map(item => item.value_type === 'product' ? products[index++] : item)
    })
  }

  const sortProducts = () => {
    const collator = new Intl.Collator('ja', { numeric: true })
    const categoryNames = new Map(masters.filter(item => item.value_type === 'category' && item.active).map(item => [item.id, item.name]))
    const categoryName = (item: MasterValue) => categoryNames.get(productEdits[item.id]?.categoryId ?? item.product_category_id ?? '') ?? ''
    reorderProducts(items => items.sort((left, right) => {
      const leftCategory = categoryName(left)
      const rightCategory = categoryName(right)
      if (Boolean(leftCategory) !== Boolean(rightCategory)) return leftCategory ? -1 : 1
      return collator.compare(leftCategory, rightCategory)
        || collator.compare(masterNameEdits[left.id] ?? left.name, masterNameEdits[right.id] ?? right.name)
    }))
  }

  const updateProductDrop = (drag: ProductDrag) => {
    const rows = Array.from(drag.table.querySelectorAll<HTMLTableRowElement>('tbody tr[data-product-master-id]'))
    const target = rows.find(row => drag.clientY < row.getBoundingClientRect().bottom) ?? rows.at(-1)
    if (!target?.dataset.productMasterId) return
    const bounds = target.getBoundingClientRect()
    const after = drag.clientY >= bounds.top + bounds.height / 2
    if (drag.targetId === target.dataset.productMasterId && drag.after === after) return
    drag.targetId = target.dataset.productMasterId
    drag.after = after
    setProductDrop({ sourceId: drag.sourceId, targetId: drag.targetId, after })
  }

  const scrollProductDrag = () => {
    const drag = productDrag.current
    if (!drag) return
    const top = document.querySelector('.app-top')?.getBoundingClientRect().bottom ?? 0
    const bottom = window.innerHeight
    const tableBounds = drag.table.getBoundingClientRect()
    const distance = drag.clientY < top + 48 && tableBounds.top < top ? -14
      : drag.clientY > bottom - 48 && tableBounds.bottom > bottom ? 14 : 0
    if (distance) {
      window.scrollBy(0, distance)
      updateProductDrop(drag)
    }
    drag.frame = requestAnimationFrame(scrollProductDrag)
  }

  const startProductDrag = (event: PointerEvent<HTMLButtonElement>, sourceId: string) => {
    if (busy || productDrag.current || !event.isPrimary || event.button !== 0) return
    const table = event.currentTarget.closest('table')
    if (!table) return
    event.preventDefault()
    event.currentTarget.focus({ preventScroll: true })
    event.currentTarget.setPointerCapture(event.pointerId)
    const drag: ProductDrag = { sourceId, targetId: sourceId, after: false, pointerId: event.pointerId, clientY: event.clientY, table, frame: 0 }
    productDrag.current = drag
    setProductDrop({ sourceId, targetId: sourceId, after: false })
    drag.frame = requestAnimationFrame(scrollProductDrag)
  }

  const moveProductDrag = (event: PointerEvent<HTMLButtonElement>) => {
    const drag = productDrag.current
    if (!drag || drag.pointerId !== event.pointerId) return
    drag.clientY = event.clientY
    updateProductDrop(drag)
  }

  const endProductDrag = (event: PointerEvent<HTMLButtonElement>, commit: boolean) => {
    const drag = productDrag.current
    if (!drag || drag.pointerId !== event.pointerId) return
    if (commit) moveProductDrag(event)
    productDrag.current = null
    cancelAnimationFrame(drag.frame)
    setProductDrop(null)
    if (!commit || drag.sourceId === drag.targetId) return
    const reorder = <T extends { id: string }>(items: T[]) => {
      const source = items.find(item => item.id === drag.sourceId)
      if (!source) return items
      const remaining = items.filter(item => item.id !== source.id)
      const targetIndex = remaining.findIndex(item => item.id === drag.targetId)
      if (targetIndex < 0) return items
      remaining.splice(targetIndex + (drag.after ? 1 : 0), 0, source)
      return remaining
    }
    if (masterTab === 'purchaseInventory') void savePurchaseInventoryOrder(reorder(purchaseInventoryMasters))
    else reorderProducts(reorder)
  }

  const deleteMaster = async (item: MasterValue) => {
    if (!isAdmin || busy || !window.confirm(`「${item.name}」を削除しますか？`)) return
    setBusy(true)
    const { error } = await supabase.rpc('flexcon_delete_purchase_statement_master', { p_worker_id: workerId, p_value_id: item.id })
    setBusy(false)
    if (error) return setNotice({ type: 'error', text: error.message })
    await loadMasters()
  }

  const openPurchaseInventoryEdit = (item?: PurchaseInventoryMaster) => {
    setNotice(null)
    setPurchaseInventorySearch('')
    setPurchaseInventoryEditId(item?.id ?? 'new')
    setPurchaseInventoryDraft(item ? {
      name: item.name,
      inventoryProductId: item.inventory_product_id,
      isScrapRice: item.is_scrap_rice ?? Boolean(item.scrap_type_product_id),
      keywords: item.statement_keywords.join('、'),
    } : emptyPurchaseInventoryEdit)
    window.scrollTo(0, 0)
  }

  const savePurchaseInventoryMaster = async () => {
    const keywords = parseStatementKeywords(purchaseInventoryDraft.keywords)
    if (busy || !purchaseInventoryDraft.name.trim() || !purchaseInventoryDraft.inventoryProductId || keywords.length === 0) return
    setBusy(true)
    const { error } = await supabase.rpc('flexcon_save_purchase_inventory_item', {
      p_worker_id: workerId,
      p_item_id: purchaseInventoryEditId === 'new' ? null : purchaseInventoryEditId,
      p_name: purchaseInventoryDraft.name.trim(),
      p_inventory_product_id: purchaseInventoryDraft.inventoryProductId,
      p_is_scrap_rice: purchaseInventoryDraft.isScrapRice,
      p_statement_keywords: keywords,
    })
    setBusy(false)
    if (error) return setNotice({ type: 'error', text: error.message })
    setPurchaseInventoryEditId(null)
    setNotice({ type: 'success', text: '仕入商品を保存しました。' })
    await loadMasters()
  }

  const savePurchaseInventoryOrder = async (items: PurchaseInventoryMaster[]) => {
    if (busy || items.length === 0) return
    setBusy(true)
    const previous = purchaseInventoryMasters
    setPurchaseInventoryMasters(items)
    const { error } = await supabase.rpc('flexcon_reorder_purchase_inventory_items', { p_worker_id: workerId, p_item_ids: items.map(item => item.id) })
    if (error) {
      setPurchaseInventoryMasters(previous)
      setNotice({ type: 'error', text: error.message })
    } else setNotice({ type: 'success', text: '並び順を保存しました。' })
    setBusy(false)
  }

  const deletePurchaseInventoryMaster = async (item: PurchaseInventoryMaster) => {
    if (!isAdmin || busy || !window.confirm(`「${item.name}」を削除しますか？`)) return
    setBusy(true)
    const { error } = await supabase.rpc('flexcon_delete_purchase_inventory_master', { p_worker_id: workerId, p_item_id: item.id })
    setBusy(false)
    if (error) return setNotice({ type: 'error', text: error.message })
    setPurchaseInventoryEditId(null)
    setNotice({ type: 'success', text: '仕入商品を削除しました。' })
    await loadMasters()
  }

  const categoryOptions = masters.filter((item) => item.value_type === 'category' && item.active)
  const productOptions = masters.filter((item) => item.value_type === 'product' && item.active)
  const inventorySearch = purchaseInventorySearch.normalize('NFKC').toLowerCase().replace(/\s+/g, '')
  const filteredInventoryProducts = productOptions.filter(product => product.id === purchaseInventoryDraft.inventoryProductId || `${product.product_category_name ?? ''}${product.name}`.normalize('NFKC').toLowerCase().replace(/\s+/g, '').includes(inventorySearch))
  const selectedInventoryProduct = productOptions.find(product => product.id === purchaseInventoryDraft.inventoryProductId)
  const standardMasterTypes: MasterType[] = masterTab === 'product' ? ['category'] : masterTab === 'purchaseInventory' ? [] : [masterTab]

  const statementImagePreview = (statement: StoredStatement) => {
    if (!statement.image_path) return null
    const preview = statementPreview?.id === statement.id ? statementPreview : null
    const fileName = statement.image_path.split('/').at(-1) || '仕切書画像'
    return <figure className="purchase-statement-preview">
      <div className="purchase-statement-preview-media">
        {preview?.failed ? <p role="alert">画像を表示できませんでした。下のファイル名から開いてください。</p>
          : preview?.url ? <img src={preview.url} alt="仕切書の原画像" onError={() => setStatementPreview(current => current?.id === statement.id ? { ...current, failed: true } : current)} />
            : <p role="status">画像を読み込んでいます...</p>}
      </div>
      <figcaption><span>ファイル情報</span><button className="purchase-statement-file-link" type="button" title="画像を別タブで表示" onClick={() => void openStatementImage(statement)} disabled={busy || imageLoading}>{fileName}</button></figcaption>
    </figure>
  }

  const statementStatus = (statement: StoredStatement) => <span className={`purchase-statement-state-badge ${statement.pending ? 'pending' : 'confirmed'}`}>{statement.pending ? '確認待ち' : '確認済み'}</span>
  const statementWarehouse = (statement: StoredStatement) => statement.storage_location_name || masters.find(location => location.id === statement.storage_location_id)?.name || '―'
  const statementConfirmation = (statement: StoredStatement) => !statement.pending && statement.confirmed_by_worker_name && statement.confirmed_at
    ? <span className="purchase-statement-confirmation-info"><Check size={15} aria-hidden="true" />確認者 {statement.confirmed_by_worker_name}（{new Date(statement.confirmed_at).toLocaleString('ja-JP')}）</span> : null
  const editorWarnings = editor ? statementReviewWarnings({
    warnings: editor.warnings, invoiceNumber: editor.header.invoiceNumber,
    lines: editorReviewLines(editor),
    productMasterNames: mastersLoaded ? suggestions('product') : undefined,
    taxTreatment: editor.header.taxTreatment, taxAmount: editor.header.taxAmount, totalAmount: editor.header.totalAmount,
  }) : []
  const closeEditor = () => { closeImage(false); setEditor(null); setSelectedStatement(null); if (mode === 'new') onReturnToList?.() }
  const editorForm = editor && <form className="purchase-statement-editor" noValidate onSubmit={(event) => {
    event.preventDefault()
    if (editor.pending) void savePendingChanges()
    else void saveStatement()
  }}>
    <div className="purchase-statement-editor-heading"><div className="purchase-statement-editor-title">
      {mode === 'list' && editor.pending && <button className="secondary-button" type="button" onClick={closeEditor} disabled={busy}><ArrowLeft size={18} />一覧に戻る</button>}
      <div><div className="purchase-statement-title-row"><h2>{editor.pending ? '仕切書を確認' : editor.id ? '仕切書を編集' : '仕切書を手入力'}{editor.header.documentNumber && ` №${editor.header.documentNumber}`}</h2>{selectedStatement && statementStatus(selectedStatement)}{selectedStatement && statementConfirmation(selectedStatement)}</div>{selectedStatement && <p className="purchase-statement-reader-info">読取者 {selectedStatement.created_by_worker_name || '―'}　{selectedStatement.created_at && new Date(selectedStatement.created_at).toLocaleString('ja-JP')}</p>}</div>
      </div>
      {!(mode === 'list' && editor.pending) && <div className="purchase-statement-heading-actions">
        <button className="icon-button" type="button" title="入力を閉じる" aria-label="入力を閉じる" onClick={closeEditor} disabled={busy}><X size={20} /></button>
      </div>}
    </div>
    {editor.pending && !canConfirmPending && <div className="notice warning" role="status">読取者本人は確認できません。修正を保存し、別の担当者に確認を依頼してください。</div>}
    {mode === 'list' && notice?.type === 'error' && <div className="notice error" role="alert">{notice.text}</div>}
    {editorWarnings.length > 0 && <div className="notice warning"><strong>確認が必要な項目</strong>{editorWarnings.map((warning) => <span key={warning}>{warning}</span>)}</div>}
    <section className="purchase-statement-common purchase-statement-card"><h3 className="purchase-statement-card-heading">仕切書情報</h3><div className={`purchase-statement-information-layout${selectedStatement?.image_path ? ' has-preview' : ''}`}>
      {selectedStatement && statementImagePreview(selectedStatement)}
      <div className="purchase-statement-common-grid">
      <label>日付<JapaneseDateInput value={editor.header.statementDate} onChange={(value) => updateHeader('statementDate', value)} className={isReadDateOutsideRange(editor.header.statementDate, editor.sourceType, currentYear) ? 'purchase-statement-date-warning' : undefined} required />
        {isReadDateOutsideRange(editor.header.statementDate, editor.sourceType, currentYear) && <small className="purchase-statement-date-warning">{dateWarning}</small>}
      </label>
      <label>仕切書№<input value={editor.header.documentNumber} onChange={(event) => updateHeader('documentNumber', event.target.value)} required /></label>
      <label>担当者<input list="statement-recipient-list" value={editor.header.recipient} onChange={(event) => updateHeader('recipient', event.target.value)} /></label>
      <label>仕入先<input value={editor.header.issuer} onChange={(event) => updateHeader('issuer', event.target.value)} /></label>
      <label>登録番号（インボイス番号）<input value={editor.header.invoiceNumber} onChange={(event) => updateHeader('invoiceNumber', event.target.value)} /></label>
      {editor.pending && <label className={!selectedWarehouseId ? 'purchase-statement-warehouse-missing' : undefined}>保管先倉庫<select
        aria-label="保管先倉庫"
        aria-invalid={!selectedWarehouseId || undefined}
        value={selectedWarehouseId}
        onChange={(event) => updateHeader('storageLocationId', event.target.value)} required={Boolean(canConfirmPending)}>
        <option value="">{storageLocations.length ? '選択してください' : '選択できる倉庫がありません'}</option>
        {storageLocations.map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}
      </select></label>}
      {selectedStatement && !editor.pending && <label className={statementWarehouse(selectedStatement) === '―' ? 'purchase-statement-warehouse-missing' : undefined}>保管先倉庫<span className="purchase-statement-read-value">{statementWarehouse(selectedStatement) === '―' ? '未選択' : statementWarehouse(selectedStatement)}</span></label>}
      <label>支払方法<select value={editor.header.paymentMethod} onChange={(event) => updateHeader('paymentMethod', event.target.value)}><option value=""></option><option value="cash">現金</option><option value="transfer">振込</option></select></label>
      <label className="purchase-statement-tax-field">税率（%）<input type="number" min="0" step="0.001" inputMode="decimal" value={editor.header.taxRate} onChange={(event) => updateHeader('taxRate', event.target.value)} /></label>
      <label className="purchase-statement-tax-field">消費税額<span className="purchase-statement-calculation-pair"><MoneyInput ariaLabel="消費税額" value={editor.header.taxAmount} onChange={(value) => updateHeader('taxAmount', value)} /><CalculationValue label="計算目安" value={calculatedTaxReference(editor.items.map(item => ({ productName: item.productName, amount: nullableNumber(item.amount) })), nullableNumber(editor.header.taxRate), editor.header.taxTreatment)} /></span></label>
      <label className="purchase-statement-tax-field">消費税区分<select aria-label="消費税区分" value={editor.header.taxTreatment} onChange={(event) => updateHeader('taxTreatment', event.target.value)} required><option value=""></option><option value="exclusive">税抜</option><option value="inclusive">税込</option></select></label>
      <label className={`purchase-statement-tax-field${importedTotalMismatch(editor) ? ' calculation-mismatch' : ''}`}>税込合計金額<span className="purchase-statement-calculation-pair"><MoneyInput ariaLabel="税込合計金額" value={editor.sourceType === 'manual' ? calculatedTotal(editor.items, editor.header.taxAmount, editor.header.taxTreatment) : editor.header.totalAmount} onChange={(value) => updateHeader('totalAmount', value)} readOnly={editor.sourceType === 'manual'} /><CalculationValue value={calculatedTotal(editor.items, editor.header.taxAmount, editor.header.taxTreatment)} /></span>{importedTotalMismatch(editor) && <small>税区分に基づく明細金額の合計と一致しません</small>}</label>
    </div></div></section>
    <section className="purchase-statement-details purchase-statement-card"><div className="purchase-statement-section-heading purchase-statement-card-heading"><h3>明細情報</h3><button className="secondary-button" type="button" onClick={addItem} disabled={busy}><Plus size={17} />明細を追加</button></div>
      <div className="purchase-statement-table-wrap"><table><thead><tr><th>行</th><th>産年</th><th>産地</th><th>品名</th><th>数量</th><th>単位</th><th>単価</th><th>金額</th><th></th></tr></thead><tbody>{editor.items.map((item, index) => <tr key={index}>
        <td data-label="行">{index + 1}</td>
        <td data-label="産年"><JapaneseCropYearInput value={item.cropYear} onChange={(value) => updateItem(index, 'cropYear', value)} /></td>
        <td data-label="産地"><input list="statement-origin-list" style={detailFieldSize(item.origin, 4)} value={item.origin} onChange={(event) => updateItem(index, 'origin', event.target.value)} /></td>
        <td data-label="品名"><input list="statement-product-list" style={detailFieldSize(item.productName, 8)} value={item.productName} onChange={(event) => updateItem(index, 'productName', event.target.value)} required /></td>
        <td data-label="数量"><input type="number" min="0.001" step="0.001" inputMode="decimal" style={detailFieldSize(item.quantity, 4)} value={item.quantity} onChange={(event) => updateItem(index, 'quantity', event.target.value)} required={item.productName.trim() !== '免税'} /></td>
        <td data-label="単位"><input style={detailFieldSize(item.unit, 3)} value={item.unit} onChange={(event) => updateItem(index, 'unit', event.target.value)} /></td>
        <td data-label="単価"><MoneyInput compact value={item.unitPrice} onChange={(value) => updateItem(index, 'unitPrice', value)} /></td>
        <td data-label="金額" className={itemAmountMismatch(item) ? 'calculation-mismatch' : ''}><MoneyInput compact value={item.amount} onChange={(value) => updateItem(index, 'amount', value)} required={item.productName.trim() === '免税'} />{item.productName.trim() === '免税' ? <small>マイナス金額で入力</small> : <CalculationValue value={calculatedItemAmount(item)} />}{itemAmountMismatch(item) && <small>数量×単価と不一致</small>}</td>
        <td><button className="icon-button delete-icon" type="button" title="明細を削除" aria-label={`${index + 1}行目を削除`} onClick={() => removeItem(index)} disabled={busy || editor.items.length === 1}><Trash2 size={17} /></button></td>
      </tr>)}</tbody></table></div>
    </section>
    <div className="modal-actions">
      {editor.pending && selectedStatement && canDeleteStatement(selectedStatement) && <button className="danger-button" type="button" onClick={() => void deleteStatement(selectedStatement)} disabled={busy}><Trash2 size={17} />削除</button>}
      <button className="secondary-button" type="button" onClick={closeEditor} disabled={busy}>取消</button>
      <button className={canConfirmPending ? 'secondary-button' : 'primary-button'} type="submit" disabled={busy}><Save size={18} />
        {busy ? '処理中...' : editor.pending ? '修正を保存' : editor.id ? '仕切書を保存' : '確認待ちに保存'}
      </button>
      {editor.pending && canConfirmPending && <button className="primary-button" type="button" onClick={() => void runStatementSave(saveStatement)}
        disabled={busy || (editor.sourceType === 'camera' && !selectedStatement?.image_path)}><Check size={18} />確認して確定</button>}
    </div>
    <datalist id="statement-recipient-list">{suggestions('recipient').map((value) => <option value={value} key={value} />)}</datalist>
    <datalist id="statement-origin-list">{suggestions('origin').map((value) => <option value={value} key={value} />)}</datalist>
    <datalist id="statement-product-list">{suggestions('product').map((value) => <option value={value} key={value} />)}</datalist>
  </form>

  const statementDetail = selectedStatement && <section className="purchase-statement-detail-screen" aria-label="仕切書の詳細">
    {selectedStatement.pending && <div className="notice warning" role="status">{selectedStatement.created_by_worker_id === workerId ? '読取者本人は確認できません。別の担当者に確認を依頼してください。' : '確認待ち'}</div>}
    <div className="purchase-statement-detail-heading">
      <button className="secondary-button" type="button" onClick={() => { closeImage(false); setSelectedStatement(null) }}><ArrowLeft size={18} />一覧に戻る</button>
      <div><div className="purchase-statement-title-row"><h2>仕切書№ {selectedStatement.document_number || '未読取'}</h2>{statementStatus(selectedStatement)}{statementConfirmation(selectedStatement)}</div>
        <p className="purchase-statement-reader-info">読取者 {selectedStatement.created_by_worker_name || '―'}　{selectedStatement.created_at && new Date(selectedStatement.created_at).toLocaleString('ja-JP')}</p></div>
    </div>
    <section className="purchase-statement-card">
      <h3 className="purchase-statement-card-heading">仕切書情報</h3>
      <div className={`purchase-statement-information-layout${selectedStatement.image_path ? ' has-preview' : ''}`}>
        {statementImagePreview(selectedStatement)}
        <dl className="purchase-statement-detail-summary">
          <div><dt>日付</dt><dd>{renderStatementDate(selectedStatement)}</dd></div>
          <div><dt>仕切書№</dt><dd>{selectedStatement.document_number || '―'}</dd></div>
          <div><dt>担当者</dt><dd>{selectedStatement.recipient || '―'}</dd></div>
          <div><dt>仕入先</dt><dd>{selectedStatement.issuer || '―'}</dd></div>
          <div><dt>登録番号</dt><dd>{selectedStatement.invoice_number || '―'}</dd></div>
          <div className={statementWarehouse(selectedStatement) === '―' ? 'purchase-statement-warehouse-missing' : undefined}><dt>保管先倉庫</dt><dd>{statementWarehouse(selectedStatement) === '―' ? '未選択' : statementWarehouse(selectedStatement)}</dd></div>
          <div><dt>支払方法</dt><dd>{paymentMethodLabel(selectedStatement.payment_method)}</dd></div>
          <div className="purchase-statement-tax-field"><dt>税率</dt><dd>{selectedStatement.tax_rate == null ? '―' : `${selectedStatement.tax_rate}%`}</dd></div>
          <div className="purchase-statement-tax-field"><dt>消費税額</dt><dd className="purchase-statement-calculation-pair"><span>{formatMoney(selectedStatement.tax_amount) || '―'}</span><CalculationValue label="計算目安" value={calculatedTaxReference(selectedStatement.items.map(item => ({ productName: item.product_name, amount: item.amount })), selectedStatement.tax_rate, selectedStatement.tax_treatment)} /></dd></div>
          <div className="purchase-statement-tax-field"><dt>消費税区分</dt><dd>{taxTreatmentLabel(selectedStatement.tax_treatment)}</dd></div>
          <div className="purchase-statement-tax-field"><dt>税込合計金額</dt><dd className="purchase-statement-calculation-pair"><span>{formatMoney(selectedStatement.total_amount) || '―'}</span><CalculationValue value={calculatedTotal(selectedStatement.items, selectedStatement.tax_amount, selectedStatement.tax_treatment)} /></dd></div>
        </dl>
      </div>
    </section>
    <section className="purchase-statement-card purchase-statement-details">
      <h3 className="purchase-statement-card-heading">明細情報</h3>
      <div className="purchase-statement-table-wrap"><table><thead><tr><th>行</th><th>産年</th><th>産地</th><th>品名</th><th>数量</th><th>単位</th><th>単価</th><th>金額</th></tr></thead><tbody>{selectedStatement.items.map((item, index) => <tr key={item.id}>
        <td data-label="行">{index + 1}</td><td data-label="産年">{formatJapaneseCropYear(item.crop_year)}</td><td data-label="産地">{item.origin}</td><td data-label="品名">{item.product_name}</td><td data-label="数量" className="number-cell">{item.quantity == null ? '' : Number(item.quantity).toLocaleString('ja-JP')}</td><td data-label="単位">{item.unit}</td><td data-label="単価" className="number-cell">{formatMoney(item.unit_price)}</td><td data-label="金額" className="number-cell">{formatMoney(item.amount)}{item.product_name.trim() !== '免税' && <CalculationValue value={calculatedLineAmount(item.product_name, item.quantity, item.unit_price)} />}</td>
      </tr>)}</tbody></table></div>
    </section>
    <div className="purchase-statement-detail-actions">{canEditStatement(selectedStatement) && <button className="primary-button" type="button" onClick={() => selectedStatement.pending ? openOverviewStatement(selectedStatement) : editStatement(selectedStatement)} disabled={busy}><Pencil size={17} />{selectedStatement.pending ? '確認・修正' : '編集'}</button>}{canDeleteStatement(selectedStatement) && <button className="danger-button" type="button" onClick={() => void deleteStatement(selectedStatement)} disabled={busy}><Trash2 size={17} />削除</button>}</div>
  </section>

  const visibleCaptureJobs = captureJobs.filter(job => job.status !== 'succeeded' && job.status !== 'cancelled')

  return <div className="purchase-statement-page">
    <div className="page-heading"><p>{mode === 'reader' ? '仕切書読込み' : mode === 'list' ? selectedStatement ? '仕切書詳細' : '仕入情報 / 一覧' : mode === 'new' ? '仕入情報 / 新規作成' : mode === 'rice-total' ? '仕入情報 / 合計(米)' : 'マスタ管理'}</p></div>
    {notice && !(mode === 'list' && editor && notice.type === 'error') && <div className={`notice ${notice.type}`} role={notice.type === 'error' ? 'alert' : 'status'}>{notice.text}</div>}
    {mode === 'reader' && canOperate && <>
      <input ref={cameraRef} className="visually-hidden" type="file" accept="image/*" capture="environment" onChange={(event) => { const file = event.target.files?.[0]; if (file) void preparePhoto(file) }} />
      <section className="section-band purchase-statement-actions"><div><h2>仕切書読込み</h2>{captureCount > 0 && <p>今回の受付：{captureCount}件</p>}</div><div><button className="primary-button" type="button" onClick={() => cameraRef.current?.click()} disabled={busy || Boolean(captureRetry) || Boolean(uploadRetry)}><Camera size={20} />{busy ? '画像保存中...' : captureCount > 0 ? '次の仕切書を読み取る' : '撮影・画像を選択'}</button><button className="secondary-button" type="button" onClick={startManual} disabled={busy || Boolean(captureRetry) || Boolean(uploadRetry)}><Keyboard size={20} />手入力</button></div></section>
      {uploadRetry && !busy && <div className="purchase-statement-retry"><button className="secondary-button" type="button" onClick={() => void retryPhotoUpload()}><RefreshCw size={18} />画像保存を再試行</button><span role="alert">この画像はまだ保存が完了していません。</span></div>}
      {captureRetry && !busy && <div className="purchase-statement-retry"><button className="secondary-button" type="button" onClick={() => void retryCapture()}><RefreshCw size={18} />保存を再試行</button></div>}
      {editorForm}
    </>}
    {mode === 'new' && canOperate && <>
      {editorForm}
    </>}
    {mode === 'rice-total' && (loadingStatements || !mastersLoaded ? <div className="empty-state">集計データを読み込んでいます</div> : <RicePurchaseSummary statements={statements} masters={masters} purchaseMasters={purchaseInventoryMasters} />)}
    {(mode === 'reader' || (mode === 'list' && !selectedStatement)) && <section className="purchase-queue-section" aria-label="画像解析の待ち行列">
      <div className="purchase-statement-section-heading"><h2>画像解析</h2><button className="icon-button" type="button" title="解析状況を再読込" aria-label="解析状況を再読込" onClick={() => void loadCaptureJobs()}><RefreshCw size={18} /></button></div>
      {queueError && <p className="notice error" role="alert">解析状況を取得できませんでした。{queueError}</p>}
      <div className="purchase-queue-counts" role="status">解析待ち {visibleCaptureJobs.filter(job => job.status === 'queued').length}件 ／ 解析中 {visibleCaptureJobs.filter(job => job.status === 'processing').length}件 ／ 失敗 {visibleCaptureJobs.filter(job => job.status === 'failed').length}件</div>
      <div className="purchase-queue-wrap"><table className="purchase-queue-table"><thead><tr><th>保存日時</th><th>読取者</th><th>状態</th><th>仕切書</th><th>画像</th><th>操作</th></tr></thead><tbody>
        {visibleCaptureJobs.map(job => <tr key={job.id} data-status={job.status}>
          <td>{new Date(job.created_at).toLocaleString('ja-JP')}</td><td>{job.reader_name}</td><td><strong>{jobStatusLabels[job.status]}</strong>{job.status === 'failed' && <small className="purchase-queue-failure"><b>失敗原因：</b>{captureFailureReason(job.error)}</small>}</td><td>{job.document_number || '―'}</td>
          <td><button className="icon-button" type="button" title="保存画像を表示" aria-label={`${job.reader_name}の保存画像を表示`} disabled={job.status === 'uploading'} onClick={(event) => {
            imageTriggerRef.current = event.currentTarget
            void openJobImage(job)
          }}><FileImage size={18} /></button></td>
          <td>{job.status === 'failed' && canOperate && <div className="purchase-queue-actions">
            <button className="secondary-button" type="button" disabled={Boolean(updatingJob)} onClick={() => void retryJob(job)}><RefreshCw size={16} />再試行</button>
            {(isAdmin || job.reader_id === workerId) && <button className="secondary-button" type="button" disabled={Boolean(updatingJob)} onClick={() => void dismissFailedJob(job)}><Trash2 size={16} />待ち行列から外す</button>}
          </div>}</td>
        </tr>)}
        {visibleCaptureJobs.length === 0 && <tr><td colSpan={6} className="empty-state">待ち行列に画像はありません</td></tr>}
      </tbody></table></div>
    </section>}
    {mode === 'list' && <>
      {selectedStatement ? editor ? <section className="purchase-statement-edit-screen" aria-label={editor.pending ? '仕切書を確認' : '仕切書を編集'}>{editorForm}</section> : statementDetail : <>
        <form className="purchase-statement-filters" aria-label="仕切書の検索条件" onSubmit={(event) => {
          event.preventDefault()
          if (event.currentTarget.querySelector('[aria-invalid="true"]')) return
          if (filterDraft.from && filterDraft.to && filterDraft.from > filterDraft.to) {
            setFilterError('日付範囲の開始日が終了日より後になっています。')
            return
          }
          setFilterError('')
          setFilters({ ...filterDraft })
          void loadStatements()
        }}>
          <div className="purchase-filter-date" role="group" aria-label="日付範囲">
            <span className="purchase-filter-label">日付範囲</span>
            <div className="purchase-filter-date-range">
              <JapaneseDateInput aria-label="開始日" placeholder="指定なし" value={filterDraft.from} onChange={from => { setFilterDraft(current => ({ ...current, from })); setFilterError('') }} />
              <span aria-hidden="true">～</span>
              <JapaneseDateInput aria-label="終了日" placeholder="指定なし" value={filterDraft.to} onChange={to => { setFilterDraft(current => ({ ...current, to })); setFilterError('') }} />
            </div>
          </div>
          <label className="purchase-filter-recipient">担当者<select aria-label="担当者" value={filterDraft.recipient} onChange={event => setFilterDraft(current => ({ ...current, recipient: event.target.value }))}><option value="">すべて</option>{filterRecipients.map(name => <option key={name} value={name}>{name}</option>)}</select></label>
          <label className="purchase-filter-issuer">仕入先<input aria-label="仕入先" value={filterDraft.issuer} placeholder="部分一致" onChange={event => setFilterDraft(current => ({ ...current, issuer: event.target.value }))} /></label>
          <label className="purchase-filter-number">仕切書No<input aria-label="仕切書No" value={filterDraft.documentNumber} inputMode="numeric" placeholder="5桁の整数" onChange={event => setFilterDraft(current => ({ ...current, documentNumber: event.target.value }))} /></label>
          <label className="purchase-filter-content">産地・品名<input aria-label="産地・品名" value={filterDraft.content} placeholder="部分一致" onChange={event => setFilterDraft(current => ({ ...current, content: event.target.value }))} /></label>
          <label className="purchase-filter-status">状態<select aria-label="状態" value={filterDraft.status} onChange={event => setFilterDraft(current => ({ ...current, status: event.target.value as StatementFilters['status'] }))}><option value="all">すべて</option><option value="pending">確認待ち</option></select></label>
          <div className="purchase-filter-actions"><button className="primary-button" type="submit" disabled={loadingStatements}><Search size={18} />{loadingStatements ? '読込中' : '検索'}</button></div>
          {filterError && <p className="notice error purchase-filter-error" role="alert">{filterError}</p>}
        </form>
        <div className="purchase-statement-list-count">{loadingStatements ? '一覧を読み込んでいます' : `${displayedStatements.length}仕切書・${displayedStatements.reduce((sum, statement) => sum + statement.items.filter(isStatementOverviewItem).length, 0)}明細`}</div>
        <div className="purchase-statement-overview-wrap"><table className="purchase-statement-overview"><thead><tr><th>状態</th><th>仕切書№</th><th>内容</th><th>数量</th><th>単価</th><th>日付</th><th>担当者</th><th>金額（税込）</th><th>仕入先</th><th>読取者</th><th>読取日時</th><th>画像</th><th>№</th></tr></thead>
          {displayedStatements.map((statement, statementIndex) => {
            const visibleItems = statement.items.filter(isStatementOverviewItem)
            const rows: Array<StoredItem | null> = visibleItems.length > 0 ? visibleItems : [null]
            const open = () => openOverviewStatement(statement)
            return <tbody className={`${statementIndex % 2 === 0 ? 'statement-even' : 'statement-odd'} ${statement.pending ? 'purchase-statement-pending-rows' : ''}`} key={statement.id}>{rows.map((item, itemIndex) => <tr key={item?.id ?? statement.id} onClick={open}>
              {itemIndex === 0 && <><td className="purchase-statement-review-status" rowSpan={rows.length}>{statement.pending ? '確認待ち' : ''}</td><td rowSpan={rows.length}><button className="purchase-statement-number-link" type="button" onClick={(event) => { event.stopPropagation(); open() }}>{statement.document_number || '№未読取'}</button></td></>}
              <td>{item ? [formatJapaneseCropYear(item.crop_year), item.origin, item.product_name].filter(Boolean).join(' ') : ''}</td><td className="number-cell">{item?.quantity == null ? '' : `${Number(item.quantity).toLocaleString('ja-JP')}${item.unit ? ` ${item.unit}` : ''}`}</td><td className="number-cell">{item?.unit_price == null ? '' : Number(item.unit_price).toLocaleString('ja-JP')}</td>
              {itemIndex === 0 && <><td rowSpan={rows.length}>{renderStatementDate(statement)}</td><td rowSpan={rows.length}>{statement.recipient || '―'}</td><td className="number-cell" rowSpan={rows.length}>{statement.total_amount == null ? '―' : Number(statement.total_amount).toLocaleString('ja-JP')}</td><td rowSpan={rows.length}>{statement.issuer || '―'}</td><td rowSpan={rows.length}>{statement.created_by_worker_name || '―'}</td><td rowSpan={rows.length}>{statement.created_at ? new Date(statement.created_at).toLocaleString('ja-JP') : '―'}</td><td rowSpan={rows.length}>{statement.source_type === 'manual' ? '手入力' : statement.image_path ? '保存済み' : statement.pending ? '保存未完了' : '―'}</td><td rowSpan={rows.length}>{statement.id}</td></>}
            </tr>)}</tbody>
          })}
        </table></div>
        {!loadingStatements && displayedStatements.length === 0 && <div className="empty-state">{Object.values(filters).some(value => value !== '' && value !== 'all') ? '条件に一致する仕切書はありません' : '登録された仕切書はありません'}</div>}
      </>}
    </>}
    {mode === 'master' && isAdmin && <div className="purchase-statement-master-grid" id="statement-master-panel" role="tabpanel" aria-labelledby={`statement-master-tab-${masterTab}`}>
      {standardMasterTypes.map((type) => {
        const items = masters.filter((item) => item.value_type === type)
        return <section className="section-band" key={type}>
          <div className="purchase-statement-master-heading"><h2>{type === 'category' ? '種別' : masterTabs.find(tab => tab.id === type)?.label ?? masterLabels[type]}</h2></div>
          <div className="purchase-statement-master-table-wrap">
            <table className="purchase-statement-master-table standard"><thead><tr><th>{masterFieldLabels[type]}</th>{type === 'recipient' && <th>名字（画像照合用）</th>}<th>並び順</th><th>削除</th></tr></thead><tbody>
              {items.map((item, index) => <tr key={item.id}><td><input value={masterNameEdits[item.id] ?? item.name} onChange={(event) => setMasterNameEdits((current) => ({ ...current, [item.id]: event.target.value }))} aria-label={`${item.name}の名称`} /></td>{type === 'recipient' && <td><input value={masterSurnameEdits[item.id] ?? ''} onChange={(event) => setMasterSurnameEdits((current) => ({ ...current, [item.id]: event.target.value }))} aria-label={`${item.name}の名字`} /></td>}<td><span className="master-order-buttons"><button className="icon-button" type="button" title="上へ移動" aria-label={`${item.name}を上へ移動`} onClick={() => moveMaster(item, -1)} disabled={busy || index === 0}><ChevronUp size={17} /></button><button className="icon-button" type="button" title="下へ移動" aria-label={`${item.name}を下へ移動`} onClick={() => moveMaster(item, 1)} disabled={busy || index === items.length - 1}><ChevronDown size={17} /></button></span></td><td><button className="icon-button delete-icon" type="button" title="削除" aria-label={`${item.name}を削除`} onClick={() => void deleteMaster(item)} disabled={busy}><Trash2 size={17} /></button></td></tr>)}
              {items.length === 0 && <tr><td colSpan={type === 'recipient' ? 4 : 3} className="empty-state">登録されていません</td></tr>}
            </tbody></table>
          </div>
          <div className="purchase-statement-master-footer"><form className="purchase-statement-master-add-form" onSubmit={(event) => { event.preventDefault(); void saveMaster(type) }}><input value={masterDrafts[type]} onChange={(event) => setMasterDrafts((current) => ({ ...current, [type]: event.target.value }))} placeholder={`${masterFieldLabels[type]}を入力`} aria-label={masterFieldLabels[type]} required />{type === 'recipient' && <input value={recipientSurnameDraft} onChange={(event) => setRecipientSurnameDraft(event.target.value)} placeholder="名字（画像照合用）" aria-label="社員の名字" required />}<button className="secondary-button" disabled={busy}><Plus size={17} />追加</button></form><button className="primary-button" type="button" onClick={() => void saveMasterGroup(type)} disabled={busy || items.length === 0}><Save size={17} />変更を保存</button></div>
        </section>
      })}
      {masterTab === 'product' && <section className="section-band purchase-statement-product-master"><div className="purchase-statement-master-heading"><h2>在庫商品管理</h2><button className="secondary-button" type="button" onClick={sortProducts} disabled={busy || masters.filter(item => item.value_type === 'product').length < 2}>五十音順で並べ替え</button></div><p className="product-master-order-help">つまみを上下にドラッグして並び替え、「変更を保存」で確定します。</p><div className="purchase-statement-master-table-wrap product"><table className="purchase-statement-master-table product"><thead><tr><th>種別</th><th>品名</th><th>単位</th><th>くず米</th><th>並び順</th><th>削除</th></tr></thead><tbody>{masters.filter((item) => item.value_type === 'product').map((item, index, items) => {
        const settings = productEdits[item.id] ?? { categoryId: item.product_category_id ?? '', isVarietyRice: item.is_variety_rice, unit: item.unit ?? '' }
        return <tr key={item.id} data-product-master-id={item.id} className={productDrop?.sourceId === item.id ? 'product-master-dragging' : productDrop?.targetId === item.id ? productDrop.after ? 'product-master-drop-after' : 'product-master-drop-before' : undefined}><td><div className="product-master-category"><button className="icon-button product-master-drag-handle" type="button" title="ドラッグして並び替え" aria-label={`${item.name}をドラッグして並び替え`} disabled={busy || items.length < 2} onPointerDown={event => startProductDrag(event, item.id)} onPointerMove={moveProductDrag} onPointerUp={event => endProductDrag(event, true)} onPointerCancel={event => endProductDrag(event, false)} onLostPointerCapture={event => endProductDrag(event, false)}><GripVertical size={20} aria-hidden="true" /></button><select value={settings.categoryId} onChange={(event) => setProductEdits((current) => ({ ...current, [item.id]: { ...settings, categoryId: event.target.value } }))} aria-label={`${item.name}の種別`}><option value="">種別未設定</option>{categoryOptions.map((category) => <option value={category.id} key={category.id}>{category.name}</option>)}</select></div></td><td><input value={masterNameEdits[item.id] ?? item.name} onChange={(event) => setMasterNameEdits((current) => ({ ...current, [item.id]: event.target.value }))} aria-label={`${item.name}の名称`} /></td><td><input className="product-unit-input" value={settings.unit} maxLength={30} onChange={event => setProductEdits(current => ({ ...current, [item.id]: { ...settings, unit: event.target.value } }))} aria-label={item.name + 'の単位'} /></td><td><label className="checkbox-field compact"><input type="checkbox" checked={settings.isVarietyRice} onChange={(event) => setProductEdits((current) => ({ ...current, [item.id]: { ...settings, isVarietyRice: event.target.checked } }))} /><span className="visually-hidden">{item.name}をくず米に設定</span></label></td><td><span className="master-order-buttons"><button className="icon-button" type="button" title="上へ移動" aria-label={`${item.name}を上へ移動`} onClick={() => moveMaster(item, -1)} disabled={busy || index === 0}><ChevronUp size={17} /></button><button className="icon-button" type="button" title="下へ移動" aria-label={`${item.name}を下へ移動`} onClick={() => moveMaster(item, 1)} disabled={busy || index === items.length - 1}><ChevronDown size={17} /></button></span></td><td><button className="icon-button delete-icon" type="button" title="削除" aria-label={`${item.name}を削除`} onClick={() => void deleteMaster(item)} disabled={busy}><Trash2 size={17} /></button></td></tr>
      })}{masters.every((item) => item.value_type !== 'product') && <tr><td colSpan={6} className="empty-state">登録されていません</td></tr>}</tbody></table></div><div className="purchase-statement-master-footer"><form className="purchase-statement-master-add-form" onSubmit={(event) => { event.preventDefault(); void saveMaster('product') }}><select value={productCategoryId} onChange={(event) => setProductCategoryId(event.target.value)} aria-label="品名の種別"><option value="">種別未設定</option>{categoryOptions.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}</select><input value={masterDrafts.product} onChange={(event) => setMasterDrafts((current) => ({ ...current, product: event.target.value }))} placeholder="品名を入力" required /><input className="product-unit-input" value={productUnit} maxLength={30} onChange={event => setProductUnit(event.target.value)} placeholder="単位" aria-label="単位" /><label className="checkbox-field"><input type="checkbox" checked={productIsVarietyRice} onChange={(event) => setProductIsVarietyRice(event.target.checked)} />くず米</label><button className="secondary-button" disabled={busy}><Plus size={17} />追加</button></form><button className="primary-button" type="button" onClick={() => void saveMasterGroup('product')} disabled={busy || masters.every((item) => item.value_type !== 'product')}><Save size={17} />変更を保存</button></div></section>}
      {masterTab === 'purchaseInventory' && <section className="section-band purchase-inventory-master">
        <div className="purchase-statement-master-heading"><h2>{purchaseInventoryEditId ? purchaseInventoryEditId === 'new' ? '仕入商品を新規作成' : '仕入商品を編集' : '仕入商品管理'}</h2>
          {!purchaseInventoryEditId && <button className="primary-button" type="button" onClick={() => openPurchaseInventoryEdit()} disabled={busy}><Plus size={17} />新規作成</button>}
        </div>
        {purchaseInventoryEditId ? <form className="purchase-inventory-editor" onSubmit={event => { event.preventDefault(); void savePurchaseInventoryMaster() }}>
          <label>品名<input value={purchaseInventoryDraft.name} onChange={event => setPurchaseInventoryDraft(current => ({ ...current, name: event.target.value }))} required /></label>
          <label>在庫計上先
            <span className="purchase-inventory-search"><Search size={17} /><input aria-label="在庫商品を検索" placeholder="種別・品名で絞り込み" value={purchaseInventorySearch} onChange={event => setPurchaseInventorySearch(event.target.value)} /></span>
            <span className="purchase-inventory-destination">
              <select aria-label="在庫計上先" value={purchaseInventoryDraft.inventoryProductId} onChange={event => setPurchaseInventoryDraft(current => ({ ...current, inventoryProductId: event.target.value }))} required>
                <option value="">在庫商品を選択してください</option>
                {filteredInventoryProducts.map(product => <option key={product.id} value={product.id}>{product.product_category_name ? product.product_category_name + ' / ' + product.name : product.name}</option>)}
              </select>
              <span className="purchase-inventory-unit" aria-label="在庫計上先の単位">{selectedInventoryProduct?.unit || '未設定'}</span>
            </span>
          </label>
          <div className="purchase-inventory-switch"><span>くず米種別</span><button className="toggle-switch" type="button" role="switch" aria-label="くず米種別" aria-checked={purchaseInventoryDraft.isScrapRice} onClick={() => setPurchaseInventoryDraft(current => ({ ...current, isScrapRice: !current.isScrapRice }))}><span /></button><span>{purchaseInventoryDraft.isScrapRice ? 'ON' : 'OFF'}</span></div>
          <label>仕切書キーワード<textarea rows={4} required value={purchaseInventoryDraft.keywords} onChange={event => setPurchaseInventoryDraft(current => ({ ...current, keywords: event.target.value }))} placeholder="読取り対象のキーワードを改行または「、」で区切って入力" /></label>
          <div className="modal-actions">
            <button className="primary-button" type="submit" disabled={busy}><Save size={17} />{purchaseInventoryEditId === 'new' ? '登録' : '更新'}</button>
            <button className="secondary-button" type="button" onClick={() => { setPurchaseInventoryEditId(null); setNotice(null) }} disabled={busy}>キャンセル</button>
            {purchaseInventoryEditId !== 'new' && <button className="danger-button" type="button" disabled={busy} onClick={() => { const item = purchaseInventoryMasters.find(product => product.id === purchaseInventoryEditId); if (item) void deletePurchaseInventoryMaster(item) }}><Trash2 size={17} />削除</button>}
          </div>
        </form> : <>
          <p className="product-master-order-help">つまみを上下にドラッグして並び替えます。並び順は自動保存されます。</p>
          <div className="purchase-statement-master-table-wrap"><table className="purchase-statement-master-table purchase-inventory-list">
            <thead><tr><th>種別</th><th>品名</th><th>くず米種別</th></tr></thead>
            <tbody>{purchaseInventoryMasters.map(item => {
              const destination = masters.find(product => product.id === item.inventory_product_id)
              const scrap = item.is_scrap_rice ?? Boolean(item.scrap_type_product_id)
              return <tr key={item.id} data-product-master-id={item.id} className={productDrop?.sourceId === item.id ? 'product-master-dragging' : productDrop?.targetId === item.id ? productDrop.after ? 'product-master-drop-after' : 'product-master-drop-before' : undefined} onClick={() => { if (!busy) openPurchaseInventoryEdit(item) }}>
                <td><div className="product-master-category"><button className="icon-button product-master-drag-handle" type="button" title="ドラッグして並び替え" aria-label={item.name + 'をドラッグして並び替え'} disabled={busy || purchaseInventoryMasters.length < 2} onClick={event => event.stopPropagation()} onPointerDown={event => startProductDrag(event, item.id)} onPointerMove={moveProductDrag} onPointerUp={event => endProductDrag(event, true)} onPointerCancel={event => endProductDrag(event, false)} onLostPointerCapture={event => endProductDrag(event, false)}><GripVertical size={18} /></button>{destination?.product_category_name || '未設定'}</div></td>
                <td><button type="button" className="purchase-inventory-name" onClick={event => { event.stopPropagation(); openPurchaseInventoryEdit(item) }} disabled={busy}>{item.name}</button></td>
                <td>{scrap ? 'ON' : 'OFF'}</td>
              </tr>
            })}{purchaseInventoryMasters.length === 0 && <tr><td colSpan={3} className="empty-state">登録されていません</td></tr>}</tbody>
          </table></div>
        </>}
      </section>}
      </div>}
    {duplicateStatement && editor && <div className="modal-backdrop" role="presentation"><section className="registration-modal purchase-statement-duplicate-modal" role="dialog" aria-modal="true" aria-labelledby="purchase-statement-duplicate-title"><div className="modal-header"><div><h2 id="purchase-statement-duplicate-title">同じ仕切書№が登録されています</h2><p>仕切書№「{duplicateStatement.document_number}」は{formatJapaneseDate(duplicateStatement.statement_date)}に登録済みです。</p></div></div><p>現在の内容で既存の仕切書を上書きしますか？</p><div className="modal-actions"><button className="secondary-button" type="button" onClick={() => setDuplicateStatement(null)} disabled={busy}>キャンセル</button><button className="primary-button" type="button" onClick={() => void runStatementSave(() => persistStatement(duplicateStatement.id))} disabled={busy}><Save size={18} />{busy ? '上書き中...' : '上書き'}</button></div></section></div>}
    {confirmationError && <dialog ref={confirmationErrorDialogRef} className="registration-modal purchase-statement-confirm-error-modal" role="alertdialog" aria-labelledby="statement-confirm-error-title" aria-describedby="statement-confirm-error-message" onClose={() => setConfirmationError('')}>
      <h2 id="statement-confirm-error-title">仕切書を確定できませんでした</h2>
      <p id="statement-confirm-error-message">{confirmationError}</p>
      <div className="purchase-statement-confirm-error-actions"><button className="primary-button" type="button" autoFocus onClick={() => confirmationErrorDialogRef.current?.close()}>閉じる</button></div>
    </dialog>}
    {viewingImageUrl && <dialog ref={imageDialogRef} className="registration-modal purchase-statement-image-modal" aria-label="保存した仕切書画像"
      onClose={() => closeImage()}
      onClick={(event) => { if (event.target === event.currentTarget) event.currentTarget.close() }}>
      <div className="modal-header"><h2>保存した仕切書画像</h2><button className="secondary-button" type="button" aria-label="画像を閉じる" onClick={() => imageDialogRef.current?.close()}><X size={18} />閉じる</button></div>
      {imageDisplayFailed ? <div className="notice error" role="alert">画像を表示できませんでした。閉じてから「画像を表示」をもう一度押してください。</div>
        : <PurchaseStatementImageViewer key={viewingImageUrl} url={viewingImageUrl} onError={() => setImageDisplayFailed(true)} />}
    </dialog>}
  </div>
}

