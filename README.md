# Moodchiliar Travels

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
y quedan en el historial. Los itinerarios y observaciones se guardan como texto.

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

### Diseño de la pantalla de acceso

La plantilla `cloudflare/access/login.html` reproduce la estructura centrada del inicio de Epic
con la identidad de Moodchiliar. El componente `cf-access-authbox` de Cloudflare conserva el envío
y la validación del PIN.

Para activarla, crea una plantilla de tipo Login en Cloudflare One, sección Páginas personalizadas
de Access, valida y publica el HTML, y asígnala únicamente a la aplicación Moodchiliar Travels.
Esta opción requiere Zero Trust Pay-as-you-go o Enterprise. El plan Free ofrece personalización
de marca compartida a nivel de cuenta y conserva su formulario nativo.

## Factura electrónica

El módulo Factura electrónica emite el comprobante v4.4 de cada abono por medio de la API de GTI, que lo
firma, lo envía a Hacienda y lo manda al correo del cliente. El monto del abono se toma con el IVA incluido.

1. Pide a GTI (integraciones@gticr.com) el número de cuenta, el usuario y la clave de integración, y un ambiente de pruebas.
2. Guárdalos como secretos con `npx wrangler secret put NOMBRE --config wrangler.production.jsonc`, uno por
   cada nombre: `GTI_ACCOUNT`, `GTI_USER` y `GTI_PASSWORD`.
3. En el sistema, completa Datos fiscales: actividad económica, CABYS e IVA con tu contador, y la sucursal y
   terminal que asignó GTI.

Mientras la variable `EINVOICE_ENVIRONMENT` no valga `production`, todo se envía al ambiente de pruebas de GTI,
sin valor fiscal. En la versión local, los cuatro valores se leen como variables de entorno.

Si GTI no responde, la factura queda Sin confirmar y no se reenvía sola, porque podría duplicarse. Verificar la
busca en GTI. Una factura aceptada se anula desde el portal de GTI con una nota de crédito.
