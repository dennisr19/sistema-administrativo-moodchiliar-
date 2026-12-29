const labels = {unconfirmed:'Sin confirmar',pending:'En Hacienda',accepted:'Aceptada',rejected:'Rechazada',invalid:'No emitida'}
const reusable = new Set(['invalid','rejected'])
const idTypes = [['1','Cédula física'],['2','Cédula jurídica'],['3','DIMEX'],['4','NITE'],['10','Pasaporte (extranjero)']]
const taxOptions = [['08','13 % (tarifa general)'],['10','Exento']]
const cabysUrl = 'https://www.bccr.fi.cr/indicadores-economicos/cat%C3%A1logo-de-bienes-y-servicios'
const forms = {einvoiceIssue:'einvoice',einvoiceSettings:'einvoice-settings',einvoiceDiscard:'einvoice-discard'}
const commands = {einvoiceVerify:'einvoice-verify',einvoiceRefresh:'einvoice-refresh',einvoiceResend:'einvoice-resend'}

export function createEinvoiceView({esc,money,dateText,action,table,panel,matches,openDialog,refresh,field,select,state,rerender,notice}) {
  const current = paymentId => state().einvoices?.find(item=>item.payment===paymentId && item.environment===state().einvoicing.environment && !reusable.has(item.status))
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
    if (!connected) notes.push('Falta conectar la cuenta de GTI. Mientras tanto no se puede emitir.')
    if (!settings) notes.push('Completa los datos fiscales con la información de tu contador y de GTI.')
    if (environment==='sandbox') notes.push('Ambiente de pruebas: estas facturas no tienen valor fiscal.')
    return `${notes.map(text=>`<p class="empty einvoice-note">${text}</p>`).join('')}
      <div class="row-actions einvoice-note">${action('Datos fiscales','einvoiceSettings','',!settings)}</div>`
  }
  function rowActions(item) {
    const same = item.environment===state().einvoicing.environment
    const buttons = !same ? [] : item.status==='unconfirmed' ? [action('Verificar','einvoiceVerify',item.id,true),action('Descartar','einvoiceDiscard',item.id)] :
      [item.status==='pending' ? action('Actualizar estado','einvoiceRefresh',item.id) : '',
        ['pending','accepted'].includes(item.status) ? action('Reenviar correo','einvoiceResend',item.id) : '',
        item.consecutive ? `<a class="link" href="/api/einvoices/${item.id}/pdf" download>PDF</a><a class="link" href="/api/einvoices/${item.id}/xml" download>XML</a>` : '']
    return `<div class="row-actions">${buttons.join('')}</div>`
  }
  function render() {
    const data = state(), bookings = new Map(data.bookings.map(b=>[b.id,b]))
    const waiting = data.payments.filter(p=>!current(p.id)).flatMap(p=>{
      const b = bookings.get(p.booking)
      return b && !b.cancelled && matches(b.name,b.destination,b.id,p.reference) ? [{p,b}] : []
    })
    const issued = data.einvoices.filter(item=>matches(item.name,item.email,item.consecutive,item.reference,item.booking))
    const pending = table(['Fecha del pago','Cliente y reserva','Método','Monto','Acciones'],waiting.map(({p,b})=>[
      dateText(p.date),`<strong>${esc(b.name)}</strong><small>#${b.id} · ${esc(b.destination)}</small>`,esc(p.method),money(p.amount,b.currency),
      action('Emitir y enviar','einvoiceNew',p.id,true)]),'No hay pagos por facturar.')
    const history = table(['Emisión','Cliente','Monto','Estado','Acciones'],issued.map(item=>[
      `${dateText(item.issued_at.slice(0,10))}<small>${esc(item.consecutive || item.reference)}</small>`,
      `<strong>${esc(item.name)}</strong><small>${esc(item.email)} · Reserva #${item.booking}</small>`,
      money(item.amount,item.currency),
      `<span class="badge ${item.status==='accepted' ? 'paid' : reusable.has(item.status) ? 'late' : ''}">${labels[item.status] || esc(item.status)}</span>
        <small>${esc(item.message)}${item.environment==='sandbox' ? ' Prueba, sin valor fiscal.' : ''}</small>`,
      rowActions(item)]),'Todavía no hay facturas electrónicas.')
    return setup()+panel('Pagos por facturar',pending)+panel('Facturas electrónicas',history)
  }
  const serviceFields = values => field('Código CABYS del servicio','cabys','text',values?.cabys,'required maxlength="13" inputmode="numeric" pattern="[0-9]{13}"') +
    select('IVA','tax',taxOptions,values?.tax)
  function openSettings() {
    const values = state().einvoicing.settings
    openDialog('Datos fiscales','einvoiceSettings',`<p>Se usan en cada factura nueva. Confirma la actividad, el CABYS y el IVA con tu contador.</p>
      <div class="form-grid">${field('Actividad económica','activity','text',values?.activity,'required maxlength="6" placeholder="7911.0"')}${serviceFields(values)}</div>
      <div class="form-grid">${field('Sucursal en GTI','branch','number',values?.branch || 1,'required min="1" max="999"')}
      ${field('Terminal en GTI','terminal','number',values?.terminal || 1,'required min="1" max="99999"')}</div>
      <small><a href="${cabysUrl}" target="_blank" rel="noopener noreferrer">Buscar el código CABYS</a></small>`)
  }
  function openIssue(id) {
    const {connected,settings,environment} = state().einvoicing
    if (!settings) { openSettings(); return }
    if (!connected) { notice('Falta conectar la cuenta de GTI.'); return }
    const data = state(), p = data.payments.find(item=>item.id===id), b = data.bookings.find(item=>item.id===p?.booking)
    if (!b) return
    const client = data.clients.find(item=>item.id===b.client)
    openDialog('Emitir factura electrónica','einvoiceIssue',`<input type="hidden" name="payment" value="${p.id}">
      <p class="balance-summary"><span>${esc(b.destination)} · ${esc(p.method)}</span><strong>${money(p.amount,b.currency)}</strong></p>
      <small class="einvoice-note">El monto ya incluye el IVA.</small>
      <fieldset><legend>Cliente</legend>${field('Nombre o razón social','name','text',client?.name || b.name,'required maxlength="100"')}
      <div class="form-grid">${select('Tipo de identificación','id_type',idTypes)}
      ${field('Número de identificación','id_number','text','','required maxlength="30"')}</div>
      ${field('Correo donde recibe la factura','email','email',client?.email,'required maxlength="150"')}
      ${field('Dirección (opcional)','address','text','','maxlength="160"')}</fieldset>
      <fieldset><legend>Factura</legend>${field('Descripción del servicio','detail','text','Servicios de viaje a '+b.destination,'required maxlength="200"')}
      <div class="form-grid">${serviceFields(settings)}</div></fieldset>
      <p class="empty">${environment==='sandbox' ? 'Ambiente de pruebas: sin valor fiscal.' : 'Al emitirla queda registrada en Hacienda. Para anularla hace falta una nota de crédito en GTI.'}</p>`)
    document.querySelector('dialog form [type=submit]').textContent = 'Emitir y enviar al cliente'
  }
  function openDiscard(id) {
    const item = state().einvoices.find(row=>row.id===id)
    if (!item) return
    openDialog('Descartar factura sin confirmar','einvoiceDiscard',`<p>Busca <strong>${esc(item.reference)}</strong> o al cliente ${esc(item.name)} en el portal de GTI.
      Si la factura aparece ahí, no la descartes: el cliente recibiría dos.</p>
      <label class="einvoice-check"><input type="checkbox" name="confirmed" required> Revisé el portal de GTI y la factura no existe</label>`,id)
    document.querySelector('dialog form [type=submit]').textContent = 'Descartar'
  }
  function describe(item) {
    if (item.status==='accepted') return 'Hacienda aceptó la factura de '+item.name+'.'
    if (reusable.has(item.status)) return 'La factura no se emitió: '+(item.message || labels[item.status])
    if (item.status==='unconfirmed') return item.message
    return 'Factura emitida para '+item.email+'. Hacienda la está revisando.'
  }
  async function submit(type,payload) {
    const {einvoice} = await post(forms[type],payload)
    await refresh()
    if (location.hash==='#invoices') rerender()
    else location.hash = 'invoices'
    notice(einvoice ? describe(einvoice) : 'Datos fiscales guardados.')
    if (einvoice) void watch()
  }
  async function act(type,id,button) {
    if (type==='einvoiceNew') { openIssue(id); return }
    if (type==='einvoiceSettings') { openSettings(); return }
    if (type==='einvoiceDiscard') { openDiscard(id); return }
    button.disabled = true
    try {
      const {einvoice} = await post(commands[type],{id})
      await refresh(); rerender()
      notice(type==='einvoiceResend' ? 'GTI reenvió la factura a '+einvoice.email+'.' : describe(einvoice))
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
        const open = (state()?.einvoices || []).filter(item=>item.status==='pending' && item.environment===state().einvoicing.environment).slice(0,10)
        if (!open.length || location.hash!=='#invoices') return
        for (const item of open) await post('einvoice-refresh',{id:item.id})
        await refresh(); rerender()
      }
    } catch (error) { notice(error.message) }
    finally { watching = false }
  }
  return {render,paymentAction,act,submit,watch,handles:type=>Object.hasOwn(forms,type)}
}
