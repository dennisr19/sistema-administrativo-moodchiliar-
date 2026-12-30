import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { createStore,schema } from './store.mjs'
import { deliver } from './agreements.mjs'
import { signaturePad,inkSvg } from './public/trazo.js'

test('Trazo táctil en varias orientaciones, segundo dedo y correcciones',t=>{
  const paths=[]
  const svg={
    setPointerCapture(id) { assert.equal(id,1) },
    getBoundingClientRect:()=>({left:10,top:20,width:360,height:160}),
    append(el) { paths.push(el) },
    get lastElementChild() { return paths.at(-1) }
  }
  globalThis.document={createElementNS:()=>({
    setAttribute(key,value) { this[key]=value },
    remove() { paths.pop() }
  })}
  t.after(()=>{ delete globalThis.document })
  const clear={},undo={},feedback={style:{},offsetHeight:0}
  const pad=signaturePad(svg,clear,undo,feedback)
  const finger={button:0,pointerType:'touch',pointerId:1,clientX:30,clientY:40}
  svg.onpointerdown(finger)
  svg.onpointerdown({...finger,pointerId:2})
  svg.onpointermove({...finger,pointerId:2,clientX:300})
  svg.onpointermove({...finger,clientX:110})
  svg.onpointerup({...finger,type:'pointerup',clientX:130})
  assert.deepEqual(pad.read(),[[50,50,250,50,300,50]])
  const first=inkSvg(pad.read())
  assert.ok(first.includes(paths[0].d))
  svg.getBoundingClientRect=()=>({left:10,top:20,width:720,height:320})
  svg.onpointerdown(finger)
  svg.onpointerup({...finger,type:'pointerup',clientX:210})
  assert.deepEqual(pad.read()[1],[25,25,250,25])
  undo.onclick()
  assert.equal(inkSvg(pad.read()),first)
  clear.onclick()
  assert.equal(pad.read(),null)
  assert.equal(paths.length,0)
})

