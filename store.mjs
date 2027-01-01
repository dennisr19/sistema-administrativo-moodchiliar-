import { Buffer } from 'node:buffer'
import { agreements,agreementSchema } from './agreements.mjs'
import { clientContracts,contractSchema } from './contracts.mjs'

export const schema = `
  ${agreementSchema}
  ${contractSchema}
  CREATE TABLE IF NOT EXISTS clients (id INTEGER PRIMARY KEY, name TEXT NOT NULL, phone TEXT NOT NULL, email TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS trips (id INTEGER PRIMARY KEY, destination TEXT NOT NULL, departure TEXT NOT NULL, return_date TEXT NOT NULL, capacity INTEGER NOT NULL, notes TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS bookings (id INTEGER PRIMARY KEY, client INTEGER NOT NULL REFERENCES clients(id), trip INTEGER NOT NULL REFERENCES trips(id), pax INTEGER NOT NULL, currency TEXT NOT NULL, amount INTEGER NOT NULL, due TEXT NOT NULL, notes TEXT NOT NULL, cancelled INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS passports (id INTEGER PRIMARY KEY, booking INTEGER NOT NULL REFERENCES bookings(id), traveler TEXT NOT NULL, filename TEXT NOT NULL, content BLOB NOT NULL);
  CREATE TABLE IF NOT EXISTS payments (id INTEGER PRIMARY KEY, booking INTEGER NOT NULL REFERENCES bookings(id), amount INTEGER NOT NULL, date TEXT NOT NULL, method TEXT NOT NULL, reference TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS payment_documents (id INTEGER PRIMARY KEY AUTOINCREMENT, document_key TEXT NOT NULL UNIQUE, client INTEGER NOT NULL REFERENCES clients(id), booking INTEGER NOT NULL REFERENCES bookings(id), kind TEXT NOT NULL, issued_on TEXT NOT NULL, currency TEXT NOT NULL, amount INTEGER NOT NULL, content TEXT NOT NULL);
`
const today = () => new Intl.DateTimeFormat('en-CA', {timeZone:'America/Costa_Rica', dateStyle:'short'}).format(new Date())

