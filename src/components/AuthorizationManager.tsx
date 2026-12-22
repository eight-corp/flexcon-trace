import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react'
import { createPortal } from 'react-dom'
import { ArrowDown, ArrowUp, ClipboardList, FileUp, Filter, FilterX, Plus, Printer, Save, Trash2, X } from 'lucide-react'
import type { CellValue } from 'read-excel-file/browser'
import { supabase } from '../lib/supabase'
import { loadAllRows } from '../lib/loadAllRows'
import { inspectionReportingDate, matchesReportingPeriod, selectedReportingYear } from '../lib/reportingPeriod'
import { useReportingPeriod } from '../lib/reportingPeriodContext'
import { useCalendarMode } from '../lib/calendarMode'
import { authorizationAddError, sameAuthorizationPerson } from '../lib/authorizationValidation'
import { AUTHORIZATION_COLUMNS, AUTHORIZATION_NO_COLLATOR, authorizationColumnValue, selectAuthorizations, withAuthorizationAddRow, type AuthorizationColumn, type AuthorizationFilters, type AuthorizationSort } from '../lib/authorizationTable'
import type { AuthorizationRecord } from '../types'
import { ToggleSwitch } from './ToggleSwitch'
import { TableColumnFilter } from './TableColumnFilter'
import { INSPECTION_DOCUMENT_NAMES, InspectionPrintStatus, type InspectionDocument, type InspectionPrintCounts } from './InspectionPrintStatus'
import { InspectionDocumentDialog } from './InspectionDocumentDialog'
import { AuthorizationAnnualYieldPanel } from './AuthorizationAnnualYield'

const PRINT_COLUMNS: InspectionDocument[] = ['grading_notice', 'inspection_ledger']
const LIST_PRINT_COLUMNS = AUTHORIZATION_COLUMNS.filter(({ key }) => (
  ['authorization_no', 'full_name', 'address', 'phone', 'crop_type', 'notes'].includes(key)
))
const RECEIPT_PRINT_FIELDS = ['authorization_received', 'seed_purchase_slip', 'farming_plan'] as const
const isReceiptPrintField = (key: AuthorizationColumn): key is typeof RECEIPT_PRINT_FIELDS[number] =>
  RECEIPT_PRINT_FIELDS.some((field) => field === key)
const LIST_PRINT_COLUMNS_WITH_RECEIPTS = AUTHORIZATION_COLUMNS.filter(({ key }) =>
  isReceiptPrintField(key) || LIST_PRINT_COLUMNS.some((column) => column.key === key)
)

type Props = {
  workerId: string
  isAdmin: boolean
  listState: AuthorizationListState
  onListStateChange: Dispatch<SetStateAction<AuthorizationListState>>
  listScrollRef: RefObject<AuthorizationListScroll>
  onOpenInspections: (authorizationId: string) => void
}
export type AuthorizationListState = {
  sort: AuthorizationSort
  columnFilters: AuthorizationFilters
  textFilters: Partial<Record<AuthorizationColumn, string>>
}
export type AuthorizationListScroll = { top: number; left: number; pageTop: number; pageLeft: number; mainTop: number; mainLeft: number }
type Notice = { type: 'success' | 'error'; text: string } | null

type ImportRecord = {
  authorization_no: string
  full_name: string
  seed_purchase_slip: boolean | null
  farming_plan: boolean | null
  address: string | null
  prefecture: string | null
  municipality: string | null
  phone: string | null
  crop_type: string | null
  feed_rice_variety: string | null
  notes: string | null
}

type FormState = {
  authorization_no: string
  full_name: string
  authorization_received: boolean
  seed_purchase_slip: boolean
  farming_plan: boolean
  address: string
  prefecture: string
  municipality: string
  phone: string
  crop_type: string
  feed_rice_variety: string
  notes: string
}

type EditableFlagField = 'authorization_received' | 'seed_purchase_slip' | 'farming_plan'
type AnnualReceipts = Pick<FormState, EditableFlagField>
const EMPTY_RECEIPTS: AnnualReceipts = { authorization_received: false, seed_purchase_slip: false, farming_plan: false }
type EditableTextField = Exclude<keyof FormState, EditableFlagField>
const EMPTY_FORM: FormState = {
  authorization_no: '',
  full_name: '',
  authorization_received: false,
  seed_purchase_slip: false,
  farming_plan: false,
  address: '',
  prefecture: '',
  municipality: '',
  phone: '',
  crop_type: '',
  feed_rice_variety: '',
  notes: '',
}

const PREFECTURES = [
  '北海道', '青森県', '岩手県', '宮城県', '秋田県', '山形県', '福島県',
  '茨城県', '栃木県', '群馬県', '埼玉県', '千葉県', '東京都', '神奈川県',
  '新潟県', '富山県', '石川県', '福井県', '山梨県', '長野県', '岐阜県',
  '静岡県', '愛知県', '三重県', '滋賀県', '京都府', '大阪府', '兵庫県',
  '奈良県', '和歌山県', '鳥取県', '島根県', '岡山県', '広島県', '山口県',
  '徳島県', '香川県', '愛媛県', '高知県', '福岡県', '佐賀県', '長崎県',
  '熊本県', '大分県', '宮崎県', '鹿児島県', '沖縄県',
] as const

const REQUIRED_IMPORT_HEADERS = [
  [0, '№'],
  [1, '氏名'],
  [2, '種子購入伝票'],
  [3, '営農計画書'],
  [5, '住所'],
  [6, '産地'],
  [7, '市町村'],
  [8, '電話番号'],
  [9, '農作物の種類'],
  [11, '飼料用米の銘柄'],
  [36, '備考'],
] as const

type InspectionAuthorizationDate = { authorization_id: string; inspection_date: string | null; purchase_date: string }

function cellText(value: CellValue | null | undefined): string {
  if (value === null || value === undefined) return ''
  return String(value).trim()
}

function nullableText(value: CellValue | null | undefined): string | null {
  return cellText(value) || null
}

function normalizedHeader(value: CellValue | null | undefined): string {
  return cellText(value).replace(/[\s　]/g, '')
}

