import { useEffect, useMemo, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { loadAllRows } from '../lib/loadAllRows'
import { useCalendarMode } from '../lib/calendarMode'
import { JapaneseFiscalYearInput } from './JapaneseDateInput'
import { annualInspectionHistory, expectedHarvestBales, formatBales, HISTORY_GRADES, YIELD_REGIONS, type FieldArea, type StandardYield, type YieldRegion } from '../lib/authorizationAnnualYield'
import type { AuthorizationRecord, FlexconInspection, PaperBagInspection } from '../types'

const currentYear = () => String(new Date().getFullYear() - 2018)
const errorMessage = (error: unknown) => error && typeof error === 'object' && 'message' in error ? String(error.message) : '保存できませんでした。'

export function StandardYieldMaster({ workerId }: { workerId: string }) {
  const { formatCropYear } = useCalendarMode()
  const [rows, setRows] = useState<StandardYield[]>([])
  const [year, setYear] = useState(currentYear)
  const [values, setValues] = useState<Record<YieldRegion, string>>({ tsugaru: '', nanbu: '', iwate: '' })
  const [busy, setBusy] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    let cancelled = false
    void supabase.rpc('flexcon_list_standard_yields', { p_worker_id: workerId }).then(({ data, error }) => {
      if (cancelled) return
      if (error) setError(error.message)
      else { setRows(data ?? []); setLoaded(true) }
    })
    return () => { cancelled = true }
  }, [workerId])
  const editYear = (value: string) => {
    setYear(value)
  }
  useEffect(() => {
    const existing = rows.find(row => row.fiscal_year === Number(year))
    setValues({ tsugaru: String(existing?.tsugaru ?? ''), nanbu: String(existing?.nanbu ?? ''), iwate: String(existing?.iwate ?? '') })
  }, [rows, year])
  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    if (busy || !loaded) return
    const fiscalYear = Number(year)
    const next = { fiscal_year: fiscalYear, tsugaru: values.tsugaru ? Number(values.tsugaru) : null, nanbu: values.nanbu ? Number(values.nanbu) : null, iwate: values.iwate ? Number(values.iwate) : null }
    if (!Number.isInteger(fiscalYear) || fiscalYear < 1 || fiscalYear > 99 || YIELD_REGIONS.every(({ key }) => next[key] == null) || YIELD_REGIONS.some(({ key }) => next[key] != null && (!Number.isFinite(next[key]) || next[key]! <= 0))) {
      setError('年度と1つ以上の正の標準単収を入力してください。')
      return
    }
    setBusy(true); setError('')
    try {
      const { error } = await supabase.rpc('flexcon_save_standard_yield', { p_worker_id: workerId, p_fiscal_year: fiscalYear, p_tsugaru: next.tsugaru, p_nanbu: next.nanbu, p_iwate: next.iwate })
      if (error) throw error
      setRows(current => [...current.filter(row => row.fiscal_year !== fiscalYear), next].sort((a, b) => b.fiscal_year - a.fiscal_year))
    } catch (error) { setError(errorMessage(error)) } finally { setBusy(false) }
  }
  return <details className="master-accordion">
    <summary className="master-accordion-summary"><span>標準単収（kg/10a）</span><span>{rows.length}年</span></summary>
    <div className="master-accordion-content">
      {error && <p role="alert" className="inline-error">{error}</p>}
      <form className="annual-yield-form" onSubmit={save}>
        <label>産年<JapaneseFiscalYearInput value={year} onChange={editYear} disabled={busy} required /></label>
        {YIELD_REGIONS.map(({ key, label }) => <label key={key}>{label}<input type="number" min="0.01" step="0.01" value={values[key]} disabled={busy} onChange={event => setValues(current => ({ ...current, [key]: event.target.value }))} /></label>)}
        <button type="submit" className="primary-button" disabled={!loaded || busy}>保存</button>
      </form>
      <div className="annual-yield-table-wrap"><table className="annual-yield-table">
        <thead><tr><th>産年</th>{YIELD_REGIONS.map(({ key, label }) => <th key={key}>{label}</th>)}<th>操作</th></tr></thead>
        <tbody>{rows.map(row => <tr key={row.fiscal_year}><td>{formatCropYear(row.fiscal_year)}</td>{YIELD_REGIONS.map(({ key }) => <td key={key} className="numeric-cell">{row[key] ?? '—'}</td>)}<td><button type="button" className="secondary-button" disabled={busy} onClick={() => editYear(String(row.fiscal_year))}>編集</button></td></tr>)}</tbody>
      </table></div>
    </div>
  </details>
}

