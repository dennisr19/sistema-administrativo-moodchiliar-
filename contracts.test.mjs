import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import module from 'node:module'
import { readFile,writeFile } from 'node:fs/promises'

const ink = [[60,300,120,80,180,310,240,120,300,300],[330,200,420,170,520,240,700,150],[100,340,760,330]]

test('Contrato cliente: datos de la reserva, envío único y firma por correo',{skip:!module.registerHooks},async t=>{
  const hooks = module.registerHooks({resolve:(specifier,ctx,next)=>specifier==='cloudflare:workers'
    ? {shortCircuit:true,url:'data:text/javascript,export class DurableObject {}'} : next(specifier,ctx)})
  t.after(()=>hooks.deregister())
  const {MoodchiliarStore} = await import('./worker.mjs')
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec('PRAGMA foreign_keys=ON')
  const storage = {
    transactionSync(fn) { db.exec('BEGIN'); try { const r=fn(); db.exec('COMMIT'); return r } catch(e) { db.exec('ROLLBACK'); throw e } },
    sql:{exec(sql,...params) {
      if (sql.includes('CREATE TABLE')) return db.exec(sql)
      const rows = db.prepare(sql).all(...params)
      return {toArray:()=>rows,one:()=>rows[0]}
    }}
  }
  const env = {RESEND_API_KEY:'test',AGREEMENT_FROM:'reservas@example.invalid',SIGNING_HOST:'firma.sistemamoodchiliar.com',
    ASSETS:{fetch:async url=>new Response(await readFile(new URL('./public'+new URL(url).pathname,import.meta.url)))}}
  const store = new MoodchiliarStore({storage},env), origin = 'https://panel.invalid'
  const post = async (action,data) => {
    const response = await store.fetch(new Request(origin+'/api/'+action,{method:'POST',
      headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(data)}))
    return {status:response.status,...await response.json()}
  }
  const mail = t.mock.method(globalThis,'fetch',async()=>Response.json({id:'accepted'}))
  const base = {new_client_name:'María José Pérez Núñez',new_client_phone:'88887777',new_client_email:'maria@example.com',trip:'',
    new_destination:'San Andrés, Colombia',new_departure:'2030-03-10',new_return:'2030-03-15',new_capacity:20,
    pax:3,due:'2030-02-15',currency:'USD',amount:2550,notes:'Nota interna',
    initial_amount:500,initial_method:'SINPE Móvil',initial_date:'2026-01-05',initial_reference:'A1'}
  assert.equal((await post('booking',base)).status,200)
  await post('payment',{booking:1,amount:250,date:'2026-02-05',method:'Transferencia',reference:'B2'})
  await post('document',{kind:'reservation',target:1,fields:{name:'María',identification:'1-1111-1111',address:'Quepos, Puntarenas'}})

  let view = await post('contractView',{id:1})
  assert.equal(view.content.fields.identification,'1-1111-1111')
  assert.equal(view.content.fields.address,'Quepos, Puntarenas')
  assert.deepEqual([view.missing,view.content.fields.methods],[['servicios incluidos'],['Transferencia','SINPE Móvil']])
  assert.equal((await post('contractSend',{id:1,stamp:view.stamp})).status,400)

  const form = {id:1,birth:'1990-07-04',address:'Quepos, Puntarenas',type:'Grupal',airline:'Avianca',code:'XK92LM',
    excluded_1:'on',excluded_4:'on',notes:'Habitación triple con vista al mar.',
    reception:'Laura Gómez'}
  assert.equal((await post('contractData',{...form,birth:'2020-02-31'})).status,400)
  assert.equal((await post('contractData',form)).status,200)

  const linkToken = () => JSON.parse(mail.mock.calls.at(-1).arguments[1].body).text
    .match(/https:\/\/firma\.sistemamoodchiliar\.com\/firma-contrato\.html#([a-f0-9]{64})\n/)[1]
  view = await post('contractView',{id:1})
  assert.deepEqual(view.missing,['servicios incluidos'])
  const edit = {id:1,client:1,trip:1,pax:3,due:'2030-02-15',currency:'USD',amount:2550,notes:'Nota interna',contract_fields:'1',
    identification:'1-1111-1111',included_0:'on',included_3:'on',included_9:'on',includedOther:'Fotografías'}
  assert.equal((await post('booking',edit)).status,200)
  view = await post('contractView',{id:1})
  assert.deepEqual([view.missing,view.content.signature,view.content.fields.type,view.content.fields.reception],[[],null,'Grupal','Laura Gómez'])
  assert.ok(!JSON.stringify(view.content).includes('Nota interna'))

  await post('payment',{booking:1,amount:100,date:'2026-03-05',method:'Efectivo'})
  assert.match((await post('contractSend',{id:1,stamp:view.stamp})).error,/cambiaron/)
  view = await post('contractView',{id:1})
  const before = mail.mock.callCount()
  assert.deepEqual(await post('contractSend',{id:1,stamp:view.stamp}),{status:200,ok:true,number:'CV-000001',email:'maria@example.com'})
  assert.equal(mail.mock.callCount(),before+1)
  const message = JSON.parse(mail.mock.calls.at(-1).arguments[1].body)
  assert.deepEqual(message.to,['maria@example.com'])
  assert.match(message.text,/www\.moodchiliartravels\.com/)
  const pdf = Buffer.from(message.attachments[0].content,'base64')
  assert.equal(pdf.subarray(0,5).toString(),'%PDF-')
  if (process.env.CONTRACT_PDF) await writeFile(process.env.CONTRACT_PDF,pdf)

  // El cliente revisa y firma con su enlace, una sola vez.
  const token = linkToken()
  const review = await post('contractReview',{token})
  assert.deepEqual([review.number,review.content.signature,review.content.fields.methods],['CV-000001',null,['Transferencia','SINPE Móvil','Efectivo']])
  const signing = {token,signer:base.new_client_name,accept:true,ink}

  // Un envío fallido explica el motivo y no anula el enlace anterior.
  mail.mock.mockImplementation(async()=>Response.json({name:'validation_error'},{status:403}))
  view = await post('contractView',{id:1})
  const refused = await post('contractSend',{id:1,stamp:view.stamp})
  assert.equal(refused.status,502)
  assert.match(refused.error,/dominio verificado/)
  assert.equal((await post('contractReview',{token:linkToken()})).status,400)
  view = await post('contractView',{id:1})
  assert.deepEqual(view.contracts.map(row=>row.status),['failed','sent'])
  assert.equal((await post('contractView',{contract:1})).number,'CV-000001')
  mail.mock.mockImplementation(async()=>Response.json({id:'accepted'}))
  for (const bad of [{signer:'Otra persona'},{accept:false},{ink:[[1,1]]},{token:'0'.repeat(64)}])
    assert.equal((await post('contractSign',{...signing,...bad})).status,400)
  const signedCopy = await post('contractSign',signing)
  assert.deepEqual([signedCopy.status,signedCopy.content.signature.ink],[200,ink])
  assert.equal((await post('contractSign',signing)).status,400)
  assert.deepEqual((await post('contractView',{contract:1})).content.signature.ink,ink)
  view = await post('contractView',{id:1})
  assert.equal(view.contracts[1].signer,base.new_client_name)
  assert.ok(!JSON.stringify(view).includes('token'))
  const {contractPdf} = await import('./public/contrato-pdf.js'), {contractAssets} = await import('./public/contrato-campos.js')
  const assets = await contractAssets(path=>env.ASSETS.fetch(origin+path))
  const drawn = await contractPdf(signedCopy.content,{assets,number:'CV-000001'})
  // Sin texto en el SVG: el iPhone borraba el teléfono y el correo al convertirlos en enlaces.
  assert.ok(!drawn.preview.includes('<text') && !/NaN|undefined/.test(drawn.preview))
  const withoutContact = {...signedCopy.content,booking:{...signedCopy.content.booking,phone:'',email:''}}
  const shapes = html=>html.match(/<path /g).length
  assert.equal(shapes(drawn.preview)-shapes((await contractPdf(withoutContact,{assets,number:'CV-000001'})).preview),
    '+506 8888-7777'.length+'maria@example.com'.length)
  if (process.env.CONTRACT_PDF) await writeFile(process.env.CONTRACT_PDF+'.firmado.pdf',drawn.bytes)

  // Otra reserva de la misma salida reutiliza los servicios, sin datos personales ajenos.
  await post('booking',{...base,new_client_name:'Otro',new_client_email:'otro@example.com',trip:1,initial_amount:''})
  const {fields} = (await post('contractView',{id:2})).content
  assert.deepEqual([fields.included.length,fields.type,fields.reception,fields.identification,fields.birth,fields.notes],[3,'Grupal','Laura Gómez','','',''])

  // Una reserva nueva pide la forma de pago y se envía sin los demás datos.
  await post('booking',{...base,new_client_name:'Mínimo',new_client_email:'min@example.com',initial_amount:'',
    contract_fields:'1',identification:'2-2222-2222',included_1:'on'})
  assert.deepEqual((await post('contractView',{id:3})).missing,['forma de pago'])
  const third = {id:3,client:3,trip:2,pax:3,due:'2030-02-15',currency:'USD',amount:2550,notes:'',
    contract_fields:'1',identification:'2-2222-2222',included_1:'on',method_3:'on'}
  assert.equal((await post('booking',third)).status,200)
  view = await post('contractView',{id:3})
  assert.deepEqual([view.missing,view.content.fields.type,view.content.signature],[[],'',null])
  assert.equal((await post('contractSend',{id:3,stamp:view.stamp})).status,200)
  if (process.env.CONTRACT_PDF) await writeFile(process.env.CONTRACT_PDF+'.min.pdf',
    Buffer.from(JSON.parse(mail.mock.calls.at(-1).arguments[1].body).attachments[0].content,'base64'))

  // Cambiar los datos, anular o volver a enviar deja sin efecto el enlace anterior.
  const first = linkToken()
  await post('booking',{...third,identification:'3-3333-3333'})
  assert.equal((await post('contractReview',{token:first})).status,400)
  view = await post('contractView',{id:3})
  assert.equal(view.contracts[0].changed,true)
  await post('contractSend',{id:3,stamp:view.stamp})
  const second = linkToken()
  view = await post('contractView',{id:3})
  await post('contractSend',{id:3,stamp:view.stamp})
  assert.equal((await post('contractReview',{token:second})).status,400)
  const last = linkToken()
  assert.equal((await post('contractReview',{token:last})).status,200)
  await post('contractRevoke',{id:(await post('contractView',{id:3})).contracts[0].id})
  assert.equal((await post('contractReview',{token:last})).status,400)

  await post('booking',{id:1,client:1,trip:1,pax:2,due:'2030-02-15',currency:'USD',amount:1700,notes:''})
  view = await post('contractView',{id:1})
  assert.deepEqual(view.missing,[])
  assert.equal(view.contracts.at(-1).signer,base.new_client_name)

  assert.equal((await post('delete',{id:1,client:1,paid:85000})).status,400)
  assert.equal((await post('delete',{id:1,client:1,paid:85000,confirm:'1'})).status,200)
  assert.equal(db.prepare('SELECT (SELECT count(*) FROM client_contracts WHERE booking=1)+(SELECT count(*) FROM client_contract_data WHERE booking=1)+(SELECT count(*) FROM client_contract_signatures WHERE contract<3) n').get().n,0)
})
