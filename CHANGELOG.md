# Registro de cambios

Formato basado en [Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/) y [SemVer](https://semver.org/lang/es/).

## [2.0.0] - 2026-12-15

### Añadido
- Nombre del producto: **Zenbill** ("Cobra fácil y vive tranquilo"). Botón para copiar el enlace del recibo y aviso de privacidad (`/privacidad.html`).
- Inicio de sesión con roles `cajero` y `administrador`; sesiones con cookie HttpOnly/SameSite=Strict; bloqueo tras 5 intentos fallidos.
- Base de datos SQLite: cobros, pagos, usuarios, eventos de webhook y bitácora de auditoría.
- Webhook firmado de pey (`/webhooks/pey`) con verificación HMAC, tolerancia de tiempo e idempotencia.
- Conciliación periódica con pey como respaldo del webhook y expiración automática de cobros.
- Recibos públicos por enlace secreto (`/r/<token>`), imprimibles, incluyendo cobros expirados o fallidos.
- Detección de pago duplicado, tardío y de monto distinto, con flujo de revisión para el administrador.
- Panel de administración: usuarios, revisión, exportación CSV, bitácora.
- Guía integrada en la app y `docs/GUIA-USUARIO.md`.
- Pruebas automáticas con pey simulado; CI en GitHub Actions.

### Cambiado
- El estado del cobro se guarda en el servidor (antes solo el navegador lo sondeaba y se perdía al cerrarlo).
- El QR se genera localmente desde `qrString` (más rápido; pey lo recomienda frente a `generateImage`).
- Montos validados como texto con máximo 2 decimales (antes se redondeaban en silencio) y límite configurable `MAX_MONTO`.
- Se envía `numRef` y `metadata` a pey para poder conciliar cada pago con su cobro.
- Errores de pey: el cajero ve mensajes claros; el detalle técnico queda en la bitácora.
- Códigos HTTP correctos (401/403/404/429/502 en lugar de 400 para todo).

### Corregido
- Cualquiera con la URL podía crear cobros y consultar estados sin autenticarse.
- Doble clic o reintento de red podían generar cobros duplicados (ahora hay clave de idempotencia).
- No se verificaba que el monto pagado coincidiera con el cobrado.
- Un QR pagado dos veces pasaba inadvertido.
- El cobro expirado o fallido no dejaba registro; ahora queda historial.
- Se añadieron cabeceras de seguridad (CSP, nosniff, anti-iframe) y se eliminaron scripts en línea.

### Seguridad
- Contraseñas con scrypt; comparaciones en tiempo constante; teléfono del cliente guardado solo con los últimos 4 dígitos; exportación CSV protegida contra inyección de fórmulas.

## [1.0.0]
- Versión inicial (prototipo): cobro por QR y push con sondeo desde el navegador.
