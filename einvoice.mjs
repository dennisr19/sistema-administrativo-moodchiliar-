// Factura electrónica (comprobantes v4.4 de Hacienda) por medio de la API de GTI.
// GTI arma y firma el XML, lo envía a Hacienda y manda el comprobante al correo del receptor.
import { Buffer } from 'node:buffer'

export const einvoiceSchema = `
  CREATE TABLE IF NOT EXISTS einvoice_settings (id INTEGER PRIMARY KEY CHECK(id=1), activity TEXT NOT NULL, cabys TEXT NOT NULL, tax TEXT NOT NULL, branch INTEGER NOT NULL, terminal INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS einvoices (id INTEGER PRIMARY KEY AUTOINCREMENT, payment INTEGER NOT NULL REFERENCES payments(id), booking INTEGER NOT NULL REFERENCES bookings(id),
    reference TEXT NOT NULL UNIQUE, environment TEXT NOT NULL, status TEXT NOT NULL, voucher_key TEXT NOT NULL DEFAULT '', consecutive TEXT NOT NULL DEFAULT '',
    message TEXT NOT NULL DEFAULT '', issued_at TEXT NOT NULL, name TEXT NOT NULL, email TEXT NOT NULL, currency TEXT NOT NULL, amount INTEGER NOT NULL, payload TEXT NOT NULL);
`
const bases = {
  production:'https://www.facturaelectronica.cr/ApiCargaFactura/api/Documentos/',
  sandbox:'https://pruebas.gticr.com/AplicacionFEPruebas/ApiCargaFactura/api/Documentos/'
}
const taxes = {'08':13,'10':0}
const methodCodes = {'Efectivo':'1','Tarjeta':'2','Transferencia':'4','SINPE Móvil':'6'}
const idRules = {
  '1':[/^\d{9}$/,'La cédula física lleva 9 dígitos.'],
  '2':[/^\d{10}$/,'La cédula jurídica lleva 10 dígitos.'],
  '3':[/^\d{11,12}$/,'El DIMEX lleva 11 o 12 dígitos.'],
  '4':[/^\d{10}$/,'El NITE lleva 10 dígitos.'],
  '10':[/^[A-Z0-9]{5,20}$/,'El pasaporte lleva de 5 a 20 letras o números.']
}
// Códigos de EstadoHacienda en GTI. Los demás (101, 105, 106, 108...) siguen en trámite.
const haciendaCodes = {'100':'accepted','102':'rejected'}
const haciendaNotes = {'103':'Hacienda reportó un error al recibirla. Revísala en el portal de GTI.','104':'GTI todavía no la encuentra. Consulta de nuevo en unos minutos.'}
// Solo en estos estados se puede volver a facturar el abono. 'invalid' es local: GTI no emitió el documento.
const reusable = "('invalid','rejected')"

const check = (condition,message) => { if (!condition) throw new RangeError(message) }
const clean = (value,max=300) => String(value ?? '').trim().slice(0,max)

// Separa el IVA de un monto en céntimos que ya lo incluye, de modo que subtotal + IVA cuadre con el redondeo por línea.
export function splitTax(total,percent) {
  const taxOf = subtotal => Math.round(subtotal*percent/100)
  const near = Math.round(total*100/(100+percent))
  const subtotal = [near,near-1,near+1].find(value=>value+taxOf(value)===total) ?? near
  return {subtotal,tax:taxOf(subtotal),total:subtotal+taxOf(subtotal)}
}
function fiscalData(input) {
  const activity = clean(input.activity), cabys = clean(input.cabys)
  const branch = Number(input.branch), terminal = Number(input.terminal)
  check(/^\d{4}\.\d$/.test(activity),'El código de actividad debe verse como 7911.0, igual que en Hacienda.')
  check(/^\d{13}$/.test(cabys),'El código CABYS lleva 13 dígitos.')
  check(Object.hasOwn(taxes,input.tax),'Selecciona la tarifa de IVA.')
  check(Number.isInteger(branch) && branch>=1 && branch<=999 && Number.isInteger(terminal) && terminal>=1 && terminal<=99999,'Revisa la sucursal y la terminal de GTI.')
  return {activity,cabys,tax:input.tax,branch,terminal}
}

