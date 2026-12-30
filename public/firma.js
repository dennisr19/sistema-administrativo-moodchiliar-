import { signaturePad,inkSvg,agreementPages } from './trazo.js'
let template

const token = location.hash.slice(1)
const statusLine = document.querySelector('[role=status]')
const form = document.querySelector('form')
const printButton = document.querySelector('#print')
const feedback = document.querySelector('[role=alert]')
const pad = signaturePad(document.querySelector('#ink'),document.querySelector('#clear'),document.querySelector('#undo'),feedback)
const date = ms => new Date(ms).toLocaleString('es-CR',{timeZone:'America/Costa_Rica'})
async function request(action,payload={}) {
  const response = await fetch('/api/'+action,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token,...payload})
  })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error)
  return result
}
function failure(error) {
  statusLine.textContent = error.message || 'No se pudo verificar el acuerdo.'
}
request('review').then(async row=>{
  document.querySelector('article').textContent = row.document
  const pages=document.querySelector('#pages')
  pages.innerHTML=agreementPages(row)
  await Promise.all(Array.from(pages.querySelectorAll('img'),image=>image.decode()))
  template=row.template
  statusLine.textContent = 'Acuerdo #'+row.id+' · Vence el '+date(row.expires)+' (Costa Rica).'
  form.hidden = false
}).catch(failure)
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
    const row = await request('sign',{ink,template,signer:form.elements.signer.value,accept:form.querySelector('[type=checkbox]').checked})
    form.hidden = true
    document.querySelector('#receipt').innerHTML = inkSvg(row.ink)
    history.replaceState(null,'',location.pathname)
    statusLine.textContent = 'Acuerdo #'+row.id+' firmado por '+row.signer+' el '+date(row.signed)+' (Costa Rica). Guarda tu copia antes de cerrar esta página.'
    printButton.hidden = false
  } catch (error) { feedback.textContent = error.message }
  finally { button.disabled = false; pad.lock(false) }
})
printButton.onclick = ()=>window.print()
