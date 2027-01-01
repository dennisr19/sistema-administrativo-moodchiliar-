import { signaturePad } from './trazo.js'
import { contractPdf } from './contrato-pdf.js'
import { contractAssets } from './contrato-campos.js'

const token = location.hash.slice(1)
const el = selector => document.querySelector(selector)
const statusLine = el('[role=status]'), form = el('form'), feedback = el('[role=alert]'), download = el('#download')
const pad = signaturePad(el('#ink'),el('#clear'),el('#undo'),feedback)
const date = ms => new Date(ms).toLocaleString('es-CR',{timeZone:'America/Costa_Rica'})
const loading = contractAssets(path=>fetch(path))
let file
async function request(action,payload={}) {
  const response = await fetch('/api/'+action,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token,...payload})
  })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error)
  return result
}
async function show({content,number}) {
  const {bytes,preview} = await contractPdf(content,{assets:await loading,number})
  el('#contract').innerHTML = preview
  file = {name:'Contrato-Moodchiliar-'+number+'.pdf',blob:new Blob([bytes],{type:'application/pdf'})}
  download.hidden = false
}
download.onclick = ()=>{
  const url = URL.createObjectURL(file.blob)
  Object.assign(document.createElement('a'),{href:url,download:file.name}).click()
  setTimeout(()=>URL.revokeObjectURL(url),10000)
}
async function start() {
  loading.catch(()=>{})
  const row = await request('contractReview')
  await show(row)
  statusLine.textContent = 'Contrato '+row.number+' · Puedes firmarlo hasta el '+date(row.expires)+
    ' (Costa Rica). Acerca la imagen o descarga el PDF para leerlo con más detalle.'
  form.hidden = false
}
start().catch(error=>{ statusLine.textContent = error.message || 'No se pudo abrir el contrato.' })
form.addEventListener('submit',async event=>{
  event.preventDefault()
  const button = form.querySelector('[type=submit]')
  const ink = pad.read()
  if (!ink) {
    feedback.textContent = 'Dibuja tu firma en el recuadro para continuar.'
    feedback.scrollIntoView({block:'center'})
    return
  }
  pad.lock(true)
  button.disabled = true
  try {
    const row = await request('contractSign',{ink,signer:form.elements.signer.value,accept:form.querySelector('[type=checkbox]').checked})
    form.hidden = true
    history.replaceState(null,'',location.pathname)
    statusLine.textContent = 'Contrato '+row.number+' firmado por '+row.content.signature.signer+' el '+
      date(row.content.signature.signed)+' (Costa Rica). Descarga tu copia antes de cerrar esta página.'
    download.hidden = true
    await show(row)
    statusLine.scrollIntoView({block:'start'})
  } catch (error) {
    if (form.hidden) statusLine.append(' No se pudo preparar tu copia. Pídela a Moodchiliar Travels.')
    else feedback.textContent = error.message
  }
  finally { button.disabled = false; pad.lock(false) }
})