export function AuthorizationAnnualYieldDialog({ authorization, workerId, onClose }: { authorization: AuthorizationRecord; workerId: string; onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const [records, setRecords] = useState<{ flexcons: FlexconInspection[]; bags: PaperBagInspection[] } | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    dialogRef.current?.showModal()
    const request = new AbortController()
    void (async () => {
      try {
        const [flexcons, bags] = await Promise.all([
          loadAllRows((from, to) => supabase.from('flexcon_inspection_flexcons').select('*').eq('authorization_id', authorization.id).order('id').range(from, to).abortSignal(request.signal)),
          loadAllRows((from, to) => supabase.from('flexcon_inspection_paper_bags').select('*').eq('authorization_id', authorization.id).order('id').range(from, to).abortSignal(request.signal)),
        ])
        if (request.signal.aborted) return
        if (flexcons.error || bags.error) throw flexcons.error || bags.error
        setRecords({ flexcons: flexcons.data ?? [], bags: bags.data ?? [] })
      } catch (error) {
        if (!request.signal.aborted) setError(errorMessage(error))
      }
    })()
    return () => request.abort()
  }, [authorization.id])

  return <dialog className="registration-modal authorization-history-dialog" ref={dialogRef} aria-label="検査実績" onClose={onClose}>
    <div className="modal-header">
      <div><h2>{authorization.full_name}　検査実績</h2><p>委任状№ {authorization.authorization_no}</p></div>
      <button type="button" className="icon-button" aria-label="閉じる" onClick={() => dialogRef.current?.close()}><X size={20} /></button>
    </div>
    {error ? <p className="inline-error" role="alert">{error}</p> : records ? <AuthorizationAnnualYield authorization={authorization} workerId={workerId} flexcons={records.flexcons} bags={records.bags} /> : <p role="status">検査実績を読み込み中...</p>}
  </dialog>
}

