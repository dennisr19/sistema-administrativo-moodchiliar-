import './entorno-pdf.js'
import './pdf-lib.min.js'
import './fontkit.min.js'
import { included,excluded,packageTypes,paymentMethods } from './contrato-campos.js'

// Las coordenadas son píxeles de la plantilla de 1024 x 1536, centrada en una hoja carta.
const scale = 792/1536, left = (612-1024*scale)/2
const includedRows = [687,709,730,751,772,793,814,836,857,879,901]
const excludedRows = [687,709,730,751,773,814,836,858]
const methodRows = [809,829,850,870]
const planRows = [949,977,1005,1033,1062,1091]

function planOf(payments) {
  if (payments.length<=5) return payments
  const rest = payments.slice(4)
  return [...payments.slice(0,4),{amount:rest.reduce((sum,p)=>sum+p.amount,0),date:rest.at(-1).date}]
}

// Repite cada trazo del PDF como SVG para mostrar el contrato en la página de firma.
// Las letras van como dibujo: en iPhone, el navegador convierte teléfonos y correos en enlaces y los borra del SVG.
function mirror(page) {
  const parts = [], n = value => value.toFixed(2)
  const paint = color => 'rgb('+['red','green','blue'].map(key=>Math.round(color[key]*255)).join(',')+')'
  const svg = {
    drawImage:(_,o)=>`<image href="/contrato-viaje-v1.jpg" x="${n(o.x)}" y="0" width="${n(o.width)}" height="${n(o.height)}"/>`,
    drawText(text,o) {
      const {font} = o.font.embedder, scale = o.size/font.unitsPerEm
      const {glyphs,positions} = font.layout(text)
      let x = 0
      const letters = glyphs.map((glyph,i)=>{
        const at = positions[i], shape = `<path transform="translate(${x+at.xOffset} ${at.yOffset})" d="${glyph.path.toSVG()}"/>`
        x += at.xAdvance
        return shape
      })
      return `<g transform="translate(${n(o.x)} ${n(792-o.y)}) scale(${scale} ${-scale})" fill="${paint(o.color)}">${letters.join('')}</g>`
    },
    drawLine:o=>`<line x1="${n(o.start.x)}" y1="${n(792-o.start.y)}" x2="${n(o.end.x)}" y2="${n(792-o.end.y)}" stroke="${paint(o.color)}" stroke-width="${o.thickness}" stroke-linecap="round"/>`,
    drawRectangle:o=>`<rect x="${n(o.x)}" y="${n(792-o.y-o.height)}" width="${n(o.width)}" height="${n(o.height)}" fill="${paint(o.color)}"/>`,
    drawCircle:o=>`<circle cx="${n(o.x)}" cy="${n(792-o.y)}" r="${o.size}" fill="${paint(o.color)}"/>`
  }
  const draw = Object.fromEntries(Object.entries(svg).map(([name,view])=>[name,(...args)=>{ parts.push(view(...args)); page[name](...args) }]))
  return {...draw,html:()=>`<svg viewBox="0 0 612 792" role="img" aria-label="Contrato de viaje">${parts.join('')}</svg>`}
}

