import { DurableObject } from 'cloudflare:workers'
import { createHash,timingSafeEqual } from 'node:crypto'
import { schema,createStore } from './store.mjs'
import { einvoiceSchema,createEinvoices } from './einvoice.mjs'
import { deliver,invitationMessage,termsId,termsHash } from './agreements.mjs'
import { deliverContract } from './contracts.mjs'
import { contractPdf } from './public/contrato-pdf.js'
import { contractAssets } from './public/contrato-campos.js'
import { Buffer } from 'node:buffer'

const responseHeaders = {
  'Cache-Control':'no-store',
  'Content-Security-Policy':"default-src 'self'; frame-ancestors 'none'; base-uri 'none'",
  'X-Content-Type-Options':'nosniff',
  'Referrer-Policy':'no-referrer'
}
const json = (body,status=200) => Response.json(body,{status,headers:responseHeaders})
const digest = value => createHash('sha256').update(value).digest()
const maxBookingBytes = 7_020_000
const actions = new Set(['client','trip','booking','payment','cancel','delete','document','agreement','review','sign','archive','revoke',
  'contractView','contractData','contractSend','contractRevoke','contractReview','contractSign'])

export class MoodchiliarStore extends DurableObject {
  constructor(ctx,env) {
    super(ctx,env)
    this.mail = env
    this.storage = ctx.storage
    const sql = this.storage.sql
    sql.exec(schema+einvoiceSchema)
    const query = (statement,...params) => sql.exec(statement,...params.map(value=>
      ArrayBuffer.isView(value) ? value.buffer.slice(value.byteOffset,value.byteOffset+value.byteLength) : value))
    const access = {
      list: statement=>query(statement).toArray(),
      get: (statement,...params)=>query(statement,...params).toArray()[0],
      run: (statement,...params)=>{
        query(statement,...params).toArray()
        return /^INSERT\b/i.test(statement) ? query('SELECT last_insert_rowid() AS lastInsertRowid').one() : {}
      }
    }
    this.store = createStore(access)
    this.einvoices = createEinvoices({...access,transaction:work=>this.storage.transactionSync(work),
      token:env.ALMENDRO_TOKEN,environment:env.EINVOICE_ENVIRONMENT})
  }
  async fetch(request) {
    const {pathname,origin} = new URL(request.url)
    try {
      const automatic = Boolean(this.mail.RESEND_API_KEY && this.mail.AGREEMENT_FROM)
      if (request.method === 'GET' && pathname === '/api') return json({...this.store.snapshot(),...this.einvoices.snapshot(),automatic})
      if (request.method === 'GET' && /^\/api\/passports\/\d+$/.test(pathname)) {
        const document = this.store.passport(Number(pathname.split('/').at(-1)))
        return document ? new Response(document.content,{headers:{
          ...responseHeaders,'Content-Type':'application/octet-stream',
          'Content-Disposition':'attachment; filename="'+document.filename+'"'
        }}) : json({error:'Documento no encontrado.'},404)
      }
      const download = request.method === 'GET' && pathname.match(/^\/api\/einvoices\/(\d+)\/(pdf|xml)$/)
      if (download) {
        const {content,filename} = await this.einvoices.file(Number(download[1]),download[2])
        return new Response(content,{headers:{...responseHeaders,'Content-Type':'application/octet-stream',
          'Content-Disposition':'attachment; filename="'+filename+'"'}})
      }
      const action = pathname.slice(5)
      if (request.method !== 'POST' || !(actions.has(action) || this.einvoices.handles(action))) return json({error:'Página no encontrada.'},404)
      if (request.headers.get('Origin') !== origin || request.headers.get('Content-Type') !== 'application/json') {
        return json({error:'Origen inválido.'},403)
      }
      if (['agreement','contractSend'].includes(action) && !this.mail.SIGNING_HOST)
        return json({error:'Falta configurar el dominio de firma.'},503)
      const limit = action === 'booking' ? maxBookingBytes : ['agreement','sign','contractSign'].includes(action) ? 80000 : 16384
      const parts = []
      let size = 0
      const reader = request.body?.getReader()
      if (!reader) return json({error:'Solicitud inválida.'},400)
      const decoder = new TextDecoder()
      for (;;) {
        const {done,value} = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > limit) { await reader.cancel(); return json({error:'Solicitud demasiado grande.'},413) }
        parts.push(decoder.decode(value,{stream:true}))
      }
      parts.push(decoder.decode())
      const input = JSON.parse(parts.join(''))
      if (!input || typeof input !== 'object' || Array.isArray(input)) return json({error:'Solicitud inválida.'},400)
      if (this.einvoices.handles(action)) return json({ok:true,...await this.einvoices.handle(action,input)})
      if (action==='agreement' && input.mode!==(automatic?'automatic':'draft'))
        return json({error:'Cambió el modo de envío. Recarga la página.'},409)
      const asset=async ext=>{
        const response=await this.mail.ASSETS.fetch(origin+'/'+termsId+'.'+ext)
        if (!response.ok) throw new RangeError('No se pudo cargar el acuerdo de servicios.')
        return response
      }
      let attachment
      if (action==='agreement' && input.template===termsId) {
        const pdf=Buffer.from(await (await asset('pdf')).arrayBuffer())
        if (digest(pdf).toString('hex')!==termsHash) throw new RangeError('No se pudo verificar el PDF original.')
        if (automatic) attachment=pdf.toString('base64')
      }
      let assets
      if (action==='contractSend') {
        if (!automatic) return json({error:'Falta configurar el envío de correos.'},503)
        assets=await contractAssets(path=>this.mail.ASSETS.fetch(origin+path))
      }
      const result = this.storage.transactionSync(()=>{
        if (action==='delete') this.einvoices.release(input.id)
        return this.store.save(action,input)
      })
      const record=action==='review'?result:action==='archive'?result.agreement:null
      if (record?.template===termsId) record.pages=await (await asset('json')).json()
      if (action==='agreement') {
        if (!automatic) return json({ok:true,draft:invitationMessage(result,this.mail.SIGNING_HOST)})
        const problem=await deliver(result,this.mail,attachment)
        if (problem) {
          this.store.revokeToken(result.token)
          return json({error:problem+' El enlace se anuló. Actualiza la página y vuelve a intentarlo.'},502)
        }
        return json({ok:true})
      }
      if (action==='contractSend') {
        let problem='No se pudo generar el PDF.'
        try {
          const {bytes:pdf}=await contractPdf(result.content,{assets,number:result.number})
          problem=await deliverContract(result,this.mail,Buffer.from(pdf).toString('base64'))
        } catch (error) { console.error('Error al generar el contrato',error.name) }
        this.store.finishContract(result.id,!problem)
        return problem ? json({error:problem+' El contrato no se envió y su enlace se anuló.'},502) :
          json({ok:true,number:result.number,email:result.email})
      }
      return json({ok:true,...result})
    } catch (error) {
      const invalid = error instanceof RangeError || error instanceof SyntaxError
      if (!invalid) console.error('Error de almacenamiento',error.name)
      return json({error:invalid ? error.message : 'No se pudo completar la operación.'},invalid ? 400 : 500)
    }
  }
}

export default {
  async fetch(request,env) {
    if (!env.PANEL_PASSWORD) return new Response('Acceso pendiente de configurar.',{status:503,headers:responseHeaders})
    const header = request.headers.get('Authorization') || ''
    const expected = 'Basic '+btoa('moodchiliar:'+env.PANEL_PASSWORD)
    if (!timingSafeEqual(digest(header),digest(expected))) {
      return new Response('Ingresa tus credenciales de Moodchiliar.',{status:401,headers:{
        ...responseHeaders,'WWW-Authenticate':'Basic realm="Moodchiliar Travels", charset="UTF-8"'
      }})
    }
    const path = new URL(request.url).pathname
    if (path === '/api' || path.startsWith('/api/')) {
      return env.STORE.getByName('agency').fetch(request)
    }
    const asset = await env.ASSETS.fetch(request)
    const response = new Response(asset.body,asset)
    for (const [key,value] of Object.entries(responseHeaders)) response.headers.set(key,value)
    return response
  }
}
