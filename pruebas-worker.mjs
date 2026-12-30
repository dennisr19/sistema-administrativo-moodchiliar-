// Entorno de prueba: base propia con datos ficticios y correos simulados. No usa nada de producción.
import { Buffer } from 'node:buffer'
import panel,{ MoodchiliarStore } from './worker.mjs'
import { termsId } from './agreements.mjs'

const headers = {
  'Cache-Control':'no-store',
  'Content-Security-Policy':"default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'",
  'X-Content-Type-Options':'nosniff',
  // same-origin conserva el encabezado Origin en el formulario de restablecer.
  'Referrer-Policy':'same-origin',
  'X-Robots-Tag':'noindex'
}
const publicPaths = ['/firma','/firma.html','/firma.js','/firma.css','/trazo.js']
const banner = 'Entorno de prueba · Usa solo datos ficticios. Los correos no se envían: <a href="/correos">ver correos simulados</a>.'
const esc = value => String(value).replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';')
const page = (body,status=200) => new Response(`<!doctype html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Correos simulados · Moodchiliar</title>
<link rel="stylesheet" href="/firma.css"></head><body><main><header>Moodchiliar Travels · Entorno de prueba</header>${body}</main></body></html>`,
  {status,headers:{...headers,'Content-Type':'text/html; charset=utf-8'}})

const tables = ['client_contracts','client_contract_data','agreement_templates','agreement_signatures','agreements',
  'payment_documents','payments','passports','bookings','trips','clients','test_mail_files','test_mail']
const ink = [[60,300,120,80,180,310,240,120,300,300],[330,200,420,170,520,240,700,150],[100,340,760,330]]

