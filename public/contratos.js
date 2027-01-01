import { included,excluded,packageTypes,paymentMethods,contractNumber,contractAssets } from './contrato-campos.js'

export function createContracts({el,esc,money,action,field,select,openDialog,getState}) {
  let shown = null
  async function request(name,input) {
    const response = await fetch('/api/'+name,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)})
    const result = await response.json()
    if (!response.ok) throw new Error(result.error || 'No se pudo consultar el contrato.')
    return result
  }
  const when = ms => new Date(ms).toLocaleString('es-CR',{timeZone:'America/Costa_Rica'})
  const labelOf = row => row.signed ? 'Firmado por '+row.signer+' · '+when(row.signed) :
    row.status==='failed' ? 'No se envió' : !row.active ? 'Enlace anulado' : row.expires<=Date.now() ? 'Enlace vencido' :
    row.changed ? 'Los datos cambiaron: vuelve a enviarlo' :
    (row.status==='sent' ? 'Enviado' : 'Envío sin confirmar')+' · Pendiente de firma hasta '+when(row.expires)
  const placeholder = b => b.cancelled ? '' : `<h3>Contrato cliente</h3><div id="contract-panel" data-booking="${b.id}"><p>Cargando…</p></div>`
  const panel = id => { const box = el('#contract-panel'); return box?.dataset.booking===String(id) ? box : null }

  async function load(id,message = '') {
    if (!panel(id)) return
    try {
      const result = await request('contractView',{id})
      const box = panel(id)
      if (!box) return
      shown = {id,...result}
      const {content:{booking:b,fields:f},missing,contracts} = result
      const automatic = getState().automatic
      const services = [...f.included,f.includedOther].filter(Boolean)
      box.innerHTML = `<p>Para <strong>${esc(b.email || 'Sin correo')}</strong> · ${money(b.amount,b.currency)}${f.type ? ' · '+esc(f.type) : ''}<br>
        ${services.length ? 'Incluye: '+esc(services.join(', ')) : 'Sin servicios marcados'}<br>
        ${f.methods.length ? 'Forma de pago: '+esc(f.methods.join(', ')) : 'Sin forma de pago'}<br>
        El correo lleva el PDF y un enlace para que el cliente lo firme.</p>
        ${missing.length ? `<p class="empty">Falta para enviarlo: ${esc(missing.join(', '))}.</p>` : ''}
        ${automatic ? '' : '<p class="empty">El envío por correo solo funciona en el sistema en línea.</p>'}
        <div class="row-actions">${action('Enviar contrato al cliente','contractSend',id,true)}
          ${missing.length ? action('Completar en la reserva','booking',id) : ''}${action('Ver PDF','contractPreview',id)}${action('Más datos (opcional)','contractData',id)}</div>
        <p id="contract-status" role="status">${esc(message)}</p>
        ${contracts.length ? `<ul class="receipt-list">${contracts.map(row=>`<li><span>${contractNumber(row.id)} · ${esc(labelOf(row))}<br>
          <small>Para ${esc(row.email)} · ${when(row.created)}</small></span><span class="row-actions">${action('Descargar PDF','contractDownload',row.id)}
          ${row.active && !row.signed && row.status!=='failed' ? action('Anular enlace','contractRevoke',row.id) : ''}</span></li>`).join('')}</ul>` : ''}`
      box.querySelector('[data-action=contractSend]').disabled = Boolean(missing.length || !automatic)
    } catch (error) { const box = panel(id); if (box) box.textContent = error.message }
  }
  const checks = (names,prefix,chosen) => `<div class="check-list">${names.map((name,i)=>
    `<label><input type="checkbox" name="${prefix}_${i}" ${chosen.includes(name) ? 'checked' : ''}>${esc(name)}</label>`).join('')}</div>`
  const blank = {identification:'',included:[],includedOther:'',methods:[]}
  // Una reserva nueva propone la cédula del mismo cliente y los servicios de la misma salida.
  function known(client,trip) {
    const rows = [...(getState().contractFields || [])].sort((a,b)=>b.booking-a.booking)
    const services = rows.find(row=>row.trip===trip && (row.included.length || row.includedOther)) || blank
    return {identification:rows.find(row=>row.client===client && row.identification)?.identification || '',
      included:services.included,includedOther:services.includedOther,methods:[]}
  }
  function bookingFields(id,client,trip) {
    const f = id ? (getState().contractFields || []).find(row=>row.booking===id) || blank : known(client,trip)
    return `<fieldset><legend>Contrato cliente</legend><input type="hidden" name="contract_fields" value="1">
      ${field('Cédula del titular','identification','text',f.identification,'maxlength="60" autocomplete="off"')}
      <p class="check-title">Servicios incluidos</p>${checks(included,'included',f.included)}
      ${field('Otros servicios incluidos','includedOther','text',f.includedOther,'maxlength="60"')}
      <p class="check-title">Forma de pago</p>${checks(paymentMethods,'method',f.methods)}
      <p class="check-note">Los métodos de los abonos registrados se marcan solos.</p></fieldset>`
  }
  function prefill(target,form) {
    if (form.dataset.type!=='booking' || form.dataset.id || !['client','trip'].includes(target.name)) return
    const input = name=>form.elements.namedItem(name)
    const f = known(Number(input('client').value),Number(input('trip').value))
    if (target.name==='client') input('identification').value = f.identification
    else {
      included.forEach((name,i)=>{ input('included_'+i).checked = f.included.includes(name) })
      input('includedOther').value = f.includedOther
    }
  }
  function form(id) {
    if (shown?.id!==id) return
    const {booking:b,fields:f} = shown.content
    openDialog('Más datos del contrato · Reserva #'+id,'contractData',`<p>Todo es opcional. Lo que dejes vacío sale en blanco en el contrato.
      La cédula, los servicios incluidos y la forma de pago se cambian en Editar reserva.</p>
      <fieldset><legend>Cliente y viaje</legend><div class="form-grid">
      ${field('Fecha de nacimiento','birth','date',f.birth,`max="${getState().today}"`)}
      ${select('Tipo de paquete','type',[['','Sin indicar'],...packageTypes.map(name=>[name,name])],f.type).replace(' required>','>')}
      ${field('Aerolínea','airline','text',f.airline,'maxlength="100"')}
      ${field('Código de reserva','code','text',f.code,'maxlength="60"')}
      ${field('Precio por persona ('+b.currency+')','perPerson','number',f.perPerson ? f.perPerson/100 : '',
        `min="0" step="0.01" placeholder="${(b.amount/b.pax/100).toFixed(2)}"`)}
      ${field('Firma por recepción (nombre)','reception','text',f.reception,'maxlength="80"')}</div>
      ${field('Dirección','address','text',f.address,'maxlength="200"')}
      <label>Observaciones<textarea name="notes" maxlength="400">${esc(f.notes)}</textarea></label></fieldset>
      <fieldset><legend>Servicios no incluidos</legend>${checks(excluded,'excluded',f.excluded)}
      ${field('Otros no incluidos','excludedOther','text',f.excludedOther,'maxlength="60"')}</fieldset>`,id)
  }
  async function download(content,number,filename) {
    const [{contractPdf},assets] = await Promise.all([import('./contrato-pdf.js'),contractAssets(path=>fetch(path))])
    const {bytes} = await contractPdf(content,{assets,number})
    const url = URL.createObjectURL(new Blob([bytes],{type:'application/pdf'}))
    Object.assign(document.createElement('a'),{href:url,download:filename}).click()
    setTimeout(()=>URL.revokeObjectURL(url),1000)
  }
  async function run(type,id,button) {
    if (type==='contractData') return form(id)
    button.disabled = true
    const status = el('#contract-status')
    status.textContent = type==='contractSend' ? 'Enviando contrato…' : type==='contractRevoke' ? 'Anulando enlace…' : 'Preparando PDF…'
    try {
      if (type==='contractSend') {
        const {number,email} = await request('contractSend',{id,stamp:shown.stamp})
        return await load(id,'Contrato '+number+' enviado a '+email+'.')
      }
      if (type==='contractRevoke') {
        await request('contractRevoke',{id})
        return await load(shown.id,'Enlace anulado. El cliente ya no puede firmar ese contrato.')
      }
      if (type==='contractPreview') await download(shown.content,'BORRADOR','Contrato-Moodchiliar-borrador.pdf')
      else {
        const {content,number} = await request('contractView',{contract:id})
        await download(content,number,'Contrato-Moodchiliar-'+number+'.pdf')
      }
      status.textContent = 'PDF descargado.'
      button.disabled = false
    } catch (error) {
      if (type==='contractSend') return await load(id,error.message)
      status.textContent = error.message
      button.disabled = false
    }
  }
  return {placeholder,load,run,bookingFields,prefill}
}
