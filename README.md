# Moodchiliar Travels

## Firma de acuerdos desde el correo

En **Reservas → Detalle**, verifica titular, correo, fechas, viajeros y precio.
Con Resend configurado, **Enviar acuerdo** adjunta el PDF aprobado de tres páginas
y envía el enlace para firmar. Sin credenciales, **Preparar acuerdo** ofrece un
borrador manual con el enlace. Las tres páginas se muestran antes de la firma.
Conserva los archivos de cada versión en el despliegue para consultar el historial.
Cada solicitud reemplaza el enlace anterior, incluso si el proveedor
rechaza el nuevo envío. Recarga la reserva para consultar el estado, anular
el enlace o descargar una copia HTML que incluye el trazo y se puede imprimir.
Las versiones firmadas se conservan.

El cliente abre el enlace, revisa el texto, escribe el nombre del titular,
firma con el dedo y confirma su aceptación. Puede deshacer un trazo, borrar
la firma antes del envío e imprimir o guardar en PDF antes de cerrar.
La firma se guarda en la tabla `agreement_signatures` junto al identificador
del acuerdo de la reserva. El historial previo sin trazo sigue disponible.
El enlace admite una firma durante siete días. Quien reciba un enlace reenviado
podría firmar porque el nombre figura en el documento. Este flujo registra
aceptación electrónica simple y no verifica la identidad con un certificado.

## Contrato cliente

En **Reservas → Detalle → Contrato cliente**, **Enviar contrato al cliente** rellena la plantilla
`public/contrato-viaje-v1.jpg` y la manda en PDF al correo del titular por Resend. Toma de la reserva el nombre,
el contacto, el destino, las fechas, los pasajeros, el total, los abonos y el saldo. La fecha de emisión es la del envío.
Para enviarlo hacen falta el correo, la cédula, los servicios incluidos y la forma de pago. Los tres últimos se llenan
en el formulario de reserva, y los métodos de los abonos registrados se marcan solos. **Más datos (opcional)** guarda
lo demás: dirección, tipo de paquete, servicios no incluidos y quién firma por recepción. Lo vacío sale en blanco.
Una reserva nueva reutiliza los servicios de la misma salida, los datos personales del mismo cliente y el último
nombre de recepción.

El correo lleva el PDF y un enlace personal a `firma-contrato.html` en el dominio de firma. El cliente ve el contrato,
escribe el nombre del titular, firma con el dedo y descarga su copia firmada. El enlace admite una firma durante siete
días y deja de servir si se anula, si se envía otro contrato o si cambian la reserva o los datos del contrato. El panel
muestra si está pendiente o firmado y **Descargar PDF** incluye la firma. Esta firma es independiente de la del acuerdo
de servicios. Cada envío queda guardado con su número `CV-`. La copia local genera el PDF, pero no envía correos.
Si Resend rechaza un correo, el panel muestra el motivo y el enlace nuevo se anula.

El PDF usa Barlow Semi Condensed y Allura (licencias en `public/contrato-letras.LICENSE.txt`), incrustadas con
`@pdf-lib/fontkit` (MIT).
Si cambias la plantilla, guarda el archivo nuevo con otro nombre y ajusta las coordenadas en `public/contrato-pdf.js`.

### Pruebas y publicación

Ejecuta `node --test` para probar SQLite y el envío simulado. Con `npm start`,
la acción genera una vista previa local. Usa datos ficticios. La aplicación
local guarda los acuerdos en la base que se esté usando.

Para incluir la prueba de integración con Cloudflare, ejecuta `node --test`
con `MOOD_RUNTIME_TEST=1` y con `miniflare` y `esbuild` disponibles en
`node_modules` o en `NODE_PATH`. La prueba usa una carpeta temporal,
envía dos solicitudes de firma simultáneas y reinicia el simulador para
comprobar que el documento y el trazo se recuperan desde el disco.

Para el Worker profesional de Cloudflare, antes de publicar:

