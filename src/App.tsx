import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { ArrowLeft, Boxes, Camera, ChevronDown, ClipboardList, FileSignature, House, List, LogOut, Menu, NotebookPen, Settings2, Truck, Wheat, X } from 'lucide-react'
import { AuthorizationManager, type AuthorizationListState, type AuthorizationListScroll } from './components/AuthorizationManager'
import { InspectionRecordManager, type InspectionRecordTarget, type InspectionSummaryState, type InspectionSummaryScroll } from './components/InspectionRecordManager'
import { InspectionOptionManager } from './components/InspectionOptionManager'
import { InventoryManager } from './components/InventoryManager'
import { MemoManager } from './components/MemoManager'
import { ShipmentWorkspace } from './components/ShipmentWorkspace'
import { PurchaseStatementManager, masterTabs, type MasterTab } from './components/PurchaseStatementManager'
import { ShipmentScanner } from './components/ShipmentScanner'
import { UndoButton } from './components/UndoButton'
import { ReportingPeriodControl } from './components/ReportingPeriodControl'
import { ReportingPeriodContext } from './lib/reportingPeriodContext'
import { ALL_REPORTING_PERIOD, currentReportingPeriod, REPORTING_PERIOD_STORAGE_KEY, validReportingPeriod } from './lib/reportingPeriod'
import { logoutBusinessSession, maintainBusinessSession, MANAGEMENT_MENU_URL, restoreBusinessSession } from './lib/businessAuth'
import { useCalendarMode } from './lib/calendarMode'
import type { Worker } from './types'
import './App.css'

type Tab = 'scan' | 'shipping-record' | 'history' | 'inventory-history' | 'inventory' | 'statement-reader' | 'statement-list' | 'statement-master' | 'authorizations' | 'memos' | 'inspections' | 'master'
const purchaseInfoTabs = [
  { id: 'list', label: '一覧' },
  { id: 'new', label: '新規作成' },
  { id: 'rice-total', label: '合計(米)' },
] as const
type PurchaseInfoTab = typeof purchaseInfoTabs[number]['id']

function isStatementApplication() {
  const params = new URLSearchParams(window.location.search)
  return params.get('app') === 'statements' || params.get('view') === 'statement-reader'
}

function initialTab(): Tab {
  return isStatementApplication() ? 'statement-reader' : 'inspections'
}

const INVENTORY_TABS: Tab[] = ['inventory-history', 'inventory', 'shipping-record', 'history', 'scan']

