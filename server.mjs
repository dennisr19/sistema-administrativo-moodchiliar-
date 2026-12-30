import { createServer } from 'node:http'
import { mkdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { schema,createStore } from './store.mjs'

mkdirSync(new URL('./data/', import.meta.url), { recursive: true })
const db = new DatabaseSync(process.env.MOOD_DB || new URL('./data/mood.sqlite', import.meta.url))
db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;" + schema)
const { save,snapshot,passport } = createStore({
  list: sql=>db.prepare(sql).all(),
  get: (sql,...params)=>db.prepare(sql).get(...params),
  run: (sql,...params)=>db.prepare(sql).run(...params)
})
const publicFiles = new Map([['/', ['index.html','text/html']], ['/app.js',['app.js','text/javascript']], ['/reports.js',['reports.js','text/javascript']], ['/style.css',['style.css','text/css']], ['/coast.jpg',['coast.jpg','image/jpeg']], ['/moodchiliar-logo.jpg',['moodchiliar-logo.jpg','image/jpeg']], ['/moodchiliar-logo-transparente.png',['moodchiliar-logo-transparente.png','image/png']], ['/booking-pdf.js',['booking-pdf.js','text/javascript']], ['/pdf-lib.min.js',['pdf-lib.min.js','text/javascript']], ['/pdf-lib.LICENSE.txt',['pdf-lib.LICENSE.txt','text/plain']]])
const port = Number(process.env.PORT || 3000)
publicFiles.set('/terminos-ce246b20.pdf',['terminos-ce246b20.pdf','application/pdf'])
publicFiles.set('/trazo.js',['trazo.js','text/javascript'])
for (const [ext,type] of [['html','text/html'],['js','text/javascript'],['css','text/css']])
  publicFiles.set('/firma.'+ext,['firma.'+ext,type])
for (const name of ['contratos.js','contrato-campos.js','contrato-pdf.js','entorno-pdf.js','fontkit.min.js','firma-contrato.js'])
  publicFiles.set('/'+name,[name,'text/javascript'])
publicFiles.set('/firma-contrato.html',['firma-contrato.html','text/html'])
for (const name of ['contrato-texto.ttf','contrato-negrita.ttf','contrato-firma.ttf'])
  publicFiles.set('/'+name,[name,'font/ttf'])
publicFiles.set('/contrato-viaje-v1.jpg',['contrato-viaje-v1.jpg','image/jpeg'])
const origin = 'http://127.0.0.1:' + port
createServer(async (req, res) => {
  if (req.headers.host !== '127.0.0.1:' + port) { res.writeHead(403).end(); return }
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'")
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
    } else if (req.method === 'GET' && req.url === '/api') {
      json(200, snapshot())
    } else if (req.method === 'POST' && req.url.startsWith('/api/')) {
      if (req.headers.origin !== origin || req.headers['content-type'] !== 'application/json') { json(403, {error:'Origen inválido.'}); return }
      let body = ''
      req.setEncoding('utf8')
      for await (const chunk of req) {
        body += chunk
        if (body.length > (req.url === '/api/booking' ? 7020000 : ['/api/agreement','/api/sign','/api/contractSign'].includes(req.url) ? 80000 : 16384)) { json(413, {error:'Solicitud demasiado grande.'}); return }
      }
      const input = JSON.parse(body)
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new RangeError('Solicitud inválida.')
      if (req.url==='/api/contractSend') throw new RangeError('La copia local no envía correos.')
      db.exec('BEGIN IMMEDIATE')
      let result
      try { result = save(req.url.slice(5), input); db.exec('COMMIT') }
      catch (error) { db.exec('ROLLBACK'); throw error }
      if (req.url==='/api/agreement') result={preview:origin+'/firma.html#'+result.token}
      const record=req.url==='/api/review'?result:req.url==='/api/archive'?result.agreement:null
      if (record?.template) record.pages=JSON.parse(readFileSync(new URL('./public/terminos-ce246b20.json',import.meta.url),'utf8'))
      json(200, {ok:true,...result})
    } else json(404, {error:'Página no encontrada.'})
  } catch (error) {
    const invalid = error instanceof RangeError || error instanceof SyntaxError
    if (!invalid) console.error(error)
    json(invalid ? 400 : 500, {error:invalid ? error.message : 'No se pudo completar la operación.'})
  }
}).listen(port, '127.0.0.1', () => console.log(origin))
