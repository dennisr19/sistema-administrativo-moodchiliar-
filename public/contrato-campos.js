// Casillas impresas en la plantilla del contrato, en el mismo orden.
export const included = ['Boletos aéreos','Equipaje (según paquete)','Traslados','Hospedaje','Desayunos (según paquete)',
  'Tours y actividades (según itinerario)','Guía local','Coordinador de viaje en Costa Rica','Seguro de viaje','Impuestos (IVA 13%)']
export const excluded = ['Alimentación no indicada','Gastos personales','Tours opcionales','Equipaje adicional',
  'Impuestos de salida o entradas no especificadas','Trámites migratorios (visas, si aplica)','Propinas']
export const packageTypes = ['Grupal','Personalizado']
export const template = 'contrato-viaje-v1.jpg'
export const contractNumber = id => 'CV-'+String(id).padStart(6,'0')
