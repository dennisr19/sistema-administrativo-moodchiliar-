import { createServer } from 'node:http'
import { mkdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { schema,createStore } from './store.mjs'
import { einvoiceSchema,createEinvoices } from './einvoice.mjs'

mkdirSync(new URL('./data/', import.meta.url), { recursive: true })
const db = new DatabaseSync(process.env.MOOD_DB || new URL('./data/mood.sqlite', import.meta.url))
db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;" + schema + einvoiceSchema)
const access = {
  list: sql=>db.prepare(sql).all(),
  get: (sql,...params)=>db.prepare(sql).get(...params),
  run: (sql,...params)=>db.prepare(sql).run(...params)
}
const { save,snapshot,passport } = createStore(access)
function transaction(work) {
  db.exec('BEGIN IMMEDIATE')
  try { const result = work(); db.exec('COMMIT'); return result }
  catch (error) { db.exec('ROLLBACK'); throw error }
}
const einvoices = createEinvoices({...access,transaction,credentials:{account:process.env.GTI_ACCOUNT,user:process.env.GTI_USER,password:process.env.GTI_PASSWORD},environment:process.env.EINVOICE_ENVIRONMENT})
const publicFiles = new Map([['/', ['index.html','text/html']], ['/app.js',['app.js','text/javascript']], ['/reports.js',['reports.js','text/javascript']], ['/einvoices.js',['einvoices.js','text/javascript']], ['/style.css',['style.css','text/css']], ['/coast.jpg',['coast.jpg','image/jpeg']], ['/moodchiliar-logo.jpg',['moodchiliar-logo.jpg','image/jpeg']], ['/moodchiliar-logo-transparente.png',['moodchiliar-logo-transparente.png','image/png']], ['/booking-pdf.js',['booking-pdf.js','text/javascript']], ['/pdf-lib.min.js',['pdf-lib.min.js','text/javascript']], ['/pdf-lib.LICENSE.txt',['pdf-lib.LICENSE.txt','text/plain']]])
const port = Number(process.env.PORT || 3000)
const origin = 'http://127.0.0.1:' + port
createServer(async (req, res) => {
  if (req.headers.host !== '127.0.0.1:' + port) { res.writeHead(403).end(); return }
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'")
  res.setHeader('Cache-Control', 'no-store')
  function json(status, value) { res.writeHead(status, {'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify(value)) }
  try {
    if (req.method === 'GET' && publicFiles.has(req.url)) {
      const [file, type] = publicFiles.get(req.url)
      res.writeHead(200, {'Content-Type':type.startsWith('image/') ? type : type + '; charset=utf-8'}).end(readFileSync(new URL('./public/' + file, import.meta.url)))
    } else if (req.method === 'GET' && /^\/api\/passports\/\d+$/.test(req.url)) {
      const document = passport(Number(req.url.split('/').pop()))
      if (!document) { json(404,{error:'Documento no encontrado.'}); return }
      res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Disposition':'attachment; filename="'+document.filename+'"'})
        .end(document.content)
    } else if (req.method === 'GET' && /^\/api\/einvoices\/\d+\/(pdf|xml)$/.test(req.url)) {
      const [id,kind] = req.url.split('/').slice(3)
      const {content,filename} = await einvoices.file(Number(id),kind)
      res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Disposition':'attachment; filename="'+filename+'"'}).end(Buffer.from(content))
    } else if (req.method === 'GET' && req.url === '/api') {
      json(200, {...snapshot(),...einvoices.snapshot()})
    } else if (req.method === 'POST' && req.url.startsWith('/api/')) {
      if (req.headers.origin !== origin || req.headers['content-type'] !== 'application/json') { json(403, {error:'Origen inválido.'}); return }
      let body = ''
      for await (const chunk of req) {
        body += chunk
        if (body.length > (req.url === '/api/booking' ? 7020000 : 16384)) { json(413, {error:'Solicitud demasiado grande.'}); return }
      }
      const input = JSON.parse(body)
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new RangeError('Solicitud inválida.')
      const action = req.url.slice(5)
      const result = einvoices.handles(action) ? await einvoices.handle(action,input) : transaction(()=>save(action,input))
      json(200, {ok:true,...result})
    } else json(404, {error:'Página no encontrada.'})
  } catch (error) {
    const invalid = error instanceof RangeError || error instanceof SyntaxError
    if (!invalid) console.error(error)
    json(invalid ? 400 : 500, {error:invalid ? error.message : 'No se pudo completar la operación.'})
  }
}).listen(port, '127.0.0.1', () => console.log(origin))
