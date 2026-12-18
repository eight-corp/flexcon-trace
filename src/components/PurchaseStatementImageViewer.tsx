import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { Minus, Move, Plus, X } from 'lucide-react'

type Point = { x: number; y: number }
type Anchor = { x: number; y: number; imageX: number; imageY: number }
type Pinch = { distance: number; zoom: number; imageX: number; imageY: number }

function pinchGeometry(points: Map<number, Point>) {
  if (points.size !== 2) return null
  const [first, second] = [...points.values()]
  return {
    x: (first.x + second.x) / 2,
    y: (first.y + second.y) / 2,
    distance: Math.hypot(first.x - second.x, first.y - second.y),
  }
}

export function PurchaseStatementImageViewer({ url, onError }: { url: string; onError: () => void }) {
  const [aspectRatio, setAspectRatio] = useState(0)
  const [zoom, setZoom] = useState(100)
  const viewportRef = useRef<HTMLDivElement>(null)
  const imageRef = useRef<HTMLImageElement>(null)
  const pointers = useRef(new Map<number, Point>())
  const pinch = useRef<Pinch | null>(null)
  const pendingAnchor = useRef<Anchor | null>(null)

  const keepImagePoint = ({ x, y, imageX, imageY }: Anchor) => {
    const viewport = viewportRef.current
    const image = imageRef.current?.getBoundingClientRect()
    if (!viewport || !image) return
    viewport.scrollLeft += image.left + imageX * image.width - x
    viewport.scrollTop += image.top + imageY * image.height - y
  }

  useLayoutEffect(() => {
    if (pendingAnchor.current) {
      keepImagePoint(pendingAnchor.current)
      pendingAnchor.current = null
    }
  }, [zoom])

  const startPointer = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'touch' || !aspectRatio || pointers.current.size === 2) return
    event.currentTarget.setPointerCapture(event.pointerId)
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
    const geometry = pinchGeometry(pointers.current)
    const image = imageRef.current?.getBoundingClientRect()
    if (geometry && geometry.distance > 0 && image) {
      // Remember the image point under the fingers so zoom does not jump away from it.
      pinch.current = {
        zoom,
        distance: geometry.distance,
        imageX: (geometry.x - image.left) / image.width,
        imageY: (geometry.y - image.top) / image.height,
      }
    }
  }

  const movePointer = (event: PointerEvent<HTMLDivElement>) => {
    const previous = pointers.current.get(event.pointerId)
    if (!previous) return
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
    const geometry = pinchGeometry(pointers.current)
    if (geometry && pinch.current) {
      const { distance, zoom: startZoom, imageX, imageY } = pinch.current
      const next = Math.round(Math.max(100, Math.min(400, startZoom * geometry.distance / distance)))
      const anchor = { x: geometry.x, y: geometry.y, imageX, imageY }
      if (next === zoom) keepImagePoint(anchor)
      pendingAnchor.current = next === zoom ? null : anchor
      setZoom(next)
    } else if (pointers.current.size === 1) {
      event.currentTarget.scrollLeft += previous.x - event.clientX
      event.currentTarget.scrollTop += previous.y - event.clientY
    }
  }

  const endPointer = (event: PointerEvent<HTMLDivElement>) => {
    if (pointers.current.delete(event.pointerId)) pinch.current = null
  }

  return <>
    <div className="purchase-statement-image-controls" role="group" aria-label="画像の拡大・縮小">
      <button className="secondary-button" type="button" aria-label="画像を縮小" disabled={!aspectRatio || zoom === 100} onClick={() => setZoom((value) => Math.max(100, value - 50))}><Minus size={18} />縮小</button>
      <output aria-live="polite">{zoom}%</output>
      <button className="secondary-button" type="button" aria-label="画像を拡大" disabled={!aspectRatio || zoom === 400} onClick={() => setZoom((value) => Math.min(400, value + 50))}><Plus size={18} />拡大</button>
      <button className="secondary-button" type="button" disabled={!aspectRatio || zoom === 100} onClick={() => setZoom(100)}>全体表示</button>
    </div>
    <div ref={viewportRef} className="purchase-statement-image-viewport" role="region" aria-label="仕切書画像の表示範囲" tabIndex={0}
      style={aspectRatio ? { aspectRatio } : undefined}
      onPointerDown={startPointer} onPointerMove={movePointer} onPointerUp={endPointer}
      onPointerCancel={endPointer} onLostPointerCapture={endPointer}>
      <img ref={imageRef} src={url} alt="保存した仕切書" draggable={false}
        style={aspectRatio ? { width: `min(${zoom}%, calc(var(--statement-image-area-height) * ${aspectRatio * zoom / 100}))` } : undefined}
        onLoad={(event) => setAspectRatio(event.currentTarget.naturalWidth / event.currentTarget.naturalHeight)}
        onError={onError} />
    </div>
  </>
}

