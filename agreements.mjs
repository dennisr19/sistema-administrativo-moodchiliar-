import { createHash, randomBytes } from 'node:crypto'
import { validInk } from './public/trazo.js'
export const termsId='terminos-ce246b20'
export const termsHash='ce246b20b7e1a6a3b12c22989dbc9c8a182e8aa8c6b594e2987c66b6b71cb73b'

export const agreementSchema = `
CREATE TABLE IF NOT EXISTS agreements (
  id INTEGER PRIMARY KEY, booking INTEGER NOT NULL REFERENCES bookings(id),
  email TEXT NOT NULL, document TEXT NOT NULL, revision TEXT NOT NULL,
  token_hash TEXT UNIQUE, created INTEGER NOT NULL, expires INTEGER NOT NULL,
  signer TEXT, signed INTEGER
);
CREATE INDEX IF NOT EXISTS agreements_booking ON agreements(booking);
CREATE TABLE IF NOT EXISTS agreement_templates (
  agreement INTEGER PRIMARY KEY REFERENCES agreements(id), template TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS agreement_signatures (
  agreement INTEGER PRIMARY KEY REFERENCES agreements(id), ink TEXT NOT NULL
);
`
const digest = text => createHash('sha256').update(text).digest('hex')
function check(ok,message) { if (!ok) throw new RangeError(message) }

export function agreements({get,run}) {
  function current(id) {
    return get(`SELECT b.id,b.client,b.trip,b.pax,b.amount,b.currency,b.due,
      c.name,c.phone,c.email,t.destination,t.departure,t.return_date
      FROM bookings b JOIN clients c ON c.id=b.client JOIN trips t ON t.id=b.trip
      WHERE b.id=? AND b.cancelled=0`,id)
  }
  function issue(input) {
    const b = current(Number(input.id))
    check(b && b.email===input.email && /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(b.email),
      'Verifica el correo del titular y actualiza la reserva.')
    check(input.revision===revision(b), 'La reserva cambió. Actualiza la página.')
    check(!input.template || input.template===termsId,'Actualiza la plantilla del acuerdo.')
    const terms = input.template ? 'Términos y Condiciones de Moodchiliar Travels · Versión 2.0 · 3 páginas' :
      typeof input.terms==='string' && input.terms.trim()
    check(terms && terms.length<=12000,'Completa las condiciones del acuerdo.')
    const document = [
      'Moodchiliar Travels · Acuerdo de servicios',
      'Reserva #'+b.id+' · '+b.name,
      b.destination+' · '+b.departure+' al '+b.return_date,
      'Viajeros: '+b.pax+' · Total: '+b.currency+' '+(b.amount/100).toFixed(2),
      'Fecha límite de pago: '+b.due,'',terms
    ].join('\n')
    const token = randomBytes(32).toString('hex')
    const created = Date.now()
    const expires = created+7*86400000
    run('UPDATE agreements SET token_hash=NULL WHERE booking=? AND signed IS NULL',b.id)
    const issued=run(`INSERT INTO agreements(booking,email,document,revision,token_hash,created,expires)
      VALUES(?,?,?,?,?,?,?)`,b.id,b.email,document,input.revision,digest(token),created,expires)
    if (input.template) run('INSERT INTO agreement_templates(agreement,template) VALUES(?,?)',Number(issued.lastInsertRowid),termsId)
    return {token,email:b.email,template:input.template}
  }
  function access(action,input) {
    check(typeof input.token==='string' && /^[a-f0-9]{64}$/.test(input.token),'Enlace inválido.')
    const row = get('SELECT * FROM agreements WHERE token_hash=?',digest(input.token))
    const b = row && current(row.booking)
    check(b && !row.signed && row.expires>Date.now() && row.revision===revision(b),
      'Enlace vencido, sustituido o ya firmado. Contacta a Moodchiliar Travels.')
    const {document,expires,id} = row
    const template=get('SELECT template FROM agreement_templates WHERE agreement=?',id)?.template
    if (action==='review') return {document,expires,id,template}
    check(!template || input.template===template,'Abre el enlace de nuevo y revisa las tres páginas.')
    const signer = typeof input.signer==='string' && input.signer.trim()
    check(action==='sign' && input.accept===true && signer && signer.length<=300 &&
      signer.normalize().toLowerCase()===b.name.normalize().toLowerCase(),
      'Escribe el nombre del titular tal como aparece en el acuerdo y acepta las condiciones.')
    check(validInk(input.ink),'Dibuja tu firma en el recuadro para continuar.')
    const signed = Date.now()
    run('INSERT INTO agreement_signatures(agreement,ink) VALUES(?,?)',id,JSON.stringify(input.ink))
    run('UPDATE agreements SET signer=?,signed=?,token_hash=NULL WHERE id=?',signer,signed,id)
    return {id,document,signer,signed,ink:input.ink}
  }
  function revision(b) {
    return digest(JSON.stringify([b.id,b.client,b.trip,b.pax,b.amount,b.currency,b.due,
      b.name,b.email,b.destination,b.departure,b.return_date,Boolean(b.cancelled)]))
  }
  function revokeToken(token) {
    run('UPDATE agreements SET token_hash=NULL WHERE token_hash=?',digest(token))
  }
  return {issue,access,revision,revokeToken,current}
}

