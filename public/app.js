import { createReports } from './reports.js'
import { createEinvoiceView } from './einvoices.js'
import { inkSvg,agreementPages } from './trazo.js'
import { createContracts } from './contratos.js'

const el = selector => document.querySelector(selector)
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]))
const money = (amount, currency) => new Intl.NumberFormat('es-CR', {style:'currency', currency}).format(amount / 100)
const dateText = value => new Intl.DateTimeFormat('es-CR', {day:'numeric',month:'short',year:'numeric',timeZone:'UTC'}).format(new Date(value + 'T00:00:00Z'))
const addDays = (day, days) => new Date(Date.parse(day + 'T00:00:00Z') + days * 86400000).toISOString().slice(0,10)
const sections = {
  home:['Operación','Salidas y cobros que requieren seguimiento.','◫'],
  trips:['Salidas','Fechas, itinerarios y cupos por destino.','◇'],
  bookings:['Reservas','Consulta a dónde viaja cada cliente y cuánto queda por cobrar.','▤'],
  clients:['Clientes','Contactos e historial de reservas.','◎'],
  reminders:['Recordatorios','Saldos vencidos, próximos a vencer y por cobrar.','◷'],
  reports:['Reportes','Analiza el rendimiento de la agencia por periodo.','▥'],
  payments:['Pagos','Consulta los pagos recibidos y da seguimiento a los saldos pendientes.','₡'],
  invoices:['Factura electrónica','Emite la factura ante Hacienda y envíala al correo del cliente.','✉']
}
let state, filter = '', query = ''
let active = 'home'
let paymentView = 'completed'
let paymentCurrency = ''
const isPendingView = () => active === 'reminders' || (active === 'payments' && paymentView === 'pending')
const dialog = el('dialog')
const form = el('form')
const action = (label, type, id = '', primary = false) =>
  `<button type="button" class="${primary ? 'primary' : ''}" data-action="${type}" data-id="${id}">${esc(label)}</button>`
const empty = message => `<p class="empty">${esc(message)}</p>`
const balance = b => b.amount - b.paid
const status = (b,today=state.today) => b.cancelled ? 'Cancelada' : !balance(b) ? 'Pagada' : b.due < today ? 'Vencida' : b.paid ? 'Con abono' : 'Pendiente'
function table(headers, rows, message) {
  if (!rows.length) return empty(message)
  return `<div class="table-wrap"><table><thead><tr>${headers.map(h => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${rows.map(row => `<tr>${row.map(cell => `<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
}
const byDate = key => (a,b) => a[key].localeCompare(b[key]) || a.id - b.id
function reserveRows(items, reminder = false) {
  const sorted = [...items].sort(byDate(reminder ? 'due' : 'departure'))
  return table(['Cliente','Destino y salida','Abonado','Pendiente','Fecha límite','Estado','Acciones'], sorted.map(b => [
    `<strong>${esc(b.name)}</strong><small>Reserva #${b.id} · ${b.pax} viajeros</small>`,
    `${esc(b.destination)}<small>${dateText(b.departure)}</small>`,
    `<strong>${money(b.paid,b.currency)}</strong><small>Total ${money(b.amount,b.currency)}</small>`,
    `<strong>${b.cancelled ? '—' : money(balance(b), b.currency)}</strong>`,
    dateText(b.due),
    `<span class="badge ${status(b) === 'Vencida' ? 'late' : status(b) === 'Pagada' ? 'paid' : ''}">${status(b)}</span>`,
    `<div class="row-actions">${action('Detalle','detail',b.id)}${!b.cancelled ? action('Factura de reservación','reservationInvoice',b.id) : ''}
      ${!b.cancelled && b.paid>0 ? action('Facturas de pagos','receiptList',b.id) : ''}${!b.cancelled && balance(b) ?
      action('Abonar','payment',b.id) + (reminder ? action('Recordatorio por WhatsApp','whatsapp',b.id) : '') : ''}${active === 'bookings' ? action('Eliminar','delete',b.id) : ''}</div>`
  ]), 'No hay reservas para mostrar.')
}
const tripRows = items => table(['Destino','Salida','Regreso','Cupos disponibles','Acciones'], [...items].sort(byDate('departure')).map(t => {
  const used = state.bookings.filter(b => b.trip === t.id && !b.cancelled).reduce((n,b) => n + b.pax, 0)
  return [`<strong>${esc(t.destination)}</strong><small>${esc(t.notes)}</small>`,dateText(t.departure),dateText(t.return_date),
    `${t.capacity - used} de ${t.capacity}`,`<div class="row-actions">${action('Editar','trip',t.id)}${action('Ver reservas','tripBookings',t.id)}</div>`]
}), 'Aún no hay salidas en esta vista.')
const paymentRows = items => table(['Fecha','Reserva','Método','Referencia','Monto abonado','Saldo actual','Acciones'],[...items].sort(byDate('date')).map(p => {
  const b = state.bookings.find(item => item.id === p.booking)
  return [dateText(p.date),`${esc(b.name)}<small>#${b.id} · ${esc(b.destination)}</small>`,esc(p.method),
    esc(p.reference || '—'),money(p.amount,b.currency),money(balance(b),b.currency),
    `<div class="row-actions">${action('Emitir factura de pago','paymentReceipt',p.id)}${einvoices.paymentAction(p.id)}${action('Ver reserva','detail',b.id)}</div>`]
}), 'Aún no hay abonos registrados.')

