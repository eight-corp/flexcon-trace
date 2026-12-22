import { useEffect, useMemo, useState } from 'react'
import { supabase } from '../lib/supabase'
import { loadAllRows } from '../lib/loadAllRows'
import { useCalendarMode } from '../lib/calendarMode'
import { JapaneseFiscalYearInput } from './JapaneseDateInput'
import { annualInspectionHistory, expectedHarvestBales, formatBales, yieldRegionFromAddress, HISTORY_GRADES, YIELD_REGIONS, type FieldArea, type PlannedBrands, type StandardYield, type YieldRegion } from '../lib/authorizationAnnualYield'
import type { AuthorizationRecord, FlexconInspection, InspectionOption, PaperBagInspection } from '../types'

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

export function AuthorizationAnnualYieldPanel({ authorization, workerId }: { authorization: AuthorizationRecord; workerId: string }) {
  const [records, setRecords] = useState<{ flexcons: FlexconInspection[]; bags: PaperBagInspection[] } | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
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

  return error ? <p className="inline-error" role="alert">{error}</p> : records ? <AuthorizationAnnualYield authorization={authorization} workerId={workerId} flexcons={records.flexcons} bags={records.bags} /> : <p role="status">検査実績を読み込み中...</p>
}

function AuthorizationAnnualYield({ authorization, workerId, flexcons, bags }: { authorization: AuthorizationRecord; workerId: string; flexcons: FlexconInspection[]; bags: PaperBagInspection[] }) {
  const { formatCropYear } = useCalendarMode()
  const [areas, setAreas] = useState<FieldArea[]>([])
  const [standards, setStandards] = useState<StandardYield[]>([])
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [editor, setEditor] = useState<{ year: string; brand: string; region: YieldRegion | ''; area: string; assignLegacy: boolean } | null>(null)
  const [plans, setPlans] = useState<PlannedBrands[]>([])
  const [brandOptions, setBrandOptions] = useState<InspectionOption[]>([])
  const [brandEditor, setBrandEditor] = useState<{ year: string; brands: string[] } | null>(null)
  const history = useMemo(() => annualInspectionHistory(flexcons, bags, [...plans, ...areas.filter(area => area.brand).map(area => ({ ...area, brands: [area.brand] }))]), [flexcons, bags, plans, areas])
  const inferredRegion = yieldRegionFromAddress(authorization)
  const brandType = inferredRegion === 'iwate' ? 'brand_iwate' : inferredRegion || authorization.prefecture?.includes('青森') ? 'brand_aomori' : null
  useEffect(() => {
    let cancelled = false
    void Promise.all([
      supabase.rpc('flexcon_list_authorization_field_areas', { p_worker_id: workerId, p_authorization_id: authorization.id }),
      supabase.rpc('flexcon_list_standard_yields', { p_worker_id: workerId }),
      supabase.rpc('flexcon_list_authorization_planned_brands', { p_worker_id: workerId, p_authorization_id: authorization.id }),
      supabase.from('flexcon_inspection_options').select('*').in('option_type', ['brand', 'brand_aomori', 'brand_iwate']).eq('active', true).order('sort_order').order('name'),
    ]).then(([areaResult, yieldResult, planResult, optionResult]) => {
      if (cancelled) return
      const loadError = areaResult.error || yieldResult.error || planResult.error || optionResult.error
      if (loadError) setError(loadError.message)
      else {
        setAreas((areaResult.data ?? []).map((row: FieldArea) => ({
          ...row,
          fiscal_year: Number(row.fiscal_year),
          brand: row.brand?.trim() ?? '',
          area_a: Number(row.area_a),
        })))
        setStandards(yieldResult.data ?? [])
        setPlans(planResult.data ?? [])
        setBrandOptions(optionResult.data ?? [])
        setLoaded(true)
      }
    })
    return () => { cancelled = true }
  }, [workerId, authorization.id])
  const years = [...new Set([...history.keys(), ...areas.map(row => row.fiscal_year)])].sort((a, b) => b - a)
  const edit = (year: string, brand = '', assignLegacy = false) => {
    const row = areas.find(area => area.fiscal_year === Number(year) && area.brand === (assignLegacy ? '' : brand))
    setEditor({ year, brand, region: row?.region ?? inferredRegion, area: String(row?.area_a ?? ''), assignLegacy })
  }
  const startAreaEditor = () => {
    const year = years[0] ?? Number(currentYear())
    const firstBrand = [...(history.get(year)?.keys() ?? [])].find(brand => brand !== '銘柄未設定') ?? ''
    edit(String(year), firstBrand)
  }
  const editBrands = (year: string) => {
    setBrandEditor({ year, brands: plans.find(plan => plan.fiscal_year === Number(year))?.brands ?? [] })
  }
  const saveBrands = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!brandEditor || busy || !loaded) return
    const fiscalYear = Number(brandEditor.year)
    if (!Number.isInteger(fiscalYear) || fiscalYear < 1 || fiscalYear > 99) {
      setError('産年を入力してください。')
      return
    }
    const next: PlannedBrands = { authorization_id: authorization.id, fiscal_year: fiscalYear, brands: brandEditor.brands }
    setBusy(true); setError('')
    try {
      const { error } = await supabase.rpc('flexcon_save_authorization_planned_brands', { p_worker_id: workerId, p_authorization_id: authorization.id, p_fiscal_year: fiscalYear, p_brands: next.brands })
      if (error) throw error
      setPlans(current => [...current.filter(plan => plan.fiscal_year !== fiscalYear), next])
      setBrandEditor(null)
    } catch (error) { setError(errorMessage(error)) } finally { setBusy(false) }
  }
  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!editor || busy || !loaded) return
    const fiscalYear = Number(editor.year)
    const area = Number(editor.area)
    if (!Number.isInteger(fiscalYear) || fiscalYear < 1 || fiscalYear > 99 || !editor.brand || !editor.region || !editor.area.trim() || !Number.isFinite(area) || area < 0) { setError('産年・銘柄・地域・圃場面積を入力してください。'); return }
    const next: FieldArea = { authorization_id: authorization.id, fiscal_year: fiscalYear, brand: editor.brand, region: editor.region, area_a: area }
    setBusy(true); setError('')
    try {
      const { error } = await supabase.rpc('flexcon_save_authorization_brand_field_area', { p_worker_id: workerId, p_authorization_id: authorization.id, p_fiscal_year: fiscalYear, p_brand: next.brand, p_region: next.region, p_area_a: area, p_assign_legacy: editor.assignLegacy })
      if (error) throw error
      setAreas(current => [...current.filter(row => row.fiscal_year !== fiscalYear || (row.brand !== next.brand && !(editor.assignLegacy && !row.brand))), next])
      setEditor(null)
    } catch (error) { setError(errorMessage(error)) } finally { setBusy(false) }
  }
  return <section className="section-band annual-yield-section">
      <div className="section-title"><div><h2>産年別検査実績・収穫見込み</h2><span>全期間 / 60kg＝1俵 / 単位は俵</span></div><div className="button-row"><button className="secondary-button" type="button" disabled={!loaded || busy} onClick={() => editBrands(String(years[0] ?? currentYear()))}>銘柄を登録</button><button className="secondary-button" type="button" disabled={!loaded || busy} onClick={startAreaEditor}>圃場面積を設定</button></div></div>
    {error && <p className="inline-error" role="alert">{error}</p>}
    {areas.filter(area => !area.brand).map(area => <div className="button-row" key={area.fiscal_year}>
      <span>{formatCropYear(area.fiscal_year)}　未割当面積 {Number(area.area_a).toLocaleString('ja-JP')} a</span>
      <button className="secondary-button" type="button" disabled={!loaded || busy} onClick={() => edit(String(area.fiscal_year), '', true)}>銘柄に割り当て</button>
    </div>)}
    {brandEditor && <form className="annual-yield-form annual-brand-form" onSubmit={saveBrands}>
      <label>産年<JapaneseFiscalYearInput value={brandEditor.year} onChange={editBrands} disabled={busy} required /></label>
      <fieldset className="annual-brand-options">
        <legend>登録銘柄（複数選択可）</legend>
        {[...new Set([...brandOptions.filter(option => !brandType || option.option_type === 'brand' || option.option_type === brandType).map(option => option.name), ...brandEditor.brands])].map(brand => <label key={brand}>
          <input type="checkbox" checked={brandEditor.brands.includes(brand)} disabled={busy} onChange={event => setBrandEditor(current => current && ({ ...current, brands: event.target.checked ? [...current.brands, brand] : current.brands.filter(value => value !== brand) }))} />{brand}
        </label>)}
      </fieldset>
      <button className="primary-button" type="submit" disabled={busy}>銘柄を保存</button><button className="secondary-button" type="button" disabled={busy} onClick={() => setBrandEditor(null)}>銘柄設定を取消</button>
    </form>}
    {editor && <form className="annual-yield-form" onSubmit={save}>
      <label>産年<JapaneseFiscalYearInput value={editor.year} onChange={year => edit(year)} disabled={busy || editor.assignLegacy} required /></label>
      <label>銘柄<select aria-label="銘柄" value={editor.brand} onChange={event => editor.assignLegacy ? setEditor({ ...editor, brand: event.target.value }) : edit(editor.year, event.target.value)} disabled={busy} required>
        <option value="">選択してください</option>
        {[...new Set([...(history.get(Number(editor.year))?.keys() ?? []), ...brandOptions.filter(option => !brandType || option.option_type === 'brand' || option.option_type === brandType).map(option => option.name)])].filter(brand => brand !== '銘柄未設定' && (!editor.assignLegacy || !areas.some(area => area.fiscal_year === Number(editor.year) && area.brand === brand))).map(brand => <option key={brand} value={brand}>{brand}</option>)}
      </select></label>
      <label>地域<select value={editor.region} onChange={event => setEditor({ ...editor, region: event.target.value as YieldRegion | '' })} disabled={busy} required><option value="">選択してください</option>{YIELD_REGIONS.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}</select></label>
      <label>圃場面積（a）<input type="number" min="0" step="0.01" value={editor.area} onChange={event => setEditor({ ...editor, area: event.target.value })} disabled={busy} required /></label>
      <button className="primary-button" type="submit" disabled={busy}>圃場面積を保存</button><button className="secondary-button" type="button" disabled={busy} onClick={() => setEditor(null)}>面積設定を取消</button>
    </form>}
    <div className="annual-yield-table-wrap"><table className="annual-yield-table">
      <thead><tr><th>地域</th><th>産年</th><th>標準単収（kg/10a）</th><th>銘柄</th><th>圃場面積（a）</th>{HISTORY_GRADES.map(grade => <th key={grade}>{grade}</th>)}<th>合計（俵）</th><th>収穫見込み（俵）</th></tr></thead>
      <tbody>{years.flatMap(year => {
        const brands = [...(history.get(year)?.values() ?? [])].sort((a, b) => a.brand.localeCompare(b.brand, 'ja'))
        const standard = standards.find(row => row.fiscal_year === year)
        const legacy = areas.find(area => area.fiscal_year === year && !area.brand)
        const rows = [...brands, ...(legacy || !brands.length ? [null] : [])]
        const count = rows.length
        return rows.map((row, index) => {
          const area = row ? areas.find(item => item.fiscal_year === year && item.brand === row.brand) : undefined
          const region = area?.region ?? legacy?.region ?? inferredRegion
          const expected = expectedHarvestBales(area, standard)
          return <tr key={`${year}:${row?.brand ?? ''}`} className={index === 0 ? 'annual-yield-year-start' : undefined}>
          <td>{YIELD_REGIONS.find(item => item.key === region)?.label ?? '未設定'}</td>
          {index === 0 && <td rowSpan={count}>{formatCropYear(year)}</td>}
          <td className="numeric-cell">{region ? standard?.[region] ?? '—' : '—'}</td>
          <td>{row?.brand ?? (legacy ? '銘柄未割当（年合計）' : '—')}</td>
          <td className="numeric-cell annual-field-area">{area ? Number(area.area_a).toLocaleString('ja-JP', { maximumFractionDigits: 2 }) : !row && legacy ? Number(legacy.area_a).toLocaleString('ja-JP', { maximumFractionDigits: 2 }) : '—'}</td>
          {HISTORY_GRADES.map(grade => <td className="numeric-cell" key={grade}>{row ? formatBales(row.quantities[grade] / 60) : '—'}</td>)}
          <td className="numeric-cell">{row ? formatBales(row.total / 60) : '—'}</td>
          <td className="numeric-cell">{expected == null ? '—' : formatBales(expected)}</td>
        </tr>
        })
      })}</tbody>
    </table>{years.length === 0 && <p className="empty-state">検査記録・圃場面積の登録がありません。</p>}</div>
  </section>
}