export const signingHost = 'firma.sistemamoodchiliar.com'
// Lo único que el cliente puede abrir sin entrar al panel.
const signingActions = ['review','sign','contractReview','contractSign'].map(name=>'/api/'+name)
const signingFiles = ['firma','firma.html','firma.js','firma.css','trazo.js','firma-contrato','firma-contrato.html','firma-contrato.js',
  'contrato-pdf.js','contrato-campos.js','entorno-pdf.js','pdf-lib.min.js','fontkit.min.js','contrato-viaje-v1.jpg',
  'contrato-texto.ttf','contrato-negrita.ttf','contrato-firma.ttf'].map(name=>'/'+name)
export const signingRequest = (method,path) =>
  method==='POST' && signingActions.includes(path) ? 'api' : method==='GET' && signingFiles.includes(path) ? 'file' : null
// Workers Assets publica las páginas sin .html. El fragmento con el enlace personal se queda en el navegador.
export const signingAsset = (request,env) => env.ASSETS.fetch(/\.html$/.test(new URL(request.url).pathname)
  ? new URL(new URL(request.url).pathname.replace(/\.html$/,''),request.url).href : request)
export function invitationMessage({email,token},host=signingHost) {
  const link = 'https://'+host+'/firma.html#'+token
  const text = 'Moodchiliar Travels te invita a revisar y firmar el acuerdo de servicios. El enlace es personal y vence en 7 días. No lo compartas.\n\n'+link
  return {to:[email],subject:'Moodchiliar Travels · Acuerdo de servicios',text}
}
// Devuelve '' si el correo salió o el motivo por el que no salió.
const unknown = 'No se confirmó el envío.'
export async function deliver(invitation,env,attachment) {
  try {
    if (invitation.template && !attachment) return unknown
    const message=invitationMessage(invitation,env.SIGNING_HOST)
    if (attachment) {
      message.attachments=[{filename:'Acuerdo-Moodchiliar.pdf',content:attachment}]
      message.text='Adjuntamos los términos y condiciones de tu reserva. Para firmar con el dedo, abre el enlace y ve al final de las tres páginas.\n\n'+message.text
    }
    return await sendMail(env,message)
  } catch { return unknown }
}
export async function sendMail(env,message) {
  try {
    // Solo el entorno de prueba define simulateMail: guarda el correo en vez de enviarlo.
    if (env.simulateMail) return env.simulateMail(message) ? '' : unknown
    const response = await fetch('https://api.resend.com/emails',{
      method:'POST',headers:{Authorization:'Bearer '+env.RESEND_API_KEY,'Content-Type':'application/json'},
      body:JSON.stringify({from:'Moodchiliar Travels <'+env.AGREEMENT_FROM+'>',...message})
    })
    const result = await response.json().catch(()=>({}))
    if (response.ok && result.id) return ''
    console.error('Resend rechazó el correo',response.status,result.name)
    return response.status===401 || /api_key/.test(result.name) ? 'La clave de envío de Resend no es válida.' :
      response.status===403 ? 'Resend no autoriza el correo remitente. Revisa el dominio verificado.' :
      response.status===429 ? 'Se alcanzó el límite de envíos de Resend. Intenta más tarde.' :
      [400,422].includes(response.status) ? 'Resend no aceptó los datos del correo. Revisa la dirección del cliente.' : unknown
  } catch { return unknown }
}