export function createStore({list,get,run}) {
  const contracts = agreements({get,run})
  const travel = clientContracts({list,get,run,today,current:contracts.current,revision:contracts.revision})
  function check(condition, message) { if (!condition) throw new RangeError(message) }
  const clean = (value, max = 300) => String(value ?? '').trim().slice(0, max)
  function required(value) { const v = clean(value); check(v, 'Completa los campos requeridos.'); return v }
  function date(value) {
    const v = required(value)
    const parsed = new Date(v + 'T00:00:00Z')
    check(/^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === v, 'Fecha inválida.')
    return v
  }
  function integer(value, max = 10000) {
    const n = Number(value)
    check(Number.isInteger(n) && n > 0 && n <= max, 'Número fuera de rango.')
    return n
  }
  const recordId = value => integer(value, Number.MAX_SAFE_INTEGER)
  function cents(value) {
    const v = String(value)
    check(/^\d{1,9}(\.\d{1,2})?$/.test(v), 'Ingresa un monto con hasta dos decimales.')
    return integer(Math.round(Number(v) * 100), 99_999_999_999)
  }
  const bookings = () => list(`SELECT b.*, c.name, c.phone, c.email, t.destination, t.departure, t.return_date,
    COALESCE((SELECT SUM(amount) FROM payments WHERE booking=b.id), 0) AS paid
    FROM bookings b JOIN clients c ON c.id=b.client JOIN trips t ON t.id=b.trip ORDER BY b.due,b.id`)
  const electronicMethods = new Set(['SINPE Móvil','Transferencia','Tarjeta'])
  const paymentMethods = ['SINPE Móvil','Transferencia','Tarjeta','Efectivo','Otro']
  function addPayment(booking, amount, available, paidOn, method, reference) {
    check(amount <= available, 'El abono debe ser menor o igual al saldo disponible.')
    check(paidOn <= today(), 'La fecha del abono no puede ser futura.')
    check(paymentMethods.includes(method), 'Selecciona un método de pago válido.')
    const receipt = clean(reference)
    if (electronicMethods.has(method)) check(receipt, 'Ingresa la referencia del pago electrónico.')
    if (receipt) {
      const existing = get('SELECT id FROM payments WHERE booking=? AND method=? AND lower(reference)=lower(?)',booking,method,receipt)
      check(!existing, 'Ya existe un abono con esa referencia y método en esta reserva.')
    }
    run('INSERT INTO payments(booking,amount,date,method,reference) VALUES(?,?,?,?,?)', booking, amount, paidOn, method, receipt)
  }
  function addPassport(booking, passport) {
    if (!passport) return
    const encoded = requiredFile(passport.content)
    const content = Buffer.from(encoded, 'base64')
    const pdf = content.subarray(0,5).toString() === '%PDF-'
    const jpeg = content.subarray(0,3).equals(Buffer.from([255,216,255]))
    const png = content.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
    check(content.length <= 5 * 1024 * 1024 && (pdf || jpeg || png), 'El pasaporte debe ser PDF, JPG o PNG de hasta 5 MB.')
    const filename = 'pasaporte.' + (pdf ? 'pdf' : jpeg ? 'jpg' : 'png')
    run('INSERT INTO passports(booking,traveler,filename,content) VALUES(?,?,?,?)', booking, required(passport.traveler), filename, content)
  }
  function requiredFile(value) {
    check(typeof value === 'string' && value.length <= 6990508 && /^[A-Za-z0-9+/]+={0,2}$/.test(value), 'Archivo inválido o mayor a 5 MB.')
    return value
  }
  function saveClient(name, rawPhone, email, id) {
    const phone = required(rawPhone).replace(/[^\d]/g,'')
    check(phone.length >= 8 && phone.length <= 15, 'Ingresa un teléfono válido.')
    const fields = [required(name),phone.length === 8 ? '506' + phone : phone,clean(email)]
    if (id) {
      check(get('SELECT id FROM clients WHERE id=?',id), 'Cliente no encontrado.')
      return run('UPDATE clients SET name=?,phone=?,email=? WHERE id=?', ...fields,id)
    }
    return run('INSERT INTO clients(name,phone,email) VALUES(?,?,?)', ...fields)
  }
  function issueDocument(data) {
    if (data.id) {
      const existing = get('SELECT id,content FROM payment_documents WHERE id=?',recordId(data.id))
      check(existing,'Comprobante no encontrado.')
      return {document:{id:existing.id,...JSON.parse(existing.content)}}
    }
    const isReceipt = data.kind==='receipt'
    const reservation = data.kind==='reservation'
    check(isReceipt || reservation,'Tipo de comprobante inválido.')
    const target = recordId(data.target)
    const payment = isReceipt ? get('SELECT * FROM payments WHERE id=?',target) : null
    check(!isReceipt || payment,'Abono no encontrado.')
    const booking = bookings().find(item=>item.id===(isReceipt ? payment.booking : target))
    check(booking && !booking.cancelled,'Reserva no disponible.')
    const history = list('SELECT * FROM payments ORDER BY date,id').filter(item=>item.booking===booking.id)
    const payments = isReceipt ? history.slice(0,history.findIndex(item=>item.id===payment.id)+1) : history
    const source = isReceipt ? 'receipt:'+payment.id : 'reservation:'+booking.id
    const revision = data.revision ? recordId(data.revision) : null
    if (revision) {
      const previous = get('SELECT document_key FROM payment_documents WHERE id=?',revision)
      check(previous && previous.document_key.split(':revision:')[0]===source,'La factura original no corresponde a este registro.')
    }
    const key = revision ? source+':revision:'+revision : source
    const existing = get('SELECT id,content FROM payment_documents WHERE document_key=?',key)
    if (existing) return {document:{id:existing.id,...JSON.parse(existing.content)}}
    const issuedOn = today()
    const input = data.fields || {}
    const fields = {
      name:clean(input.name,150), identification:clean(input.identification,60),
      phone:clean(input.phone,40), email:clean(input.email,150), address:clean(input.address,300),
      description:clean(input.description,300), notes:clean(input.notes,600)
    }
    const content = {
      booking,client:get('SELECT * FROM clients WHERE id=?',booking.client),
      trip:get('SELECT * FROM trips WHERE id=?',booking.trip),
      payments,selectedPayment:payment,reservation,issuedOn,fields,revision,
      passports:reservation ? list('SELECT booking,traveler FROM passports').filter(item=>item.booking===booking.id) : []
    }
    const result = run('INSERT INTO payment_documents(document_key,client,booking,kind,issued_on,currency,amount,content) VALUES(?,?,?,?,?,?,?,?)',
      key,booking.client,booking.id,data.kind,issuedOn,booking.currency,isReceipt ? payment.amount : booking.amount,JSON.stringify(content))
    return {document:{id:Number(result.lastInsertRowid),...content}}
  }
  function deleteBooking(data) {
    const id = recordId(data.id)
    const booking = bookings().find(b=>b.id===id)
    check(booking, 'La reserva ya no existe. Recarga la página.')
    check(booking.client===Number(data.client) && booking.paid===Number(data.paid), 'La reserva cambió. Recarga la página antes de eliminarla.')
    const hasHistory = booking.paid > 0 || get('SELECT id FROM payment_documents WHERE booking=?',id) ||
      get('SELECT id FROM agreements WHERE booking=? AND signed IS NOT NULL',id) ||
      get("SELECT id FROM client_contracts WHERE booking=? AND status<>'failed'",id)
    check(!hasHistory || clean(data.confirm)===String(id), 'Escribe el número de la reserva para confirmar.')
    for (const table of ['agreement_templates','agreement_signatures']) {
      run('DELETE FROM '+table+' WHERE agreement IN (SELECT id FROM agreements WHERE booking=?)',id)
    }
    run('DELETE FROM client_contract_signatures WHERE contract IN (SELECT id FROM client_contracts WHERE booking=?)',id)
    for (const table of ['client_contracts','client_contract_data','agreements','payment_documents','payments','passports']) run('DELETE FROM '+table+' WHERE booking=?',id)
    run('DELETE FROM bookings WHERE id=?',id)
    return {deleted:id}
  }
  function save(action, data) {
    if (action === 'delete') return deleteBooking(data)
    if (action === 'contractView') return travel.view(data)
    if (action === 'contractData') return travel.saveData(data)
    if (action === 'contractSend') return travel.issue(data)
    if (action === 'contractRevoke') return travel.revoke(data)
    if (['contractReview','contractSign'].includes(action)) return travel.access(action,data)
    if (action==='agreement') return contracts.issue(data)
    if (action==='review' || action==='sign') return contracts.access(action,data)
    if (action==='revoke') {
      run('UPDATE agreements SET token_hash=NULL WHERE id=? AND signed IS NULL',recordId(data.id))
      return {}
    }
    if (action==='archive') {
      const agreement=get(`SELECT a.id,a.booking,a.document,a.email,a.created,a.signer,a.signed,s.ink,t.template
        FROM agreements a LEFT JOIN agreement_signatures s ON s.agreement=a.id
        LEFT JOIN agreement_templates t ON t.agreement=a.id WHERE a.id=?`,recordId(data.id))
      if (agreement?.ink) agreement.ink=JSON.parse(agreement.ink)
      return {agreement}
    }
    if (action === 'document') return issueDocument(data)
    const id = data.id ? recordId(data.id) : null
    if (action === 'client') {
      saveClient(data.name,data.phone,data.email,id)
    } else if (action === 'trip') {
      const departure = date(data.departure), back = date(data.return_date), capacity = integer(data.capacity)
      check(back >= departure, 'El regreso debe ser el día de la salida o posterior.')
      const booked = get('SELECT COALESCE(SUM(pax),0) AS n, MAX(due) AS latest FROM bookings WHERE trip=? AND cancelled=0', id)
      check(capacity >= booked.n, 'El cupo es menor que los espacios reservados.')
      check(!booked.latest || departure >= booked.latest, 'La salida queda antes de un vencimiento registrado.')
      const fields = [required(data.destination), departure, back, capacity, clean(data.notes)]
      if (id) {
        check(get('SELECT id FROM trips WHERE id=?',id), 'Salida no encontrada.')
        run('UPDATE trips SET destination=?,departure=?,return_date=?,capacity=?,notes=? WHERE id=?', ...fields, id)
      }
      else run('INSERT INTO trips(destination,departure,return_date,capacity,notes) VALUES(?,?,?,?,?)', ...fields)
    } else if (action === 'booking') {
      const client = !id && !data.client
        ? Number(saveClient(data.new_client_name,data.new_client_phone,data.new_client_email).lastInsertRowid)
        : recordId(data.client)
      let trip
      if (!id && data.trip === '') {
        const departure = date(data.new_departure), back = date(data.new_return)
        check(back >= departure, 'El regreso debe ser el día de la salida o posterior.')
        const result = run('INSERT INTO trips(destination,departure,return_date,capacity,notes) VALUES(?,?,?,?,?)',
          required(data.new_destination),departure,back,integer(data.new_capacity),'')
        trip = Number(result.lastInsertRowid)
      } else trip = recordId(data.trip)
      const pax = integer(data.pax), due = date(data.due)
      const amount = cents(data.amount)
      const departure = get('SELECT * FROM trips WHERE id=?', trip)
      check(departure && get('SELECT id FROM clients WHERE id=?', client), 'Selecciona un cliente y una salida.')
      check(due <= departure.departure, 'El saldo debe vencer a más tardar el día de salida.')
      check(['CRC','USD'].includes(data.currency), 'Moneda inválida.')
      const current = bookings().find(b => b.id === id)
      check(!id || (current && !current.cancelled), 'Reserva no disponible.')
      check(!current?.paid || (current.currency === data.currency && current.client === client && amount >= current.paid),
        'Una reserva con abonos debe conservar cliente y moneda, y cubrir el monto recibido.')
      const booked = get('SELECT COALESCE(SUM(pax),0) AS n FROM bookings WHERE trip=? AND cancelled=0 AND id<>?', trip, id ?? 0).n
      check(booked + pax <= departure.capacity, 'Esta salida no tiene suficientes cupos.')
      const fields = [client, trip, pax, data.currency, amount, due, clean(data.notes)]
      if (id) run('UPDATE bookings SET client=?,trip=?,pax=?,currency=?,amount=?,due=?,notes=? WHERE id=?', ...fields, id)
      const bookingId = id || Number(run('INSERT INTO bookings(client,trip,pax,currency,amount,due,notes) VALUES(?,?,?,?,?,?,?)', ...fields).lastInsertRowid)
      if (!id && data.initial_amount && Number(data.initial_amount) !== 0) {
        addPayment(bookingId,cents(data.initial_amount),amount,date(data.initial_date),data.initial_method,data.initial_reference)
      }
      addPassport(bookingId,data.passport)
      travel.saveFromBooking(bookingId,data)
      return {bookingId, reportMonth:departure.departure.slice(0,7)}
    } else if (action === 'payment') {
      const booking = bookings().find(b => b.id === recordId(data.booking))
      const amount = cents(data.amount), paidOn = date(data.date)
      check(booking && !booking.cancelled, 'Reserva no disponible.')
      addPayment(booking.id,amount,booking.amount-booking.paid,paidOn,data.method,data.reference)
    } else if (action === 'cancel') {
      const booking = bookings().find(b => b.id === id)
      check(booking && !booking.cancelled && !booking.paid, 'Solo puedes cancelar reservas activas sin abonos.')
      run('UPDATE bookings SET cancelled=1 WHERE id=?', id)
    } else throw new RangeError('Acción inválida.')
  }
  function snapshot() {
    return {
      contractFields:travel.formFields(bookings()),
      today:today(),
      clients:list('SELECT * FROM clients ORDER BY name'),
      trips:list('SELECT * FROM trips ORDER BY departure'),
      bookings:bookings().map(b=>({...b,revision:contracts.revision(b)})),
      agreements:list('SELECT id,booking,created,expires,signer,signed,revision,token_hash IS NOT NULL AS active FROM agreements ORDER BY id DESC'),
      contracts:list("SELECT id,booking FROM client_contracts WHERE status<>'failed'"),
      passports:list('SELECT id,booking,traveler,filename FROM passports ORDER BY id'),
      payments:list('SELECT * FROM payments ORDER BY date DESC,id DESC'),
      documents:list('SELECT id,client,booking,kind,issued_on,currency,amount,document_key AS source FROM payment_documents ORDER BY id DESC')
    }
  }
  function passport(id) { return get('SELECT filename,content FROM passports WHERE id=?',id) }
  return {save,snapshot,passport,revokeToken:contracts.revokeToken,finishContract:travel.finish}
}
