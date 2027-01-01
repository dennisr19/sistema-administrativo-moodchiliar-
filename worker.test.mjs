import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import module from 'node:module'
import { signingHost } from './agreements.mjs'
import { readFile } from 'node:fs/promises'

test('Firma pública aislada del panel y recuperación tras reiniciar el almacén',
  {skip:!module.registerHooks}, async t=>{
  const hooks=module.registerHooks({
    resolve(specifier,ctx,next) {
      if (specifier==='cloudflare:workers') return {shortCircuit:true,url:'data:text/javascript,export class DurableObject {}'}
      return next(specifier,ctx)
    }
  })
  t.after(()=>hooks.deregister())
  const {default:worker,MoodchiliarProfessionalStore:Store}=await import('./production-worker.mjs')
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  const storage={
    transactionSync(fn) {
      db.exec('BEGIN')
      try { const result=fn(); db.exec('COMMIT'); return result }
      catch(error) { db.exec('ROLLBACK'); throw error }
    },
    sql:{exec(sql,...params){
      if (sql.includes('CREATE TABLE')) return db.exec(sql)
      const rows=db.prepare(sql).all(...params)
      return {toArray:()=>rows,one:()=>rows[0]}
    }}
  }
  const env={SIGNING_HOST:signingHost,PROFESSIONAL_STORE:{getByName:()=>store},
    ACCESS_ISSUER:'https://test.cloudflareaccess.com',ACCESS_AUD:'test'}
  let store=new Store({storage},env)
  const admin='https://sistemamoodchiliar.com', client='https://'+signingHost
  env.ASSETS={fetch:async request=>{
    const path=new URL(typeof request==='string'?request:request.url).pathname
    if (path.startsWith('/terminos-ce246b20.')) return new Response(await readFile(new URL('./public'+path,import.meta.url)))
    return path==='/firma' ? new Response('firma') : new Response(null,{status:404})
  }}
  for (const path of ['/firma.html','/firma'])
    assert.equal(await (await worker.fetch(new Request(client+path),env)).text(),'firma')
  assert.equal((await worker.fetch(new Request(client+'/app.js'),env)).status,404)
  function post(origin,action,data) {
    return new Request(origin+'/api/'+action,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(data)})
  }
  const request=(action,data)=>worker.fetch(post(client,action,data),env)
  assert.equal((await worker.fetch(new Request(admin+'/api'),env)).status,403)
  assert.equal((await worker.fetch(new Request(client+'/api'),env)).status,404)
  for(const action of ['archive','agreement','booking','revoke','passports/1'])
    assert.equal((await request(action,{id:1})).status,404)
  const email='ana@example.invalid'
  const reservation=await store.fetch(post(admin,'booking',{new_client_name:'Ana Prueba',new_client_phone:'88888888',
    new_client_email:email,trip:'',new_destination:'Prueba',new_departure:'2030-01-01',new_return:'2030-01-08',
    new_capacity:10,pax:1,due:'2029-12-01',currency:'USD',amount:500}))
  assert.equal(reservation.status,200)
  const {bookings}=await (await store.fetch(new Request(admin+'/api'))).json()
  const input={id:1,email,revision:bookings[0].revision,template:'terminos-ce246b20',mode:'draft'}
  const {draft}=await (await store.fetch(post(admin,'agreement',input))).json()
  assert.deepEqual(draft.to,[email])
  const link=new URL(draft.text.split('\n').at(-1))
  assert.equal(link.origin,client)
  const token=link.hash.slice(1)
  const review=await (await request('review',{token})).json()
  assert.equal(review.pages.length,3)
  const ink=[Array.from({length:9000},(_,i)=>i%350)]
  const data={token,ink,signer:'Ana Prueba',accept:true}
  assert.equal((await request('sign',data)).status,400)
  data.template=review.template
  assert.equal((await request('sign',data)).status,200)
  store=new Store({storage},env)
  assert.equal((await request('sign',data)).status,400)
  const {agreement}=await (await store.fetch(post(admin,'archive',{id:1}))).json()
  assert.equal(agreement.booking,1)
  assert.deepEqual(agreement.pages,review.pages)
  assert.deepEqual(agreement.ink,ink)
  env.RESEND_API_KEY='test'
  env.AGREEMENT_FROM='reservas@example.invalid'
  const mail=t.mock.method(globalThis,'fetch',async()=>Response.json({id:'accepted'}))
  assert.equal((await store.fetch(post(admin,'agreement',input))).status,409)
  assert.equal(mail.mock.callCount(),0)
  const sent=await store.fetch(post(admin,'agreement',{...input,mode:'automatic'}))
  assert.deepEqual(await sent.json(),{ok:true})
  assert.equal(mail.mock.callCount(),1)
  const message=JSON.parse(mail.mock.calls[0].arguments[1].body)
  assert.deepEqual(message.to,[email])
  assert.equal(message.attachments.length,1)
  assert.equal(message.attachments[0].content.length,2134404)
  const nextToken=new URL(message.text.split('\n').at(-1)).hash.slice(1)
  const next=await (await request('review',{token:nextToken})).json()
  assert.equal(next.pages.length,3)
  assert.notEqual(next.id,review.id)
})