export function buildVoucher({payment,booking,input,settings,reference,account,now=new Date()}) {
  const idType = clean(input.id_type), rule = Object.hasOwn(idRules,idType) && idRules[idType]
  check(rule,'Selecciona el tipo de identificación.')
  const idNumber = clean(input.id_number,30).toUpperCase().replace(/[\s-]/g,'')
  check(rule[0].test(idNumber),rule[1])
  const name = clean(input.name,100)
  check(name.length>=3,'Ingresa el nombre o razón social del cliente.')
  const email = clean(input.email,150).toLowerCase()
  check(/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email),'Ingresa un correo válido, sin tildes ni eñes. Ahí le llega la factura al cliente.')
  const address = clean(input.address,160)
  const {activity,cabys,tax:rate,branch,terminal} = fiscalData({...settings,cabys:input.cabys,tax:input.tax})
  const detail = clean(input.detail,200)
  check(detail.length>=3,'Describe el servicio facturado.')
  const percent = taxes[rate], amounts = splitTax(payment.amount,percent)
  const subtotal = amounts.subtotal/100, tax = amounts.tax/100, total = amounts.total/100
  const issuedAt = new Date(now.getTime()-6*3600000).toISOString().slice(0,19)
  const code = methodCodes[payment.method]
  // El primer dígito del CABYS define si es mercancía (0 a 4) o servicio (5 a 9).
  const kind = Number(cabys[0])>=5 ? 'Serv' : 'Merca', group = percent ? 'Gravad' : 'Exent'
  const body = {NumCuenta:Number(account),Documentos:[{
    Encabezado:{
      FechaFactura:issuedAt,TipoDoc:1,SituacionEnvio:1,CantDeci:2,Sucursal:branch,Terminal:terminal,CodigoActividad:Number(activity),
      Moneda:booking.currency==='USD' ? 2 : 1,CondicionVenta:1,NumeroFactura:reference,
      MedioPagos:[{TipoMedioPago:code || '99',TotalMedioPago:total,...(code ? {} : {MedioPagoOtros:'Otro medio de pago'})}],
      Receptor:{Nombre:name,TipoIdent:Number(idType),Identificacion:idNumber,Correo:email,...(address ? {Direccion:address} : {})}
    },
    Lineas:[{Codigo:cabys,CodProdServ:[cabys],CodTipo:[2],Cantidad:1,UnidadMedida:24,Descripcion:detail,PrecioUnitario:subtotal,
      Impuestos:[{CodigoImp:1,CodigoTarifa:Number(rate),PorcentajeImp:percent,MontoImp:tax}]}],
    Totales:{
      ['Total'+kind+group+(kind==='Serv' ? 'o' : 'a')]:subtotal,['Total'+group+'o']:subtotal,
      TotalVenta:subtotal,TotalDescuento:0,TotalVentaNeta:subtotal,TotalImpuesto:tax,TotalComprobante:total
    },
    Extra:{EsVersion4_4:true}
  }]}
  // GTI valida la actividad como decimal: 7911.0 debe viajar así y no como 7911.
  const payload = JSON.stringify(body).replace(/"CodigoActividad":(\d+)(?=[,}])/,'"CodigoActividad":$1.0')
  return {payload,name,email,issuedAt}
}

// Los consecutivos (20 dígitos) y claves (50) pueden venir como número: se leen como texto para no perder dígitos.
export function parseResponse(text) {
  try { return JSON.parse(text.replace(/([:[,]\s*)(\d{16,})(?=\s*[,}\]])/g,'$1"$2"')) } catch { return null }
}

