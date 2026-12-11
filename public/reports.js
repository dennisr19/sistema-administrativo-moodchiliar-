const dayMs = 86400000
const shift = (day, days) => new Date(Date.parse(day + 'T00:00:00Z') + days * dayMs).toISOString().slice(0,10)
const monthStart = (month, offset = 0) => {
  const [year, number] = month.split('-').map(Number)
  return new Date(Date.UTC(year,number - 1 + offset,1)).toISOString().slice(0,10)
}
const currencies = ['CRC','USD']
const inside = (date, range) => date >= range.from && date <= range.to
const sum = (rows, value) => rows.reduce((total,row) => total + value(row),0)
const totals = (rows, value) => Object.fromEntries(currencies.map(c => [c,sum(rows.filter(row => row.currency === c),value)]))
function ranking(rows, label, quantity, limit = 3) {
  const groups = new Map()
  for (const row of rows) {
    const name = label(row)
    groups.set(name,(groups.get(name) || 0) + quantity(row))
  }
  return [...groups].sort((a,b)=>b[1]-a[1] || a[0].localeCompare(b[0],'es')).slice(0,limit)
}
export function reportPeriods(today, preset, month) {
  const currentMonth = today.slice(0,7)
  if (preset === '90') return {current:{from:shift(today,-89),to:today},previous:{from:shift(today,-179),to:shift(today,-90)}}
  if (preset === 'year') {
    const year = Number(today.slice(0,4))
    const previousTo = today.endsWith('-02-29') ? (year-1)+'-02-28' : (year-1)+today.slice(4)
    return {current:{from:year+'-01-01',to:today},previous:{from:(year-1)+'-01-01',to:previousTo}}
  }
  const first = monthStart(preset === 'last' ? currentMonth : preset === 'month' ? month : currentMonth, preset === 'last' ? -1 : 0)
  return {
    current:{from:first,to:shift(monthStart(first.slice(0,7),1),-1)},
    previous:{from:monthStart(first.slice(0,7),-1),to:shift(first,-1)}
  }
}
export function calculateReport(state, range) {
  const rows = state.bookings.filter(b=>inside(b.departure,range))
  const active = rows.filter(b=>!b.cancelled)
  const byId = new Map(state.bookings.map(b=>[b.id,b]))
  const payments = state.payments.filter(p=>inside(p.date,range) && byId.has(p.booking))
    .map(p=>({...p,currency:byId.get(p.booking).currency,destination:byId.get(p.booking).destination}))
  const sales = totals(active,b=>b.amount)
  const ticket = Object.fromEntries(currencies.map(currency=>[
    currency,Math.round(sales[currency] / (active.filter(b=>b.currency===currency).length || 1))
  ]))
  const operated = active.filter(b=>b.departure<=state.today)
  const topDestinations = Object.fromEntries(currencies.map(currency=>{
    const ordered = ranking(payments.filter(p=>p.currency===currency),p=>p.destination,p=>p.amount,Infinity)
    return [currency,ordered.filter(([,amount])=>amount===ordered[0]?.[1])]
  }))
  return {
    rows, reservations:active.length, passengers:sum(active,b=>b.pax),
    operatedClients:new Set(operated.map(b=>b.client)).size,
    departedPassengers:sum(operated,b=>b.pax),
    topDestinations, sales, ticket,
    collected:totals(payments,p=>p.amount), outstanding:totals(active,b=>b.amount-b.paid),
    cancelled:rows.length-active.length,
    overdue:active.filter(b=>b.due<state.today && b.amount>b.paid).length
  }
}
export function monthlyReports(state, year) {
  return Array.from({length:12},(_,index)=>{
    const month = year + '-' + String(index+1).padStart(2,'0')
    const {current} = reportPeriods(state.today,'month',month)
    return {month,...calculateReport(state,current)}
  })
}
const monthLabel = new Intl.DateTimeFormat('es-CR',{month:'long',timeZone:'UTC'})
const csvCell = value => {
  const text = String(value)
  const safe = /^[\s]*[=+@-]/.test(text) ? "'" + text : text
  return '"' + safe.replaceAll('"','""') + '"'
}
const labelPeriod = (period,dateText) => dateText(period.from) + ' – ' + dateText(period.to)
const comparison = (n,p) => {
  if (!p) return n ? '<small>Sin base de comparación</small>' : ''
  const percent = Math.round((n-p)*100/p)
  return `<small class="report-delta ${percent < 0 ? 'down' : 'up'}">${percent > 0 ? '+' : ''}${percent}%</small>`
}

