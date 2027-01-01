// Factura electrónica (comprobantes v4.4 de Hacienda) por medio de la API de Almendro.
export const einvoiceSchema = `
  CREATE TABLE IF NOT EXISTS einvoices (id INTEGER PRIMARY KEY AUTOINCREMENT, payment INTEGER NOT NULL REFERENCES payments(id), booking INTEGER NOT NULL REFERENCES bookings(id),
    reference TEXT NOT NULL UNIQUE, environment TEXT NOT NULL, status TEXT NOT NULL, voucher_key TEXT NOT NULL DEFAULT '', consecutive TEXT NOT NULL DEFAULT '',
    message TEXT NOT NULL DEFAULT '', issued_at TEXT NOT NULL, name TEXT NOT NULL, email TEXT NOT NULL, currency TEXT NOT NULL, amount INTEGER NOT NULL, payload TEXT NOT NULL);
`
const base = 'https://fe.almendro.cr/api/v1/public'
const rateUrl = 'https://api.hacienda.go.cr/indicadores/tc/dolar'
const taxes = {'08':13,'04':4,'10':0}
// Actividades inscritas en Hacienda y códigos CABYS de la empresa, con la tarifa que indica el catálogo.
const services = [
  {id:'turismo',name:'Servicios de operador turístico',activity:'7912.0',cabys:'8554000000000',tax:'08'},
  {id:'enfermeria',name:'Servicios de enfermería',activity:'8690.9',cabys:'9319200000000',tax:'04'}
]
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
  const service = services.find(item=>item.id===input.service)
  check(service,'Selecciona el servicio facturado.')
  check(Object.hasOwn(taxes,input.tax),'Selecciona la tarifa de IVA.')
  const detail = clean(input.detail,200)
  check(detail.length>=3,'Describe el servicio facturado.')
  const rate = booking.currency==='CRC' ? 1 : Number(input.exchange_rate)
  check(Number.isFinite(rate) && rate>0 && (booking.currency==='CRC' || (rate>=100 && rate<=2000)),'Ingresa el tipo de cambio del dólar en colones.')
  // El monto del abono es lo que pagó el cliente, con el IVA incluido.
  const percent = taxes[input.tax], total = payment.amount/100
  // En salud al 4 % pagada con tarjeta Hacienda devuelve el IVA: el total de la factura es el monto sin IVA.
  const refunded = payment.method==='Tarjeta' && input.tax==='04' && /^(931|932|933|835)/.test(service.cabys)
  const subtotal = refunded ? total : Number((total/(1+percent/100)).toFixed(5))
  const tax = Number((subtotal*percent/100).toFixed(5))
  const local = new Date(now.getTime()-6*3600000).toISOString().slice(0,19)+'-06:00'
  const code = methodCodes[payment.method]
  const body = {
    voucher_type:'01',situation:'1',issued_at:local,issuer_activity_code:service.activity,sale_condition:'01',
    currency_code:booking.currency,exchange_rate:decimals(rate),external_reference:reference,
    payment_methods:[code ? {tipo:code} : {tipo:'99',otroDetalle:'Otro medio de pago'}],
    receiver:{id_type:idType,id_number:idNumber,name,emails:[email],...(idType==='05' && address ? {address} : {})},
    line_items:[{
      line_number:1,cabys_code:service.cabys,detail,quantity:'1.000',unit_of_measure:'Unid',
      unit_price:decimals(subtotal),total_amount:decimals(subtotal),sub_total:decimals(subtotal),base_imponible:decimals(subtotal),
      taxes:[{codigo:'01',codigoTarifa:input.tax,tarifa:percent.toFixed(2),monto:decimals(tax)}],
      impuesto_neto:decimals(tax),total_line_amount:decimals(subtotal+tax)
    }]
  }
  return {body,name,email,issuedAt:local}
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
  // Tipo de cambio de venta que publica Hacienda. Si no responde, se escribe a mano.
  async function rate() {
    try {
      const response = await request(rateUrl,{headers:{Accept:'application/json'},signal:AbortSignal.timeout(8_000)})
      const value = Number((await response.json())?.venta?.valor)
      return {rate:response.ok && value>=100 && value<=2000 ? value : null}
    } catch { return {rate:null} }
  }
  // Se llama antes de eliminar una reserva: las facturas reales se conservan, las pruebas se van con ella.
  function release(booking) {
    const id = Number(booking) || 0
    check(!get("SELECT id FROM einvoices WHERE booking=? AND environment='production' AND status<>'invalid'",id),
      'Esta reserva tiene una factura electrónica y debe conservarse.')
    run('DELETE FROM einvoices WHERE booking=?',id)
  }
  async function file(id,kind) {
    const row = find(id)
    check(row.voucher_key,'La factura todavía no tiene archivos.')
    const response = await call(endpoint(row.environment)+'/'+encodeURIComponent(row.voucher_key)+'/'+kind,{headers:{Accept:'*/*'}})
    check(response.ok,'El proveedor todavía no tiene listo el archivo. Intenta en un minuto.')
    return {content:await response.arrayBuffer(),filename:'factura-'+(row.consecutive || row.voucher_key)+'.'+kind}
  }
  const actions = {'einvoice':issue,'einvoice-retry':retry,'einvoice-refresh':refresh,'einvoice-rate':rate}
  return {
    file,release,
    handles:action=>Object.hasOwn(actions,action),
    handle:(action,input)=>actions[action](input),
    snapshot:()=>({
      einvoices:list('SELECT id,payment,booking,environment,status,voucher_key,consecutive,message,issued_at,name,email,currency,amount FROM einvoices ORDER BY id DESC'),
      einvoicing:{connected:Boolean(token),environment:mode,services}
    })
  }
}