1. Sin credenciales de envío, **Preparar correo** crea un enlace personal y
   **Abrir correo** prepara un borrador en la aplicación del operador. El operador
   debe enviarlo. No se conserva el enlace en texto claro en la base de datos.
   Para activar el envío automático, verifica el dominio remitente en Resend y desactiva el seguimiento de
   clics para preservar el enlace personal. Configura los secretos del Worker
   con `npx wrangler secret put RESEND_API_KEY --config wrangler.production.jsonc`
   y `npx wrangler secret put AGREEMENT_FROM --config wrangler.production.jsonc`.
   Usa una clave limitada a envíos y una dirección verificada como remitente.
   Conserva el secreto existente `ACCESS_EMAILS`.
2. Comprueba que el subdominio `firma.sistemamoodchiliar.com` esté disponible.
   La configuración de producción lo asigna al mismo Worker. Mantén el panel
   en Cloudflare Access. El subdominio de firma solo sirve los cuatro archivos
   de firma y los POST de consulta y aceptación. No publiques el servidor local.
3. Tras autorizar la publicación, despliega con
   `npx wrangler deploy --config wrangler.production.jsonc`. Comprueba sin sesión
   que el panel requiera acceso, que el subdominio de firma devuelva 404 en
   `/api` y que `/firma.html` sin enlace no muestre ningún acuerdo.
4. Con una reserva ficticia y una dirección de prueba autorizada, confirma
   la recepción, la firma, el bloqueo del segundo intento y el historial.
   El aviso de envío indica aceptación por el proveedor, sin confirmar entrega.

Sistema administrativo local en español para clientes, salidas, reservas y cobros.

## Inicio

