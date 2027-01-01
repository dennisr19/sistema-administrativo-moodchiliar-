// Casillas impresas en la plantilla del contrato, en el mismo orden.
export const included = ['Boletos aéreos','Equipaje (según paquete)','Traslados','Hospedaje','Desayunos (según paquete)',
  'Tours y actividades (según itinerario)','Guía local','Coordinador de viaje en Costa Rica','Seguro de viaje','Impuestos (IVA 13%)']
export const excluded = ['Alimentación no indicada','Gastos personales','Tours opcionales','Equipaje adicional',
  'Impuestos de salida o entradas no especificadas','Trámites migratorios (visas, si aplica)','Propinas']
export const packageTypes = ['Grupal','Personalizado']
export const paymentMethods = ['Transferencia','SINPE Móvil','Tarjeta','Efectivo']
const files = {template:'/contrato-viaje-v1.jpg',text:'/contrato-texto.ttf',bold:'/contrato-negrita.ttf',script:'/contrato-firma.ttf'}
// Plantilla y letras que necesita el PDF. `load` recibe la ruta y devuelve una respuesta.
export async function contractAssets(load) {
  return Object.fromEntries(await Promise.all(Object.entries(files).map(async ([name,path])=>{
    const response = await load(path)
    if (!response.ok) throw new RangeError('No se pudo cargar la plantilla del contrato.')
    return [name,await response.arrayBuffer()]
  })))
}
export const contractNumber = id => 'CV-'+String(id).padStart(6,'0')
