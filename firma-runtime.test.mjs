import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtemp,rm,readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const require = createRequire(import.meta.url)
test('Cloudflare local: firma concurrente, aislamiento y persistencia en disco',
  {skip:process.env.MOOD_RUNTIME_TEST!=='1'}, async t=>{
  const {Miniflare,convertV4MiniflareOptions}=require('miniflare')
  const {build}=require('esbuild')
  const config=JSON.parse(await readFile(new URL('./wrangler.production.jsonc',import.meta.url),'utf8'))
  const bundle=await build({entryPoints:[config.main],format:'esm',platform:'node',bundle:true,
    external:['cloudflare:workers'],write:false})
  const directory=await mkdtemp(join(tmpdir(),'mood-firma-'))
  const options={
    cf:false,host:'127.0.0.1',
    serviceBindings:{ASSETS:async request=>{
      const path=new URL(request.url).pathname
      if (!/^\/terminos-ce246b20\.(pdf|json)$/.test(path)) return new Response(null,{status:404})
      return new Response(await readFile(new URL('./public'+path,import.meta.url)))
    }},
    modules:true,script:bundle.outputFiles[0].text,compatibilityDate:config.compatibility_date,
    compatibilityFlags:config.compatibility_flags,bindings:config.vars,
    durableObjects:{PROFESSIONAL_STORE:{className:config.durable_objects.bindings[0].class_name,useSQLite:true}},
    durableObjectsPersist:directory
  }
  const start=()=>new Miniflare(convertV4MiniflareOptions
    ? {...convertV4MiniflareOptions(options),resourcePersistencePath:directory} : options)
  let mf=start()
  t.after(async()=>{
    await mf.dispose()
    await rm(directory,{recursive:true,force:true})
  })
  const admin='https://sistemamoodchiliar.com',client='https://'+config.vars.SIGNING_HOST
  async function internal(path,body) {
    const ns=await mf.getDurableObjectNamespace('PROFESSIONAL_STORE')
    const stub=ns.get(ns.idFromName('professional'))
    const local=(await mf.ready).origin
    const result=await stub.fetch(new Request(local+path,body && request(local,body)))
    if (!result.ok) assert.fail(await result.text())
    return result.json()
  }
  function request(origin,body) {
    return {method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(body)}
  }
  const publicPost=(action,body)=>mf.dispatchFetch(client+'/api/'+action,request(client,body))
  assert.equal((await mf.dispatchFetch(admin+'/api')).status,403)
  assert.equal((await mf.dispatchFetch(client+'/api')).status,404)
  for (const action of ['archive','contractView','contractSend','contractRevoke'])
    assert.equal((await publicPost(action,{id:1})).status,404)
  const email='prueba@example.invalid'
  const booking=await internal('/api/booking',{new_client_name:'Ana Prueba',new_client_phone:'88888888',
    new_client_email:email,trip:'',new_destination:'Prueba',new_departure:'2030-01-01',new_return:'2030-01-08',
    new_capacity:10,pax:1,due:'2029-12-01',currency:'USD',amount:500})
  const snapshot=await internal('/api')
  const {draft}=await internal('/api/agreement',{id:booking.bookingId,email,mode:'draft',
    revision:snapshot.bookings[0].revision,template:'terminos-ce246b20'})
  const token=new URL(draft.text.split('\n').at(-1)).hash.slice(1)
  const review=await (await publicPost('review',{token})).json()
  assert.match(review.document,/Términos y Condiciones/)
  assert.equal(review.pages.length,3)
  const ink=[[10,20,100,80,130,20],[30,90,320,90]]
  const payload={token,accept:true,signer:'Ana Prueba',ink,template:review.template}
  const responses=await Promise.all([publicPost('sign',payload),publicPost('sign',payload)])
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,400])
  await mf.dispose()
  mf=start()
  const {agreement}=await internal('/api/archive',{id:review.id})
  assert.equal(agreement.booking,booking.bookingId)
  assert.equal(agreement.document,review.document)
  assert.deepEqual(agreement.pages,review.pages)
  assert.deepEqual(agreement.ink,ink)
  assert.equal((await publicPost('review',{token})).status,400)
})