export function PurchaseStatementFloatingImage({ url, docked, failed, onError, onClose }: {
  url: string; docked: boolean; failed: boolean; onError: () => void; onClose: () => void
}) {
  const panelRef = useRef<HTMLElement>(null)
  const handleRef = useRef<HTMLButtonElement>(null)
  const drag = useRef<{ pointerId: number; offsetX: number; offsetY: number } | null>(null)
  const [position, setPosition] = useState<Point | null>(null)

  const moveTo = (x: number, y: number) => {
    const panel = panelRef.current?.getBoundingClientRect()
    if (!panel) return
    const viewport = window.visualViewport
    const left = viewport?.offsetLeft ?? 0
    const top = viewport?.offsetTop ?? 0
    const right = left + (viewport?.width ?? window.innerWidth)
    const bottom = top + (viewport?.height ?? window.innerHeight)
    setPosition({
      x: Math.max(left, Math.min(x, right - panel.width)),
      y: Math.max(top, Math.min(y, bottom - panel.height)),
    })
  }

  useLayoutEffect(() => {
    const keepVisible = () => {
      if (panelRef.current?.classList.contains('purchase-statement-image-docked')) return
      const panel = panelRef.current?.getBoundingClientRect()
      if (panel) moveTo(panel.left, panel.top)
    }
    window.addEventListener('resize', keepVisible)
    window.visualViewport?.addEventListener('resize', keepVisible)
    window.visualViewport?.addEventListener('scroll', keepVisible)
    if (!docked) handleRef.current?.focus({ preventScroll: true })
    return () => {
      window.removeEventListener('resize', keepVisible)
      window.visualViewport?.removeEventListener('resize', keepVisible)
      window.visualViewport?.removeEventListener('scroll', keepVisible)
    }
  }, [docked])

  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) onClose()
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [onClose])

  return <section ref={panelRef} className={`registration-modal purchase-statement-image-modal purchase-statement-floating-image${docked && !position ? ' purchase-statement-image-docked' : ''}`} role="dialog" aria-label="保存した仕切書画像" aria-modal="false"
    style={position ? { left: position.x, top: position.y, right: 'auto' } : undefined}>
    <div className="modal-header">
      <h2><button ref={handleRef} className="purchase-statement-image-move" type="button" aria-label="画像ウィンドウを移動" title="ドラッグまたは矢印キーで移動"
        onPointerDown={(event) => {
          if (event.button !== 0 || drag.current) return
          const panel = panelRef.current?.getBoundingClientRect()
          if (!panel) return
          drag.current = { pointerId: event.pointerId, offsetX: event.clientX - panel.left, offsetY: event.clientY - panel.top }
          event.currentTarget.setPointerCapture(event.pointerId)
        }}
        onPointerMove={(event) => {
          const active = drag.current
          if (active?.pointerId === event.pointerId) moveTo(event.clientX - active.offsetX, event.clientY - active.offsetY)
        }}
        onLostPointerCapture={() => { drag.current = null }}
        onKeyDown={(event) => {
          const shifts: Record<string, Point> = { ArrowLeft: { x: -24, y: 0 }, ArrowRight: { x: 24, y: 0 }, ArrowUp: { x: 0, y: -24 }, ArrowDown: { x: 0, y: 24 } }
          const shift = shifts[event.key]
          const panel = panelRef.current?.getBoundingClientRect()
          if (!shift || !panel) return
          event.preventDefault()
          moveTo(panel.left + shift.x, panel.top + shift.y)
        }}><Move size={17} aria-hidden="true" />保存した仕切書画像</button></h2>
      {docked && position && <button className="secondary-button" type="button" onClick={() => setPosition(null)}>右側に戻す</button>}
      <button className="secondary-button" type="button" aria-label="画像を閉じる" onClick={onClose}><X size={18} />閉じる</button>
    </div>
    {failed ? <div className="notice error" role="alert">画像を表示できませんでした。閉じてから「画像を表示」をもう一度押してください。</div>
      : url ? <PurchaseStatementImageViewer key={url} url={url} onError={onError} /> : <div className="empty-state" role="status">画像を読み込んでいます...</div>}
  </section>
}