export class MoodchiliarTestStore extends MoodchiliarStore {
  constructor(ctx,env) {
    super(ctx,env)
    this.sql = ctx.storage.sql
    this.sql.exec(`CREATE TABLE IF NOT EXISTS test_mail (id INTEGER PRIMARY KEY AUTOINCREMENT, created INTEGER NOT NULL,
        recipient TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS test_mail_files (mail INTEGER PRIMARY KEY REFERENCES test_mail(id), filename TEXT NOT NULL, content BLOB NOT NULL);`)
    // Los valores ficticios activan los botones de envío; simulateMail impide cualquier envío real.
    this.mail = {ASSETS:env.ASSETS,SIGNING_HOST:env.SIGNING_HOST,RESEND_API_KEY:'simulado',AGREEMENT_FROM:'pruebas@example.invalid',
      simulateMail:message=>this.keepMail(message)}
    if (!this.rows('SELECT id FROM clients LIMIT 1').length) ctx.storage.transactionSync(()=>this.seed())
  }
  rows(statement,...params) { return this.sql.exec(statement,...params).toArray() }
  keepMail({to,subject,text,attachments=[]}) {
    this.storage.transactionSync(()=>{
      this.rows('INSERT INTO test_mail(created,recipient,subject,body) VALUES(?,?,?,?)',Date.now(),to.join(', '),subject,text)
      const {id} = this.rows('SELECT max(id) AS id FROM test_mail')[0]
      for (const file of attachments) {
        const bytes = Uint8Array.from(Buffer.from(file.content,'base64'))
        this.rows('INSERT INTO test_mail_files(mail,filename,content) VALUES(?,?,?)',id,file.filename,bytes.buffer)
      }
    })
    return true
  }
  seed() {
    const save = (action,data) => this.store.save(action,data)
    const day = offset => {
      const date = new Date(this.store.snapshot().today+'T00:00:00Z')
      date.setUTCDate(date.getUTCDate()+offset)
      return date.toISOString().slice(0,10)
    }
    const trip = {trip:'',new_destination:'San Andrés, Colombia',new_departure:day(90),new_return:day(95),new_capacity:20}
    save('booking',{...trip,new_client_name:'Ana Prueba Firmada',new_client_phone:'00000001',new_client_email:'ana@example.com',
      pax:2,due:day(60),currency:'USD',amount:1700,notes:'Reserva ficticia con el acuerdo firmado',
      initial_amount:500,initial_method:'SINPE Móvil',initial_date:day(-3),initial_reference:'PRUEBA-1',
      contract_fields:'1',identification:'0-0000-0001',included_0:'on',included_2:'on',included_3:'on'})
    save('booking',{trip:1,new_client_name:'Luis Prueba Pendiente',new_client_phone:'00000002',new_client_email:'luis@example.com',
      pax:3,due:day(60),currency:'USD',amount:2550,notes:'Reserva ficticia sin acuerdo firmado',
      initial_amount:300,initial_method:'Efectivo',initial_date:day(-1)})
    save('booking',{trip:'',new_destination:'Bocas del Toro, Panamá',new_departure:day(45),new_return:day(48),new_capacity:15,
      new_client_name:'Eva Prueba Eliminar',new_client_phone:'00000003',new_client_email:'eva@example.com',
      pax:1,due:day(30),currency:'CRC',amount:185000,notes:'Reserva ficticia sin abonos, para probar eliminar'})
    save('contractData',{id:1,birth:'1990-07-04',address:'Dirección ficticia, Puntarenas',type:'Grupal',
      airline:'Aerolínea de prueba',code:'PRUEBA',excluded_1:'on',excluded_2:'on',
      notes:'Contrato de prueba.',reception:'Recepción de prueba'})
    const {revision} = this.store.snapshot().bookings.find(b=>b.id===1)
    const {token} = save('agreement',{id:1,email:'ana@example.com',revision,template:termsId})
    save('sign',{token,template:termsId,signer:'Ana Prueba Firmada',accept:true,ink})
  }
  async fetch(request) {
    const {pathname,origin} = new URL(request.url)
    if (pathname==='/correos/restablecer') {
      if (request.method!=='POST' || request.headers.get('Origin')!==origin) return page('<h1>Solicitud inválida</h1>',403)
      this.storage.transactionSync(()=>{
        for (const table of tables) this.rows('DELETE FROM '+table)
        this.seed()
      })
      return new Response(null,{status:303,headers:{...headers,Location:'/#bookings'}})
    }
    if (request.method==='GET' && /^\/correos\/\d+$/.test(pathname)) {
      const file = this.rows('SELECT filename,content FROM test_mail_files WHERE mail=?',Number(pathname.split('/')[2]))[0]
      return file ? new Response(file.content,{headers:{...headers,'Content-Type':'application/pdf',
        'Content-Disposition':'inline; filename="'+file.filename+'"'}}) : page('<h1>Adjunto no encontrado</h1>',404)
    }
    if (request.method==='GET' && pathname==='/correos') {
      const mails = this.rows(`SELECT m.*,f.filename FROM test_mail m LEFT JOIN test_mail_files f ON f.mail=m.id ORDER BY m.id DESC LIMIT 50`)
      const link = text => esc(text).replace(/https:\/\/[^\s)]+/g,url=>`<a href="${url}" target="_blank" rel="noopener">${url}</a>`)
      return page(`<h1>Correos simulados</h1><p>Nada de esto salió a ningún cliente. <a href="/">Volver al panel</a></p>
        ${mails.map(m=>`<section><h2>${esc(m.subject)}</h2>
        <p>Para: ${esc(m.recipient)} · ${esc(new Date(m.created).toLocaleString('es-CR',{timeZone:'America/Costa_Rica'}))}</p>
        <article>${link(m.body)}</article>
        ${m.filename ? `<p><a href="/correos/${m.id}" target="_blank" rel="noopener">Abrir adjunto: ${esc(m.filename)}</a></p>` : ''}</section>`).join('') ||
          '<p>Todavía no hay correos. Envía un acuerdo o un contrato desde el panel.</p>'}
        <form method="post" action="/correos/restablecer"><p>Borra lo que hayas probado y vuelve a cargar las reservas ficticias.</p>
        <button type="submit">Restablecer datos de prueba</button></form>`)
    }
    const response = await super.fetch(request)
    if (request.method==='GET' && pathname==='/api' && response.ok)
      return Response.json({...await response.json(),demo:true},{headers})
    return response
  }
}

export default {
  async fetch(request,env) {
    const {pathname} = new URL(request.url)
    const store = () => env.TEST_STORE.getByName('pruebas').fetch(request)
    let response
    if (request.method==='POST' && ['/api/review','/api/sign'].includes(pathname)) return store()
    if (request.method==='GET' && publicPaths.includes(pathname)) {
      response = await env.ASSETS.fetch(pathname==='/firma.html' ? new URL('/firma',request.url).href : request)
    } else if (pathname==='/correos' || pathname.startsWith('/correos/')) {
      // El panel comprueba la clave antes de llamar al almacén.
      const access = await panel.fetch(new Request(new URL('/api',request.url),{headers:request.headers}),{...env,STORE:{getByName:()=>({fetch:()=>new Response(null)})}})
      return access.ok ? store() : access
    } else response = await panel.fetch(request,{PANEL_PASSWORD:env.PANEL_PASSWORD,ASSETS:env.ASSETS,STORE:{getByName:()=>env.TEST_STORE.getByName('pruebas')}})
    if (response.ok && ['/','/index.html'].includes(pathname)) {
      const html = (await response.text()).replace(/(<p id="demo-banner"[^>]*>)[^<]*/,(_,tag)=>tag+banner)
      response = new Response(html,{headers:{'Content-Type':'text/html; charset=utf-8'}})
    }
    const result = new Response(response.body,response)
    for (const [key,value] of Object.entries(headers)) result.headers.set(key,value)
    return result
  }
}