function optionalFlag(value: CellValue | null | undefined): boolean | null {
  if (value === null || value === undefined || cellText(value) === '') return null
  if (typeof value === 'boolean') return value
  const normalized = cellText(value).toLowerCase()
  if (['0', 'false', 'なし', '無', '×', '未'].includes(normalized)) return false
  return true
}

function extractAddressParts(address: string): { prefecture: string | null; municipality: string | null } {
  const normalized = address.trim().replace(/^[\s　]+/, '')
  const prefectureWithSuffix = PREFECTURES.find((value) => normalized.startsWith(value)) ?? null
  const prefecture = prefectureWithSuffix === '北海道'
    ? prefectureWithSuffix
    : prefectureWithSuffix?.replace(/[都道府県]$/, '') ?? null
  const localityText = (prefectureWithSuffix ? normalized.slice(prefectureWithSuffix.length) : normalized)
    .replace(/^[\s　]+/, '')

  const countyMunicipality = localityText.match(/^[^0-9０-９\s　]+?郡([^0-9０-９\s　]+?(?:町|村))/)?.[1]
  if (countyMunicipality) return { prefecture, municipality: countyMunicipality }

  const municipality = localityText.match(/^([^0-9０-９\s　]+?(?:市|区|町|村))/)?.[1] ?? null
  return { prefecture, municipality }
}

function nextAuthorizationNo(items: AuthorizationRecord[]): string {
  const numericNos = items
    .map((item) => item.authorization_no.trim())
    .filter((value) => /^\d+$/.test(value))
    .map(Number)
    .filter(Number.isSafeInteger)

  return String((numericNos.length > 0 ? Math.max(...numericNos) : 0) + 1)
}

function AuthorizationColumnHeader({ column, sort, values, selectedValues, textValue, onSort, onFilterChange, onTextChange }: {
  column: (typeof AUTHORIZATION_COLUMNS)[number]
  sort: AuthorizationSort
  values: string[]
  selectedValues: string[] | undefined
  textValue: string
  onSort: (key: AuthorizationColumn) => void
  onFilterChange: (key: AuthorizationColumn, values: string[] | undefined) => void
  onTextChange: (key: AuthorizationColumn, value: string) => void
}) {
  return <th className="authorization-filter-heading" aria-sort={sort?.key === column.key ? sort.direction === 'asc' ? 'ascending' : 'descending' : 'none'}>
    <div className="shipment-column-heading">
      <button type="button" className="shipment-column-sort" onClick={() => onSort(column.key)}>
        <span>{column.label}</span>
        {sort?.key === column.key && (sort.direction === 'asc' ? <ArrowUp size={14} /> : <ArrowDown size={14} />)}
      </button>
      <TableColumnFilter label={column.label} values={values} selectedValues={selectedValues} onChange={(next) => onFilterChange(column.key, next)} textValue={textValue} onTextChange={(next) => onTextChange(column.key, next)} openRight={['authorization_no', 'full_name'].includes(column.key)} />
    </div>
  </th>
}

