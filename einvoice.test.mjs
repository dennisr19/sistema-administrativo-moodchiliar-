import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { schema } from './store.mjs'
import { einvoiceSchema,createEinvoices,buildVoucher } from './einvoice.mjs'

const input = {payment:1,id_type:'01',id_number:'1-1234-5678',name:'Ana Mora',email:'ana@example.com',detail:'Tour a Corcovado',
  activity:'7911.0',cabys:'1234567890123',tax:'08'}
function setup(request,environment) {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys=ON;'+schema+einvoiceSchema)
  db.exec(`INSERT INTO clients VALUES(1,'Ana','50688888888','ana@example.com'); INSERT INTO trips VALUES(1,'Corcovado','2026-12-30','2026-12-31',5,'');
    INSERT INTO bookings VALUES(1,1,1,1,'CRC',11300000,'2026-12-30','',0); INSERT INTO payments VALUES(1,1,11300000,'2026-12-28','SINPE Móvil','123')`)
  const calls = []
  const service = createEinvoices({list:sql=>db.prepare(sql).all(),get:(sql,...p)=>db.prepare(sql).get(...p),run:(sql,...p)=>db.prepare(sql).run(...p),
    transaction:work=>work(),token:'secreto',environment,request:async(url,options)=>{ calls.push({url,options}); return request(url,options,calls.length) }})
  return {service,calls}
}
const accepted = () => Response.json({data:{voucher_key:'5'.repeat(50),consecutive_number:'001',status:'pending'}},{status:202})

test('separa el IVA de un monto que ya lo incluye',()=>{
  const {body} = buildVoucher({payment:{amount:11300000,method:'SINPE Móvil'},booking:{currency:'CRC'},input,reference:'r',now:new Date('2026-12-29T03:00:00Z')})
  assert.equal(body.issued_at,'2026-12-28T21:00:00-06:00')
  assert.equal(body.payment_methods[0].tipo,'06')
  assert.equal(body.receiver.id_number,'112345678')
  const line = body.line_items[0]
  assert.deepEqual([line.sub_total,line.impuesto_neto,line.total_line_amount],['100000.00000','13000.00000','113000.00000'])
})
test('valida identificación, correo y tipo de cambio',()=>{
  const build = (changes,currency='CRC')=>()=>buildVoucher({payment:{amount:100,method:'Efectivo'},booking:{currency},input:{...input,...changes},reference:'r'})
  assert.throws(build({id_number:'123'}),/9 dígitos/)
  assert.throws(build({email:'peña@example.com'}),/correo/)
  assert.equal(build({id_type:'05',id_number:'ab-12345'})().body.receiver.id_number,'AB12345')
  assert.throws(build({},'USD'),/tipo de cambio/)
})
test('emite en pruebas por defecto, no duplica y actualiza el estado',async()=>{
  const {service,calls} = setup((url,options)=>options.method==='POST' ? accepted() : Response.json({data:{status:'accepted'}}))
  const {einvoice} = await service.handle('einvoice',input)
  assert.equal(einvoice.status,'pending')
  assert.match(calls[0].url,/\/sandbox\/vouchers$/)
  await assert.rejects(service.handle('einvoice',input),/ya tiene/)
  assert.equal((await service.handle('einvoice-refresh',{id:einvoice.id})).einvoice.status,'accepted')
  assert.equal(JSON.stringify(service.snapshot()).includes('secreto'),false)
})
test('un corte de red se reintenta con la misma llave y los mismos datos',async()=>{
  const {service,calls} = setup((url,options,n)=>{ if (n===1) throw new TypeError('red'); return options.method==='POST' ? accepted() : Response.json({data:[]}) },'production')
  const {einvoice} = await service.handle('einvoice',input)
  assert.equal(einvoice.status,'unconfirmed')
  await assert.rejects(service.handle('einvoice',input),/ya tiene/)
  assert.equal((await service.handle('einvoice-retry',{id:einvoice.id})).einvoice.status,'pending')
  assert.equal(calls[0].options.headers['Idempotency-Key'],calls[2].options.headers['Idempotency-Key'])
  assert.match(calls[1].url,/external_reference=/)
  assert.equal(calls[0].options.body,calls[2].options.body)
  assert.doesNotMatch(calls[1].url,/sandbox/)
})
test('un rechazo de datos muestra el motivo y permite emitir de nuevo',async()=>{
  const {service} = setup((url,options,n)=>n===1 ? Response.json({errors:{cabys_code:['CABYS inválido']}},{status:422}) : accepted())
  const {einvoice} = await service.handle('einvoice',input)
  assert.deepEqual([einvoice.status,einvoice.message],['invalid','CABYS inválido'])
  assert.equal((await service.handle('einvoice',input)).einvoice.status,'pending')
})
test('si la emisión sí se completó, el reintento la adopta sin emitir otra',async()=>{
  const {service,calls} = setup((url,options,n)=>{ if (n===1) throw new TypeError('red'); return Response.json({data:[{voucher_key:'7'.repeat(50),status:'accepted'}]}) })
  const {einvoice} = await service.handle('einvoice',input)
  assert.equal((await service.handle('einvoice-retry',{id:einvoice.id})).einvoice.status,'accepted')
  assert.equal(calls.filter(call=>call.options.method==='POST').length,1)
})
test('un error de envío se reenvía y nunca permite facturar dos veces',async()=>{
  const {service,calls} = setup((url,options)=>options.method!=='POST' ? Response.json({data:{status:'error'}}) : accepted())
  const {einvoice} = await service.handle('einvoice',input)
  assert.equal((await service.handle('einvoice-refresh',{id:einvoice.id})).einvoice.status,'error')
  await assert.rejects(service.handle('einvoice',input),/ya tiene/)
  assert.equal((await service.handle('einvoice-retry',{id:einvoice.id})).einvoice.status,'pending')
  assert.match(calls.at(-1).url,/\/resend$/)
})
test('una firma fallida queda como borrador y muestra qué revisar',async()=>{
  const {service} = setup((url,options)=>options.method==='POST' ? Response.json({message:'No se pudo firmar.',errors:{signature:['...'],code:['2002']}},{status:422}) :
    Response.json({data:[{voucher_key:'8'.repeat(50),status:'draft'}]}))
  const {einvoice} = await service.handle('einvoice',input)
  assert.equal(einvoice.status,'draft')
  await assert.rejects(service.handle('einvoice',input),/ya tiene/)
})
test('un rechazo de Hacienda muestra su motivo',async()=>{
  const {service} = setup((url,options)=>options.method==='POST' ? accepted() : Response.json({data:{status:'rejected',hacienda:{message:'Error -37'}}}))
  const {einvoice} = await service.handle('einvoice',input)
  assert.equal((await service.handle('einvoice-refresh',{id:einvoice.id})).einvoice.message,'Error -37')
})