// Devuelve los bytes del PDF y la misma hoja en SVG.
export async function contractPdf(content,{assets,number}) {
  const {PDFDocument,rgb,PDFName,PDFString,LineCapStyle} = globalThis.PDFLib
  const {booking:b,fields:f,payments,signature,issuedOn} = content
  const doc = await PDFDocument.create()
  doc.setTitle('Contrato de viaje '+number)
  doc.setAuthor('Moodchiliar Travels')
  doc.setLanguage('es-CR')
  doc.registerFontkit(globalThis.fontkit)
  const sheet = doc.addPage([612,792])
  const regular = await doc.embedFont(assets.text)
  const bold = await doc.embedFont(assets.bold)
  const script = await doc.embedFont(assets.script)
  const page = mirror(sheet)
  const allowed = new Set(regular.getCharacterSet())
  const safe = value => Array.from(String(value ?? '').normalize('NFC').replace(/\s+/g,' ').trim(),c=>
    allowed.has(c.codePointAt(0)) ? c : '?').join('')
  const ink = rgb(.04,.1,.28), white = rgb(1,1,1)
  const X = px => left+px*scale, Y = px => 792-px*scale
  page.drawImage(await doc.embedJpg(assets.template),{x:left,y:0,width:1024*scale,height:792})

  // Escribe sobre la línea y reduce la letra solo cuando el dato no cabe.
  function write(value,x0,x1,line,{font=regular,size=9,center=false}={}) {
    const text = safe(value)
    if (!text) return
    const room = (x1-x0)*scale-2
    const fitted = Math.min(size,size*room/font.widthOfTextAtSize(text,size))
    const shift = center ? (room-font.widthOfTextAtSize(text,fitted))/2 : 0
    page.drawText(text,{x:X(x0)+1+shift,y:Y(line)+2.2,size:fitted,font,color:ink})
  }
  function date(value,slots,line,{size=9,short=false}={}) {
    if (!value) return
    const [year,month,day] = value.split('-')
    ;[day,month,short ? year.slice(2) : year].forEach((part,i)=>write(part,...slots[i],line,{size,center:true}))
  }
  function mark(x,y) {
    for (const [from,to] of [[[-5,0],[-1.5,4]],[[-1.5,4],[6,-6]]])
      page.drawLine({start:{x:X(x+from[0]),y:Y(y+from[1])},end:{x:X(x+to[0]),y:Y(y+to[1])},thickness:1.4,color:ink,lineCap:LineCapStyle.Round})
  }
  const amount = cents => b.currency+' '+(cents/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})

  // En las casillas angostas del plan se omiten los decimales cuando son cero.
  const short = cents => amount(cents).replace(/\.00$/,'')

  write(number,808,974,275,{font:bold,size:9})
  date(issuedOn,[[808,848],[863,899],[914,974]],305)

  write(b.name,165,514,471)
  write(f.identification,204,514,498)
  date(f.birth,[[177,209],[224,256],[270,320]],526)
  write(b.phone.replace(/^506(\d{4})(\d{4})$/,'+506 $1-$2'),110,258,554)
  write(b.email,389,514,554)
  write(f.address,114,514,581)

  const nights = Math.round((Date.parse(b.return_date)-Date.parse(b.departure))/86400000)
  write(b.destination,629,975,469)
  date(b.departure,[[658,690],[703,736],[750,799]],494)
  date(b.return_date,[[827,859],[873,906],[921,974]],494)
  write(nights+1,623,688,515,{center:true})
  write(nights,734,793,515,{center:true})
  if (packageTypes.includes(f.type)) mark([680,764][packageTypes.indexOf(f.type)],533)
  write(b.pax,694,975,564)
  write(f.airline,640,975,585)
  write(f.code,736,975,609)

  included.forEach((name,i)=>{ if (f.included.includes(name)) mark(60,includedRows[i]) })
  excluded.forEach((name,i)=>{ if (f.excluded.includes(name)) mark(376,excludedRows[i]) })
  if (f.includedOther) { mark(60,includedRows.at(-1)); write(f.includedOther,125,250,907) }
  if (f.excludedOther) { mark(376,excludedRows.at(-1)); write(f.excludedOther,443,559,865) }

  write(amount(f.perPerson || b.amount/b.pax),844,976,693)
  write(b.pax,804,912,717)
  write(amount(b.amount),805,976,742,{font:bold})
  paymentMethods.forEach((method,i)=>{ if (f.methods.includes(method)) mark(678,methodRows[i]) })

  const planDates = [[899,917],[927,945],[956,977]]
  planOf(payments).forEach((p,i)=>{
    write(short(p.amount),791,853,planRows[i],{size:7})
    date(p.date,planDates,planRows[i],{size:7,short:true})
  })
  const balance = b.amount-payments.reduce((sum,p)=>sum+p.amount,0)
  write(short(balance),791,853,planRows[5],{size:7})
  if (balance) date(b.due,planDates,planRows[5],{size:7,short:true})

  const observations = safe([f.notes,payments.length>5 ? 'El pago 5 agrupa los abonos desde el quinto.' : ''].filter(Boolean).join(' '))
  let size = 8.2, lines
  do {
    lines = ['']
    for (const word of observations.split(' ')) {
      const next = lines.at(-1) ? lines.at(-1)+' '+word : word
      if (lines.at(-1) && regular.widthOfTextAtSize(next,size)>918*scale) lines.push(word)
      else lines[lines.length-1] = next
    }
    size -= .3
  } while (lines.length>3 && size>4)
  lines.slice(0,3).forEach((line,i)=>write(line,52,974,[1157,1177,1197][i],{size:size+.3}))

  // La plantilla deja poco espacio sobre la línea de firma: se redibuja más abajo.
  for (const [x0,x1,label] of [[64,336,'Firma del cliente'],[392,654,'Por Moodchiliar Travels']]) {
    page.drawRectangle({x:X(x0-3),y:Y(1303),width:(x1-x0+6)*scale,height:45*scale,color:white})
    page.drawLine({start:{x:X(x0),y:Y(1288)},end:{x:X(x1),y:Y(1288)},thickness:.8,color:ink})
    page.drawText(label,{x:X(x0),y:Y(1302),size:7,font:bold,color:ink})
  }
  const clientDates = [[112,143],[157,188],[202,248]]
  write(b.name,122,336,1326)
  write(f.identification,152,336,1354)
  if (signature) {
    drawInk(signature.ink,64,336,1249,1287)
    date(new Intl.DateTimeFormat('en-CA',{timeZone:'America/Costa_Rica',dateStyle:'short'}).format(signature.signed),clientDates,1381)
    write('Firmado electrónicamente por el titular',180,336,1301,{size:5.5})
  }
  write(f.reception,392,654,1286,{font:script,size:20})
  write(f.reception,450,654,1326)
  if (f.reception) write('Recepción',445,654,1354)
  date(issuedOn,[[440,472],[486,518],[533,578]],1381)

  function drawInk(strokes,x0,x1,y0,y1) {
    const xs = strokes.flatMap(s=>s.filter((_,i)=>i%2===0)), ys = strokes.flatMap(s=>s.filter((_,i)=>i%2))
    const min = (values,start)=>values.reduce((a,v)=>Math.min(a,v),start), max = values=>values.reduce((a,v)=>Math.max(a,v),0)
    const minX = min(xs,900), minY = min(ys,400), w = Math.max(1,max(xs)-minX), h = Math.max(1,max(ys)-minY)
    const fit = Math.min((x1-x0)*scale/w,(y1-y0)*scale/h)
    for (const stroke of strokes) {
      const at = i => ({x:X(x0)+(stroke[i]-minX)*fit,y:Y(y0)-(stroke[i+1]-minY)*fit})
      if (stroke.length===2) page.drawCircle({...at(0),size:.5,color:ink})
      for (let i=2;i<stroke.length;i+=2)
        page.drawLine({start:at(i-2),end:at(i),thickness:.9,color:ink,lineCap:LineCapStyle.Round})
    }
  }

  // Contacto del pie con enlaces activos: WhatsApp, correo y página web.
  const links = [['https://wa.me/50660223495',1436,1460],['mailto:moodchiliartravels@gmail.com',1461,1484],['https://www.moodchiliartravels.com',1485,1510]]
  sheet.node.set(PDFName.of('Annots'),doc.context.obj(links.map(([url,y0,y1])=>doc.context.register(doc.context.obj({
    Type:'Annot',Subtype:'Link',Rect:[X(310),Y(y1),X(545),Y(y0)],Border:[0,0,0],
    A:{Type:'Action',S:'URI',URI:PDFString.of(url)}
  })))))
  return {bytes:await doc.save(),preview:page.html()}
}