function paymentSummary(title, count, amount, rows) {
  const totals = ['CRC','USD'].map(currency=>money(
    rows.filter(row=>row.currency===currency).reduce((sum,row)=>sum+amount(row),0),currency))
  return `<div class="payment-summary"><strong>${title} · ${count}</strong><div>${totals.map(total=>`<span>${total}</span>`).join('')}</div></div>`
}
function completedRows(rows) {
  const paidDate = new Map()
  for (const payment of state.payments) {
    if (payment.date > (paidDate.get(payment.booking) || '')) paidDate.set(payment.booking,payment.date)
  }
  const completed = rows.map(b=>({...b,completedOn:paidDate.get(b.id) || ''})).sort(byDate('completedOn'))
  return table(['Fecha de liquidación','Cliente y reserva','Destino','Total acordado','Total abonado','Saldo','Acciones'],
    completed.map(b=>[b.completedOn ? dateText(b.completedOn) : '—',
      `<strong>${esc(b.name)}</strong><small>Reserva #${b.id}</small>`,esc(b.destination),
      money(b.amount,b.currency),money(b.paid,b.currency),`<span class="badge paid">${money(0,b.currency)}</span>`,
      `<div class="row-actions">${action('Ver reserva','detail',b.id)}${action('Facturas de pagos','receiptList',b.id)}</div>`]),
    'No hay reservas con pago completado.')
}
function matches(...values) {
  return values.some(value => String(value).toLocaleLowerCase('es').includes(query.toLocaleLowerCase('es').trim()))
}
const panel = (title, contents) => `<article><h2>${title}</h2>${contents}</article>`
const reports = createReports({esc,money,dateText,action,reserveRows})
const einvoices = createEinvoiceView({esc,money,dateText,action,table,panel,matches,openDialog,refresh,
  field:(...args)=>field(...args),select:(...args)=>select(...args),state:()=>state,
  rerender:()=>{ if (active === 'invoices') renderContent() },notice:text=>{ el('#notice').textContent = text }})
