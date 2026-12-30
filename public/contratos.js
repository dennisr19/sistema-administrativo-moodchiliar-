import { included,excluded,packageTypes,contractNumber,template } from './contrato-campos.js'

export function createContracts({el,esc,money,action,field,select,openDialog,getState}) {
  let shown = null
  async function request(name,input) {
    const response = await fetch('/api/'+name,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)})
    const result = await response.json()
    if (!response.ok) throw new Error(result.error || 'No se pudo consultar el contrato.')
    return result
  }
  const when = ms => new Date(ms).toLocaleString('es-CR',{timeZone:'America/Costa_Rica'})
  const labels = {sent:'Enviado',pending:'Envío sin confirmar',failed:'No se confirmó el envío'}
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
        ${services.length ? 'Incluye: '+esc(services.join(', ')) : 'Sin servicios marcados'}</p>
        ${missing.length ? `<p class="empty">Falta para enviarlo:</p><ul>${missing.map(text=>`<li>${esc(text)}</li>`).join('')}</ul>` : ''}
        ${automatic ? '' : '<p class="empty">El envío por correo solo funciona en el sistema en línea.</p>'}
        <div class="row-actions">${action('Enviar contrato al cliente','contractSend',id,true)}
          ${action(missing.length ? 'Completar datos' : 'Editar datos','contractData',id)}${action('Ver PDF','contractPreview',id)}</div>
        <p id="contract-status" role="status">${esc(message)}</p>
        ${contracts.length ? `<ul class="receipt-list">${contracts.map(row=>`<li><span>${contractNumber(row.id)} · ${labels[row.status]}
          · ${esc(row.email)} · ${when(row.created)}</span>${action('Descargar PDF','contractDownload',row.id)}</li>`).join('')}</ul>` : ''}`
      box.querySelector('[data-action=contractSend]').disabled = Boolean(missing.length || !automatic)
    } catch (error) { const box = panel(id); if (box) box.textContent = error.message }
  }
  function form(id) {
    if (shown?.id!==id) return
    const {booking:b,fields:f} = shown.content
    const checks = (names,prefix,chosen) => `<div class="check-list">${names.map((name,i)=>
      `<label><input type="checkbox" name="${prefix}_${i}" ${chosen.includes(name) ? 'checked' : ''}>${esc(name)}</label>`).join('')}</div>`
    openDialog('Contrato cliente · Reserva #'+id,'contractData',`<p>${esc(b.name)} · ${esc(b.destination)}. El nombre, el contacto,
      las fechas, los pasajeros, el total y los abonos se toman de la reserva.</p>
      <fieldset><legend>Datos del cliente</legend><div class="form-grid">
      ${field('Número de identificación','identification','text',f.identification,'required maxlength="60"')}
      ${field('Fecha de nacimiento','birth','date',f.birth,`max="${getState().today}"`)}</div>
      ${field('Dirección','address','text',f.address,'maxlength="200"')}</fieldset>
      <fieldset><legend>Viaje y valor</legend><div class="form-grid">
      ${select('Tipo de paquete','type',[['','Selecciona'],...packageTypes.map(name=>[name,name])],f.type)}
      ${field('Precio por persona ('+b.currency+')','perPerson','number',f.perPerson ? f.perPerson/100 : '',
        `min="0" step="0.01" placeholder="${(b.amount/b.pax/100).toFixed(2)}"`)}
      ${field('Aerolínea','airline','text',f.airline,'maxlength="100"')}
      ${field('Código de reserva','code','text',f.code,'maxlength="60"')}</div>
      <small>Si dejas vacío el precio por persona, se divide el total entre los pasajeros.</small></fieldset>
      <fieldset><legend>Servicios incluidos</legend>${checks(included,'included',f.included)}
      ${field('Otros incluidos','includedOther','text',f.includedOther,'maxlength="60"')}</fieldset>
      <fieldset><legend>Servicios no incluidos</legend>${checks(excluded,'excluded',f.excluded)}
      ${field('Otros no incluidos','excludedOther','text',f.excludedOther,'maxlength="60"')}</fieldset>
      <fieldset><legend>Cierre</legend>
      <label>Observaciones<textarea name="notes" maxlength="400">${esc(f.notes)}</textarea></label>
      ${field('Firma por recepción (nombre completo)','reception','text',f.reception,'required maxlength="80"')}</fieldset>`,id)
  }
  async function download(content,number,filename) {
    const [{contractPdf},response] = await Promise.all([import('./contrato-pdf.js'),fetch('/'+template)])
    if (!response.ok) throw new Error('No se pudo cargar la plantilla del contrato.')
    const bytes = await contractPdf(content,{templateBytes:await response.arrayBuffer(),number})
    const url = URL.createObjectURL(new Blob([bytes],{type:'application/pdf'}))
    Object.assign(document.createElement('a'),{href:url,download:filename}).click()
    setTimeout(()=>URL.revokeObjectURL(url),1000)
  }
  async function run(type,id,button) {
    if (type==='contractData') return form(id)
    button.disabled = true
    const status = el('#contract-status')
    status.textContent = type==='contractSend' ? 'Enviando contrato…' : 'Preparando PDF…'
    try {
      if (type==='contractSend') {
        const {number,email} = await request('contractSend',{id,stamp:shown.stamp})
        return await load(id,'Contrato '+number+' enviado a '+email+'.')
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
  return {placeholder,load,run}
}