export function createReports({esc,money,dateText,action,reserveRows}) {
  let preset = 'current'
  let month = ''
  let detail = false
  const shortcuts = [['current','Este mes'],['last','Mes pasado'],['90','90 días'],['year','Este año']]
  function move(value,state) {
    if (value === 'prev' || value === 'next') {
const range = reportPeriods(state.today,preset,month).current
month = monthStart(range.from.slice(0,7),value === 'prev' ? -1 : 1).slice(0,7)
preset = 'month'
    } else {
preset = value
    }
    detail = false
  }
  function select(value) { if (/^\d{4}-(0[1-9]|1[0-2])$/.test(value) && Number(value.slice(0,4)) >= 1000) {month=value;preset='month';detail=false} }
  function render(state) {
    const ranges=reportPeriods(state.today,preset,month)
    const now=calculateReport(state,ranges.current), previous=calculateReport(state,ranges.previous)
    const year = ranges.current.to.slice(0,4)
    const months = monthlyReports(state,year)
    const monthBased=['current','last','month'].includes(preset)
    const amounts = value => currencies.map(c=>money(value[c],c)).join(' · ')
    const metric = (icon,title,current,old) => {
      const numeric = typeof current === 'number'
      return `<div class="metric report-kpi">
        <div class="report-kpi-top"><span class="report-icon" aria-hidden="true">${icon}</span>${numeric ? comparison(current,old) : ''}</div>
        <p>${title}</p>
        ${numeric ? `<strong>${current.toLocaleString('es-CR')}</strong>` :
          currencies.map(c=>`<div class="report-value"><strong>${money(current[c],c)}</strong>${comparison(current[c],old[c])}</div>`).join('')}
      </div>`
    }
    const leaders = report => currencies.flatMap(currency=>report.topDestinations[currency]
      .map(([name,amount])=>`<span class="report-leader"><strong>${esc(name)}</strong><small>${money(amount,currency)}</small></span>`))
      .join('') || '<strong>Sin cobros</strong>'
    return `<div class="report-tools">
<div class="report-presets" aria-label="Periodos rápidos">${shortcuts.map(([key,name])=>action(name,'report-'+key,'',preset===key)).join('')}</div>
<div class="report-controls">${monthBased ? action('Mes anterior','report-prev') : ''}
<label>Mes del reporte<input id="report-month" type="month" value="${ranges.current.from.slice(0,7)}"></label>
${monthBased ? action('Mes siguiente','report-next') : ''}${action('Descargar CSV','report-export')}${action('Imprimir','report-print')}</div>
</div><div class="report-period"><strong>${labelPeriod(ranges.current,dateText)}</strong>
<small>Comparación con ${labelPeriod(ranges.previous,dateText)}</small></div>
<div class="metrics report-metrics report-overview">
  <div class="metric report-kpi">
    <div class="report-kpi-top"><span class="report-icon" aria-hidden="true">◇</span></div>
    <p>Viaje que más generó</p>
    ${leaders(now)}
  </div>
  ${metric('◎','Clientes atendidos',now.operatedClients,previous.operatedClients)}
  ${metric('₡','Dinero ingresado',now.collected,previous.collected)}
</div>
<p class="report-basis">Clientes titulares únicos de reservas con fecha de salida cumplida. El dinero ingresado y el viaje líder se calculan por fecha de cobro.</p>
<article><h2>Incidencias del periodo</h2><div class="report-incidents"><span><strong>${now.cancelled}</strong> cancelaciones</span>
<span><strong>${now.overdue}</strong> reservas con saldo vencido</span>
<span><strong>${amounts(now.outstanding)}</strong> pendiente de cobro</span></div></article>
${action(detail ? 'Ocultar reservas del periodo' : 'Ver reservas del periodo ('+now.rows.length+')','report-detail')}
${detail ? `<article class="report-detail"><h2>Reservas del periodo</h2>${reserveRows(now.rows)}</article>` : ''}
<details class="report-monthly"><summary>Estadísticas por mes · ${year}</summary>
  <div class="table-wrap"><table class="monthly-report">
    <thead><tr><th scope="col">Mes</th><th scope="col">Clientes atendidos</th>
      <th scope="col">Pasajeros reservados</th><th scope="col">Viaje que más generó</th>
      <th scope="col">Ingreso cobrado en CRC</th><th scope="col">Ingreso cobrado en USD</th></tr></thead>
    <tbody>${months.map(row=>`<tr ${monthBased && row.month===ranges.current.from.slice(0,7) ? 'class="selected-month"' : ''}>
      <th scope="row">${action(monthLabel.format(new Date(row.month+'-01T00:00:00Z')),'report-month',row.month)}</th>
      <td>${row.operatedClients}</td><td>${row.passengers}</td><td>${leaders(row)}</td>
      <td>${money(row.collected.CRC,'CRC')}</td><td>${money(row.collected.USD,'USD')}</td></tr>`).join('')}
    </tbody>
  </table></div>
</details>`
  }
  function exportCsv(state) {
    const {current,previous} = reportPeriods(state.today,preset,month)
    const report = calculateReport(state,current), prior = calculateReport(state,previous)
    const values = [['Indicador','Moneda','Periodo actual','Periodo anterior'],
['Desde','',current.from,previous.from],['Hasta','',current.to,previous.to],
['Reservas','',report.reservations,prior.reservations],['Pasajeros reservados','',report.passengers,prior.passengers],
      ['Pasajeros en salidas a la fecha','',report.departedPassengers,prior.departedPassengers],
      ['Clientes atendidos','',report.operatedClients,prior.operatedClients],
['Cancelaciones','',report.cancelled,prior.cancelled],['Reservas con saldo vencido','',report.overdue,prior.overdue]]
    for (const [key,title] of [['sales','Ventas reservadas'],['ticket','Ticket medio'],['collected','Cobrado por fecha de abono'],['outstanding','Saldo actual']]) {
for (const c of currencies) values.push([title,c,(report[key][c]/100).toFixed(2),(prior[key][c]/100).toFixed(2)])
    }
    const leaderNames = (row,currency) => row.topDestinations[currency].map(([name])=>name).join(' / ')
    for (const c of currencies) values.push(['Viaje que más generó',c,leaderNames(report,c),leaderNames(prior,c)])
    values.push([],['Mes','Clientes atendidos','Pasajeros reservados','Viaje líder CRC','Viaje líder USD','Cobrado CRC','Cobrado USD'])
    for (const row of monthlyReports(state,current.to.slice(0,4))) {
      values.push([row.month,row.operatedClients,row.passengers,leaderNames(row,'CRC'),leaderNames(row,'USD'),
        (row.collected.CRC/100).toFixed(2),(row.collected.USD/100).toFixed(2)])
    }
    const blob = new Blob(['\ufeff'+values.map(row=>row.map(csvCell).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'})
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href=url
    link.download='Moodchiliar-reporte-'+current.from+'-'+current.to+'.csv'
    link.click()
    setTimeout(()=>URL.revokeObjectURL(url),1000)
  }
  return {move,select,render,exportCsv,toggleDetail(){detail=!detail}}
}