function renderContent() {
  if (active === 'reports') { el('#content').innerHTML = reports.render(state); return }
  const open = state.bookings.filter(b => !b.cancelled)
  const due = open.filter(b => balance(b))
  const overdue = due.filter(b => b.due < state.today)
  const upcoming = state.trips.filter(t => t.departure >= state.today).sort(byDate('departure'))
  const near = due.filter(b => b.due <= addDays(state.today, 7)).sort(byDate('due'))
  if (active === 'invoices') { el('#results').innerHTML = einvoices.render(); return }
  if (active === 'home') {
    const total = (items, value, currency) => money(items.filter(b => b.currency === currency).reduce((n,b) => n + value(b),0),currency)
    const metric = (icon,title,value,secondary) => `<div class="metric home-kpi"><span class="report-icon" aria-hidden="true">${icon}</span><p>${title}</p><strong>${value}</strong><small>${secondary}</small></div>`
    el('#content').innerHTML = `<div class="metrics">
      ${metric('₡','Por cobrar',total(due,balance,'CRC'),total(due,balance,'USD'))}
      ${metric('✓','Cobrado en reservas activas',total(open,b=>b.paid,'CRC'),total(open,b=>b.paid,'USD'))}
      ${metric('◷','Saldos vencidos',overdue.length,'Reservas con saldo vencido')}
      ${metric('✈','Próximas salidas',upcoming.length,'Desde hoy')}
      </div>${panel('Cobros de los próximos 7 días y vencidos',reserveRows(near.slice(0,6),true))}
      ${panel('Próximas salidas',tripRows(upcoming.slice(0,5)))}`
  }
  if (active === 'trips') el('#results').innerHTML = tripRows(state.trips.filter(t => matches(t.destination,t.notes)))
  const selected = state.bookings.filter(b => matches(b.name,b.destination,b.id,b.phone) && (!paymentCurrency || b.currency===paymentCurrency))
  if (active === 'bookings') el('#results').innerHTML = reserveRows(selected.filter(b =>
    !filter || filter === status(b) || filter === 'trip:' + b.trip || filter === 'client:' + b.client ||
    (filter === 'unpaid' && !b.cancelled && b.paid === 0)))
  if (isPendingView()) {
    const matching = selected.filter(b => !b.cancelled && balance(b) > 0)
    const filters = {
      unpaid: b => b.paid === 0,
      partial: b => b.paid > 0,
      late: b => b.due < state.today,
      near: b => b.due >= state.today && b.due <= addDays(state.today,7)
    }
    const visible = filter && Object.hasOwn(filters,filter) ? matching.filter(filters[filter]) : matching
    el('#results').innerHTML = (active === 'payments' ? paymentSummary('Saldo por cobrar',visible.length,balance,visible) : '') +
      reserveRows(visible,true)
  }
  if (active === 'clients') el('#results').innerHTML = table(['Cliente','Teléfono','Correo','Reservas','Acciones'],
    state.clients.filter(c => matches(c.name,c.phone,c.email)).map(c => [`<strong>${esc(c.name)}</strong>`,esc(c.phone),esc(c.email || '—'),
      state.bookings.filter(b => b.client === c.id).length,`<div class="row-actions">${action('Documentos','clientProfile',c.id)}${action('Editar','client',c.id)}${action('Reservar','clientBook',c.id)}${action('Ver reservas','clientBookings',c.id)}</div>`]), 'Aún no hay clientes en esta vista.')
  if (active === 'payments' && paymentView === 'completed') {
    const completed = selected.filter(b=>!b.cancelled && b.paid===b.amount)
    el('#results').innerHTML = paymentSummary('Reservas liquidadas',completed.length,b=>b.paid,completed) + completedRows(completed)
  }
  if (active === 'payments' && paymentView === 'received') {
    const bookings = new Map(state.bookings.map(b=>[b.id,b]))
    const received = state.payments.flatMap(p=>{
      const b = bookings.get(p.booking)
      return b && (!paymentCurrency || b.currency===paymentCurrency) &&
        (!filter || p.method===filter) && matches(b.name,b.destination,b.id,p.reference,p.method) ? [{...p,currency:b.currency}] : []
    })
    el('#results').innerHTML = paymentSummary('Abonos registrados',received.length,p=>p.amount,received) + paymentRows(received)
  }
}
function render() {
  el('nav').innerHTML = Object.entries(sections).map(([key,[label,,icon]]) =>
    `<a href="#${key}" ${key === active ? 'aria-current="page"' : ''}><span class="nav-icon" aria-hidden="true">${icon}</span>${label}</a>`).join('')
  const hour = Number(new Intl.DateTimeFormat('es-CR', {
    timeZone:'America/Costa_Rica',hour:'numeric',hourCycle:'h23'
  }).format(new Date()))
  const greeting = hour < 12 ? 'Buenos días' : hour < 18 ? 'Buenas tardes' : 'Buenas noches'
  document.title = 'Moodchiliar Travels | ' + sections[active][0]
  el('h1').textContent = active === 'home' ? greeting : sections[active][0]
  el('#subtitle').textContent = sections[active][1]
  el('#date').textContent = dateText(state.today)
  const buttons = {home:['Nueva reserva','booking'], trips:['Nueva salida','trip'], bookings:['Nueva reserva','booking'],clients:['Nuevo cliente','clientCreate']}
  el('#actions').innerHTML = buttons[active] ? action(...buttons[active], '', true) : ''
  if (active !== 'home' && active !== 'reports') {
    const statuses = active === 'bookings' ? [['','Todos los estados'],['unpaid','Sin abonos'],...['Pagada','Con abono','Pendiente','Vencida','Cancelada'].map(s=>[s,s])] :
      isPendingView() ? [['','Todos los saldos'],['unpaid','Sin abonos'],['partial','Con abono parcial'],['late','Vencidos'],['near','Próximos 7 días']] :
      active === 'payments' && paymentView === 'received' ? [['','Todos los métodos'],...methods] : []
    if (filter.includes(':')) statuses.push([filter, filter.startsWith('trip:') ? 'Salida seleccionada' : 'Cliente seleccionado'])
    const paymentLinks = active === 'payments' ? `<div class="payment-links" role="navigation" aria-label="Vistas de pagos">
      <a href="#payments" ${paymentView === 'completed' ? 'aria-current="page"' : ''}>Completados</a>
      <a href="#payments/pending" ${paymentView === 'pending' ? 'aria-current="page"' : ''}>Pendientes de pago</a>
      <a href="#payments/received" ${paymentView === 'received' ? 'aria-current="page"' : ''}>Abonos</a>
      </div>` : ''
    el('#content').innerHTML = `${paymentLinks}<article><div class="filters"><input id="query" type="search" placeholder="Buscar" aria-label="Buscar" value="${esc(query)}">
      ${statuses.length ? `<select id="filter" aria-label="Filtrar">${statuses.map(([v,l])=>`<option value="${v}" ${v===filter?'selected':''}>${l}</option>`).join('')}</select>` : ''}
      ${active === 'payments' ? `<select id="payment-currency" aria-label="Moneda">
        ${[['','Todas las monedas'],['CRC','Colones (CRC)'],['USD','Dólares (USD)']].map(([key,label])=>
          `<option value="${key}" ${paymentCurrency===key ? 'selected' : ''}>${label}</option>`).join('')}
        </select>` : ''}
      </div><div id="results"></div></article>`
  }
  document.body.classList.toggle('reports-page',active === 'reports')
  document.body.classList.toggle('home-page',active === 'home')
  el('#demo-banner').hidden = !state.demo
  renderContent()
}
const field = (label,name,type,value='',attributes='') => `<label>${label}<input name="${name}" type="${type}" value="${esc(value)}" ${attributes}></label>`
const select = (label,name,options,value) => `<label>${label}<select name="${name}" required>${options.map(([key,text]) => `<option value="${esc(key)}" ${String(key)===String(value)?'selected':''}>${esc(text)}</option>`).join('')}</select></label>`
const methods = ['SINPE Móvil','Transferencia','Tarjeta','Efectivo','Otro'].map(method => [method,method])
const notes = (label,value) => `<label>${label}<textarea name="notes" maxlength="300">${esc(value)}</textarea></label>`
function openDialog(title,type,body,id) {
  el('dialog h2').textContent = title
  el('#fields').innerHTML = body
  el('#error').textContent = ''
  form.dataset.type = type
  form.dataset.id = id || ''
  form.querySelector('[type=submit]').hidden = !type
  form.querySelector('[type=submit]').textContent = 'Guardar'
  if (!dialog.open) dialog.showModal()
  el('#fields').querySelector('input,select,textarea')?.focus()
}
function issuedDocuments(clientId) {
  const documents = (state.documents || []).filter(item=>item.client===clientId)
  return table(['Consecutivo','Documento','Emisión','Monto','Acciones'],
    documents.map(item=>[documentNumber(item.id),
      `${({receipt:'Factura de pago',reservation:'Factura de reservación',total:'Factura de pago total'})[item.kind]}<small>Reserva #${item.booking}</small>`,
      dateText(item.issued_on),money(item.amount,item.currency),action('Descargar PDF','savedDocument',item.id)]),
    'Todavía no hay comprobantes emitidos para este cliente.')
}
function showClientDocuments(client) {
  const bookings = state.bookings.filter(b=>b.client===client.id).sort(byDate('departure'))
  const cards = bookings.map(b=>{
    const payments = state.payments.filter(p=>p.booking===b.id).sort(byDate('date'))
    const paid = !b.cancelled && b.paid===b.amount
    return `<section class="document-card">
      <div class="document-card-heading"><div><h4>${esc(b.destination)}</h4>
        <small>Reserva #${b.id} · ${dateText(b.departure)} · ${b.pax} viajeros</small></div>
        <span class="badge ${paid ? 'paid' : ''}">${status(b)}</span></div>
      <div class="document-card-amounts"><span>Total <strong>${money(b.amount,b.currency)}</strong></span>
        <span>Abonado <strong>${money(b.paid,b.currency)}</strong></span>
        <span>Saldo <strong>${b.cancelled ? '—' : money(balance(b),b.currency)}</strong></span></div>
      <div class="row-actions">${!b.cancelled ? action('Emitir factura de reservación','reservationInvoice',b.id,true) : ''}</div>
      ${payments.length ? `<details class="document-payments"><summary>Facturas de pagos (${payments.length})</summary>
        <ul class="receipt-list">${payments.map(p=>`<li><span>${dateText(p.date)} · ${esc(p.method)} ·
          <strong>${money(p.amount,b.currency)}</strong></span>${action('Emitir factura de pago','paymentReceipt',p.id)}</li>`).join('')}</ul>
        </details>` : '<small>Sin abonos registrados.</small>'}
    </section>`
  }).join('')
  openDialog('Documentos de '+client.name,'',`<div class="client-documents">
      <p>${esc(client.phone)} · ${esc(client.email || 'Sin correo registrado')}</p>
      <h3>Generar documentos por reserva</h3>${cards || empty('Este cliente todavía no tiene reservas.')}
      <h3>Historial de facturas</h3>
      <div id="client-document-history" data-client="${client.id}">${issuedDocuments(client.id)}</div>
    </div>`)
}
const contracts = createContracts({el,esc,money,action,field,select,openDialog,getState:()=>state})
const localPreview = location.hostname==='127.0.0.1'
const agreementDate = ms => new Date(ms).toLocaleString('es-CR',{timeZone:'America/Costa_Rica'})
function agreementHistory(b) {
  const rows = state.agreements.filter(row=>row.booking===b.id)
  const items = rows.map(row=>{
    const changed = row.revision!==b.revision
    const pending = !row.signed && row.active && row.expires>Date.now()
    const label = row.signed ? 'Firmado por '+row.signer+' · '+agreementDate(row.signed) :
      !row.active ? 'Anulado' : !pending ? 'Vencido' : changed ? 'Datos modificados' : 'Pendiente de firma hasta '+agreementDate(row.expires)
    return `<li>#${row.id} · ${esc(label)}${changed && row.signed ? ' (versión anterior)' : ''}
      <div class="row-actions">${action('Ver acuerdo','archive',row.id)}
      ${pending ? action('Anular enlace','revoke',row.id) : ''}</div></li>`
  })
  const email=state.clients.find(c=>c.id===b.client)?.email
  const control=state.automatic && email ?
    `<p>Para <strong>${esc(email)}</strong><br><a target="_blank" rel="noopener" href="/terminos-ce246b20.pdf">Ver PDF de 3 páginas</a> · Enlace válido por 7 días</p>
    ${rows.some(r=>r.active && r.expires>Date.now())?'<p>Al enviar se reemplazará el enlace pendiente.</p>':''}
    ${action('Enviar acuerdo','sendAgreement',b.id,true)}` : action('Preparar acuerdo','agreement',b.id)
  return '<h3>Acuerdos de servicios</h3>'+(!b.cancelled ? control : '')+
    (items.length ? '<ul>'+items.join('')+'</ul>' : '<p>Sin acuerdos registrados.</p>')
}
async function viewAgreement(id) {
  try {
    const response = await fetch('/api/archive',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id})})
    const {agreement:a} = await response.json()
    if (!a) throw new Error()
    const record = a.document+'\n\nAcuerdo #'+a.id+' · '+a.email+' · Creado el '+agreementDate(a.created)+
      (a.signed ? '\nFirmado electrónicamente por '+a.signer+' el '+agreementDate(a.signed)+' (Costa Rica).' : '\nSin firma.')
    const signature = inkSvg(a.ink)
    const body = `<p class="booking-notes">${esc(record)}</p>${agreementPages(a)}${signature}`
    openDialog('Acuerdo #'+id,'',`${body}
      <a download="reserva-${a.booking}-acuerdo-${id}.html" class="primary link">Descargar copia</a>`)
    const copy = `<!doctype html><html lang="es"><meta charset="utf-8">
      <meta name="viewport" content="width=device-width,initial-scale=1">
      <title>Moodchiliar · Acuerdo #${id}</title>
      <style>body{max-width:720px;margin:2em auto;padding:0 20px;font:16px/1.55 system-ui;color:#143c40}
      p{white-space:pre-wrap;overflow-wrap:anywhere}svg{max-width:440px;break-inside:avoid}</style>
      <body>${body}</body></html>`
    const url = URL.createObjectURL(new Blob([copy],{type:'text/html;charset=utf-8'}))
    el('#fields a').href = url
    dialog.addEventListener('close',()=>URL.revokeObjectURL(url),{once:true})
  } catch { el('#error').textContent='No se pudo consultar el acuerdo.' }
}
function edit(type,id,clientId) {
  const b = state.bookings.find(item=>item.id===id)
  if (type==='archive') return void viewAgreement(id)
  if (type==='revoke') openDialog('Anular enlace',type,'<p>El cliente ya no podrá firmar el acuerdo #'+id+'.</p>',id)
  if (type==='agreement' && b && !b.cancelled) {
    const client = state.clients.find(c=>c.id===b.client)
    const trip = state.trips.find(t=>t.id===b.trip)
    if (!client.email) return openDialog('Falta el correo','',action('Editar titular','client',client.id))
    openDialog('Acuerdo de servicios · Reserva #'+id,type,`
      <p><strong>${esc(client.name)}</strong> · ${esc(client.email)}<br>
      ${esc(b.destination)} · ${dateText(b.departure)} al ${dateText(trip.return_date)}<br>
      ${b.pax} ${b.pax===1?'viajero':'viajeros'} · ${money(b.amount,b.currency)} · Pago límite ${dateText(b.due)}</p>
      <input type="hidden" name="revision" value="${esc(b.revision)}">
      <input type="hidden" name="email" value="${esc(client.email)}">
      <input type="hidden" name="mode" value="${state.automatic?'automatic':'draft'}">
      <input type="hidden" name="template" value="terminos-ce246b20">
      <p><a href="/terminos-ce246b20.pdf" target="_blank" rel="noopener">Ver términos y condiciones · PDF de 3 páginas</a></p>
      <p>${state.automatic?'El titular recibirá el PDF adjunto y un enlace para firmar al final del documento.':
        localPreview?'Prueba local sin correo.':'Envío manual. El enlace abre las tres páginas y la firma. Envía el borrador desde tu correo.'}</p>
      <small>El enlace vence en 7 días y reemplaza cualquier enlace pendiente. Las firmas anteriores se conservan.</small>`,id)
    form.querySelector('[type=submit]').textContent = localPreview ? 'Crear prueba sin enviar correo' :
      state.automatic ? 'Enviar acuerdo' : 'Crear enlace y preparar borrador'
  }
  if (type === 'clientProfile') {
    const client = state.clients.find(item=>item.id===id)
    if (client) showClientDocuments(client)
  }
  if (type === 'client') {
    const c = state.clients.find(item=>item.id===id) || {}
    openDialog(id ? 'Editar cliente' : 'Nuevo cliente',type,field('Nombre','name','text',c.name,'required maxlength="150"') +
      field('WhatsApp','phone','tel',c.phone,'required') + field('Correo','email','email',c.email),id)
  }
  if (type === 'trip') {
    const t = state.trips.find(item=>item.id===id) || {}
    openDialog(id ? 'Editar salida' : 'Nueva salida',type,field('Destino o paquete','destination','text',t.destination,'required') +
      field('Salida','departure','date',t.departure || state.today,'required') + field('Regreso','return_date','date',t.return_date || state.today,'required') +
      field('Cupos','capacity','number',t.capacity,'min="1" max="10000" required') + notes('Itinerario y notas',t.notes),id)
  }
  if (type === 'booking' || type === 'clientCreate') {
    const clientChoices = state.clients.map(c=>[c.id,c.name])
    if (!id) clientChoices.push(['','Registrar cliente nuevo'])
    const tripChoices = state.trips.map(t=>[t.id,t.destination+' · '+dateText(t.departure)])
    if (!id) tripChoices.push(['','Crear una salida'])
    openDialog(id ? 'Editar reserva' : type === 'clientCreate' ? 'Nuevo cliente y reserva' : 'Nueva reserva','booking',
      `<fieldset><legend>Cliente</legend>` +
      (type === 'clientCreate' ? '<input type="hidden" name="client" value="">' : select('Titular','client',clientChoices,b?.client ?? clientId ?? '')) +
      (!id ? `<div id="new-client-fields" class="form-grid">
      ${field('Nombre completo','new_client_name','text','','maxlength="150"')}
      ${field('WhatsApp','new_client_phone','tel')}
      ${field('Correo','new_client_email','email')}</div>` : '') +
      `</fieldset><fieldset><legend>Viaje</legend><div class="form-grid">` +
      select('Destino y salida','trip',tripChoices,b?.trip ?? tripChoices[0][0]).replace(' required>', '>') +
      field('Viajeros','pax','number',b?.pax || 1,'required min="1" max="10000"') +
      `</div>` + (!id ? `<div id="new-trip-fields" class="form-grid">
      ${field('Destino','new_destination','text','','maxlength="150"')}
      ${field('Fecha de salida','new_departure','date',state.today)}
      ${field('Fecha de regreso','new_return','date',state.today)}
      ${field('Cupos de la salida','new_capacity','number',1,'min="1" max="10000"')}
      </div>` : '') + notes('Notas de la reserva',b?.notes) +
      `</fieldset>${contracts.bookingFields(id,clientId,tripChoices[0]?.[0])}<fieldset><legend>Pagos</legend><div class="form-grid">` +
      select('Moneda','currency',[['CRC','Colones (CRC)'],['USD','Dólares (USD)']],b?.currency) +
      field('Total acordado','amount','number',b ? b.amount/100 : '', 'required min="0.01" step="0.01"') +
      field('Fecha límite del saldo','due','date',b?.due || state.today,'required') +
      (!id ? field('Pago inicial','initial_amount','number','','min="0" step="0.01"') +
        select('Método de pago inicial','initial_method',methods) +
        field('Fecha del pago inicial','initial_date','date',state.today,`max="${state.today}"`) +
        field('Referencia o número de comprobante','initial_reference','text','','maxlength="300"') : '') +
      `</div><p class="balance-summary">Saldo pendiente <output id="booking-balance" data-paid="${b?.paid || 0}" aria-live="polite"></output></p></fieldset>
      <fieldset><legend>Pasaporte</legend><div class="form-grid">
      ${field('Nombre del viajero','passport_traveler','text','','maxlength="150"')}
      <label>Adjuntar pasaporte<input type="file" name="passport_file" accept=".pdf,.jpg,.jpeg,.png"></label>
      </div><small>PDF, JPG o PNG de hasta 5 MB. Puedes adjuntar otro pasaporte al editar la reserva.</small>
      ${id ? passportList(id) : ''}</fieldset>`,id)
    updateBookingFields()
    updatePaymentReference()
  }
  if (type === 'payment' && b) {
    openDialog('Registrar abono',type,`<p>${esc(b.name)} · ${esc(b.destination)}<br>Saldo ${money(balance(b),b.currency)}</p>
    <input type="hidden" name="booking" value="${b.id}">`+
    field('Monto ('+b.currency+')','amount','number','',`required min="0.01" step="0.01" max="${balance(b)/100}"`) +
    field('Fecha','date','date',state.today,`required max="${state.today}"`) +
    select('Método','method',methods) +
    field('Referencia del pago','reference','text','','maxlength="300"')+
    '<small>Obligatoria para SINPE Móvil, transferencia y tarjeta.</small>')
    updatePaymentReference()
  }
  if (type === 'detail' && b) {
    openDialog('Reserva #'+id,'',`<p><strong>${esc(b.name)}</strong> · ${esc(b.destination)}<br>${dateText(b.departure)} · ${b.pax} viajeros</p>
      <p>${status(b)} · Total ${money(b.amount,b.currency)} · Abonado ${money(b.paid,b.currency)}<br>Fecha límite ${dateText(b.due)}</p><p class="booking-notes">${esc(b.notes)}</p>
      <div class="row-actions">${b.cancelled ? '' : action('Editar','booking',id) + (balance(b) ? action('Abonar','payment',id) + action('WhatsApp','whatsapp',id) : '') + (!b.paid ? action('Cancelar reserva','cancel',id) : '')}${action('Eliminar reserva','delete',id)}</div>
      ${agreementHistory(b)}${contracts.placeholder(b)}
      <h3>Pasaportes adjuntos</h3>${passportList(id)}<h3>Historial de abonos</h3>${paymentRows(state.payments.filter(p=>p.booking===id))}`)
    void contracts.load(id)
  }
  if (type === 'receiptList' && b) {
    const payments = state.payments.filter(payment=>payment.booking===id).sort(byDate('date'))
    openDialog('Facturas de pagos · Reserva #'+id,'',`<p>${esc(b.name)} · ${esc(b.destination)}</p>
      <ul class="receipt-list">${payments.map(p=>`<li><span>${dateText(p.date)} · ${esc(p.method)} ·
        <strong>${money(p.amount,b.currency)}</strong></span>${action('Emitir factura de pago','paymentReceipt',p.id)}</li>`).join('')}</ul>`)
  }
  if (type === 'cancel' && b) openDialog('Cancelar reserva',type,`<p>Se liberarán ${b.pax} cupos de ${esc(b.destination)}. La reserva quedará en el historial.</p>`,id)
  if (type === 'delete' && b) {
    const count = (total,one,many) => total ? [`${total} ${total === 1 ? one : many}`] : []
    const own = items => (items || []).filter(item=>item.booking===id)
    const documents = own(state.documents).length
    const signed = own(state.agreements).filter(item=>item.signed).length
    const sent = own(state.contracts).length
    const lost = [
      ...count(own(state.payments).length,'abono','abonos').map(text=>`${text} por ${money(b.paid,b.currency)}`),
      ...count(documents,'factura emitida','facturas emitidas'),
      ...count(own(state.passports).length,'pasaporte adjunto','pasaportes adjuntos'),
      ...count(signed,'acuerdo firmado','acuerdos firmados'),
      ...count(sent,'contrato cliente','contratos cliente')
    ]
    openDialog('Eliminar reserva #'+id,type,`<p><strong>${esc(b.name)}</strong> · ${esc(b.destination)}<br>${dateText(b.departure)} · ${b.pax} viajeros · Total ${money(b.amount,b.currency)}</p>
      ${lost.length ? `<p>También se eliminará lo siguiente:</p><ul>${lost.map(text=>`<li>${text}</li>`).join('')}</ul>` : ''}
      <p>${b.cancelled ? '' : 'Se liberarán los cupos. '}La reserva dejará de aparecer en los reportes. El cliente y la salida se conservan. <strong>Esta acción no se puede deshacer.</strong></p>
      <input type="hidden" name="client" value="${b.client}"><input type="hidden" name="paid" value="${b.paid}">
      ${b.paid || documents || signed || sent ? field(`Escribe ${id} para confirmar`,'confirm','text','',`required inputmode="numeric" autocomplete="off" pattern="\\s*${id}\\s*" title="Escribe ${id}"`) : ''}`,id)
    form.querySelector('[type=submit]').textContent = 'Eliminar definitivamente'
  }
  if (type === 'whatsapp' && b && !b.cancelled && balance(b) > 0) {
    const client = state.clients.find(c=>c.id===b.client)
    const demo = client?.email.endsWith('@moodchiliar.example')
    const message = `Hola, ${b.name}. Te saludamos de Moodchiliar Travels. Tu reserva #${b.id} para ${b.destination} (${dateText(b.departure)}) tiene un saldo de ${money(balance(b),b.currency)}. La fecha límite de pago es el ${dateText(b.due)}. Si ya realizaste el pago, puedes compartirnos el comprobante. ¡Gracias!`
    openDialog('Recordatorio por WhatsApp','',`<p>${esc(message)}</p>${demo
      ? '<p class="empty">Este cliente de demostración tiene un número ficticio.</p>'
      : `<a class="primary link" target="_blank" rel="noopener noreferrer"
        href="https://wa.me/${b.phone}?text=${encodeURIComponent(message)}">Enviar por WhatsApp</a>`}`)
  }
}
const documentNumber = id => 'MC-'+String(id).padStart(6,'0')

