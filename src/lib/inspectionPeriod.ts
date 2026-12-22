export type InspectionPeriod = {
  basis: 'inspection' | 'purchase'
  unit?: 'day' | 'month'
  start: string
  end: string
}

export function changeInspectionPeriodUnit(period: InspectionPeriod, unit: 'day' | 'month'): InspectionPeriod {
  if (unit === (period.unit ?? 'day')) return period
  if (unit === 'month') return { ...period, unit, start: period.start.slice(0, 7), end: period.end.slice(0, 7) }
  const monthEnd = (month: string) => {
    if (!month) return ''
    const [year, number] = month.split('-').map(Number)
    const lastDay = new Date(year, number, 0).getDate()
    return `${month}-${lastDay}`
  }
  return { ...period, unit, start: period.start ? `${period.start}-01` : '', end: monthEnd(period.end) }
}

export function inspectionMonthOptions(start: string, end: string) {
  if (!start || !end || start > end) return []
  const [firstYear, firstMonth] = start.split('-').map(Number)
  const [lastYear, lastMonth] = end.split('-').map(Number)
  const first = firstYear * 12 + firstMonth - 1
  const last = lastYear * 12 + lastMonth - 1
  return Array.from({ length: last - first + 1 }, (_, index) => {
    const month = first + index
    return `${Math.floor(month / 12)}-${String(month % 12 + 1).padStart(2, '0')}`
  })
}

export function matchesInspectionPeriod(
  record: { inspection_date: string | null; purchase_date: string },
  period: InspectionPeriod,
) {
  if (!period.start && !period.end) return true
  if (period.start && period.end && period.start > period.end) return false
  const date = (period.basis === 'inspection' ? record.inspection_date : record.purchase_date)?.slice(0, period.unit === 'month' ? 7 : 10)
  return Boolean(date && (!period.start || date >= period.start) && (!period.end || date <= period.end))
}