export function createEinvoices({list,get,run,transaction,credentials,environment,request=fetch}) {
  const mode = environment==='production' ? 'production' : 'sandbox'
  const {account,user,password} = credentials
  const connected = Boolean(/^\d{1,12}$/.test(account || '') && user && password)
  const requireConnection = () => check(connected,'Falta conectar la cuenta de GTI.')
  const find = id => {
    const row = get('SELECT * FROM einvoices WHERE id=?',Number(id) || 0)
    check(row,'Factura electrónica no encontrada.')
    return row
  }
  const update = (id,fields) => {
    const entries = Object.entries(fields)
    run('UPDATE einvoices SET '+entries.map(([key])=>key+'=?').join(',')+' WHERE id=?',...entries.map(([,value])=>value),id)
  }
  const view = id => { const {payload,...row} = find(id); return {einvoice:row} }
  // GTI recibe las credenciales en la dirección: nunca registrar la URL ni el error de red.
  async function call(row,path,{params,names={account:'pNumCuenta',user:'pUsuario',password:'pClave',consecutive:'pConsecutivo'},...options}={}) {
    requireConnection()
    check(row.environment===mode,'Esta factura es de otro ambiente.')
    const query = new URLSearchParams({[names.account]:account,[names.user]:user,[names.password]:password,
      ...(row.consecutive ? {[names.consecutive]:row.consecutive} : {}),...params})
    return request(bases[row.environment]+path+'?'+query,{method:'POST',signal:AbortSignal.timeout(30_000),...options})
  }
  async function send(id) {
    const row = find(id)
    let response,body
    try {
      response = await call(row,'CargarDocumento',{body:row.payload,headers:{'Content-Type':'application/json'}})
      body = parseResponse(await response.text())
    } catch (error) {
      if (error instanceof RangeError) throw error
      update(id,{message:'GTI no respondió a tiempo. Usa Verificar para saber si la factura se emitió.'})
      return view(id)
    }
    const answer = body?.Respuestas?.[0]
    const consecutive = clean(answer?.Consecutivo,30)
    if (response.ok && /^\d{20}$/.test(consecutive)) {
      const key = clean(answer.ClaveNumerica,60)
      update(id,{status:'pending',consecutive,voucher_key:/^\d{50}$/.test(key) ? key : '',message:''})
    } else if ((answer && String(answer.Codigo ?? '')!=='' && String(answer.Codigo)!=='0') || [400,401,403,404].includes(response.status)) {
      update(id,{status:'invalid',message:response.status===401 || response.status===403 ? 'GTI no aceptó el usuario o la clave.' :
        clean(answer?.Detalle || answer?.Error || body?.Error || body?.Message || 'GTI no aceptó los datos (código '+(answer?.Codigo ?? response.status)+').',600)})
    } else update(id,{message:'GTI no confirmó la factura. Usa Verificar para saber si se emitió.'})
    return view(id)
  }
  async function issue(input) {
    requireConnection()
    const id = transaction(()=>{
      const settings = get('SELECT * FROM einvoice_settings WHERE id=1')
      check(settings,'Completa primero los datos fiscales.')
      const payment = get('SELECT * FROM payments WHERE id=?',Number(input.payment) || 0)
      check(payment,'Abono no encontrado.')
      const booking = get('SELECT * FROM bookings WHERE id=?',payment.booking)
      check(booking && !booking.cancelled,'Reserva no disponible.')
      check(!get('SELECT id FROM einvoices WHERE payment=? AND environment=? AND status NOT IN '+reusable,payment.id,mode),
        'Este abono ya tiene una factura electrónica.')
      const reference = 'MC-'+payment.id+'-'+crypto.randomUUID().slice(0,8).toUpperCase()
      const {payload,name,email,issuedAt} = buildVoucher({payment,booking,input,settings,reference,account})
      return Number(run('INSERT INTO einvoices(payment,booking,reference,environment,status,issued_at,name,email,currency,amount,payload) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
        payment.id,booking.id,reference,mode,'unconfirmed',issuedAt,name,email,booking.currency,payment.amount,payload).lastInsertRowid)
    })
    return send(id)
  }
  // GTI no evita duplicados: si no hubo respuesta, se busca por referencia y nunca se vuelve a enviar solo.
  async function verify(input) {
    const row = find(input.id)
    check(row.status==='unconfirmed','Esta factura ya está confirmada.')
    requireConnection()
    check(row.environment===mode,'Esta factura es de otro ambiente.')
    let rows
    try {
      const response = await request(bases[row.environment]+'ConsultaDocumento',{signal:AbortSignal.timeout(30_000),
        headers:{pNumCuenta:account,pUsuario:user,pClave:password,pTipoDoc:'1',pNumFactura:row.reference}})
      rows = response.ok ? parseResponse(await response.text()) : null
    } catch { rows = null }
    const found = Array.isArray(rows) && rows.find(item=>/^\d{20}$/.test(String(item?.NumeroConsecutivo ?? '')))
    if (found) {
      update(row.id,{status:'pending',consecutive:String(found.NumeroConsecutivo),message:''})
      return refresh({id:row.id})
    }
    update(row.id,{message:rows ? 'GTI no la encuentra. Búscala en su portal como '+row.reference+' antes de descartarla.' : 'No se pudo consultar a GTI. Intenta en unos minutos.'})
    return view(row.id)
  }
  async function discard(input) {
    const row = find(input.id)
    check(row.status==='unconfirmed','Solo se descarta una factura sin confirmar.')
    check(input.confirmed==='on','Confirma que la factura no aparece en el portal de GTI.')
    update(row.id,{status:'invalid',message:'Descartada: no se emitió en GTI.'})
    return view(row.id)
  }
  async function refresh(input) {
    const row = find(input.id)
    if (row.status!=='pending' || row.environment!==mode) return view(row.id)
    let answer
    try {
      const response = await call(row,'EstadoHacienda',{body:'{}',headers:{'Content-Type':'application/json'}})
      answer = response.ok ? parseResponse(await response.text()) : null
    } catch (error) { if (error instanceof RangeError) throw error }
    if (Array.isArray(answer)) answer = answer[0]
    const code = String(answer?.Codigo ?? '')
    if (code) update(row.id,{status:haciendaCodes[code] || 'pending',
      message:code==='102' ? clean(answer.Detalle || answer.Respuesta || 'Hacienda la rechazó sin indicar el motivo.',600) : haciendaNotes[code] || ''})
    return view(row.id)
  }
  async function resend(input) {
    const row = find(input.id)
    check(['pending','accepted'].includes(row.status),'Esta factura no se puede enviar por correo.')
    let response
    try { response = await call(row,'ReenviarCorreo',{params:{pCorreo:row.email},body:'{}',headers:{'Content-Type':'application/json'}}) }
    catch (error) { if (error instanceof RangeError) throw error }
    check(response?.ok,'GTI no pudo reenviar el correo. Intenta en unos minutos.')
    return view(row.id)
  }
  function settings(input) {
    const {activity,cabys,tax,branch,terminal} = fiscalData(input)
    run(`INSERT INTO einvoice_settings(id,activity,cabys,tax,branch,terminal) VALUES(1,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
      activity=excluded.activity,cabys=excluded.cabys,tax=excluded.tax,branch=excluded.branch,terminal=excluded.terminal`,activity,cabys,tax,branch,terminal)
    return {}
  }
  async function file(id,kind) {
    const row = find(id), unavailable = 'GTI todavía no tiene listo el archivo. Intenta en un minuto.'
    check(row.consecutive,'La factura todavía no tiene archivos.')
    let bytes
    try {
      const response = kind==='pdf' ? await call(row,'ObtenerBytesPdfEmision',{method:'GET',
        names:{account:'NumCuenta',user:'usuario',password:'clave',consecutive:'consecutivo'}}) : await call(row,'ConsultaXMLEnviado')
      if (response.ok) bytes = Buffer.from(await response.arrayBuffer())
    } catch (error) { if (error instanceof RangeError) throw error }
    check(bytes?.length,unavailable)
    // GTI puede devolver el archivo directo o dentro de JSON, como texto o en base64.
    const isFile = buffer => kind==='pdf' ? buffer.subarray(0,5).toString()==='%PDF-' : /^\uFEFF?\s*</.test(buffer.subarray(0,20).toString())
    if (!isFile(bytes)) {
      const json = parseResponse(bytes.toString())
      const texts = typeof json==='string' ? [json] : Object.values((Array.isArray(json) ? json[0] : json) || {}).filter(value=>typeof value==='string')
      bytes = texts.flatMap(text=>[Buffer.from(text),Buffer.from(text,'base64')]).find(isFile)
    }
    check(bytes,unavailable)
    return {content:bytes,filename:'factura-'+row.consecutive+'.'+kind}
  }
  const actions = {'einvoice':issue,'einvoice-verify':verify,'einvoice-discard':discard,'einvoice-refresh':refresh,
    'einvoice-resend':resend,'einvoice-settings':async input=>settings(input)}
  return {
    file,
    handles:action=>Object.hasOwn(actions,action),
    handle:(action,input)=>actions[action](input),
    snapshot:()=>({
      einvoices:list('SELECT id,payment,booking,reference,environment,status,voucher_key,consecutive,message,issued_at,name,email,currency,amount FROM einvoices ORDER BY id DESC'),
      einvoicing:{connected,environment:mode,settings:get('SELECT activity,cabys,tax,branch,terminal FROM einvoice_settings WHERE id=1') || null}
    })
  }
}