Requiere Node.js 22.13 o posterior. Ejecuta `npm start` en este directorio y abre
[http://127.0.0.1:3000](http://127.0.0.1:3000). No requiere instalar dependencias.

1. Crea un cliente con su número de WhatsApp y registra una salida con destino, fechas y cupos.
2. Crea una reserva con los viajeros, el precio acordado, la moneda y la fecha límite de pago.
3. Registra abonos y su referencia desde la reserva. El saldo y el estado se actualizan al guardar.
4. Revisa los vencimientos en Recordatorios. WhatsApp abre un borrador que el operador envía desde su cuenta.

Los montos se guardan como centavos y los totales de colones y dólares se muestran por separado.
El panel calcula los vencimientos con la fecha de Costa Rica. Las cancelaciones sin abonos liberan cupos
y quedan en el historial. Eliminar, en Reservas, borra la reserva con sus abonos, facturas, pasaportes
y acuerdos, y no se puede deshacer. Si tiene abonos, facturas o acuerdos firmados, pide escribir su número.
Los itinerarios y observaciones se guardan como texto.

SQLite guarda los datos en `data/mood.sqlite`. Para respaldar el sistema, ciérralo normalmente
antes de copiar la carpeta `data`. El servidor escucha únicamente en la computadora local.
Esta versión no incluye acceso multiusuario, conciliación bancaria, reembolsos ni envíos programados.

## Reportes

El módulo Reportes permite revisar un mes, los últimos 90 días o el año a la fecha, comparar con el
periodo anterior, consultar las reservas incluidas, descargar el resumen en CSV e imprimirlo.
Las ventas se agrupan por la salida de la reserva y lo cobrado por la fecha en que se registró el
abono. El saldo muestra lo que queda pendiente hoy de las reservas que salieron en el rango.

## Ficha de reserva y pasaportes

En Nueva reserva puedes seleccionar un titular o registrar un cliente nuevo en el mismo
formulario. En Clientes, la acción Reservar preselecciona al titular. Selecciona una salida
existente y completa el total, la moneda y el vencimiento. Si hubo pago inicial, registra
el monto, la fecha, el método y la referencia. El pago queda en el historial de abonos.

Adjunta un PDF, JPG o PNG de hasta 5 MB por vez, con el nombre del viajero. Para agregar
más documentos, edita la reserva. Los pasaportes se guardan en la base SQLite y se descargan
desde el detalle. Cualquier persona con acceso al panel en esta computadora puede
descargarlos. La copia de seguridad de la base incluye estos documentos.

Desde Clientes, Nuevo cliente abre el formulario integrado de cliente y reserva. Puedes
elegir una salida existente o crearla en el mismo formulario. Al guardar, Ver reporte
del mes abre el periodo de la fecha de salida. El pago aparece como cobrado en el mes
de su fecha de abono.

## Acceso en Cloudflare

El Worker `moodchiliar-travels` se configura en `wrangler.jsonc`. Usa un Durable Object con
SQLite para guardar las reservas, los abonos y los pasaportes. El panel y su API requieren
una contraseña configurada como el secreto `PANEL_PASSWORD`.

En el equipo donde se configuró el acceso, `Abrir Moodchiliar Cloudflare.cmd` abre el panel
y copia la clave al portapapeles. Escribe `moodchiliar` como usuario y pega la clave.
La copia de la clave está cifrada para el usuario de Windows en la carpeta `data`.

La base en Cloudflare es independiente de `data/mood.sqlite`. Publicar el código no importa
registros locales. Para desplegar cambios de código, ejecuta `npx wrangler deploy` desde el
proyecto con una sesión de Cloudflare autorizada.

## Producción

El Worker profesional se despliega con `wrangler.production.jsonc`. Cloudflare Access debe
tener configurado el inicio por PIN y una política de correos autorizados. El Worker también
comprueba esa lista en la variable secreta `ACCESS_EMAILS`, como correos separados por comas.
Antes de desplegar este código en producción, configura ese secreto con
`npx wrangler secret put ACCESS_EMAILS --config wrangler.production.jsonc`.
Nunca incluyas la lista privada ni las bases de datos en Git.

## Entorno de prueba

`wrangler.pruebas.jsonc` publica el Worker `moodchiliar-pruebas`, con `pruebas-worker.mjs` como entrada.
Tiene su propia base, con reservas ficticias, y nunca usa la de producción. No envía correos: los guarda
en la página `/correos`, donde se abren con sus adjuntos y enlaces de firma. Esa página también
restablece los datos ficticios. El panel pide el usuario `moodchiliar` y la clave del secreto
`PANEL_PASSWORD`. No configures ahí `RESEND_API_KEY` ni cargues datos de clientes reales.

    npx wrangler deploy --config wrangler.pruebas.jsonc
    npx wrangler secret put PANEL_PASSWORD --config wrangler.pruebas.jsonc

### Diseño de la pantalla de acceso

La plantilla `cloudflare/access/login.html` reproduce la estructura centrada del inicio de Epic
con la identidad de Moodchiliar. El componente `cf-access-authbox` de Cloudflare conserva el envío
y la validación del PIN.

Para activarla, crea una plantilla de tipo Login en Cloudflare One, sección Páginas personalizadas
de Access, valida y publica el HTML, y asígnala únicamente a la aplicación Moodchiliar Travels.
Esta opción requiere Zero Trust Pay-as-you-go o Enterprise. El plan Free ofrece personalización
de marca compartida a nivel de cuenta y conserva su formulario nativo.

## Factura electrónica

El módulo Factura electrónica emite el comprobante v4.4 de cada abono por medio de
[Almendro](https://fe.almendro.cr), que lo firma, lo envía a Hacienda y, cuando se acepta, manda el PDF y
el XML al correo del cliente. El monto del abono se toma con el IVA incluido.

1. Crea la cuenta en [Almendro](https://fe.almendro.cr/register) con la cédula de la empresa y verifica el correo.
2. En Almendro, sube la llave criptográfica (`.p12`), su PIN y la contraseña de comprobantes de Hacienda.
   Las de pruebas van en el ambiente `sandbox`; las reales, en `production`.
3. Crea un token en Configuración, Tokens API, y guárdalo como secreto:
   `npx wrangler secret put ALMENDRO_TOKEN --config wrangler.pruebas.jsonc` (o `wrangler.production.jsonc`).
4. Antes de emitir facturas reales, ajusta en Almendro la secuencia de producción al último consecutivo usado.

La llave, el PIN y la contraseña de Hacienda se guardan solo en Almendro; este sistema solo usa el token.
Los servicios, su actividad económica, CABYS e IVA están en `services`, al inicio de `einvoice.mjs`.
Una reserva con factura real no se puede eliminar.

Mientras la variable `EINVOICE_ENVIRONMENT` no valga `production`, todo se emite en el ambiente de pruebas,
sin valor fiscal y sin correo al cliente. El entorno de prueba lo usa siempre. En la versión local, ambas se
leen como variables de entorno.
El sistema no emite notas de crédito: una factura aceptada se anula desde Almendro.
