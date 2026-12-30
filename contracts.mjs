import { createHash,randomBytes } from 'node:crypto'
import { included,excluded,packageTypes,paymentMethods,contractNumber } from './public/contrato-campos.js'
import { validInk } from './public/trazo.js'
import { sendMail } from './agreements.mjs'

export const contractSchema = `
CREATE TABLE IF NOT EXISTS client_contract_data (
  booking INTEGER PRIMARY KEY REFERENCES bookings(id), data TEXT NOT NULL, updated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS client_contracts (
  id INTEGER PRIMARY KEY AUTOINCREMENT, booking INTEGER NOT NULL REFERENCES bookings(id),
  email TEXT NOT NULL, created INTEGER NOT NULL, status TEXT NOT NULL, content TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS client_contract_signatures (
  contract INTEGER PRIMARY KEY REFERENCES client_contracts(id), token_hash TEXT UNIQUE,
  revision TEXT NOT NULL, expires INTEGER NOT NULL, signer TEXT, signed INTEGER, ink TEXT
);
`
function check(ok,message) { if (!ok) throw new RangeError(message) }
const digest = text => createHash('sha256').update(text).digest('hex')
const clean = (value,max) => String(value ?? '').trim().slice(0,max)

export function clientContracts({list,get,run,today,current,revision}) {
  const saved = id => {
    const row = get('SELECT data FROM client_contract_data WHERE booking=?',id)
    return row && JSON.parse(row.data)
  }
  const paidWith = () => list('SELECT booking,method FROM payments')
  // Los métodos marcados en la reserva más los de sus abonos, en el orden de la plantilla.
  const methodsOf = (id,fields,paid) => paymentMethods.filter(name=>
    fields.methods?.includes(name) || paid.some(p=>p.booking===id && p.method===name))
  // El enlace deja de servir si cambian la reserva o los datos del contrato.
  const seal = b => digest(revision(b)+JSON.stringify(saved(b.id) || null))
  // Primer valor no vacío entre los contratos más recientes que cumplen la condición.
  const latest = (rows,matches,key,empty = '') =>
    rows.find(row=>matches(row) && row.data[key]?.length)?.data[key] || empty
  function sources() {
    const rows = list(`SELECT d.data,b.client,b.trip FROM client_contract_data d JOIN bookings b ON b.id=d.booking
      ORDER BY d.updated DESC,d.booking DESC`).map(row=>({...row,data:JSON.parse(row.data)}))
    const invoices = list('SELECT client,content FROM payment_documents ORDER BY id DESC')
      .map(row=>({client:row.client,data:JSON.parse(row.content).fields || {}}))
    return {rows,invoices}
  }
  // Sin datos propios, la reserva toma los del mismo cliente y los servicios de la misma salida.
  function suggested(b,{rows,invoices} = sources()) {
    const client = row=>row.client===b.client, trip = row=>row.trip===b.trip
    const person = key => latest(rows,client,key) || latest(invoices,client,key)
    return {
      identification:person('identification'),birth:latest(rows,client,'birth'),address:person('address'),
      type:latest(rows,trip,'type'),airline:latest(rows,trip,'airline'),code:'',
      included:latest(rows,trip,'included',[]),includedOther:latest(rows,trip,'includedOther'),
      excluded:latest(rows,trip,'excluded',[]),excludedOther:latest(rows,trip,'excludedOther'),
      methods:[],perPerson:0,notes:'',reception:latest(rows,()=>true,'reception')
    }
  }
  // Lo que muestra el formulario de reserva.
  function formFields(bookings) {
    const found = sources(), paid = paidWith()
    return bookings.map(b=>{
      const fields = saved(b.id) || suggested(b,found), {identification,included,includedOther} = fields
      return {booking:b.id,client:b.client,trip:b.trip,identification,included,includedOther,methods:methodsOf(b.id,fields,paid)}
    })
  }
  function booking(value) {
    const b = Number.isSafeInteger(Number(value)) && current(Number(value))
    check(b,'Reserva no disponible.')
    return b
  }
  function compose(b) {
    const data = saved(b.id) || suggested(b)
    const fields = {...data,methods:methodsOf(b.id,data,paidWith())}
    const content = {
      issuedOn:today(),booking:b,fields,signature:null,
      payments:list('SELECT booking,amount,date,method FROM payments ORDER BY date,id').filter(p=>p.booking===b.id)
    }
    const missing = [
      !/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(b.email) && 'correo del cliente',
      !fields.identification && 'cédula',
      !fields.included.length && !fields.includedOther && 'servicios incluidos',
      !fields.methods.length && 'forma de pago'
    ].filter(Boolean)
    return {content,missing,stamp:digest(JSON.stringify(content))}
  }
  function view(input) {
    if (input.contract) {
      const row = get('SELECT id,content FROM client_contracts WHERE id=?',Number(input.contract))
      check(row,'Contrato no encontrado.')
      const s = get('SELECT signer,signed,ink FROM client_contract_signatures WHERE contract=? AND signed IS NOT NULL',row.id)
      return {number:contractNumber(row.id),content:{...JSON.parse(row.content),signature:s ? {...s,ink:JSON.parse(s.ink)} : null}}
    }
    const b = booking(input.id), valid = seal(b)
    return {...compose(b),contracts:list(`SELECT c.id,c.booking,c.email,c.created,c.status,s.signer,s.signed,s.expires,s.revision,
      s.token_hash IS NOT NULL AS active FROM client_contracts c LEFT JOIN client_contract_signatures s ON s.contract=c.id
      ORDER BY c.id DESC`).filter(row=>row.booking===b.id)
      .map(({revision,...row})=>({...row,changed:revision!==valid}))}
  }
  function saveData(input) {
    const b = booking(input.id)
    const birth = clean(input.birth,10), perPerson = clean(input.perPerson,12)
    check(!birth || (/^\d{4}-\d{2}-\d{2}$/.test(birth) && Number.isFinite(Date.parse(birth)) &&
      new Date(birth).toISOString().slice(0,10)===birth && birth<=today()),'Fecha de nacimiento inválida.')
    check(!perPerson || /^\d{1,9}(\.\d{1,2})?$/.test(perPerson),'Ingresa el precio por persona con hasta dos decimales.')
    check(!input.type || packageTypes.includes(input.type),'Selecciona el tipo de paquete.')
    store(b.id,{
      ...(saved(b.id) || suggested(b)),birth,address:clean(input.address,200),
      type:clean(input.type,20),airline:clean(input.airline,100),code:clean(input.code,60),
      excluded:excluded.filter((_,i)=>input['excluded_'+i]),excludedOther:clean(input.excludedOther,60),
      perPerson:Math.round(Number(perPerson)*100),notes:clean(input.notes,400),reception:clean(input.reception,80)
    })
    return {}
  }
  function store(id,data) {
    run('DELETE FROM client_contract_data WHERE booking=?',id)
    run('INSERT INTO client_contract_data(booking,data,updated) VALUES(?,?,?)',id,JSON.stringify(data),Date.now())
  }
  // La cédula, los servicios incluidos y la forma de pago llegan con el formulario de reserva.
  function saveFromBooking(id,input) {
    if (!input.contract_fields) return
    const b = booking(id)
    store(id,{
      ...(saved(id) || suggested(b)),identification:clean(input.identification,60),
      included:included.filter((_,i)=>input['included_'+i]),includedOther:clean(input.includedOther,60),
      methods:paymentMethods.filter((_,i)=>input['method_'+i])
    })
  }
  function issue(input) {
    const b = booking(input.id), {content,missing,stamp} = compose(b)
    check(!missing.length,'Falta: '+missing.join(', ')+'.')
    check(input.stamp===stamp,'Los datos cambiaron. Revisa el contrato y vuelve a enviarlo.')
    const {lastInsertRowid} = run('INSERT INTO client_contracts(booking,email,created,status,content) VALUES(?,?,?,?,?)',
      b.id,b.email,Date.now(),'pending',JSON.stringify(content))
    store(b.id,content.fields)
    const token = randomBytes(32).toString('hex')
    run('INSERT INTO client_contract_signatures(contract,token_hash,revision,expires) VALUES(?,?,?,?)',
      Number(lastInsertRowid),digest(token),seal(b),Date.now()+7*86400000)
    return {token,id:Number(lastInsertRowid),number:contractNumber(lastInsertRowid),email:b.email,content}
  }
  // Al confirmarse un envío queda activo solo su enlace. Si falla, se anula el suyo.
  function finish(id,sent) {
    run('UPDATE client_contracts SET status=? WHERE id=?',sent ? 'sent' : 'failed',id)
    if (!sent) return revoke({id})
    run(`UPDATE client_contract_signatures SET token_hash=NULL WHERE signed IS NULL AND contract IN
      (SELECT id FROM client_contracts WHERE id<? AND booking=(SELECT booking FROM client_contracts WHERE id=?))`,id,id)
  }
  function revoke(input) {
    run('UPDATE client_contract_signatures SET token_hash=NULL WHERE contract=? AND signed IS NULL',Number(input.id))
    return {}
  }
  // Acceso público con el enlace personal: revisar o firmar el contrato tal como se envió.
  function access(action,input) {
    check(typeof input.token==='string' && /^[a-f0-9]{64}$/.test(input.token),'Enlace inválido.')
    const row = get(`SELECT s.contract,s.revision,s.expires,s.signed,c.booking,c.content FROM client_contract_signatures s
      JOIN client_contracts c ON c.id=s.contract WHERE s.token_hash=?`,digest(input.token))
    const b = row && current(row.booking)
    check(b && !row.signed && row.expires>Date.now() && row.revision===seal(b),
      'Enlace vencido, sustituido o ya firmado. Contacta a Moodchiliar Travels.')
    const content = JSON.parse(row.content), number = contractNumber(row.contract)
    if (action==='contractReview') return {number,content,expires:row.expires}
    const signer = typeof input.signer==='string' && input.signer.trim()
    check(input.accept===true && signer && signer.length<=300 &&
      signer.normalize().toLowerCase()===content.booking.name.normalize().toLowerCase(),
      'Escribe el nombre del titular tal como aparece en el contrato y acepta las condiciones.')
    check(validInk(input.ink),'Dibuja tu firma en el recuadro para continuar.')
    const signed = Date.now()
    run('UPDATE client_contract_signatures SET signer=?,signed=?,ink=?,token_hash=NULL WHERE contract=?',
      signer,signed,JSON.stringify(input.ink),row.contract)
    return {number,content:{...content,signature:{signer,signed,ink:input.ink}}}
  }
  return {view,saveData,saveFromBooking,formFields,issue,finish,revoke,access}
}

export function deliverContract({email,number,content,token},env,attachment) {
  const {name,destination} = content.booking
  return sendMail(env,{
    to:[email],reply_to:'moodchiliartravels@gmail.com',
    subject:'Moodchiliar Travels · Contrato de viaje '+number,
    text:`Hola, ${name}.\n\nAdjuntamos tu contrato de viaje ${number} para ${destination}. Revisa los datos.\n\n`+
      'Para firmarlo con el dedo desde tu celular, abre este enlace. Es personal, vence en 7 días y no debes compartirlo:\n'+
      'https://'+env.SIGNING_HOST+'/firma-contrato.html#'+token+'\n\n'+
      'Si tienes alguna consulta, contáctanos:\nPágina web: https://www.moodchiliartravels.com\n'+
      'WhatsApp: +506 6022-3495 (https://wa.me/50660223495)\nCorreo: moodchiliartravels@gmail.com\n\nMoodchiliar Travels',
    attachments:[{filename:'Contrato-Moodchiliar-'+number+'.pdf',content:attachment}]
  })
}
