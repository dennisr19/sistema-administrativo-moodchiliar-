const width = 900, height = 400
export function agreementPages(record) {
  if (!record.template) return ''
  if (record.template!=='terminos-ce246b20' || record.pages?.length!==3 ||
      !record.pages.every(src=>typeof src==='string' && !/[^A-Za-z0-9+/=]/.test(src)))
    throw new Error('No se pudieron cargar todas las páginas del acuerdo.')
  return record.pages.map((src,i)=>`<img width="100%" alt="Términos y condiciones, página ${i+1} de 3" src="data:image/jpeg;base64,${src}">`).join('')
}
const maxPoints = 6000, maxStrokes = 100

export function validInk(ink) {
  if (!Array.isArray(ink) || ink.length>maxStrokes) return false
  let count = 0, length = 0
  for (const stroke of ink) {
    if (!Array.isArray(stroke) || !stroke.length || stroke.length%2) return false
    count += stroke.length/2
    if (count>maxPoints) return false
    for (let i=0;i<stroke.length;i+=2) {
      const x = stroke[i], y = stroke[i+1]
      if (!Number.isInteger(x) || !Number.isInteger(y) || x<0 || y<0 || x>width || y>height) return false
      if (i) length += Math.hypot(x-stroke[i-2],y-stroke[i-1])
    }
  }
  return length>=30
}

function pathData(stroke) {
  return 'M'+stroke.join(' ')+(stroke.length===2 ? 'l0 0' : '')
}

export function inkSvg(ink) {
  if (!validInk(ink)) return ''
  return `<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Firma del titular" viewBox="0 0 ${width} ${height}" width="100%" fill="none" stroke="#142f59" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"><path d="${ink.map(pathData).join(' ')}"/></svg>`
}

export function signaturePad(svg,clear,undo,feedback) {
  const strokes = []
  let active = null, count = 0, locked = false
  function sync() {
    clear.disabled = undo.disabled = locked || !strokes.length || active!==null
  }
  function point(e) {
    const rect = svg.getBoundingClientRect()
    const x = Math.max(0,Math.min(width,Math.round((e.clientX-rect.left)*width/rect.width)))
    const y = Math.max(0,Math.min(height,Math.round((e.clientY-rect.top)*height/rect.height)))
    const stroke = strokes.at(-1)
    if (stroke.at(-2)===x && stroke.at(-1)===y) return
    if (count>=maxPoints) {
      feedback.textContent = 'Alcanzaste el límite de trazos. Deshaz el último o borra la firma.'
      return
    }
    stroke.push(x,y)
    count++
    svg.lastElementChild.setAttribute('d',pathData(stroke))
  }
  svg.onpointerdown = e=>{
    if (locked || active!==null || e.button!==0) return
    if (strokes.length>=maxStrokes || count>=maxPoints) {
      feedback.textContent = 'Deshaz un trazo o borra la firma para continuar.'
      return
    }
    // Preserve the pad position until the finger lifts, even at the bottom of the page.
    feedback.style.minHeight = feedback.offsetHeight+'px'
    feedback.textContent = ''
    active = e.pointerId
    svg.setPointerCapture(active)
    strokes.push([])
    svg.append(document.createElementNS(svg.namespaceURI,'path'))
    point(e)
    sync()
  }
  svg.onpointermove = e=>{
    if (e.pointerId===active) point(e)
  }
  svg.onpointerup = svg.onpointercancel = svg.onlostpointercapture = e=>{
    if (e.pointerId!==active) return
    if (e.type==='pointerup') point(e)
    active = null
    feedback.style.minHeight = ''
    sync()
  }
  function removeLast() {
    count -= strokes.pop().length/2
    svg.lastElementChild.remove()
    feedback.textContent = ''
    sync()
  }
  undo.onclick = removeLast
  clear.onclick = ()=>{ while (strokes.length) removeLast() }
  sync()
  return {
    read:()=>active===null && validInk(strokes) ? strokes : null,
    lock(value) { locked=value; sync() }
  }
}
