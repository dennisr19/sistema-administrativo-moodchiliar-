// Factura electrónica (comprobantes v4.4 de Hacienda) por medio de la API de Almendro.
export const einvoiceSchema = `
  CREATE TABLE IF NOT EXISTS einvoice_settings (id INTEGER PRIMARY KEY CHECK(id=1), activity TEXT NOT NULL, cabys TEXT NOT NULL, tax TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS einvoices (id INTEGER PRIMARY KEY AUTOINCREMENT, payment INTEGER NOT NULL REFERENCES payments(id), booking INTEGER NOT NULL REFERENCES bookings(id),
    reference TEXT NOT NULL UNIQUE, environment TEXT NOT NULL, status TEXT NOT NULL, voucher_key TEXT NOT NULL DEFAULT '', consecutive TEXT NOT NULL DEFAULT '',
    message TEXT NOT NULL DEFAULT '', issued_at TEXT NOT NULL, name TEXT NOT NULL, email TEXT NOT NULL, currency TEXT NOT NULL, amount INTEGER NOT NULL, payload TEXT NOT NULL);
`
const base = 'https://fe.almendro.cr/api/v1/public'
const taxes = {'08':13,'10':0}
const methodCodes = {'Efectivo':'01','Tarjeta':'02','Transferencia':'04','SINPE Móvil':'06'}
const idRules = {
  '01':[/^\d{9}$/,'La cédula física lleva 9 dígitos.'],
  '02':[/^\d{10}$/,'La cédula jurídica lleva 10 dígitos.'],
  '03':[/^\d{11,12}$/,'El DIMEX lleva 11 o 12 dígitos.'],
  '04':[/^\d{10}$/,'El NITE lleva 10 dígitos.'],
  '05':[/^[A-Z0-9]{5,20}$/,'El pasaporte lleva de 5 a 20 letras o números.']
}
const remoteStatuses = new Set(['draft','pending','sent','accepted','rejected','error','cancelled'])
// Solo en estos estados se puede volver a facturar el abono. 'invalid' es local: el proveedor no aceptó los datos.
// 'draft' y 'error' no entran: el comprobante ya existe en el proveedor y se reenvía, porque Hacienda podría tenerlo.
const reusable = "('invalid','rejected','cancelled')"
const resendable = ['draft','error']

const check = (condition,message) => { if (!condition) throw new RangeError(message) }
const clean = (value,max=300) => String(value ?? '').trim().slice(0,max)
const decimals = value => value.toFixed(5)

export function buildVoucher({payment,booking,input,reference,now=new Date()}) {
  const idType = clean(input.id_type), rule = idRules[idType]
  check(rule,'Selecciona el tipo de identificación.')
  const idNumber = clean(input.id_number,30).toUpperCase().replace(/[\s-]/g,'')
  check(rule[0].test(idNumber),rule[1])
  const name = clean(input.name,100)
  check(name.length>=3,'Ingresa el nombre o razón social del cliente.')
  const email = clean(input.email,150).toLowerCase()
  check(/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email),'Ingresa un correo válido, sin tildes ni eñes. Ahí le llega la factura al cliente.')
  const address = clean(input.address,250)
  const activity = clean(input.activity), cabys = clean(input.cabys)
  checkFiscal(activity,cabys,input.tax)
  const detail = clean(input.detail,200)
  check(detail.length>=3,'Describe el servicio facturado.')
  const rate = booking.currency==='CRC' ? 1 : Number(input.exchange_rate)
  check(Number.isFinite(rate) && rate>0 && (booking.currency==='CRC' || (rate>=100 && rate<=2000)),'Ingresa el tipo de cambio del dólar en colones.')
  // El monto del abono es lo que pagó el cliente, con el IVA incluido.
  const percent = taxes[input.tax], total = payment.amount/100
  const subtotal = Number((total/(1+percent/100)).toFixed(5))
  const tax = Number((subtotal*percent/100).toFixed(5))
  const local = new Date(now.getTime()-6*3600000).toISOString().slice(0,19)+'-06:00'
  const code = methodCodes[payment.method]
  const body = {
    voucher_type:'01',situation:'1',issued_at:local,issuer_activity_code:activity,sale_condition:'01',
    currency_code:booking.currency,exchange_rate:decimals(rate),external_reference:reference,
    payment_methods:[code ? {tipo:code} : {tipo:'99',otroDetalle:'Otro medio de pago'}],
    receiver:{id_type:idType,id_number:idNumber,name,emails:[email],...(idType==='05' && address ? {address} : {})},
    line_items:[{
      line_number:1,cabys_code:cabys,detail,quantity:'1.000',unit_of_measure:'Sp',
      unit_price:decimals(subtotal),total_amount:decimals(subtotal),sub_total:decimals(subtotal),base_imponible:decimals(subtotal),
      taxes:[{codigo:'01',codigoTarifa:input.tax,tarifa:percent.toFixed(2),monto:decimals(tax)}],
      impuesto_neto:decimals(tax),total_line_amount:decimals(subtotal+tax)
    }]
  }
  return {body,name,email,issuedAt:local}
}
function checkFiscal(activity,cabys,tax) {
  check(/^(\d{4}\.\d|\d{6})$/.test(activity),'El código de actividad debe verse como 7911.0, igual que en Hacienda.')
  check(/^\d{13}$/.test(cabys),'El código CABYS lleva 13 dígitos.')
  check(Object.hasOwn(taxes,tax),'Selecciona la tarifa de IVA.')
}