export function AuthorizationManager({ workerId, isAdmin, listState, onListStateChange, listScrollRef, onOpenInspections }: Props) {
  const reportingPeriod = useReportingPeriod()
  const reportingYear = selectedReportingYear(reportingPeriod)
  const { formatCropYear } = useCalendarMode()
  const yearLabel = reportingYear === null ? '年度を選択してください' : formatCropYear(reportingYear).replace(/年産$/, '年度')
  const [baseItems, setItems] = useState<AuthorizationRecord[]>([])
  const [annualReceipts, setAnnualReceipts] = useState<Record<number, Record<string, AnnualReceipts>>>({})
  const receipts = reportingYear === null ? undefined : annualReceipts[reportingYear]
  const items = useMemo(() => baseItems.map(item => ({ ...item, ...(receipts?.[item.id] ?? EMPTY_RECEIPTS) })), [baseItems, receipts])
  const [inspectionDates, setInspectionDates] = useState<InspectionAuthorizationDate[] | null>(null)
  const inspectionTargetAuthorizationIds = useMemo(() => inspectionDates === null ? null : new Set(
    inspectionDates.filter(row => matchesReportingPeriod(inspectionReportingDate(row), reportingPeriod)).map(row => row.authorization_id),
  ), [inspectionDates, reportingPeriod])
  const [deleteProtectedAuthorizationIds, setDeleteProtectedAuthorizationIds] = useState<Set<string> | null>(null)
  const { sort, columnFilters, textFilters: columnTextFilters } = listState
  const purchaseFilter = columnFilters.purchase_status
  const onlyWithInspection = purchaseFilter?.length === 1 && purchaseFilter[0] === 'あり'
  const hasColumnFilters = Object.keys(columnFilters).length > 0 || Object.values(columnTextFilters).some(Boolean)
  const [notice, setNotice] = useState<Notice>(null)
  const [version, setVersion] = useState(0)
  const [annualPrintCounts, setPrintCounts] = useState<Record<number, Record<string, InspectionPrintCounts> | undefined>>({})
  const printCounts = reportingYear === null || !(reportingYear in annualPrintCounts) ? null : annualPrintCounts[reportingYear]
  const [printTarget, setPrintTarget] = useState<{ record: AuthorizationRecord; kind: InspectionDocument; year: number } | null>(null)
  const [printReceipts, setPrintReceipts] = useState(false)
  const listPrintColumns = printReceipts && reportingYear !== null ? LIST_PRINT_COLUMNS_WITH_RECEIPTS : LIST_PRINT_COLUMNS
  const [modalOpen, setModalOpen] = useState(false)
  const [editingRecordId, setEditingRecordId] = useState<string | null>(null)
  const editingRecord = items.find(item => item.id === editingRecordId)
  const [form, setForm] = useState<FormState>(EMPTY_FORM)
  const [rowForm, setRowForm] = useState<FormState>(EMPTY_FORM)
  const [saving, setBusy] = useState(false)
  const [pendingFlags, setPendingFlags] = useState(new Map<string, { checked: boolean }>())
  const flagSaveQueue = useRef(Promise.resolve())
  const busy = saving || pendingFlags.size > 0
  const flagsDisabled = reportingYear === null || !receipts || saving
  const [importOpen, setImportOpen] = useState(false)
  const [importFileName, setImportFileName] = useState('')
  const [importRecords, setImportRecords] = useState<ImportRecord[]>([])
  const [importError, setImportError] = useState('')
  const fileInputRef = useRef<HTMLInputElement>(null)
  const tableWrapRef = useRef<HTMLDivElement>(null)
  const [recordsLoaded, setRecordsLoaded] = useState(false)
  const deletingRef = useRef(false)

  useEffect(() => {
    setRowForm(current => ({ ...current, ...EMPTY_RECEIPTS }))
  }, [reportingYear])

  // Wait for the filtered rows before restoring, so an empty table cannot clamp the position.
  useLayoutEffect(() => {
    if (!recordsLoaded) return
    const wrap = tableWrapRef.current
    if (!wrap) return
    const saved = listScrollRef.current
    wrap.scrollTop = saved.top
    wrap.scrollLeft = saved.left
    const main = wrap.closest('main')
    if (main) { main.scrollTop = saved.mainTop; main.scrollLeft = saved.mainLeft }
    window.scrollTo(saved.pageLeft, saved.pageTop)
  }, [recordsLoaded, listScrollRef])

  const rememberListPosition = useCallback(() => {
    const wrap = tableWrapRef.current
    if (!wrap || !recordsLoaded) return
    const main = wrap.closest('main')
    listScrollRef.current = { top: wrap.scrollTop, left: wrap.scrollLeft, pageTop: window.scrollY, pageLeft: window.scrollX, mainTop: main?.scrollTop ?? 0, mainLeft: main?.scrollLeft ?? 0 }
  }, [recordsLoaded, listScrollRef])

  useEffect(() => {
    if (!recordsLoaded) return
    const main = tableWrapRef.current?.closest('main')
    window.addEventListener('scroll', rememberListPosition, { passive: true })
    main?.addEventListener('scroll', rememberListPosition, { passive: true })
    return () => {
      window.removeEventListener('scroll', rememberListPosition)
      main?.removeEventListener('scroll', rememberListPosition)
    }
  }, [recordsLoaded, rememberListPosition])

  useEffect(() => {
    void Promise.all([
      supabase.from('flexcon_authorizations').select('*').order('authorization_no'),
      loadAllRows((from, to) => supabase.from('flexcon_inspection_flexcons').select('authorization_id,inspection_date,purchase_date').order('id').range(from, to)),
      loadAllRows((from, to) => supabase.from('flexcon_inspection_paper_bags').select('authorization_id,inspection_date,purchase_date').order('id').range(from, to)),
      loadAllRows((from, to) => supabase.from('flexcon_inspection_registrations').select('authorization_id').order('id').range(from, to)),
    ]).then(([authorizationResult, flexconResult, paperBagResult, registrationResult]) => {
      if (authorizationResult.error) {
        setDeleteProtectedAuthorizationIds(null)
        setNotice({ type: 'error', text: authorizationResult.error.message })
        return
      }

      const loadedItems = ((authorizationResult.data ?? []) as AuthorizationRecord[]).sort((left, right) => (
        AUTHORIZATION_NO_COLLATOR.compare(left.authorization_no, right.authorization_no)
      ))
      setItems(loadedItems)
      setRowForm({ ...EMPTY_FORM, authorization_no: nextAuthorizationNo(loadedItems) })
      setRecordsLoaded(true)

      if (flexconResult.error || paperBagResult.error || !flexconResult.data || !paperBagResult.data) {
        setDeleteProtectedAuthorizationIds(null)
        setInspectionDates(null)
        setNotice({ type: 'error', text: '仕入れ情報を取得できません。時間をおいて再読み込みしてください。' })
        return
      }
      const allInspectionDates = [...flexconResult.data, ...paperBagResult.data]
      setInspectionDates(allInspectionDates)
      if (registrationResult.error || !registrationResult.data) {
        setDeleteProtectedAuthorizationIds(null)
        setNotice({ type: 'error', text: '検査記録を確認できないため委任状を削除できません。再読み込みしてください。' })
        return
      }
      setDeleteProtectedAuthorizationIds(new Set([
        ...allInspectionDates.map(row => row.authorization_id),
        ...registrationResult.data.map(row => row.authorization_id),
      ]))
    })
  }, [version])

  useEffect(() => {
    let cancelled = false
    if (reportingYear === null) return
    void supabase.rpc('flexcon_list_inspection_document_print_status', { p_worker_id: workerId, p_reporting_year: reportingYear }).then(({ data, error }) => {
      if (!cancelled) setPrintCounts(current => ({ ...current, [reportingYear]: error ? undefined : data }))
    })
    void supabase.rpc('flexcon_list_authorization_annual_receipts', { p_worker_id: workerId, p_reporting_year: reportingYear }).then(({ data, error }) => {
      if (cancelled) return
      if (error) setNotice({ type: 'error', text: `受領状況を取得できません。${error.message}` })
      else setAnnualReceipts(current => ({ ...current, [reportingYear]: data ?? {} }))
    })
    return () => { cancelled = true }
  }, [version, workerId, reportingYear])

  const filterValues = useMemo(() => Object.fromEntries(AUTHORIZATION_COLUMNS.map(({ key }) => [
    key,
    [...new Set(items.map((item) => authorizationColumnValue(item, key, inspectionTargetAuthorizationIds)))].sort(AUTHORIZATION_NO_COLLATOR.compare),
  ])) as Record<AuthorizationColumn, string[]>, [items, inspectionTargetAuthorizationIds])
  const filtered = useMemo(() => selectAuthorizations(items, columnFilters, sort, columnTextFilters, inspectionTargetAuthorizationIds), [items, columnFilters, sort, columnTextFilters, inspectionTargetAuthorizationIds])
  const displayRows = useMemo(() => withAuthorizationAddRow(filtered, rowForm.authorization_no, sort), [filtered, rowForm.authorization_no, sort])
  const changeSort = (key: AuthorizationColumn) => onListStateChange((current) => {
    const nextSort: AuthorizationSort = !current.sort || current.sort.key !== key
      ? { key, direction: 'asc' }
      : current.sort.direction === 'asc' ? { key, direction: 'desc' } : null
    return { ...current, sort: nextSort }
  })
  const changeColumnFilter = (key: AuthorizationColumn, values: string[] | undefined) => onListStateChange((current) => {
    const next = { ...current.columnFilters }
    if (values === undefined) delete next[key]
    else next[key] = values
    return { ...current, columnFilters: next }
  })
  const changeColumnTextFilter = (key: AuthorizationColumn, value: string) => onListStateChange((current) => {
    const next = { ...current.textFilters }
    if (value) next[key] = value
    else delete next[key]
    return { ...current, textFilters: next }
  })

  const toggleInspectionFilter = () => onListStateChange((current) => {
    const columnFilters = { ...current.columnFilters }
    const textFilters = { ...current.textFilters }
    if (onlyWithInspection) delete columnFilters.purchase_status
    else columnFilters.purchase_status = ['あり']
    delete textFilters.purchase_status
    return { ...current, columnFilters, textFilters }
  })

  const setText = (field: keyof FormState, value: string) => {
    setForm((current) => ({ ...current, [field]: value }))
  }

  const beginAdd = () => {
    if (reportingYear !== null && !receipts) return
    setEditingRecordId(null)
    setForm({ ...EMPTY_FORM, authorization_no: nextAuthorizationNo(items) })
    setNotice(null)
    setModalOpen(true)
  }

  const applyAddressPartsToForm = () => {
    const parts = extractAddressParts(form.address)
    setForm((current) => ({
      ...current,
      prefecture: parts.prefecture ?? current.prefecture,
      municipality: parts.municipality ?? current.municipality,
    }))
  }

  const applyAddressPartsToRowForm = () => {
    const parts = extractAddressParts(rowForm.address)
    setRowForm((current) => ({
      ...current,
      prefecture: parts.prefecture ?? current.prefecture,
      municipality: parts.municipality ?? current.municipality,
    }))
  }

  const beginEdit = (record: AuthorizationRecord) => {
    if (busy || (reportingYear !== null && !receipts)) return
    rememberListPosition()
    setNotice(null)
    setEditingRecordId(record.id)
    setForm({
      authorization_no: record.authorization_no,
      full_name: record.full_name,
      authorization_received: record.authorization_received ?? false,
      seed_purchase_slip: record.seed_purchase_slip,
      farming_plan: record.farming_plan,
      address: record.address ?? '',
      prefecture: record.prefecture ?? '',
      municipality: record.municipality ?? '',
      phone: record.phone ?? '',
      crop_type: record.crop_type ?? '',
      feed_rice_variety: record.feed_rice_variety ?? '',
      notes: record.notes ?? '',
    })
    setModalOpen(true)
  }

  const editRow = (record: AuthorizationRecord, event: React.MouseEvent<HTMLTableRowElement>) => {
    if (busy || (event.target as Element).closest('button, input, select, textarea')) return
    beginEdit(record)
  }

  const openInspections = (record: AuthorizationRecord) => {
    if (busy) return
    rememberListPosition()
    onOpenInspections(record.id)
  }
  const inlineFlagChecked = (record: AuthorizationRecord, field: EditableFlagField) =>
    pendingFlags.get(`${reportingYear}:${record.id}:${field}`)?.checked ?? Boolean(record[field])

  const toggleInlineFlag = (record: AuthorizationRecord, field: EditableFlagField) => {
    if (flagsDisabled || reportingYear === null) return
    const key = `${reportingYear}:${record.id}:${field}`
    const change = { checked: !inlineFlagChecked(record, field) }
    setPendingFlags((current) => new Map(current).set(key, change))
    if (!pendingFlags.size) setNotice(null)

    flagSaveQueue.current = flagSaveQueue.current.then(async () => {
      try {
        const { error } = await supabase.rpc('flexcon_set_authorization_flag', {
          p_worker_id: workerId,
          p_authorization_id: record.id,
          p_field: field,
          p_checked: change.checked,
          p_reporting_year: reportingYear,
        })
        if (error) throw error
        setAnnualReceipts(current => ({ ...current, [reportingYear]: { ...current[reportingYear], [record.id]: { ...(current[reportingYear]?.[record.id] ?? EMPTY_RECEIPTS), [field]: change.checked } } }))
      } catch (error) {
        const label = AUTHORIZATION_COLUMNS.find((column) => column.key === field)?.label
        const reason = error && typeof error === 'object' && 'message' in error ? String(error.message) : '通信状態を確認してください。'
        setNotice({ type: 'error', text: `委任状№${record.authorization_no}の「${label}」を保存できませんでした。${reason}` })
      } finally {
        setPendingFlags((current) => {
          if (current.get(key) !== change) return current
          const remaining = new Map(current)
          remaining.delete(key)
          return remaining
        })
      }
    })
  }

  const deleteAuthorization = async (record: AuthorizationRecord) => {
    if (busy || deletingRef.current || !deleteProtectedAuthorizationIds || deleteProtectedAuthorizationIds.has(record.id)) return
    if (!window.confirm(`委任状№${record.authorization_no}「${record.full_name}」を削除しますか？\n\nこの操作は元に戻せません。`)) return
    deletingRef.current = true
    setBusy(true)
    setNotice(null)
    try {
      const { error } = await supabase.rpc('flexcon_delete_authorization', {
        p_worker_id: workerId,
        p_authorization_id: record.id,
      })
      if (error) throw error
      rememberListPosition()
      setItems((current) => current.filter((item) => item.id !== record.id))
      setNotice({ type: 'success', text: `委任状№${record.authorization_no}「${record.full_name}」を削除しました。` })
    } catch (error) {
      setNotice({ type: 'error', text: error && typeof error === 'object' && 'message' in error ? String(error.message) : '削除できませんでした。通信状態を確認して再試行してください。' })
    } finally {
      setDeleteProtectedAuthorizationIds(null)
      setVersion((value) => value + 1)
      setBusy(false)
      deletingRef.current = false
    }
  }

  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    if (busy || (reportingYear !== null && !receipts)) return
    const fullName = form.full_name.trim()
    const validationError = authorizationAddError(form, items.filter((item) => item.id !== editingRecordId))
    if (validationError) {
      setNotice({ type: 'error', text: validationError })
      return
    }

    const addressParts = extractAddressParts(form.address)
    setBusy(true)
    setNotice(null)
    const args = {
      p_worker_id: workerId,
      p_authorization_no: form.authorization_no.trim(),
      p_full_name: fullName,
      p_authorization_received: form.authorization_received,
      p_reporting_year: reportingYear,
      p_seed_purchase_slip: form.seed_purchase_slip,
      p_farming_plan: form.farming_plan,
      p_address: form.address.trim() || null,
      p_prefecture: editingRecordId ? (form.prefecture.trim() || null) : addressParts.prefecture ?? (form.prefecture.trim() || null),
      p_municipality: editingRecordId ? (form.municipality.trim() || null) : addressParts.municipality ?? (form.municipality.trim() || null),
      p_phone: form.phone.trim() || null,
      p_crop_type: form.crop_type.trim() || null,
      p_feed_rice_variety: form.feed_rice_variety.trim() || null,
      p_notes: form.notes.trim() || null,
    }
    try {
      const { error } = editingRecordId
        ? await supabase.rpc('flexcon_update_authorization', { ...args, p_authorization_id: editingRecordId })
        : await supabase.rpc('flexcon_add_authorization', args)
      if (error) throw error
      setModalOpen(false)
      setNotice({ type: 'success', text: editingRecordId ? '委任状情報を更新しました。' : '委任状情報を追加しました。' })
      setEditingRecordId(null)
      setVersion((value) => value + 1)
    } catch (error) {
      setNotice({ type: 'error', text: error && typeof error === 'object' && 'message' in error ? String(error.message) : '保存できませんでした。通信状態を確認して再試行してください。' })
    } finally {
      setBusy(false)
    }
  }

  const saveRow = async (event: React.SyntheticEvent) => {
    event.preventDefault()
    if (busy || (reportingYear !== null && !receipts)) return

    const fullName = rowForm.full_name.trim()
    const validationError = authorizationAddError(rowForm, items)
    if (validationError) {
      setNotice({ type: 'error', text: validationError })
      return
    }

    const addressParts = extractAddressParts(rowForm.address)
    setBusy(true)
    setNotice(null)
    try {
      const { error } = await supabase.rpc('flexcon_add_authorization', {
        p_worker_id: workerId,
        p_authorization_no: rowForm.authorization_no.trim(),
        p_full_name: fullName,
        p_authorization_received: rowForm.authorization_received,
        p_reporting_year: reportingYear,
        p_seed_purchase_slip: rowForm.seed_purchase_slip,
        p_farming_plan: rowForm.farming_plan,
        p_address: rowForm.address.trim() || null,
        p_prefecture: addressParts.prefecture ?? (rowForm.prefecture.trim() || null),
        p_municipality: addressParts.municipality ?? (rowForm.municipality.trim() || null),
        p_phone: rowForm.phone.trim() || null,
        p_crop_type: rowForm.crop_type.trim() || null,
        p_feed_rice_variety: rowForm.feed_rice_variety.trim() || null,
        p_notes: rowForm.notes.trim() || null,
      })

      if (error) throw error
      setNotice({ type: 'success', text: '委任状情報を追加しました。' })
      setVersion((value) => value + 1)
    } catch (error) {
      setNotice({ type: 'error', text: error && typeof error === 'object' && 'message' in error ? String(error.message) : '保存できませんでした。通信状態を確認して再試行してください。' })
    } finally {
      setBusy(false)
    }
  }

  const rowInput = (field: EditableTextField, type: 'text' | 'tel' = 'text') => (
    <input
      className="authorization-new-row-input"
      type={type}
      value={rowForm[field]}
      readOnly={field === 'authorization_no'}
      aria-label={`新規委任状 ${field}`}
      onChange={(event) => setRowForm((current) => ({ ...current, [field]: event.target.value }))}
      onBlur={field === 'address' ? applyAddressPartsToRowForm : undefined}
    />
  )

  const chooseImportFile = () => {
    if (!isAdmin || reportingYear === null) return
    setNotice(null)
    fileInputRef.current?.click()
  }

  const prepareImport = async (file: File) => {
    if (!isAdmin) return
    setBusy(true)
    setImportError('')
    try {
      const { readSheet } = await import('read-excel-file/browser')
      const rows = await readSheet(file, '委任状一覧')
      const headers = rows[0] ?? []
      const missingHeader = REQUIRED_IMPORT_HEADERS.find(([index, expected]) => {
        const actual = normalizedHeader(headers[index])
        const acceptedHeaders = expected === '産地' ? ['産地', '県名'] : [expected]
        return !acceptedHeaders.some((accepted) => actual.includes(normalizedHeader(accepted)))
      })
      if (missingHeader) {
        throw new Error(`「委任状一覧」シートの${missingHeader[1]}列を確認できません。指定の検査記録ファイルを選択してください。`)
      }

      const parsed = rows.slice(1).flatMap((row) => {
        const authorizationNo = cellText(row[0])
        const fullName = cellText(row[1])
        if (!authorizationNo || !fullName) return []
        const address = cellText(row[5])
        const addressParts = extractAddressParts(address)
        return [{
          authorization_no: authorizationNo,
          full_name: fullName,
          seed_purchase_slip: optionalFlag(row[2]),
          farming_plan: optionalFlag(row[3]),
          address: address || null,
          prefecture: addressParts.prefecture ?? nullableText(row[6]),
          municipality: addressParts.municipality ?? nullableText(row[7]),
          phone: nullableText(row[8]),
          crop_type: nullableText(row[9]),
          feed_rice_variety: nullableText(row[11]),
          notes: nullableText(row[36]),
        } satisfies ImportRecord]
      })

      const duplicateNos = parsed
        .map((record) => record.authorization_no)
        .filter((value, index, all) => all.indexOf(value) !== index)
      if (duplicateNos.length > 0) {
        throw new Error(`同じ№が複数あります: ${[...new Set(duplicateNos)].slice(0, 10).join(', ')}`)
      }

      const duplicatePerson = parsed.find((record, index) => parsed.slice(0, index).some((previous) => sameAuthorizationPerson(previous, record)))
      if (duplicatePerson) {
        throw new Error(`氏名「${duplicatePerson.full_name}」と住所が同じ委任状がExcel内に複数あります。`)
      }

      const existingNameConflict = parsed.find((record) => items.some((item) => (
        item.authorization_no !== record.authorization_no
        && sameAuthorizationPerson(item, record)
      )))
      if (existingNameConflict) {
        throw new Error(`氏名「${existingNameConflict.full_name}」と住所が同じ委任状は別の№で登録済みです。`)
      }
      if (parsed.length === 0) throw new Error('取込可能な委任状情報がありません。')

      setImportFileName(file.name)
      setImportRecords(parsed)
      setImportOpen(true)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Excelファイルを読み込めませんでした。'
      setNotice({ type: 'error', text: message })
    } finally {
      setBusy(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  const executeImport = async () => {
    if (!isAdmin || reportingYear === null) return
    setBusy(true)
    setImportError('')
    const { data, error } = await supabase.rpc('flexcon_import_authorizations', {
      p_worker_id: workerId,
      p_records: importRecords,
      p_reporting_year: reportingYear,
    })
    if (error) {
      setImportError(error.message)
    } else {
      const result = data as { inserted?: number; updated?: number } | null
      setImportOpen(false)
      setNotice({
        type: 'success',
        text: `Excelから${importRecords.length}件を取り込みました（追加${result?.inserted ?? 0}件・更新${result?.updated ?? 0}件）。`,
      })
      setVersion((value) => value + 1)
    }
    setBusy(false)
  }
  return (
    <div className="authorization-page">
      <div className="page-heading"><p>{reportingYear === null ? '受領状況の確認・更新と検査書類の印刷は、上部で年度を選択してください。' : `${yearLabel}の受領状況・検査記録`}</p></div>

      <div className="authorization-actions-row">
        <div className="authorization-print-options">
          <button className="secondary-button" type="button" disabled={filtered.length === 0 || (printReceipts && reportingYear !== null && (flagsDisabled || pendingFlags.size > 0))} onClick={() => window.print()}><Printer size={16} aria-hidden="true" />一覧をA4印刷</button>
          <div className="calendar-mode-control">
            <span>受領状況も印刷</span>
            <ToggleSwitch checked={printReceipts} label="受領状況も印刷" disabled={reportingYear === null || !receipts} onChange={() => setPrintReceipts((current) => !current)} />
          </div>
        </div>
        <button className={onlyWithInspection ? "primary-button" : "secondary-button"} type="button" aria-pressed={onlyWithInspection} disabled={!inspectionTargetAuthorizationIds && !onlyWithInspection} onClick={toggleInspectionFilter}><Filter size={16} />検査記録ありのみ</button>
        <button className="secondary-button" type="button" title="一覧の絞り込みをクリア" disabled={!hasColumnFilters} onClick={() => onListStateChange((current) => ({ ...current, columnFilters: {}, textFilters: {} }))}><FilterX size={16} />絞り込み解除</button>
        {isAdmin && <input
          ref={fileInputRef}
          className="visually-hidden"
          type="file"
          accept=".xlsx,.xlsm,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel.sheet.macroEnabled.12"
          onChange={(event) => {
            const file = event.target.files?.[0]
            if (file) void prepareImport(file)
          }}
        />}
        {isAdmin && <button className="secondary-button" type="button" onClick={chooseImportFile} disabled={busy || reportingYear === null}><FileUp size={18} />Excel取込</button>}
        <button className="primary-button" type="button" onClick={beginAdd} disabled={busy}><Plus size={18} />追加</button>
      </div>

      {!modalOpen && notice?.type === 'error' && <div className="notice error" role="alert">{notice.text}</div>}
      <div className="authorization-table-wrap" ref={tableWrapRef} onScroll={rememberListPosition}>
        <table className="authorization-table">
          <thead>
            <tr>
              {AUTHORIZATION_COLUMNS.flatMap((column) => {
                const heading = <AuthorizationColumnHeader key={column.key} column={column} sort={sort} values={filterValues[column.key]} selectedValues={columnFilters[column.key]} textValue={columnTextFilters[column.key] ?? ''} onSort={changeSort} onFilterChange={changeColumnFilter} onTextChange={changeColumnTextFilter} />
                return column.key === 'farming_plan' ? [heading, ...PRINT_COLUMNS.map((kind) => (
                  <th key={kind} scope="col" className="authorization-print-column">{INSPECTION_DOCUMENT_NAMES[kind]}</th>
                ))] : [heading]
              })}
              <th className="authorization-register-header">操作</th>
            </tr>
          </thead>
          <tbody>
            {displayRows.map((record) => record ? (
              <tr className={`authorization-data-row ${inspectionTargetAuthorizationIds?.has(record.id) ? 'authorization-inspection-target' : ''}`} title={inspectionTargetAuthorizationIds?.has(record.id) ? '検査対象の米穀あり' : undefined} key={record.id} tabIndex={0} onClick={(event) => editRow(record, event)} onKeyDown={(event) => { if (event.target === event.currentTarget && event.key === 'Enter') beginEdit(record) }}>
                <td className="authorization-no">{record.authorization_no}</td>
                <td className="authorization-name">{record.full_name}</td>
                <td className="authorization-purchase-cell">{authorizationColumnValue(record, 'purchase_status', inspectionTargetAuthorizationIds)}</td>
                <td className="flag-cell">
                  <ToggleSwitch
                    checked={inlineFlagChecked(record, 'authorization_received')}
                    label={`${record.authorization_no} 委任状受領`}
                    onChange={() => void toggleInlineFlag(record, 'authorization_received')}
                    disabled={flagsDisabled}
                  />
                </td>
                <td className="flag-cell">
                  <ToggleSwitch
                    checked={inlineFlagChecked(record, 'seed_purchase_slip')}
                    label={`${record.authorization_no} 種子購入伝票`}
                    onChange={() => void toggleInlineFlag(record, 'seed_purchase_slip')}
                    disabled={flagsDisabled}
                  />
                </td>
                <td className="flag-cell">
                  <ToggleSwitch
                    checked={inlineFlagChecked(record, 'farming_plan')}
                    label={`${record.authorization_no} 営農計画書`}
                    onChange={() => void toggleInlineFlag(record, 'farming_plan')}
                    disabled={flagsDisabled}
                  />
                </td>
                {PRINT_COLUMNS.map((kind) => <td key={kind} className="authorization-print-column authorization-print-action">
                  {reportingYear !== null && inspectionTargetAuthorizationIds?.has(record.id) && <button type="button" aria-label={`委任状№${record.authorization_no} ${INSPECTION_DOCUMENT_NAMES[kind]}を印刷`}
                    onClick={(event) => { event.stopPropagation(); setPrintTarget({ record, kind, year: reportingYear }) }}>
                    <Printer size={14} aria-hidden="true" />
                    <InspectionPrintStatus count={printCounts ? printCounts[record.id]?.[kind] ?? 0 : printCounts} />
                  </button>}
                </td>)}
                <td>{record.address ?? ''}</td>
                <td>{record.prefecture ?? ''}</td>
                <td>{record.municipality ?? ''}</td>
                <td>{record.phone ?? ''}</td>
                <td>{record.crop_type ?? ''}</td>
                <td>{record.feed_rice_variety ?? ''}</td>
                <td className="authorization-notes">{record.notes ?? ''}</td>
                <td className="authorization-register-cell">
                  <div className="authorization-row-actions">
                    <button className="icon-button" type="button"
                      title={`委任状№${record.authorization_no}の検査記録を開く`}
                      aria-label={`委任状№${record.authorization_no}の検査記録を開く`}
                      disabled={busy}
                      onClick={(event) => { event.stopPropagation(); openInspections(record) }}>
                      <ClipboardList size={18} />
                    </button>
                    <button className="icon-button" type="button"
                      title={!deleteProtectedAuthorizationIds ? '検査記録を確認中のため削除できません' : deleteProtectedAuthorizationIds.has(record.id) ? '検査記録があるため削除できません' : `委任状№${record.authorization_no}を削除`}
                      aria-label={`委任状№${record.authorization_no}を削除`}
                      disabled={busy || !deleteProtectedAuthorizationIds || deleteProtectedAuthorizationIds.has(record.id)}
                      onClick={(event) => { event.stopPropagation(); void deleteAuthorization(record) }}>
                      <Trash2 size={18} />
                    </button>
                  </div>
                </td>
              </tr>
            ) : (
            <tr className="authorization-new-row" key="new-authorization">
              <td className="authorization-no">{rowInput('authorization_no')}</td>
              <td className="authorization-name">{rowInput('full_name')}</td>
              <td className="authorization-purchase-cell" />
              <td className="flag-cell">
                <ToggleSwitch
                  checked={rowForm.authorization_received}
                  disabled={flagsDisabled}
                  label="新規委任状 委任状受領"
                  onChange={() => setRowForm((current) => ({ ...current, authorization_received: !current.authorization_received }))}
                />
              </td>
              <td className="flag-cell">
                <ToggleSwitch
                  checked={rowForm.seed_purchase_slip}
                  disabled={flagsDisabled}
                  label="新規委任状 種子購入伝票"
                  onChange={() => setRowForm((current) => ({ ...current, seed_purchase_slip: !current.seed_purchase_slip }))}
                />
              </td>
              <td className="flag-cell">
                <ToggleSwitch
                  checked={rowForm.farming_plan}
                  disabled={flagsDisabled}
                  label="新規委任状 営農計画書"
                  onChange={() => setRowForm((current) => ({ ...current, farming_plan: !current.farming_plan }))}
                />
              </td>
              {PRINT_COLUMNS.map((kind) => <td key={kind} />)}
              <td>{rowInput('address')}</td>
              <td>{rowInput('prefecture')}</td>
              <td>{rowInput('municipality')}</td>
              <td>{rowInput('phone', 'tel')}</td>
              <td>{rowInput('crop_type')}</td>
              <td>{rowInput('feed_rice_variety')}</td>
              <td>{rowInput('notes')}</td>
              <td className="authorization-register-cell">
                <button
                  className="icon-button authorization-row-save"
                  type="button"
                  title="この行を登録"
                  aria-label="この行を登録"
                  disabled={busy}
                  onClick={(event) => void saveRow(event)}
                >
                  <Save size={18} />
                </button>
              </td>
            </tr>
            ))}
          </tbody>
        </table>
        {filtered.length === 0 && <div className="empty-state">委任状情報がありません</div>}
      </div>
      {createPortal(<section className={`authorization-print-sheet${printReceipts ? ' with-receipts' : ''}`} aria-label="委任状一覧の印刷用紙">
        <style media="print">{'@page { margin: 10mm; }'}</style>
        <h1>委任状一覧</h1>
        <p>{yearLabel}　{filtered.length.toLocaleString()}件</p>
        <table>
          <colgroup>{listPrintColumns.map(({ key }) => <col key={key} className={key} />)}</colgroup>
          <thead><tr>{listPrintColumns.map(({ key, label }) => <th key={key} scope="col">{label}</th>)}</tr></thead>
          <tbody>{filtered.map((record) => <tr key={record.id}>
            {listPrintColumns.map(({ key }) => <td key={key} className={isReceiptPrintField(key) ? 'receipt-status-cell' : undefined}>{isReceiptPrintField(key) ? (record[key] ? '○' : '×') : authorizationColumnValue(record, key)}</td>)}
          </tr>)}</tbody>
        </table>
      </section>, document.body)}

      {modalOpen && (
        <div className="modal-backdrop authorization-edit-backdrop" role="presentation">
          <section className={`registration-modal authorization-modal${editingRecordId ? ' authorization-modal-with-history' : ''}`} role="dialog" aria-modal="true" aria-labelledby="authorization-modal-title">
            <div className="modal-header">
              <div><h2 id="authorization-modal-title">{editingRecordId ? '委任状情報を編集' : '委任状情報を追加'}</h2></div>
              <button className="icon-button" type="button" title="閉じる" aria-label="入力画面を閉じる" onClick={() => setModalOpen(false)} disabled={busy}><X size={21} /></button>
            </div>

            {notice?.type === 'error' && <div className="notice error" role="alert">{notice.text}</div>}
            <form className="form-grid" noValidate onSubmit={(event) => void save(event)}>
              <div className="form-grid two">
                <label>№<input value={form.authorization_no} onChange={(event) => setText('authorization_no', event.target.value)} required /></label>
                <label>氏名<input value={form.full_name} onChange={(event) => setText('full_name', event.target.value)} required /></label>
              </div>

              <strong>{reportingYear === null ? yearLabel : `${yearLabel}の受領状況`}</strong>
              <div className="authorization-flags">
                <div className="switch-field"><span>委任状受領</span><ToggleSwitch checked={form.authorization_received} disabled={flagsDisabled} label="委任状受領" onChange={() => setForm((current) => ({ ...current, authorization_received: !current.authorization_received }))} /></div>
                <div className="switch-field"><span>種子購入伝票</span><ToggleSwitch checked={form.seed_purchase_slip} disabled={flagsDisabled} label="種子購入伝票" onChange={() => setForm((current) => ({ ...current, seed_purchase_slip: !current.seed_purchase_slip }))} /></div>
                <div className="switch-field"><span>営農計画書</span><ToggleSwitch checked={form.farming_plan} disabled={flagsDisabled} label="営農計画書" onChange={() => setForm((current) => ({ ...current, farming_plan: !current.farming_plan }))} /></div>
              </div>

              <label>住所<input value={form.address} onChange={(event) => setText('address', event.target.value)} onBlur={applyAddressPartsToForm} /></label>
              <div className="form-grid two">
                <label>産地<input value={form.prefecture} onChange={(event) => setText('prefecture', event.target.value)} /></label>
                <label>市町村<input value={form.municipality} onChange={(event) => setText('municipality', event.target.value)} /></label>
                <label>電話番号<input type="tel" value={form.phone} onChange={(event) => setText('phone', event.target.value)} /></label>
                <label>農作物の種類<input value={form.crop_type} onChange={(event) => setText('crop_type', event.target.value)} /></label>
                <label>飼料用米の品種<input value={form.feed_rice_variety} onChange={(event) => setText('feed_rice_variety', event.target.value)} /></label>
              </div>
              <label>備考<textarea rows={3} value={form.notes} onChange={(event) => setText('notes', event.target.value)} /></label>

              <div className="modal-actions">
                <button className="secondary-button" type="button" onClick={() => setModalOpen(false)} disabled={busy}>取消</button>
                <button className="primary-button" type="submit" disabled={busy}><Save size={18} />{busy ? '保存中...' : '保存'}</button>
              </div>
            </form>
            {editingRecord && <AuthorizationAnnualYieldPanel key={editingRecord.id} authorization={editingRecord} workerId={workerId} />}
          </section>
        </div>
      )}

      {isAdmin && importOpen && (
        <div className="modal-backdrop" role="presentation">
          <section className="registration-modal authorization-import-modal" role="dialog" aria-modal="true" aria-labelledby="authorization-import-title">
            <div className="modal-header">
              <div><h2 id="authorization-import-title">Excel取込の確認</h2><p>{importFileName}</p></div>
              <button className="icon-button" type="button" title="閉じる" aria-label="取込画面を閉じる" onClick={() => setImportOpen(false)} disabled={busy}><X size={21} /></button>
            </div>

            {importError && <div className="notice error">{importError}</div>}
            <div className="import-summary"><strong>{importRecords.length}件</strong><span>同じ№は更新、新しい№は追加されます。</span></div>
            <p className="import-note">Excelで空欄のフラグは、登録済みの値を変更しません。</p>

            <div className="import-preview">
              <table>
                <thead><tr><th>№</th><th>氏名</th><th>市町村</th><th>農作物の種類</th></tr></thead>
                <tbody>
                  {importRecords.slice(0, 5).map((record) => (
                    <tr key={record.authorization_no}><td>{record.authorization_no}</td><td>{record.full_name}</td><td>{record.municipality ?? ''}</td><td>{record.crop_type ?? ''}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
            {importRecords.length > 5 && <p className="import-preview-more">ほか {importRecords.length - 5}件</p>}

            <div className="modal-actions">
              <button className="secondary-button" type="button" onClick={() => setImportOpen(false)} disabled={busy}>取消</button>
              <button className="primary-button" type="button" onClick={() => void executeImport()} disabled={busy}><FileUp size={18} />{busy ? '取込中...' : '取込を実行'}</button>
            </div>
          </section>
        </div>
      )}

      {printTarget && <InspectionDocumentDialog
        authorization={printTarget.record}
        kind={printTarget.kind}
        reportingYear={printTarget.year}
        workerId={workerId}
        onClose={() => setPrintTarget(null)}
        onPrinted={(counts) => {
          setPrintCounts((current) => ({ ...current, [printTarget.year]: { ...current[printTarget.year], [printTarget.record.id]: counts } }))
          setNotice({ type: 'success', text: `${INSPECTION_DOCUMENT_NAMES[printTarget.kind]}の印刷を記録しました。` })
        }}
      />}
      {notice?.type === 'success' && (
        <div className="notice operation-log success" role="status" aria-live="polite">
          {notice.text}
        </div>
      )}
    </div>
  )
}
