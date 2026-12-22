import { useEffect, useRef, useState } from 'react'
import { Printer, X } from 'lucide-react'
import { loadAllRows } from '../lib/loadAllRows'
import { supabase } from '../lib/supabase'
import { isInspectionResultComplete } from '../lib/inspectionResult'
import { inspectionReportingDate, matchesReportingPeriod, reportingYearPeriod } from '../lib/reportingPeriod'
import { useCalendarMode } from '../lib/calendarMode'
import type { AuthorizationRecord, FlexconInspection, PaperBagInspection } from '../types'
import { INSPECTION_DOCUMENT_NAMES, type InspectionDocument, type InspectionPrintCounts } from './InspectionPrintStatus'

type Props = {
  authorization: AuthorizationRecord
  kind: InspectionDocument
  workerId: string
  reportingYear: number
  onClose: () => void
  onPrinted: (counts: InspectionPrintCounts) => void
}

type Preview =
  | { state: 'loading' }
  | { state: 'error'; summary: string; reasons: string[] }
  | { state: 'ready'; url: string; pageCount: number }

function errorText(error: unknown) {
  return typeof error === 'object' && error && 'message' in error ? String(error.message) : '時間をおいてもう一度お試しください。'
}

export function InspectionDocumentDialog({ authorization, kind, workerId, reportingYear, onClose, onPrinted }: Props) {
  const title = INSPECTION_DOCUMENT_NAMES[kind]
  const { formatCropYear } = useCalendarMode()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const previewRef = useRef<HTMLIFrameElement>(null)
  const [preview, setPreview] = useState<Preview>({ state: 'loading' })
  const [previewLoaded, setPreviewLoaded] = useState(false)
  const [printStarted, setPrintStarted] = useState(false)
  const [recording, setRecording] = useState(false)
  const [printError, setPrintError] = useState('')

  useEffect(() => {
    dialogRef.current?.showModal()
  }, [])

  useEffect(() => {
    const request = new AbortController()
    let url: string | undefined
    void (async () => {
      try {
        const [flexcons, bags, documents] = await Promise.all([
          loadAllRows((from, to) => supabase.from('flexcon_inspection_flexcons').select('*')
            .eq('authorization_id', authorization.id).order('purchase_date', { ascending: false }).order('flexcon_no').order('id').range(from, to).abortSignal(request.signal)),
          loadAllRows((from, to) => supabase.from('flexcon_inspection_paper_bags').select('*')
            .eq('authorization_id', authorization.id).order('purchase_date', { ascending: false }).order('created_at').order('id').range(from, to).abortSignal(request.signal)),
          import('../lib/inspectionDocument'),
        ])
        if (request.signal.aborted) return
        if (flexcons.error || bags.error) throw flexcons.error || bags.error
        const period = reportingYearPeriod(reportingYear)
        const flexconRows = ((flexcons.data ?? []) as FlexconInspection[]).filter(row => matchesReportingPeriod(inspectionReportingDate(row), period))
        const bagRows = ((bags.data ?? []) as PaperBagInspection[]).filter(row => matchesReportingPeriod(inspectionReportingDate(row), period))
        const completeFlexcons = flexconRows.filter(isInspectionResultComplete)
        const completeBags = bagRows.filter(isInspectionResultComplete)
        if (!completeFlexcons.length && !completeBags.length) {
          setPreview({ state: 'error', ...documents.inspectionDocumentFailure([...flexconRows, ...bagRows], title) })
          return
        }
        const { blob, pageCount } = await documents.buildInspectionDocument(kind, authorization, completeFlexcons, completeBags)
        if (request.signal.aborted) return
        url = URL.createObjectURL(blob)
        setPreview({ state: 'ready', url, pageCount })
      } catch (error) {
        if (!request.signal.aborted) setPreview({ state: 'error', summary: `${title}を作成できませんでした。`, reasons: [errorText(error)] })
      }
    })()
    return () => {
      request.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [authorization, kind, title, reportingYear])

  const markPrinted = async () => {
    if (preview.state !== 'ready' || !printStarted || recording) return
    setRecording(true)
    setPrintError('')
    try {
      const { data, error } = await supabase.rpc('flexcon_inspection_document_print_status', {
        p_worker_id: workerId,
        p_authorization_id: authorization.id,
        p_reporting_year: reportingYear,
        p_printed_document: kind,
      })
      if (error) throw error
      onPrinted(data)
      dialogRef.current?.close()
    } catch (error) {
      setPrintError(errorText(error))
    } finally {
      setRecording(false)
    }
  }

  const openPrintDialog = () => {
    const printWindow = previewRef.current?.contentWindow
    if (!previewLoaded || !printWindow) {
      setPrintError('PDFの読み込みが終わってから印刷してください。')
      return
    }
    try {
      printWindow.focus()
      printWindow.print()
      setPrintStarted(true)
      setPrintError('')
    } catch (error) {
      setPrintError(errorText(error))
    }
  }

  return <dialog
    ref={dialogRef}
    className="registration-modal inspection-print-dialog"
    aria-labelledby="inspection-print-title"
    onClose={onClose}
    onCancel={(event) => { if (recording) event.preventDefault() }}
  >
    <div className="modal-header">
      <div><h2 id="inspection-print-title">{title}</h2><p>{formatCropYear(reportingYear).replace(/年産$/, '年度')}　委任状№ {authorization.authorization_no}　{authorization.full_name}</p></div>
      <button className="icon-button" type="button" aria-label="閉じる" disabled={recording} onClick={() => dialogRef.current?.close()}><X size={20} /></button>
    </div>
    {preview.state === 'loading' && <p role="status">PDFを作成しています…</p>}
    {preview.state === 'error' && <div role="alert">
      <p>{preview.summary}</p><ul>{preview.reasons.map(reason => <li key={reason}>{reason}</li>)}</ul>
    </div>}
    {preview.state === 'ready' && <>
      <p className="inspection-print-instructions">{preview.pageCount}ページ。「印刷ダイアログを開く」から印刷し、完了したら「印刷完了」を押してください。</p>
      <iframe ref={previewRef} className="inspection-print-preview" src={preview.url} title={`${title}のプレビュー`} onLoad={() => setPreviewLoaded(true)} />
      <footer className="inspection-print-footer">
        {printError && <p className="inline-error" role="alert">{printError}</p>}
        <div className="modal-actions">
          <button className="secondary-button" type="button" onClick={openPrintDialog} disabled={!previewLoaded || recording}><Printer size={18} />印刷ダイアログを開く</button>
          {printStarted && <button className="primary-button" type="button" onClick={() => void markPrinted()} disabled={recording}><Printer size={18} />{recording ? '記録中...' : '印刷完了'}</button>}
        </div>
      </footer>
    </>}
  </dialog>
}