function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec(schema)
  db.exec(schema)
  const {save,snapshot,revokeToken} = createStore({
    get:(sql,...args)=>db.prepare(sql).get(...args),
    list:sql=>db.prepare(sql).all(),
    run:(sql,...args)=>db.prepare(sql).run(...args)
  })
  const email='test@example.invalid'
  save('booking',{new_client_name:'María Pérez',new_client_phone:'88888888',new_client_email:email,
    trip:'',new_destination:'Prueba',new_departure:'2030-01-01',new_return:'2030-01-08',
    new_capacity:10,pax:1,due:'2029-12-01',currency:'USD',amount:500,notes:'privado'})
  const input={id:1,email,revision:snapshot().bookings[0].revision,terms:'Condición de prueba'}
  const issue = ()=>save('agreement',input)
  return {db,save,snapshot,issue,input,revokeToken}
}
test('Firma única, consentimiento explícito y copia estable',t=>{
  const {db,save,snapshot,issue}=fixture(t)
  const {token}=issue()
  const data={token,signer:'María Pérez',accept:true,ink:[[12,23,67,126,102,13],[10,90,130,92]]}
  const {document}=save('review',data)
  assert.match(document,/Condición de prueba/)
  assert.doesNotMatch(document,/privado|88888888|@/)
  assert.ok(!JSON.stringify(snapshot()).includes(token))
  assert.throws(()=>save('sign',{...data,accept:'true'}))
  assert.throws(()=>save('sign',{...data,signer:'Otro'}))
  for (const ink of [undefined,[],[[1,1]],[[1,1,1,1]],[[0,0,901,25]],[[0,0,'50',50]],[[1,2,3]],[[0,0,20,401]], [Array(12002).fill(5)]])
    assert.throws(()=>save('sign',{...data,ink}),/firma/)
  const receipt=save('sign',data)
  assert.equal(receipt.document,document)
  assert.deepEqual(receipt.ink,data.ink)
  assert.ok(!JSON.stringify(snapshot()).includes('"ink"'))
  assert.throws(()=>save('sign',data))
  assert.throws(()=>save('review',data))
  db.exec('UPDATE bookings SET amount=123')
  const copy=save('archive',{id:1}).agreement
  assert.equal(copy.document,document)
  assert.equal(copy.signer,data.signer)
  assert.equal(copy.booking,1)
  assert.deepEqual(copy.ink,data.ink)
  assert.ok(copy.signed)
})
test('Sustitución, anulación, caducidad, cambios y cancelación',t=>{
  const {db,save,issue,input,revokeToken}=fixture(t)
  const first=issue(), second=issue()
  assert.throws(()=>save('review',first))
  save('revoke',{id:2})
  assert.throws(()=>save('review',second))
  const third=issue()
  db.exec('UPDATE agreements SET expires=0')
  assert.throws(()=>save('review',third))
  const failed=issue()
  revokeToken(failed.token)
  assert.throws(()=>save('review',failed))
  const last=issue()
  assert.throws(()=>save('agreement',{...input,email:'otro@example.invalid'}))
  assert.throws(()=>save('agreement',{...input,terms:' '}))
  db.exec('UPDATE bookings SET pax=2')
  assert.throws(()=>save('review',last))
  assert.throws(issue)
  db.exec('UPDATE bookings SET pax=1,cancelled=1')
  assert.throws(()=>save('review',last))
})
test('Correo simulado con enlace personal y manejo de fallos',async t=>{
  const {issue}=fixture(t)
  const invitation=issue()
  const env={RESEND_API_KEY:'test',AGREEMENT_FROM:'test@example.invalid'}
  const mock=t.mock.method(globalThis,'fetch',async()=>Response.json({id:'ok'}))
  assert.equal(await deliver(invitation,env),'')
  const message=JSON.parse(mock.mock.calls[0].arguments[1].body)
  assert.deepEqual(message.to,[invitation.email])
  const pdf=await import('node:fs/promises').then(fs=>fs.readFile(new URL('./public/terminos-ce246b20.pdf',import.meta.url)))
  const withPdf={...invitation,template:'terminos-ce246b20'}
  assert.match(await deliver(withPdf,env),/No se confirmó/)
  assert.equal(await deliver(withPdf,env,pdf.toString('base64')),'')
  const sent=JSON.parse(mock.mock.calls[1].arguments[1].body)
  assert.deepEqual(Buffer.from(sent.attachments[0].content,'base64'),pdf)
  assert.ok(sent.text.includes(invitation.token))
  assert.ok(message.text.endsWith('https://firma.sistemamoodchiliar.com/firma.html#'+invitation.token))
  mock.mock.mockImplementation(async()=>new Response(null,{status:500}))
  assert.match(await deliver(invitation,env),/No se confirmó/)
  mock.mock.mockImplementation(async()=>Response.json({name:'daily_quota_exceeded'},{status:429}))
  assert.match(await deliver(invitation,env),/límite de envíos/)
})
test('Eliminar una reserva con acuerdo firmado exige confirmar y conserva las demás',t=>{
  const {db,save,snapshot,issue}=fixture(t)
  db.exec('PRAGMA foreign_keys=ON')
  save('booking',{client:1,trip:1,pax:1,due:'2029-12-01',currency:'USD',amount:300,notes:''})
  const other=snapshot().bookings.find(b=>b.id===2)
  save('agreement',{id:2,email:other.email,revision:other.revision,terms:'Otra'})
  const {token}=issue()
  save('sign',{token,signer:'María Pérez',accept:true,ink:[[12,23,67,126,102,13]]})
  issue()
  const input={id:1,client:1,paid:0}
  assert.throws(()=>save('delete',input),/número/)
  assert.throws(()=>save('delete',{...input,paid:5,confirm:'1'}),/cambió/)
  assert.deepEqual(save('delete',{...input,confirm:'1'}),{deleted:1})
  const {bookings,agreements,clients,trips}=snapshot()
  assert.deepEqual(bookings.map(b=>b.id),[2])
  assert.deepEqual(agreements.map(a=>a.booking),[2])
  assert.equal(clients.length+trips.length,2)
  assert.equal(db.prepare('SELECT count(*) n FROM agreement_signatures').get().n,0)
  assert.deepEqual(save('delete',{...input,id:2}),{deleted:2})
})