function AuthorizationAnnualYield({ authorization, workerId, flexcons, bags }: { authorization: AuthorizationRecord; workerId: string; flexcons: FlexconInspection[]; bags: PaperBagInspection[] }) {
  const { formatCropYear } = useCalendarMode()
  const [areas, setAreas] = useState<FieldArea[]>([])
  const [standards, setStandards] = useState<StandardYield[]>([])
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [editor, setEditor] = useState<{ year: string; region: YieldRegion | ''; area: string } | null>(null)
  const history = useMemo(() => annualInspectionHistory(flexcons, bags), [flexcons, bags])
  useEffect(() => {
    let cancelled = false
    void Promise.all([
      supabase.rpc('flexcon_list_authorization_field_areas', { p_worker_id: workerId, p_authorization_id: authorization.id }),
      supabase.rpc('flexcon_list_standard_yields', { p_worker_id: workerId }),
    ]).then(([areaResult, yieldResult]) => {
      if (cancelled) return
      if (areaResult.error || yieldResult.error) setError((areaResult.error || yieldResult.error)!.message)
      else { setAreas(areaResult.data ?? []); setStandards(yieldResult.data ?? []); setLoaded(true) }
    })
    return () => { cancelled = true }
  }, [workerId, authorization.id])
  const years = [...new Set([...history.keys(), ...areas.map(row => row.fiscal_year)])].sort((a, b) => b - a)
  const edit = (year: string) => {
    const row = areas.find(area => area.fiscal_year === Number(year))
    setEditor({ year, region: row?.region ?? (authorization.prefecture?.includes('岩手') ? 'iwate' : ''), area: String(row?.area_a ?? '') })
  }
  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!editor || busy || !loaded) return
    const fiscalYear = Number(editor.year)
    const area = Number(editor.area)
    if (!Number.isInteger(fiscalYear) || fiscalYear < 1 || fiscalYear > 99 || !editor.region || !editor.area.trim() || !Number.isFinite(area) || area < 0) { setError('産年・地域・圃場面積を入力してください。'); return }
    const next: FieldArea = { authorization_id: authorization.id, fiscal_year: fiscalYear, region: editor.region, area_a: area }
    setBusy(true); setError('')
    try {
      const { error } = await supabase.rpc('flexcon_save_authorization_field_area', { p_worker_id: workerId, p_authorization_id: authorization.id, p_fiscal_year: fiscalYear, p_region: next.region, p_area_a: area })
      if (error) throw error
      setAreas(current => [...current.filter(row => row.fiscal_year !== fiscalYear), next])
      setEditor(null)
    } catch (error) { setError(errorMessage(error)) } finally { setBusy(false) }
  }
  return <section className="section-band annual-yield-section">
      <div className="section-title"><div><h2>産年別検査実績・収穫見込み</h2><span>全期間 / 60kg＝1俵 / 単位は俵</span></div><button className="secondary-button" type="button" disabled={!loaded || busy} onClick={() => edit(currentYear())}>圃場面積を設定</button></div>
    {error && <p className="inline-error" role="alert">{error}</p>}
    {editor && <form className="annual-yield-form" onSubmit={save}>
      <label>産年<JapaneseFiscalYearInput value={editor.year} onChange={edit} disabled={busy} required /></label>
      <label>地域<select value={editor.region} onChange={event => setEditor({ ...editor, region: event.target.value as YieldRegion | '' })} disabled={busy} required><option value="">選択してください</option>{YIELD_REGIONS.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}</select></label>
      <label>圃場面積（a）<input type="number" min="0" step="0.01" value={editor.area} onChange={event => setEditor({ ...editor, area: event.target.value })} disabled={busy} required /></label>
      <button className="primary-button" type="submit" disabled={busy}>保存</button><button className="secondary-button" type="button" disabled={busy} onClick={() => setEditor(null)}>取消</button>
    </form>}
    <div className="annual-yield-table-wrap"><table className="annual-yield-table">
      <thead><tr><th>産年</th><th>銘柄</th>{HISTORY_GRADES.map(grade => <th key={grade}>{grade}</th>)}<th>合計（俵）</th><th>地域</th><th>圃場面積（a）</th><th>標準単収（kg/10a）</th><th>収穫見込み（俵）</th></tr></thead>
      <tbody>{years.flatMap(year => {
        const brands = [...(history.get(year)?.values() ?? [])].sort((a, b) => a.brand.localeCompare(b.brand, 'ja'))
        const area = areas.find(row => row.fiscal_year === year)
        const standard = standards.find(row => row.fiscal_year === year)
        const expected = expectedHarvestBales(area, standard)
        const count = Math.max(1, brands.length)
        return (brands.length ? brands : [null]).map((row, index) => <tr key={`${year}:${row?.brand ?? ''}`} className={index === 0 ? 'annual-yield-year-start' : undefined}>
          {index === 0 && <td rowSpan={count}>{formatCropYear(year)}</td>}
          <td>{row?.brand ?? '—'}</td>
          {HISTORY_GRADES.map(grade => <td className="numeric-cell" key={grade}>{row ? formatBales(row.quantities[grade] / 60) : '—'}</td>)}
          <td className="numeric-cell">{row ? formatBales(row.total / 60) : '—'}</td>
          {index === 0 && <><td rowSpan={count}>{YIELD_REGIONS.find(region => region.key === area?.region)?.label ?? '未設定'}</td><td rowSpan={count} className="numeric-cell"><button className="secondary-button" type="button" disabled={!loaded || busy} onClick={() => edit(String(year))}>{area ? Number(area.area_a).toLocaleString() : '設定'}</button></td><td rowSpan={count} className="numeric-cell">{area ? standard?.[area.region] ?? '—' : '—'}</td><td rowSpan={count} className="numeric-cell">{expected == null ? '—' : formatBales(expected)}</td></>}
        </tr>)
      })}</tbody>
    </table>{years.length === 0 && <p className="empty-state">検査記録・圃場面積の登録がありません。</p>}</div>
  </section>
}
