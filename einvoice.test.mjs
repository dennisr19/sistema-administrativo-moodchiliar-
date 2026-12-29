import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { schema } from './store.mjs'
import { einvoiceSchema,createEinvoices,buildVoucher,parseResponse,splitTax } from './einvoice.mjs'

const consecutive = '00100001010000000123', key = '5'.repeat(50)
const settings = {activity:'7911.0',cabys:'8555100000000',tax:'08',branch:1,terminal:1}
const input = {payment:1,id_type:'1',id_number:'1-1234-5678',name:'Ana Mora',email:'ana@example.com',detail:'Tour a Corcovado',cabys:'8555100000000',tax:'08'}
const build = (changes={},payment={amount:11300000,method:'SINPE Móvil'},currency='CRC') =>
  buildVoucher({payment,booking:{currency},input:{...input,...changes},settings,reference:'MC-1',account:'123',now:new Date('2026-12-29T03:00:00Z')}).payload
function setup(request,environment) {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys=ON;'+schema+einvoiceSchema)
  db.exec(`INSERT INTO clients VALUES(1,'Ana','50688888888','ana@example.com'); INSERT INTO trips VALUES(1,'Corcovado','2026-12-30','2026-12-31',5,'');
    INSERT INTO bookings VALUES(1,1,1,1,'CRC',11300000,'2026-12-30','',0); INSERT INTO payments VALUES(1,1,11300000,'2026-12-28','SINPE Móvil','123')`)
  const calls = []
  const service = createEinvoices({list:sql=>db.prepare(sql).all(),get:(sql,...p)=>db.prepare(sql).get(...p),run:(sql,...p)=>db.prepare(sql).run(...p),
    transaction:work=>work(),credentials:{account:'123',user:'usuario',password:'secreto'},environment,
    request:async(url,options={})=>{ const path = new URL(url).pathname.split('/').at(-1); calls.push({url,path,options}); return request(path,calls.length) }})
  service.handle('einvoice-settings',settings)
  return {service,calls,issue:()=>service.handle('einvoice',input)}
}
const issued = () => new Response(`{"Respuestas":[{"Codigo":0,"Consecutivo":"${consecutive}","ClaveNumerica":${key}}]}`)

