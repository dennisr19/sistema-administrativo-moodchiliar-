import './pdf-lib.min.js'

export async function bookingPdf(booking,{client,trip,payments,passports,status,dateText,demo,receivedOn,selectedPayment,paidTotal,documentNumber,reservation,fields={},draft=false,logoBytes}) {
  const {PDFDocument,StandardFonts,rgb,PageSizes} = globalThis.PDFLib
  const doc = await PDFDocument.create()
  const receipt = Boolean(selectedPayment || paidTotal)
  const numbered = receipt || reservation
  const heading = selectedPayment ? 'Factura de pago' : paidTotal ? 'Factura de pago total' :
    reservation ? 'Factura de reservación' : 'Reserva #'+booking.id
  const folio = draft ? 'BORRADOR' : documentNumber
  const shownPayments = selectedPayment ? [selectedPayment] : payments
  const paid = selectedPayment ? payments.reduce((total,payment)=>total+payment.amount,0) : booking.paid
  const documentStatus = selectedPayment ? (paid===booking.amount ? 'Pagada' : 'Con abono') : status
  doc.setTitle('Moodchiliar Travels | '+heading+(numbered ? ' '+folio : ''))
  doc.setAuthor('Moodchiliar Travels')
  const logo = logoBytes ? await doc.embedJpg(logoBytes) : null
  const regular = await doc.embedFont(StandardFonts.Helvetica)
  const bold = await doc.embedFont(StandardFonts.HelveticaBold)
  const allowed = new Set(regular.getCharacterSet())
  const safe = value => Array.from(String(value ?? '').normalize('NFC'), character=>
    character === '\n' ? character : allowed.has(character.codePointAt(0)) ? character : '?').join('')
  const navy = rgb(.06,.17,.22), green = rgb(0,.45,.51), white = rgb(1,1,1), orange = rgb(.94,.32,.17)
  const [width,height] = PageSizes.A4
  const margin = 44, bodyWidth = width-2*margin
  const formatter = new Intl.NumberFormat('es-CR',{style:'currency',currency:booking.currency,currencyDisplay:'code'})
  const amount = cents=>formatter.format(cents/100)
  let page,y
  function draw(text,x,baseline,font=regular,size=11,color=navy) {
    page.drawText(safe(text),{x,y:baseline,font,size,color})
  }
  function addPage() {
    page = doc.addPage([width,height])
    page.drawRectangle({x:0,y:height-116,width,height:116,color:receipt ? white : navy})
    page.drawRectangle({x:0,y:height-8,width,height:8,color:orange})
    if (logo) {
      const size = logo.scaleToFit(165,49)
      page.drawImage(logo,{x:margin,y:height-62,width:size.width,height:size.height})
    } else draw('MOODCHILIAR TRAVELS',margin,height-37,bold,13,receipt ? green : white)
    draw(heading,margin,height-92,bold,27,receipt ? navy : white)
    if (numbered) draw(folio,width-margin-105,height-91,bold,11,receipt ? green : white)
    if (demo) draw('DEMOSTRACIÓN',width-margin-100,height-37,bold,10,receipt ? orange : white)
    y = height-145
  }
  function ensure(space) { if (y-space<55) addPage() }
  function paragraph(value) {
    for (const block of safe(value).split('\n')) {
      let line = ''
      for (const word of block.split(/ +/)) {
        const next = line ? line+' '+word : word
        if (regular.widthOfTextAtSize(next,11)<=bodyWidth) { line=next;continue }
        if (line) print(line)
        line = ''
        for (const character of word) {
          if (regular.widthOfTextAtSize(line+character,11)>bodyWidth) { print(line);line='' }
          line+=character
        }
      }
      print(line)
    }
    function print(line) { ensure(18);draw(line,margin,y);y-=16 }
  }
  function section(title) {
    ensure(49)
    y-=7
    draw(title,margin,y,bold,13,green)
    y-=7
    page.drawLine({start:{x:margin,y},end:{x:width-margin,y},thickness:.7,color:rgb(.86,.90,.94)})
    y-=18
  }

  addPage()
  if (numbered) {
    paragraph(folio+'   |   Reserva #'+booking.id+'   |   Emitido: '+dateText(receivedOn))
    paragraph((reservation ? 'Factura interna de reservación' : selectedPayment ? 'Comprobante del pago recibido' : 'Comprobante interno de pago total')+'   |   Moneda: '+booking.currency)
    section('Datos de la empresa')
    paragraph('Moodchiliar Travels · GUICA GROUP TRAVELS S.A.')
    paragraph('Cédula jurídica: 3-101-934087   |   Puntarenas, Costa Rica')
    paragraph('+506 6022-3495   |   moodchiliartravels@gmail.com')
  }
  section('Datos del titular')
  paragraph('Nombre: '+(fields.name || client?.name || booking.name))
  paragraph('WhatsApp: '+(fields.phone ?? (client?.phone || booking.phone || 'Sin registrar')))
  paragraph('Correo: '+(fields.email ?? (client?.email || 'Sin registrar')))
  if (fields.identification) paragraph('Identificación: '+fields.identification)
  if (fields.address) paragraph('Dirección: '+fields.address)
  section('Detalle de la reservación')
  if (fields.description) paragraph('Concepto: '+fields.description)
  paragraph('Destino: '+booking.destination)
  paragraph('Salida: '+dateText(booking.departure)+(trip?.return_date ? '   |   Regreso: '+dateText(trip.return_date) : ''))
  paragraph('Viajeros: '+booking.pax+'   |   Estado: '+documentStatus)
  if (!receipt && trip?.notes) paragraph('Itinerario: '+trip.notes)
  if (!numbered && booking.notes) paragraph('Notas: '+booking.notes)
  section(receipt ? 'Detalle del pago' : 'Pagos')
  ensure(58)
  page.drawRectangle({x:margin,y:y-39,width:bodyWidth,height:55,color:receipt ? rgb(.89,.95,.96) : navy})
  const summaries = [['Total de la reserva',amount(booking.amount)],['Abonado acumulado',amount(paid)],
    [selectedPayment ? 'Saldo tras el abono' : 'Saldo',booking.cancelled ? 'Cancelada' : amount(booking.amount-paid)]]
  summaries.forEach(([label,value],index)=>{
    const x = margin+11+index*bodyWidth/3
    draw(label,x,y,regular,10,receipt ? green : white)
    draw(value,x,y-21,bold,13,receipt ? navy : white)
  })
  y-=59
  paragraph('Fecha límite: '+dateText(booking.due))
  if (receipt) {
    ensure(48)
    page.drawRectangle({x:margin,y:y-23,width:bodyWidth,height:37,color:green})
    draw(selectedPayment ? 'MONTO DE ESTE PAGO' : 'TOTAL PAGADO',margin+11,y-8,bold,11,white)
    draw(amount(selectedPayment?.amount ?? paid),margin+bodyWidth*.53,y-8,bold,16,white)
    y-=43
  }
  for (const p of shownPayments) paragraph(dateText(p.date)+'   |   '+p.method+'   |   '+amount(p.amount)+(p.reference ? '   |   Ref. '+p.reference : ''))
  if (!payments.length) paragraph('Sin abonos registrados.')
  if (receipt) {
    section('Observaciones')
    const notes = fields.notes ?? booking.notes
    if (notes) paragraph(notes)
    paragraph('Documento de control interno. Sin validez como factura electrónica.')
  } else {
    section('Documentación')
    paragraph(passports.length ? 'Pasaportes registrados: '+passports.length : 'Sin pasaportes registrados.')
    for (const passport of passports) paragraph('Viajero: '+passport.traveler)
    if (reservation && fields.notes) paragraph('Observaciones: '+fields.notes)
    if (reservation) paragraph('Documento de control interno. Sin validez como factura electrónica.')
  }
  doc.getPages().forEach((current,index,pages)=>{
    current.drawText('Moodchiliar Travels · '+(index+1)+' / '+pages.length,{x:margin,y:29,font:regular,size:9,color:navy})
  })
  return doc.save()
}
