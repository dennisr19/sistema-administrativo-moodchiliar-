const labels = {unconfirmed:'Sin confirmar',pending:'En Hacienda',sent:'En Hacienda',accepted:'Aceptada',rejected:'Rechazada',error:'Sin respuesta de Hacienda',draft:'Sin firmar',invalid:'No emitida',cancelled:'Anulada'}
const reusable = new Set(['invalid','rejected','cancelled'])
const idTypes = [['01','Cédula física'],['02','Cédula jurídica'],['03','DIMEX'],['04','NITE'],['05','Pasaporte (extranjero)']]
const taxOptions = [['08','13 % (tarifa general)'],['10','Exento']]
const cabysUrl = 'https://www.bccr.fi.cr/indicadores-economicos/cat%C3%A1logo-de-bienes-y-servicios'

export function createEinvoiceView({esc,money,dateText,action,table,panel,matches,openDialog,refresh,field,select,state,rerender,notice}) {
  const current = paymentId => state().einvoices?.find(item=>item.payment===paymentId && item.environment===state().einvoicing.environment && !reusable.has(item.status))
  const ready = () => state().einvoicing?.connected && state().einvoicing.settings
  const paymentAction = id => !state().einvoicing ? '' : current(id) ? `<span class="badge">Factura electrónica: ${labels[current(id).status]}</span>` :
    action('Factura electrónica','einvoiceNew',id)
  const wait = ms => new Promise(resolve=>setTimeout(resolve,ms))

  async function post(path,input) {
    const response = await fetch('/api/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)})
    const result = await response.json()
    if (!response.ok) throw new Error(result.error || 'No se pudo completar la operación.')
    return result
  }
  function setup() {
    const {connected,environment,settings} = state().einvoicing
    const notes = []
    if (!connected) notes.push('Falta conectar la cuenta del proveedor de factura electrónica. Mientras tanto no se puede emitir.')
    if (!settings) notes.push('Completa los datos fiscales con la información de tu contador.')
    if (environment==='sandbox') notes.push('Ambiente de pruebas: estas facturas no tienen valor fiscal y no se envían por correo.')
    return `${notes.map(text=>`<p class="empty einvoice-note">${text}</p>`).join('')}
      <div class="row-actions einvoice-note">${action('Datos fiscales','einvoiceSettings','',!settings)}</div>`
  }
  function render() {
    const data = state(), bookings = new Map(data.bookings.map(b=>[b.id,b]))
    const waiting = data.payments.filter(p=>!current(p.id)).flatMap(p=>{
      const b = bookings.get(p.booking)
      return b && !b.cancelled && matches(b.name,b.destination,b.id,p.reference) ? [{p,b}] : []
    })
    const issued = data.einvoices.filter(item=>matches(item.name,item.email,item.consecutive,item.booking))
    const pending = table(['Fecha del pago','Cliente y reserva','Método','Monto','Acciones'],waiting.map(({p,b})=>[
      dateText(p.date),`<strong>${esc(b.name)}</strong><small>#${b.id} · ${esc(b.destination)}</small>`,esc(p.method),money(p.amount,b.currency),
      action('Emitir y enviar','einvoiceNew',p.id,true)]),'No hay pagos por facturar.')
    const history = table(['Emisión','Cliente','Monto','Estado','Acciones'],issued.map(item=>[
      `${dateText(item.issued_at.slice(0,10))}<small>${esc(item.consecutive || 'Sin consecutivo')}</small>`,
      `<strong>${esc(item.name)}</strong><small>${esc(item.email)} · Reserva #${item.booking}</small>`,
      money(item.amount,item.currency),
      `<span class="badge ${item.status==='accepted' ? 'paid' : reusable.has(item.status) ? 'late' : ''}">${labels[item.status] || esc(item.status)}</span>
        <small>${esc(item.message || (item.status==='accepted' && item.environment==='production' ? 'Enviada al correo del cliente.' : ''))}${item.environment==='sandbox' ? ' Prueba, sin valor fiscal.' : ''}</small>`,
      `<div class="row-actions">${['unconfirmed','draft','error'].includes(item.status) ? action('Reintentar','einvoiceRetry',item.id,true) : ''}
        ${['pending','sent','accepted'].includes(item.status) ? action('Actualizar estado','einvoiceRefresh',item.id) : ''}
        ${item.voucher_key ? `<a class="link" href="/api/einvoices/${item.id}/pdf" download>PDF</a><a class="link" href="/api/einvoices/${item.id}/xml" download>XML</a>` : ''}</div>`]),
      'Todavía no hay facturas electrónicas.')
    return setup()+panel('Pagos por facturar',pending)+panel('Facturas electrónicas',history)
  }
  const fiscalFields = values => field('Código de actividad económica','activity','text',values?.activity,'required maxlength="6" placeholder="7911.0"') +
    field('Código CABYS del servicio','cabys','text',values?.cabys,'required maxlength="13" inputmode="numeric" pattern="[0-9]{13}"') +
    select('IVA','tax',taxOptions,values?.tax)
  function openSettings() {
    openDialog('Datos fiscales','einvoiceSettings',`<p>Se usan en cada factura nueva. Confírmalos con tu contador.</p><div class="form-grid">${fiscalFields(state().einvoicing.settings)}</div>
      <small><a href="${cabysUrl}" target="_blank" rel="noopener noreferrer">Buscar el código CABYS</a></small>`)
  }
  function openIssue(id) {
    if (!ready()) {
      if (state().einvoicing.settings) notice('Falta conectar la cuenta del proveedor de factura electrónica.')
      else openSettings()
      return
    }
    const data = state(), p = data.payments.find(item=>item.id===id), b = data.bookings.find(item=>item.id===p?.booking)
    if (!b) return
    const client = data.clients.find(item=>item.id===b.client)
    openDialog('Emitir factura electrónica','einvoiceIssue',`<input type="hidden" name="payment" value="${p.id}">
      <p class="balance-summary"><span>${esc(b.destination)} · ${esc(p.method)}</span><strong>${money(p.amount,b.currency)}</strong></p>
      <small>El monto ya incluye el IVA.</small>
      <fieldset><legend>Cliente</legend>${field('Nombre o razón social','name','text',client?.name || b.name,'required maxlength="100"')}
      <div class="form-grid">${select('Tipo de identificación','id_type',idTypes)}
      ${field('Número de identificación','id_number','text','','required maxlength="30"')}</div>
      ${field('Correo donde recibe la factura','email','email',client?.email,'required maxlength="150"')}
      ${field('Dirección (solo extranjeros, opcional)','address','text','','maxlength="250"')}</fieldset>
      <fieldset><legend>Factura</legend>${field('Descripción del servicio','detail','text','Servicios de viaje a '+b.destination,'required maxlength="200"')}
      ${b.currency==='USD' ? field('Tipo de cambio de venta del dólar (₡)','exchange_rate','number','','required min="100" max="2000" step="0.01"') : ''}
      <div class="form-grid">${fiscalFields(data.einvoicing.settings)}</div></fieldset>
      ${data.einvoicing.environment==='sandbox' ? '<p class="empty">Ambiente de pruebas: sin valor fiscal y sin correo al cliente.</p>' : '<p class="empty">Al emitirla queda registrada en Hacienda. Para anularla hace falta una nota de crédito.</p>'}`)
    document.querySelector('dialog form [type=submit]').textContent = 'Emitir y enviar al cliente'
  }
  function describe(item) {
    const delivery = item.environment==='production' ? 'Almendro la envía a '+item.email+'.' : 'Es una prueba: no se envía correo.'
    if (item.status==='accepted') return 'Hacienda aceptó la factura. '+delivery
    if (item.status==='cancelled') return 'La factura fue anulada.'
    if (reusable.has(item.status)) return 'La factura no se emitió: '+(item.message || labels[item.status])
    if (['unconfirmed','draft','error'].includes(item.status)) return item.message
    return 'Factura en trámite con Hacienda. '+(item.environment==='production' ? 'Al aceptarla, '+delivery : delivery)
  }
  async function submit(type,payload) {
    if (type==='einvoiceSettings') {
      await post('einvoice-settings',payload)
      await refresh(); rerender(); notice('Datos fiscales guardados.')
      return
    }
    const {einvoice} = await post('einvoice',payload)
    await refresh()
    if (location.hash==='#invoices') rerender()
    else location.hash = 'invoices'
    notice(describe(einvoice))
    void watch()
  }
  async function act(type,id,button) {
    if (type==='einvoiceNew') { openIssue(id); return }
    if (type==='einvoiceSettings') { openSettings(); return }
    button.disabled = true
    try {
      const {einvoice} = await post(type==='einvoiceRetry' ? 'einvoice-retry' : 'einvoice-refresh',{id})
      await refresh(); rerender(); notice(describe(einvoice))
    } catch (error) { notice(error.message) }
    finally { button.disabled = false }
  }
  let watching = false
  async function watch() {
    if (watching) return
    watching = true
    try {
      for (const delay of [0,8000,15000,30000,60000]) {
        await wait(delay)
        const open = (state()?.einvoices || []).filter(item=>['pending','sent'].includes(item.status)).slice(0,10)
        if (!open.length || location.hash!=='#invoices') return
        for (const item of open) await post('einvoice-refresh',{id:item.id})
        await refresh(); rerender()
      }
    } catch (error) { notice(error.message) }
    finally { watching = false }
  }
  return {render,paymentAction,act,submit,watch,handles:type=>type==='einvoiceIssue' || type==='einvoiceSettings'}
}