test('arma la factura de servicio con el IVA separado y la actividad como decimal',()=>{
  const text = build(), doc = JSON.parse(text).Documentos[0]
  assert.match(text,/"CodigoActividad":7911\.0,/)
  assert.equal(doc.Encabezado.FechaFactura,'2026-12-28T21:00:00')
  assert.deepEqual(doc.Encabezado.MedioPagos,[{TipoMedioPago:'6',TotalMedioPago:113000}])
  assert.equal(doc.Encabezado.Receptor.Identificacion,'112345678')
  assert.deepEqual(doc.Totales,{TotalServGravado:100000,TotalGravado:100000,TotalVenta:100000,TotalDescuento:0,TotalVentaNeta:100000,TotalImpuesto:13000,TotalComprobante:113000})
  const exempt = JSON.parse(build({tax:'10'},{amount:5000,method:'Otro'},'USD')).Documentos[0]
  assert.equal(exempt.Encabezado.Moneda,2)
  assert.equal(exempt.Encabezado.MedioPagos[0].TipoMedioPago,'99')
  assert.deepEqual([exempt.Totales.TotalServExento,exempt.Totales.TotalExento,exempt.Totales.TotalImpuesto],[50,50,0])
})
test('los totales cuadran y difieren del abono en un céntimo como mucho',()=>{
  for (let amount=1; amount<=20000; amount++) {
    const {subtotal,tax,total} = splitTax(amount,13)
    assert.equal(tax,Math.round(subtotal*13/100))
    assert.equal(subtotal+tax,total)
    assert.ok(Math.abs(total-amount)<=1)
  }
})
test('valida identificación y correo',()=>{
  assert.throws(()=>build({id_number:'123'}),/9 dígitos/)
  assert.throws(()=>build({email:'peña@example.com'}),/correo/)
  assert.match(build({id_type:'10',id_number:'ab-12345'}),/"Identificacion":"AB12345"/)
})
test('conserva todos los dígitos de claves que llegan como número',()=>{
  assert.equal(parseResponse(`{"a":${key},"b":[${consecutive.replace(/^0+/,'1')}],"c":12}`).a,key)
})
test('emite en pruebas por defecto, no duplica y consulta Hacienda',async()=>{
  const {service,calls,issue} = setup(path=>path==='CargarDocumento' ? issued() : Response.json({Codigo:100}))
  const {einvoice} = await issue()
  assert.deepEqual([einvoice.status,einvoice.consecutive,einvoice.voucher_key],['pending',consecutive,key])
  assert.match(calls[0].url,/^https:\/\/pruebas\.gticr\.com\//)
  await assert.rejects(issue(),/ya tiene/)
  assert.equal((await service.handle('einvoice-refresh',{id:einvoice.id})).einvoice.status,'accepted')
  await service.handle('einvoice-resend',{id:einvoice.id})
  assert.match(calls.at(-1).url,/ReenviarCorreo.*pCorreo=ana%40example\.com/)
  assert.equal(JSON.stringify(service.snapshot()).includes('secreto'),false)
})
test('sin respuesta no reenvía: verifica, y solo descarta con confirmación',async()=>{
  let exists = false
  const {service,calls,issue} = setup(path=>{
    if (path==='CargarDocumento') throw new TypeError('red')
    return path==='ConsultaDocumento' ? Response.json(exists ? [{Estado:1,NumeroConsecutivo:consecutive}] : []) : Response.json({Codigo:101})
  },'production')
  const {einvoice:{id,status}} = await issue()
  assert.equal(status,'unconfirmed')
  assert.match(calls[0].url,/^https:\/\/www\.facturaelectronica\.cr\//)
  await assert.rejects(issue(),/ya tiene/)
  assert.equal((await service.handle('einvoice-verify',{id})).einvoice.status,'unconfirmed')
  await assert.rejects(service.handle('einvoice-discard',{id}),/Confirma/)
  exists = true
  assert.equal((await service.handle('einvoice-verify',{id})).einvoice.status,'pending')
  await assert.rejects(service.handle('einvoice-discard',{id,confirmed:'on'}),/sin confirmar/)
  assert.equal(calls.filter(call=>call.path==='CargarDocumento').length,1)
})
test('un error de datos muestra el motivo y permite emitir de nuevo',async()=>{
  const {issue} = setup((path,n)=>n===1 ? Response.json({Respuestas:[{Codigo:12,Detalle:'CABYS inválido'}]}) : issued())
  const {einvoice} = await issue()
  assert.deepEqual([einvoice.status,einvoice.message],['invalid','CABYS inválido'])
  assert.equal((await issue()).einvoice.status,'pending')
})
test('un rechazo de Hacienda muestra su motivo',async()=>{
  const {service,issue} = setup(path=>path==='CargarDocumento' ? issued() : Response.json({Codigo:102,Detalle:'Error -37'}))
  const {einvoice} = await issue()
  assert.deepEqual(Object.values((({status,message})=>({status,message}))((await service.handle('einvoice-refresh',{id:einvoice.id})).einvoice)),['rejected','Error -37'])
})
test('entrega PDF y XML aunque vengan en base64 o dentro de JSON',async()=>{
  const {service,issue} = setup(path=>path==='CargarDocumento' ? issued() : path==='ObtenerBytesPdfEmision' ?
    Response.json({Codigo:0,Datos:Buffer.from('%PDF-1.4 x').toString('base64')}) : new Response('<?xml version="1.0"?><a/>'))
  const {einvoice} = await issue()
  assert.match((await service.file(einvoice.id,'pdf')).content.toString(),/^%PDF-/)
  assert.match((await service.file(einvoice.id,'xml')).content.toString(),/^<\?xml/)
})