async function requestDocument(input) {
  const response = await fetch('/api/document',{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)
  })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error || 'No se pudo consultar el comprobante.')
  return result.document
}

function draftOptions(kind,target) {
  const selectedPayment = kind==='receipt' ? state.payments.find(payment=>payment.id===target) : null
  const booking = state.bookings.find(item=>item.id===(kind==='receipt' ? selectedPayment?.booking : target))
  if (!booking) return
  const client = state.clients.find(item=>item.id===booking.client)
  const trip = state.trips.find(item=>item.id===booking.trip)
  const history = state.payments.filter(item=>item.booking===booking.id).sort(byDate('date'))
  const payments = selectedPayment ? history.slice(0,history.findIndex(item=>item.id===target)+1) : history
  return {booking,client,trip,payments,selectedPayment,reservation:kind==='reservation',
    passports:(state.passports || []).filter(item=>item.booking===booking.id)}
}
async function openInvoiceEditor(button,type,id) {
  const kind = type==='paymentReceipt' ? 'receipt' : 'reservation'
  const key = kind+':'+id
  const issued = (state.documents || []).find(item=>item.source?.split(':revision:')[0]===key)
  let fields = {}
  if (issued) {
    button.disabled = true
    try { fields = (await requestDocument({id:issued.id})).fields || {} }
    catch (error) {
      if (dialog.open) el('#error').textContent=error.message
      else el('#notice').textContent=error.message
      return
    } finally { button.disabled = false }
  }
  const options = draftOptions(kind,id)
  if (!options) return
  const {booking,client,selectedPayment} = options
  const title = selectedPayment ? 'Factura de pago' : 'Factura de reservación'
  openDialog('Editar '+title.toLowerCase(),'documentDraft',
    `<input type="hidden" name="kind" value="${kind}">
    ${issued ? `<input type="hidden" name="revision" value="${issued.id}"><p class="empty">Estás preparando una nueva versión de ${documentNumber(issued.id)}. La factura anterior se conserva.</p>` : ''}
    <fieldset><legend>Datos del cliente para el PDF</legend><div class="form-grid">
    ${field('Nombre o razón social','name','text',fields.name || client?.name || booking.name,'required maxlength="150"')}
    ${field('Identificación','identification','text',fields.identification,'maxlength="60"')}
    ${field('WhatsApp','phone','tel',fields.phone ?? (client?.phone || booking.phone),'maxlength="40"')}
    ${field('Correo','email','email',fields.email ?? client?.email,'maxlength="150"')}
    </div>${field('Dirección','address','text',fields.address,'maxlength="300"')}</fieldset>
    <fieldset><legend>Detalle</legend>
    <p class="balance-summary"><span>${esc(booking.destination)} · Reserva #${booking.id}</span>
      <strong>${money(selectedPayment?.amount ?? booking.amount,booking.currency)}</strong></p>
    ${selectedPayment ? `<p>${dateText(selectedPayment.date)} · ${esc(selectedPayment.method)}${selectedPayment.reference ? ' · '+esc(selectedPayment.reference) : ''}</p>` : ''}
    ${field('Concepto','description','text',fields.description ?? (selectedPayment ? 'Pago del viaje a '+booking.destination : 'Reservación de viaje a '+booking.destination),'maxlength="300"')}
    <label>Observaciones<textarea name="notes" maxlength="600">${esc(fields.notes ?? booking.notes)}</textarea></label>
    </fieldset><div class="row-actions">${action('Descargar vista previa','previewInvoice',id)}</div>`,id)
  form.querySelector('[type=submit]').textContent = issued ? 'Emitir nueva versión' : 'Emitir y descargar PDF'
}
async function savePdf(booking,options,filename) {
  const {bookingPdf} = await import('./booking-pdf.js')
  const logoResponse = await fetch('/moodchiliar-logo.jpg')
  const logoBytes = logoResponse.ok ? await logoResponse.arrayBuffer() : undefined
  const bytes = await bookingPdf(booking,{...options,dateText,demo:state.demo,logoBytes})
  const url = URL.createObjectURL(new Blob([bytes],{type:'application/pdf'}))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  setTimeout(()=>URL.revokeObjectURL(url),1000)
}
async function previewInvoice(button,id) {
  if (!form.reportValidity()) return
  button.disabled = true
  el('#error').textContent = ''
  try {
    const {kind,...fields} = Object.fromEntries(new FormData(form))
    const {booking,...options} = draftOptions(kind,id)
    await savePdf(booking,{...options,fields,receivedOn:state.today,status:status(booking),draft:true},'Moodchiliar-borrador.pdf')
  } catch (error) { el('#error').textContent=error.message }
  finally { button.disabled=false }
}
async function downloadBooking(button,id,type) {
  button.disabled = true
  try {
    if (type==='bookingPdf') {
      const context = draftOptions('reservation',id)
      if (!context) return
      const {booking,...options} = context
      await savePdf(booking,{...options,reservation:false,status:status(booking)},'Moodchiliar-reserva-'+id+'.pdf')
    } else {
      const saved = await requestDocument({id})
      await downloadIssued(saved)
    }
  } catch (error) {
    if (dialog.open) el('#error').textContent=error.message
    else el('#notice').textContent=error.message
  } finally { button.disabled=false }
}
function downloadIssued(saved) {
  const folio = documentNumber(saved.id)
  return savePdf(saved.booking,{...saved,receivedOn:saved.issuedOn,documentNumber:folio,
    status:status(saved.booking,saved.issuedOn)},'Moodchiliar-'+folio+'.pdf')
}
function passportList(id) {
  const files = (state.passports || []).filter(file => file.booking === id)
  return files.length ? `<ul class="passport-list">${files.map(file =>
    `<li><a href="/api/passports/${file.id}" download>${esc(file.traveler)} · ${esc(file.filename)}</a></li>`).join('')}</ul>` : '<p>Sin pasaportes adjuntos.</p>'
}
function updateBookingFields() {
  const output = el('#booking-balance')
  if (!dialog.open || !output) return
  const getValue = name => form.elements.namedItem(name)?.value
  const due = Math.round(Number(getValue('amount')) * 100)
  const paid = Number(output.dataset.paid) + Math.round(Number(getValue('initial_amount') || 0) * 100)
  output.textContent = paid > due ? 'El pago supera el total' : money(due-paid,getValue('currency'))
  const newClient = el('#new-client-fields')
  if (newClient) {
    newClient.hidden = Boolean(getValue('client'))
    for (const input of newClient.querySelectorAll('input')) {
      input.disabled = newClient.hidden
      input.required = !newClient.hidden && input.type !== 'email'
    }
  }
  const newTrip = el('#new-trip-fields')
  if (newTrip) {
    newTrip.hidden = Boolean(getValue('trip'))
    for (const input of newTrip.querySelectorAll('input')) {
      input.disabled = newTrip.hidden
      input.required = !newTrip.hidden
    }
  }
  form.elements.namedItem('passport_traveler').required = Boolean(form.elements.namedItem('passport_file').files.length)
}
function updatePaymentReference() {
  const input = name => form.elements.namedItem(name)
  const electronic = method => ['SINPE Móvil','Transferencia','Tarjeta'].includes(method)
  if (input('reference')) input('reference').required = electronic(input('method').value)
  if (input('initial_reference')) {
    input('initial_reference').required = Number(input('initial_amount').value)>0 && electronic(input('initial_method').value)
  }
}
function encodeFile(file) {
  return new Promise((resolve,reject)=>{
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.onerror = () => reject(new Error('No se pudo leer el pasaporte.'))
    reader.readAsDataURL(file)
  })
}
async function refresh() {
  const response = await fetch('/api')
  if (!response.ok) throw new Error('No se pudo cargar el sistema.')
  state = await response.json()
}
let navigationFilter = ''
function navigate() {
  const [section,view] = location.hash.slice(1).split('/')
  active = Object.hasOwn(sections,section) ? section : 'home'
  paymentView = ['pending','received'].includes(view) ? view : 'completed'
  paymentCurrency = ''
  query = ''
  filter = navigationFilter
  navigationFilter = ''
  if (state) render()
  if (active === 'invoices') void einvoices.watch()
}
window.addEventListener('hashchange', navigate)
document.addEventListener('input', event => {
  if (form.contains(event.target)) { updateBookingFields(); updatePaymentReference() }
  if (event.target.id === 'query') { query = event.target.value; renderContent() }
  if (event.target.id === 'payment-currency') { paymentCurrency = event.target.value; renderContent() }
  if (event.target.id === 'filter') { filter = event.target.value; renderContent() }
})
document.addEventListener('change', event => {
  if (form.contains(event.target)) { contracts.prefill(event.target,form); updateBookingFields(); updatePaymentReference() }
  if (event.target.id === 'report-month') { reports.select(event.target.value); renderContent() }
})
document.addEventListener('click', event => {
  if (event.target.closest('#close')) { dialog.close(); return }
  const button = event.target.closest('[data-action]')
  if (!button) return
  const {action:type,id} = button.dataset
  if (type.startsWith('contract')) { void contracts.run(type,Number(id),button); return }
  if (type==='sendAgreement') {
    button.disabled=true
    edit('agreement',Number(id))
    if (form.dataset.type==='agreement' && state.automatic) form.requestSubmit()
    return
  }
  if (type.startsWith('report-')) {
    const command = type.slice(7)
    if (command === 'export') { reports.exportCsv(state); return }
    if (command === 'print') { window.print(); return }
    if (command === 'month') reports.select(id)
    else if (command === 'detail') reports.toggleDetail()
    else reports.move(command,state)
    renderContent()
    const replacement = el('[data-action="'+type+'"]')
    replacement?.focus()
    return
  }
  if (type.startsWith('einvoice')) { void einvoices.act(type,Number(id),button); return }
  if (type==='previewInvoice') { void previewInvoice(button,Number(id)); return }
  if (type==='paymentReceipt' || type==='reservationInvoice') { void openInvoiceEditor(button,type,Number(id)); return }
  if (type==='bookingPdf' || type==='savedDocument') { void downloadBooking(button,Number(id),type); return }
  if (type === 'bookingReport') {
    reports.select(id)
    if (active === 'reports') render()
    else location.hash = 'reports'
    el('#notice').textContent = ''
    return
  }
  if (type === 'clientBook') { edit('booking',0,Number(id)); return }
  if (type === 'tripBookings' || type === 'clientBookings') {
    navigationFilter = (type === 'tripBookings' ? 'trip:' : 'client:') + id
    if (location.hash === '#bookings') navigate()
    else location.hash = 'bookings'
  } else edit(type,Number(id))
})
form.addEventListener('submit',async event => {
  event.preventDefault()
  const {type,id} = form.dataset
  if (!type) return
  const submit = form.querySelector('[type=submit]')
  submit.disabled = true
  el('#error').textContent = ''
  try {
    const payload = {...Object.fromEntries(new FormData(form)),id}
    if (einvoices.handles(type)) { await einvoices.submit(type,payload); dialog.close(); return }
    if (type==='documentDraft') {
      const {kind,id:target,revision,...fields} = payload
      const saved = await requestDocument({kind,target,fields,revision})
      await downloadIssued(saved)
      dialog.close()
      await refresh()
      render()
      const client = state.clients.find(item=>item.id===saved.booking.client)
      if (client) showClientDocuments(client)
      el('#notice').textContent = 'Factura '+documentNumber(saved.id)+' guardada en el perfil del cliente.'
      return
    }
    const file = payload.passport_file
    if (file?.size) {
      if (file.size > 5 * 1024 * 1024) throw new Error('El pasaporte puede pesar hasta 5 MB.')
      payload.passport = {traveler:payload.passport_traveler,content:await encodeFile(file)}
    }
    delete payload.passport_file
    const response = await fetch('/api/'+type,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify(payload)})
    const result = await response.json()
    if (!response.ok) throw new Error(result.error)
    dialog.close()
    el('#notice').textContent = 'Cambios guardados.'
    if (result.deleted) el('#notice').textContent = 'Reserva #'+result.deleted+' eliminada.'
    if (type==='agreement') {
      if (result.draft) {
        el('#notice').textContent = 'Enlace creado. Envía el correo desde tu aplicación.'
        const {to,subject,text}=result.draft
        const href='mailto:'+encodeURIComponent(to[0]).replace('%40','@')+'?subject='+encodeURIComponent(subject)+'&body='+encodeURIComponent(text)
        openDialog('2 de 2 · Enviar desde tu correo','',`<p><strong>El correo aún no se ha enviado.</strong>
          Abre el borrador y pulsa <strong>Enviar</strong> en tu aplicación.</p>
          <p>Para <strong>${esc(to[0])}</strong><br>Asunto · ${esc(subject)}</p>
          <a class="primary link" href="${esc(href)}">Abrir borrador de correo</a>
          <p>Si no se abre, copia el mensaje y pégalo en un correo nuevo para el titular. Guarda el enlace antes de cerrar esta ventana.</p>
          <label>Mensaje para el titular<textarea id="invitation-text" readonly rows="6">${esc(text)}</textarea></label>
          <button type="button" id="copy-invitation">Copiar mensaje con enlace</button>
          <p id="copy-result" role="status"></p>`)
        el('#copy-invitation').onclick=async ()=>{
          const message=el('#invitation-text'), status=el('#copy-result')
          try {
            await navigator.clipboard.writeText(message.value)
            status.textContent='Mensaje copiado. Pégalo en tu correo y pulsa Enviar.'
          } catch {
            message.focus()
            message.select()
            status.textContent='Mensaje seleccionado. Usa Copiar en tu dispositivo y pégalo en tu correo.'
          }
        }
      } else if (result.preview) {
        el('#notice').textContent = 'Prueba local. No se envió correo.'
        openDialog('Prueba de firma','',`<a target="_blank" rel="noreferrer" href="${esc(result.preview)}">Abrir acuerdo local</a>`)
      } else el('#notice').textContent = 'El proveedor aceptó el correo para envío.'
    }
    if (result.reportMonth) {
      el('#notice').innerHTML = 'Reserva guardada e incluida en el reporte por fecha de salida. ' +
        action('Ver reporte del mes','bookingReport',esc(result.reportMonth))
    }
    try {
      await refresh(); render()
      if (type==='contractData' || (type==='booking' && id)) edit('detail',Number(id))
    }
    catch { el('#notice').textContent = 'Cambios guardados. Recarga la página para actualizar la vista.' }
  } catch (error) { el('#error').textContent = error.message }
  finally { submit.disabled = false }
})
try { await refresh(); navigate() } catch (error) { el('#notice').textContent = error.message }