export function createEinvoices({list,get,run,transaction,token,environment,request=fetch}) {
  const mode = environment==='production' ? 'production' : 'sandbox'
  const endpoint = env => base+(env==='production' ? '' : '/sandbox')+'/vouchers'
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
  function call(url,options={}) {
    check(token,'Falta conectar la cuenta de factura electrónica.')
    return request(url,{...options,signal:AbortSignal.timeout(25_000),
      headers:{Accept:'application/json',Authorization:'Bearer '+token,...options.headers}})
  }
  function reason(body,fallback) {
    // Los errores de estructura o de firma traen el motivo en message; los de validación, uno por campo.
    const errors = !body?.errors?.xsd && !body?.errors?.signature && body?.errors && typeof body.errors==='object' ? Object.values(body.errors).flat().filter(item=>typeof item==='string') : []
    return clean(errors.join(' ') || body?.message || fallback,600)
  }
  function applyRemote(id,data) {
    const status = remoteStatuses.has(data?.status) ? data.status : 'pending'
    const message = status==='rejected' ? data.hacienda?.message || 'Hacienda la rechazó sin indicar el motivo.' :
      status==='draft' ? 'Falta firmarla. Revisa la llave criptográfica en Almendro y reintenta.' :
      status==='error' ? 'Hacienda no respondió. Reintenta: no se duplica la factura.' : ''
    update(id,{status,message:clean(message,600),
      ...(data?.voucher_key ? {voucher_key:clean(data.voucher_key,60)} : {}),
      ...(data?.consecutive_number ? {consecutive:clean(data.consecutive_number,30)} : {})})
  }
  // Averigua si la emisión llegó a completarse cuando no se recibió la clave.
  async function recover(row) {
    const response = await call(endpoint(row.environment)+'?external_reference='+encodeURIComponent(row.reference))
    if (!response.ok) return false
    const {data} = await response.json()
    const found = (Array.isArray(data) ? data : data?.data || []).find(item=>item?.voucher_key)
    if (found) applyRemote(row.id,found)
    return Boolean(found)
  }
  async function send(id) {
    const row = find(id)
    let response,body
    try {
      response = await call(endpoint(row.environment),{method:'POST',body:row.payload,
        headers:{'Content-Type':'application/json','Idempotency-Key':row.reference}})
      body = await response.json().catch(()=>null)
    } catch (error) {
      if (error instanceof RangeError) throw error
      update(id,{status:'unconfirmed',message:'No hubo respuesta del proveedor. Reintenta: no se duplica la factura.'})
      return view(id)
    }
    if (response.ok && body?.data?.voucher_key) applyRemote(id,body.data)
    else if (body?.errors?.signature) {
      // La firma falló, pero el comprobante quedó en borrador con su consecutivo.
      update(id,{status:'unconfirmed',message:reason(body)})
      await recover(row).catch(()=>false)
    }
    else if (response.status>=400 && response.status<500 && ![408,409].includes(response.status)) {
      update(id,{status:'invalid',message:response.status===401 ? 'La llave de la cuenta de factura electrónica no es válida.' :
        reason(body,'El proveedor no aceptó los datos (código '+response.status+').')})
    } else update(id,{status:'unconfirmed',message:'El proveedor no confirmó la factura. Reintenta: no se duplica.'})
    return view(id)
  }
  async function issue(input) {
    check(token,'Falta conectar la cuenta de factura electrónica.')
    const id = transaction(()=>{
      const payment = get('SELECT * FROM payments WHERE id=?',Number(input.payment) || 0)
      check(payment,'Abono no encontrado.')
      const booking = get('SELECT * FROM bookings WHERE id=?',payment.booking)
      check(booking && !booking.cancelled,'Reserva no disponible.')
      check(!get("SELECT id FROM einvoices WHERE payment=? AND environment=? AND status NOT IN "+reusable,payment.id,mode),
        'Este abono ya tiene una factura electrónica.')
      const reference = crypto.randomUUID()
      const {body,name,email,issuedAt} = buildVoucher({payment,booking,input,reference})
      return Number(run('INSERT INTO einvoices(payment,booking,reference,environment,status,issued_at,name,email,currency,amount,payload) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
        payment.id,booking.id,reference,mode,'unconfirmed',issuedAt,name,email,booking.currency,payment.amount,JSON.stringify(body)).lastInsertRowid)
    })
    return send(id)
  }
  async function retry(input) {
    const row = find(input.id)
    if (row.status==='unconfirmed') {
      try { if (!await recover(row)) return send(row.id) }
      catch (error) { if (error instanceof RangeError) throw error; return view(row.id) }
    } else check(resendable.includes(row.status),'Esta factura no necesita reintento.')
    const current = find(row.id)
    if (!resendable.includes(current.status)) return view(row.id)
    try {
      // El reenvío usa el ambiente del comprobante original.
      const response = await call(endpoint(current.environment)+'/'+encodeURIComponent(current.voucher_key)+'/resend',{method:'POST'})
      const body = await response.json().catch(()=>null)
      if (response.ok && body?.data) applyRemote(row.id,body.data)
      else update(row.id,{message:reason(body,'No se pudo reenviar. Intenta en unos minutos.')})
    } catch (error) { if (error instanceof RangeError) throw error }
    return view(row.id)
  }
  async function refresh(input) {
    const row = find(input.id)
    if (!row.voucher_key || ['rejected','cancelled'].includes(row.status)) return view(row.id)
    let response
    try { response = await call(endpoint(row.environment)+'/'+encodeURIComponent(row.voucher_key)) }
    catch (error) { if (error instanceof RangeError) throw error; return view(row.id) }
    if (response.ok) {
      const body = await response.json().catch(()=>null)
      if (body?.data) applyRemote(row.id,body.data)
    }
    return view(row.id)
  }
  function settings(input) {
    const activity = clean(input.activity), cabys = clean(input.cabys)
    checkFiscal(activity,cabys,input.tax)
    run('INSERT INTO einvoice_settings(id,activity,cabys,tax) VALUES(1,?,?,?) ON CONFLICT(id) DO UPDATE SET activity=excluded.activity,cabys=excluded.cabys,tax=excluded.tax',
      activity,cabys,input.tax)
    return {}
  }
  async function file(id,kind) {
    const row = find(id)
    check(row.voucher_key,'La factura todavía no tiene archivos.')
    const response = await call(endpoint(row.environment)+'/'+encodeURIComponent(row.voucher_key)+'/'+kind,{headers:{Accept:'*/*'}})
    check(response.ok,'El proveedor todavía no tiene listo el archivo. Intenta en un minuto.')
    return {content:await response.arrayBuffer(),filename:'factura-'+(row.consecutive || row.voucher_key)+'.'+kind}
  }
  const actions = {'einvoice':issue,'einvoice-retry':retry,'einvoice-refresh':refresh,'einvoice-settings':async input=>settings(input)}
  return {
    file,
    handles:action=>Object.hasOwn(actions,action),
    handle:(action,input)=>actions[action](input),
    snapshot:()=>({
      einvoices:list('SELECT id,payment,booking,environment,status,voucher_key,consecutive,message,issued_at,name,email,currency,amount FROM einvoices ORDER BY id DESC'),
      einvoicing:{connected:Boolean(token),environment:mode,settings:get('SELECT activity,cabys,tax FROM einvoice_settings WHERE id=1') || null}
    })
  }
}