function App() {
  const { mode: calendarMode, setMode: setCalendarMode } = useCalendarMode()
  const statementApplication = isStatementApplication()
  const [worker, setWorker] = useState<Worker | null>(null)
  const [loading, setLoading] = useState(true)
  const [loginError, setLoginError] = useState('')
  const [tab, setTab] = useState<Tab>(initialTab)
  const [showInventoryTabs, setShowInventoryTabs] = useState(false)
  const [historyVersion, setHistoryVersion] = useState(0)
  const [undoVersion, setUndoVersion] = useState(0)
  const [statementPhotoPending, setStatementPhotoPending] = useState(false)
  const [statementMenuOpen, setStatementMenuOpen] = useState(false)
  const [statementMasterTab, setStatementMasterTab] = useState<MasterTab>('recipient')
  const [purchaseInfoTab, setPurchaseInfoTab] = useState<PurchaseInfoTab>('list')
  const [purchaseInfoExpanded, setPurchaseInfoExpanded] = useState(true)
  const [statementMasterExpanded, setStatementMasterExpanded] = useState(true)
  const [statementMasterBusy, setStatementMasterBusy] = useState(false)
  const statementMenuButtonRef = useRef<HTMLButtonElement>(null)
  const statementNavigationRef = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!statementMenuOpen) return
    const mobile = window.matchMedia('(max-width: 760px)')
    const nav = statementNavigationRef.current
    const activeButton = nav?.querySelector<HTMLButtonElement>('button[role="tab"][aria-selected="true"]:not(:disabled)')
      ?? nav?.querySelector<HTMLButtonElement>('button[aria-current="page"]:not(:disabled)')
      ?? nav?.querySelector<HTMLButtonElement>('button:not(:disabled)')
    activeButton?.focus({ preventScroll: true })
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setStatementMenuOpen(false)
      statementMenuButtonRef.current?.focus({ preventScroll: true })
    }
    const handleResize = () => { if (!mobile.matches) setStatementMenuOpen(false) }
    window.addEventListener('keydown', handleEscape)
    mobile.addEventListener('change', handleResize)
    return () => {
      window.removeEventListener('keydown', handleEscape)
      mobile.removeEventListener('change', handleResize)
    }
  }, [statementMenuOpen])
  const [reportingPeriod, setReportingPeriod] = useState(() => {
    try {
      const stored: unknown = JSON.parse(sessionStorage.getItem(REPORTING_PERIOD_STORAGE_KEY) ?? 'null')
      if (validReportingPeriod(stored)) return stored
    } catch { /* A blocked or invalid session store must not prevent startup. */ }
    return currentReportingPeriod()
  })
  useEffect(() => {
    try { sessionStorage.setItem(REPORTING_PERIOD_STORAGE_KEY, JSON.stringify(reportingPeriod)) } catch { /* The in-memory selection still works. */ }
  }, [reportingPeriod])
  const [inspectionAuthorizationId, setInspectionAuthorizationId] = useState<string | null>(null)
  const [inspectionRegistrationId, setInspectionRegistrationId] = useState<string | null>(null)
  const [inspectionRecordTarget, setInspectionRecordTarget] = useState<InspectionRecordTarget | null>(null)
  const [inspectionReadOnly, setInspectionReadOnly] = useState(false)
  const [inspectionSummaryState, setInspectionSummaryState] = useState<InspectionSummaryState>({ view: 'list', sort: null, columnFilters: {}, textFilters: {}, calendarMode, period: { basis: 'inspection', start: '', end: '' }, aggregateFilters: { columnFilters: {}, textFilters: {} } })
  const inspectionSummaryScroll = useRef<InspectionSummaryScroll>({ top: 0, left: 0, pageTop: 0, pageLeft: 0, mainTop: 0, mainLeft: 0 })
  const [authorizationListState, setAuthorizationListState] = useState<AuthorizationListState>({ sort: null, columnFilters: {}, textFilters: {} })
  const authorizationListScroll = useRef<AuthorizationListScroll>({ top: 0, left: 0, pageTop: 0, pageLeft: 0, mainTop: 0, mainLeft: 0 })
  const appTopRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const top = appTopRef.current
    if (!top) return
    const measure = () => document.documentElement.style.setProperty('--app-top-height', `${top.getBoundingClientRect().height}px`)
    const observer = new ResizeObserver(measure)
    measure()
    observer.observe(top)
    return () => { observer.disconnect(); document.documentElement.style.removeProperty('--app-top-height') }
  }, [loading, worker])

  useEffect(() => {
    document.title = statementApplication ? '(株)エイト 仕切書読込み' : '(株)エイト 米穀検査管理'
  }, [statementApplication])

  useEffect(() => {
    void restoreBusinessSession(statementApplication ? 'purchase_statements' : 'rice_shipping')
      .then((sessionWorker) => {
        if (!sessionWorker) {
          window.location.replace(MANAGEMENT_MENU_URL)
          return
        }
        setWorker(sessionWorker)
        if (statementApplication && sessionWorker.role === 'viewer') setTab('statement-list')
      })
      .catch(() => setLoginError('通信できないためログインを確認できません。接続を確認して再試行してください。'))
      .finally(() => setLoading(false))
  }, [statementApplication])

  useEffect(() => {
    if (worker) return maintainBusinessSession()
  }, [worker])

  useEffect(() => {
    const root = document.documentElement
    const visualViewport = window.visualViewport
    let focusTimer = 0

    const editableElementIsActive = () => {
      const active = document.activeElement
      if (active instanceof HTMLTextAreaElement) return !active.readOnly && !active.disabled
      if (active instanceof HTMLInputElement) return !active.readOnly && !active.disabled && !['button', 'checkbox', 'radio', 'range', 'submit'].includes(active.type)
      return active instanceof HTMLSelectElement && !active.disabled
    }

    const updateViewport = () => {
      const height = visualViewport?.height ?? window.innerHeight
      const offsetTop = visualViewport?.offsetTop ?? 0
      root.style.setProperty('--visual-viewport-height', `${Math.round(height)}px`)
      root.style.setProperty('--visual-viewport-offset-top', `${Math.round(offsetTop)}px`)
      root.classList.toggle('software-keyboard-open', editableElementIsActive() && window.innerHeight - height > 120)
    }

    const revealFocusedField = (event: FocusEvent) => {
      const target = event.target
      if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement)) return
      window.clearTimeout(focusTimer)
      focusTimer = window.setTimeout(() => {
        updateViewport()
        if (window.matchMedia('(max-width: 760px)').matches) target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' })
      }, 180)
    }

    updateViewport()
    visualViewport?.addEventListener('resize', updateViewport)
    visualViewport?.addEventListener('scroll', updateViewport)
    window.addEventListener('resize', updateViewport)
    document.addEventListener('focusin', revealFocusedField)
    document.addEventListener('focusout', updateViewport)
    return () => {
      window.clearTimeout(focusTimer)
      visualViewport?.removeEventListener('resize', updateViewport)
      visualViewport?.removeEventListener('scroll', updateViewport)
      window.removeEventListener('resize', updateViewport)
      document.removeEventListener('focusin', revealFocusedField)
      document.removeEventListener('focusout', updateViewport)
      root.classList.remove('software-keyboard-open')
      root.style.removeProperty('--visual-viewport-height')
      root.style.removeProperty('--visual-viewport-offset-top')
    }
  }, [])

  if (loading) {
    return (
      <main className="loading-screen">
        <Wheat size={34} aria-hidden="true" />
        <span>読み込み中...</span>
      </main>
    )
  }

  if (!worker) {
    return (
      <main className="loading-screen">
        <Wheat size={34} aria-hidden="true" />
        <span>{loginError || '業務管理メニューへ移動します...'}</span>
        {loginError && <button type="button" onClick={() => window.location.reload()}>再試行</button>}
      </main>
    )
  }

  const logout = async (button: HTMLButtonElement) => {
    if (!window.confirm('ログアウトしますか？')) return
    button.disabled = true
    try { await logoutBusinessSession() } finally { window.location.replace(MANAGEMENT_MENU_URL) }
  }

  const returnToMenu = () => { window.location.href = MANAGEMENT_MENU_URL }
  const canOperate = worker.role !== 'viewer'
  const isAdmin = worker.role === 'admin'
  const roleName = isAdmin ? '管理者' : canOperate ? '作業者' : '閲覧者'
  const riceNavCount = (showInventoryTabs ? 3 : 0) + (canOperate ? 3 : 0) + (isAdmin ? 1 : 0)
  const navStyle = { '--nav-count': Math.max(1, riceNavCount) } as CSSProperties
  const closeStatementMenu = () => {
    setStatementMenuOpen(false)
    statementMenuButtonRef.current?.focus({ preventScroll: true })
  }
  const selectStatementTab = (next: Tab) => {
    setTab(next)
    if (statementMenuOpen) closeStatementMenu()
  }
  const selectStatementMasterTab = (next: MasterTab) => {
    if (next !== statementMasterTab) window.scrollTo(0, 0)
    setStatementMasterTab(next)
    selectStatementTab('statement-master')
  }
  const selectPurchaseInfoTab = (next: PurchaseInfoTab) => {
    if (next !== purchaseInfoTab) window.scrollTo(0, 0)
    setPurchaseInfoTab(next)
    setPurchaseInfoExpanded(true)
    selectStatementTab('statement-list')
  }
  const toggleInventoryTabs = () => {
    if (showInventoryTabs && INVENTORY_TABS.includes(tab)) setTab('inspections')
    else if (!showInventoryTabs && !canOperate) setTab('inventory-history')
    setShowInventoryTabs(!showInventoryTabs)
  }

  return (
    <ReportingPeriodContext.Provider value={statementApplication ? ALL_REPORTING_PERIOD : reportingPeriod}>
    <div className={`app-shell${statementApplication ? ' statement-app-shell' : ''}`}>
      <div className="app-top" ref={appTopRef}>
      <header className={`app-header${statementApplication ? '' : ' rice-app-header'}`}>
        <div className="brand-lockup">
          {statementApplication && <button ref={statementMenuButtonRef} className="statement-navigation-toggle" type="button" aria-label={statementMenuOpen ? 'メニューを閉じる' : 'メニューを開く'} aria-controls="statement-navigation" aria-expanded={statementMenuOpen} onClick={() => setStatementMenuOpen(open => !open)}>
            {statementMenuOpen ? <X size={24} aria-hidden="true" /> : <Menu size={24} aria-hidden="true" />}
          </button>}
          <span className="brand-mark"><Wheat size={21} aria-hidden="true" /></span>
          <div>
            <strong>{statementApplication ? '(株)エイト 仕切書読込み' : '(株)エイト 米穀検査管理'}</strong>
            <small>{roleName} / {worker.worker_name}</small>
          </div>
        </div>
        <div className="header-actions">
          {canOperate && <UndoButton workerId={worker.worker_id} disabled={statementPhotoPending} onUndone={() => { setUndoVersion((version) => version + 1); setHistoryVersion((version) => version + 1) }} />}
          <div className="calendar-mode-control" aria-label="日付表示">
            <span>和暦</span>
            <button className="toggle-switch" type="button" role="switch" aria-label="西暦表示" aria-checked={calendarMode === 'seireki'} title={calendarMode === 'wareki' ? '西暦に切り替え' : '和暦に切り替え'} onClick={() => setCalendarMode(calendarMode === 'wareki' ? 'seireki' : 'wareki')}><span /></button>
            <span>西暦</span>
          </div>
          {!statementApplication && <div className="calendar-mode-control inventory-tabs-control">
            <span>入出庫・在庫</span>
            <button className="toggle-switch" type="button" role="switch" aria-label="入出庫・在庫メニューを表示" aria-checked={showInventoryTabs} title={showInventoryTabs ? '入出庫・出荷・在庫を非表示' : '入出庫・出荷・在庫を表示'} onClick={toggleInventoryTabs}><span /></button>
          </div>}
          <div className="business-header-actions">
            <button className="business-header-action" type="button" title="業務メニューへ戻る" aria-label="業務メニューへ戻る" onClick={returnToMenu} disabled={statementPhotoPending}>
              <House size={17} aria-hidden="true" />
              <span>メニュー</span>
            </button>
            <button className="business-header-action" type="button" title="ログアウト" aria-label="ログアウト" onClick={(event) => void logout(event.currentTarget)} disabled={statementPhotoPending}>
              <LogOut size={17} aria-hidden="true" />
              <span>ログアウト</span>
            </button>
          </div>
        </div>
      </header>
      {!statementApplication && <ReportingPeriodControl value={reportingPeriod} onChange={setReportingPeriod} />}
      </div>

      {statementApplication && <>
        <div className={`statement-navigation-backdrop${statementMenuOpen ? ' is-open' : ''}`} aria-hidden="true" onClick={closeStatementMenu} />
        <nav ref={statementNavigationRef} id="statement-navigation" className={`statement-navigation${statementMenuOpen ? ' is-open' : ''}`} aria-label="メインメニュー">
          {canOperate && <button type="button" className={tab === 'statement-reader' ? 'active' : ''} aria-current={tab === 'statement-reader' ? 'page' : undefined} onClick={() => selectStatementTab('statement-reader')}>
            <Camera size={20} aria-hidden="true" /><span>仕切書読込</span>
          </button>}
          <button type="button" className={tab === 'statement-list' ? 'active' : ''} aria-current={tab === 'statement-list' ? 'page' : undefined} aria-expanded={tab === 'statement-list' && purchaseInfoExpanded} aria-controls={tab === 'statement-list' && purchaseInfoExpanded ? 'purchase-info-subtabs' : undefined} onClick={() => {
            if (tab !== 'statement-list') {
              setPurchaseInfoTab('list')
              setTab('statement-list')
              setPurchaseInfoExpanded(true)
              window.scrollTo(0, 0)
            } else setPurchaseInfoExpanded(expanded => !expanded)
          }} disabled={statementPhotoPending}>
            <List size={20} aria-hidden="true" /><span>仕入情報</span><ChevronDown size={15} className="statement-master-parent-chevron" aria-hidden="true" />
          </button>
          {tab === 'statement-list' && purchaseInfoExpanded && <div className="statement-master-subtabs" id="purchase-info-subtabs" role="tablist" aria-label="仕入情報" aria-orientation="vertical">
            {purchaseInfoTabs.filter(item => item.id !== 'new' || canOperate).map(item => <button key={item.id} type="button" role="tab" aria-selected={purchaseInfoTab === item.id} className={purchaseInfoTab === item.id ? 'active' : ''} onClick={() => selectPurchaseInfoTab(item.id)}>{item.label}</button>)}
          </div>}
          {isAdmin && <>
            <button type="button" className={tab === 'statement-master' ? 'active' : ''} aria-current={tab === 'statement-master' ? 'page' : undefined} aria-expanded={tab === 'statement-master' && statementMasterExpanded} aria-controls={tab === 'statement-master' && statementMasterExpanded ? 'statement-master-subtabs' : undefined} onClick={() => {
              if (tab !== 'statement-master') {
                setTab('statement-master')
                setStatementMasterExpanded(true)
                window.scrollTo(0, 0)
              } else setStatementMasterExpanded(expanded => !expanded)
            }} disabled={statementPhotoPending}>
              <Settings2 size={20} aria-hidden="true" /><span>マスタ管理</span><ChevronDown size={15} className="statement-master-parent-chevron" aria-hidden="true" />
            </button>
            {tab === 'statement-master' && statementMasterExpanded && <div className="statement-master-subtabs" id="statement-master-subtabs" role="tablist" aria-label="マスタ管理" aria-orientation="vertical" onKeyDown={event => {
              if (statementMasterBusy || !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
              const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
              const current = tabs.indexOf(document.activeElement as HTMLButtonElement)
              if (current < 0) return
              event.preventDefault()
              const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (current + (event.key === 'ArrowDown' ? 1 : -1) + tabs.length) % tabs.length
              tabs[next].focus()
              tabs[next].click()
            }}>
              {masterTabs.map(master => <button key={master.id} id={`statement-master-tab-${master.id}`} type="button" role="tab" aria-controls="statement-master-panel" aria-selected={statementMasterTab === master.id} tabIndex={statementMasterTab === master.id ? 0 : -1} className={statementMasterTab === master.id ? 'active' : ''} disabled={statementMasterBusy} onClick={() => selectStatementMasterTab(master.id)}>{master.label}</button>)}
            </div>}
          </>}
        </nav>
      </>}

      <main key={undoVersion} className={`app-main ${statementApplication || tab === 'history' || tab === 'inventory-history' || tab === 'inventory' || tab === 'authorizations' || tab === 'memos' || tab === 'inspections' ? 'app-main-wide' : ''} ${statementApplication ? 'app-main-statements' : ''} ${!statementApplication && tab === 'history' ? 'app-main-shipment-history' : ''} ${!statementApplication && tab === 'inspections' && inspectionAuthorizationId ? 'app-main-inspection-detail' : ''} ${!statementApplication && tab === 'inspections' && !inspectionAuthorizationId ? 'app-main-inspection-summary' : ''}`}>
        {!statementApplication && !canOperate && !showInventoryTabs && <p className="empty-state">入出庫・在庫メニューを表示するには、上部のスイッチをオンにしてください。</p>}
        {!statementApplication && tab === 'scan' && isAdmin && (
          <>
            <button className="secondary-button qr-scan-back" type="button" onClick={() => setTab('shipping-record')}><ArrowLeft size={18} />出荷記録へ戻る</button>
            <ShipmentScanner
              key={worker.worker_id}
              workerId={worker.worker_id}
              workerName={worker.worker_name}
              onRegistered={() => setHistoryVersion((value) => value + 1)}
            />
          </>
        )}
        {!statementApplication && (tab === 'shipping-record' || tab === 'history') && (
          <ShipmentWorkspace
            view={tab === 'shipping-record' ? 'register' : 'history'}
            onViewChange={(view) => setTab(view === 'register' ? 'shipping-record' : 'history')}
            workerId={worker.worker_id}
            workerName={worker.worker_name}
            canOperate={canOperate}
            isAdmin={isAdmin}
            refreshKey={historyVersion}
            onRegistered={() => setHistoryVersion((value) => value + 1)}
            onOpenQrScanner={isAdmin ? () => setTab('scan') : undefined}
          />
        )}
        {!statementApplication && tab === 'inventory-history' && <InventoryManager view="history" workerId={worker.worker_id} workerName={worker.worker_name} canOperate={canOperate} isAdmin={isAdmin} />}
        {!statementApplication && tab === 'inventory' && <InventoryManager view="balance" workerId={worker.worker_id} workerName={worker.worker_name} canOperate={canOperate} isAdmin={isAdmin} />}
        {statementApplication && tab === 'statement-reader' && canOperate && <PurchaseStatementManager mode="reader" workerId={worker.worker_id} canOperate={canOperate} isAdmin={isAdmin} onPhotoPendingChange={setStatementPhotoPending} />}
        {statementApplication && tab === 'statement-list' && <PurchaseStatementManager key={purchaseInfoTab} mode={purchaseInfoTab} workerId={worker.worker_id} canOperate={canOperate} isAdmin={isAdmin} onReturnToList={() => selectPurchaseInfoTab('list')} />}
        {statementApplication && tab === 'statement-master' && isAdmin && <PurchaseStatementManager mode="master" workerId={worker.worker_id} canOperate={canOperate} isAdmin={isAdmin} masterTab={statementMasterTab} onMasterBusyChange={setStatementMasterBusy} />}
        {!statementApplication && tab === 'authorizations' && canOperate && (
          <AuthorizationManager
            workerId={worker.worker_id}
            isAdmin={isAdmin}
            listState={authorizationListState}
            onListStateChange={setAuthorizationListState}
            listScrollRef={authorizationListScroll}
            onOpenInspections={(authorizationId) => {
              setInspectionAuthorizationId(authorizationId)
              setInspectionRegistrationId(null)
              setInspectionRecordTarget(null)
              setInspectionReadOnly(true)
              setTab('inspections')
            }}
          />
        )}
        {!statementApplication && tab === 'memos' && canOperate && <MemoManager workerId={worker.worker_id} />}
        {!statementApplication && tab === 'inspections' && canOperate && (
          <div className="inspection-workspace">
            <div className="inspection-workspace-content">
              <InspectionRecordManager
                key={`${inspectionReadOnly ? 'readonly' : 'editable'}-${inspectionAuthorizationId ?? 'inspection-summary'}-${inspectionRegistrationId ?? 'all'}`}
                workerId={worker.worker_id}
                isAdmin={isAdmin}
                readOnly={inspectionReadOnly}
                selectedAuthorizationId={inspectionAuthorizationId}
                selectedRegistrationId={inspectionRegistrationId}
                selectedRecordTarget={inspectionRecordTarget}
                summaryState={inspectionSummaryState}
                onSummaryStateChange={setInspectionSummaryState}
                summaryScrollRef={inspectionSummaryScroll}
                onSelectedAuthorizationChange={setInspectionAuthorizationId}
                onSelectedRegistrationChange={setInspectionRegistrationId}
                onSelectedRecordTargetChange={setInspectionRecordTarget}
                onBack={() => {
                  setInspectionAuthorizationId(null)
                  setInspectionRegistrationId(null)
                  setInspectionRecordTarget(null)
                  if (inspectionReadOnly) setTab('authorizations')
                }}
              />
            </div>
          </div>
        )}
        {!statementApplication && tab === 'master' && isAdmin && <InspectionOptionManager workerId={worker.worker_id} />}
      </main>

      {!statementApplication && riceNavCount > 0 && <nav className="bottom-nav" aria-label="メインメニュー" style={navStyle}>
        {showInventoryTabs && <button className={tab === 'inventory-history' ? 'active' : ''} onClick={() => setTab('inventory-history')}>
          <List size={22} /><span>入出庫管理</span>
        </button>}
        {canOperate && <button className={tab === 'inspections' ? 'active' : ''} onClick={() => { setInspectionAuthorizationId(null); setInspectionRegistrationId(null); setInspectionRecordTarget(null); setInspectionReadOnly(false); setTab('inspections') }}>
          <ClipboardList size={22} /><span>検査記録</span>
        </button>}
        {showInventoryTabs && <button className={tab === 'shipping-record' || tab === 'history' || tab === 'scan' ? 'active' : ''} onClick={() => setTab(canOperate ? 'shipping-record' : 'history')}>
          <Truck size={22} /><span>出荷記録</span>
        </button>}
        {showInventoryTabs && <button className={tab === 'inventory' ? 'active' : ''} onClick={() => setTab('inventory')}>
          <Boxes size={22} /><span>在庫</span>
        </button>}
        {canOperate && <button className={tab === 'authorizations' ? 'active' : ''} onClick={() => setTab('authorizations')}>
          <FileSignature size={22} /><span>委任状一覧</span>
        </button>}
        {canOperate && <button className={tab === 'memos' ? 'active' : ''} onClick={() => setTab('memos')}>
          <NotebookPen size={22} /><span>メモ書き</span>
        </button>}
        {isAdmin && <button className={tab === 'master' ? 'active' : ''} onClick={() => setTab('master')}>
          <Settings2 size={22} /><span>マスタ</span>
        </button>}
      </nav>}
    </div>
    </ReportingPeriodContext.Provider>
  )
}

export default App
