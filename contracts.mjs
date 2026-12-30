import { createHash } from 'node:crypto'
import { included,excluded,packageTypes,contractNumber } from './public/contrato-campos.js'
import { sendMail } from './agreements.mjs'

export const contractSchema = `
CREATE TABLE IF NOT EXISTS client_contract_data (
  booking INTEGER PRIMARY KEY REFERENCES bookings(id), data TEXT NOT NULL, updated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS client_contracts (
  id INTEGER PRIMARY KEY AUTOINCREMENT, booking INTEGER NOT NULL REFERENCES bookings(id),
  email TEXT NOT NULL, created INTEGER NOT NULL, status TEXT NOT NULL, content TEXT NOT NULL
);
`
function check(ok,message) { if (!ok) throw new RangeError(message) }
const clean = (value,max) => String(value ?? '').trim().slice(0,max)

export function clientContracts({list,get,run,today,current,revision}) {
  const saved = id => {
    const row = get('SELECT data FROM client_contract_data WHERE booking=?',id)
    return row && JSON.parse(row.data)
  }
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
      perPerson:0,notes:'',reception:latest(rows,()=>true,'reception')
    }
  }
  // Lo que muestra el formulario de reserva.
  function formFields(bookings) {
    const found = sources()
    return bookings.map(b=>{
      const {identification,included,includedOther} = saved(b.id) || suggested(b,found)
      return {booking:b.id,client:b.client,trip:b.trip,identification,included,includedOther}
    })
  }
  function booking(value) {
    const b = Number.isSafeInteger(Number(value)) && current(Number(value))
    check(b,'Reserva no disponible.')
    return b
  }
  function compose(b) {
    const signed = get(`SELECT a.id AS agreement,a.signer,a.signed,s.ink FROM agreements a
      JOIN agreement_signatures s ON s.agreement=a.id
      WHERE a.booking=? AND a.signed IS NOT NULL AND a.revision=? ORDER BY a.signed DESC`,b.id,revision(b))
    const fields = saved(b.id) || suggested(b)
    const content = {
      issuedOn:today(),booking:b,fields,signature:signed ? {...signed,ink:JSON.parse(signed.ink)} : null,
      payments:list('SELECT booking,amount,date,method FROM payments ORDER BY date,id').filter(p=>p.booking===b.id)
    }
    const missing = [
      !/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(b.email) && 'correo del cliente',
      !fields.identification && 'cédula',
      !fields.included.length && !fields.includedOther && 'servicios incluidos'
    ].filter(Boolean)
    return {content,missing,stamp:createHash('sha256').update(JSON.stringify(content)).digest('hex')}
  }
  function view(input) {
    if (input.contract) {
      const row = get('SELECT id,content FROM client_contracts WHERE id=?',Number(input.contract))
      check(row,'Contrato no encontrado.')
      return {number:contractNumber(row.id),content:JSON.parse(row.content)}
    }
    const b = booking(input.id)
    return {...compose(b),contracts:list('SELECT id,booking,email,created,status FROM client_contracts ORDER BY id DESC')
      .filter(row=>row.booking===b.id)}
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
  // La cédula y los servicios incluidos llegan con el formulario de reserva.
  function saveFromBooking(id,input) {
    if (!input.contract_fields) return
    const b = booking(id)
    store(id,{
      ...(saved(id) || suggested(b)),identification:clean(input.identification,60),
      included:included.filter((_,i)=>input['included_'+i]),includedOther:clean(input.includedOther,60)
    })
  }
  function issue(input) {
    const b = booking(input.id), {content,missing,stamp} = compose(b)
    check(!missing.length,'Falta: '+missing.join(', ')+'.')
    check(input.stamp===stamp,'Los datos cambiaron. Revisa el contrato y vuelve a enviarlo.')
    const {lastInsertRowid} = run('INSERT INTO client_contracts(booking,email,created,status,content) VALUES(?,?,?,?,?)',
      b.id,b.email,Date.now(),'pending',JSON.stringify(content))
    return {id:Number(lastInsertRowid),number:contractNumber(lastInsertRowid),email:b.email,content}
  }
  const finish = (id,sent) => run('UPDATE client_contracts SET status=? WHERE id=?',sent ? 'sent' : 'failed',id)
  return {view,saveData,saveFromBooking,formFields,issue,finish}
}

export function deliverContract({email,number,content},env,attachment) {
  const {name,destination} = content.booking
  return sendMail(env,{
    to:[email],reply_to:'moodchiliartravels@gmail.com',
    subject:'Moodchiliar Travels · Contrato de viaje '+number,
    text:`Hola, ${name}.\n\nAdjuntamos tu contrato de viaje ${number} para ${destination}. Revisa los datos y consérvalo.\n\n`+
      'Si tienes alguna consulta, contáctanos:\nPágina web: https://www.moodchiliartravels.com\n'+
      'WhatsApp: +506 6022-3495 (https://wa.me/50660223495)\nCorreo: moodchiliartravels@gmail.com\n\nMoodchiliar Travels',
    attachments:[{filename:'Contrato-Moodchiliar-'+number+'.pdf',content:attachment}]
  })
}
