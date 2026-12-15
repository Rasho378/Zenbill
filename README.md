# Zenbill

**Cobra fácil y vive tranquilo.** Cobro a domicilio sin efectivo para negocios de comida, mensajería y reparto.

Zenbill es una app web para **cobrar con CoDi** usando la API de [pey](https://docs.pey.mx): el cajero genera un **QR** o envía una **notificación push** al celular del cliente, y la app confirma el pago y emite un **recibo**.

> El dinero viaja directo de la cuenta del cliente a la cuenta bancaria del negocio vinculada en pey. **Esta app nunca custodia fondos.**

## Cómo funciona CoDi (y qué hace cada parte)

```
Cajero ──(monto)──► Esta app ──POST /codi/qr | /codi/pn──► pey ──► Banxico (CoDi)
Cliente: escanea el QR / autoriza el push en SU app de banco ──► transferencia a tu cuenta
pey ──webhook firmado "payment_received"──► Esta app ──► estado PAGADO + recibo
(respaldo: la app consulta a pey cada ~8 s por si el webhook se retrasa)
```

- **El cliente no se registra en ninguna parte**: paga desde su banco. Solo necesita un banco con CoDi (y, para push, su celular registrado en CoDi).
- Los usuarios de **esta** app son el personal del negocio (cajeros y administradores).

## Roles

| Rol | Puede |
|---|---|
| Cliente/pagador | Nada en la app. Opcionalmente abre su recibo con el enlace secreto `/r/<token>` (solo lectura). |
| Cajero | Iniciar sesión, crear cobros, ver **sus** cobros y recibos. |
| Administrador | Todo lo anterior + ver todos los cobros, resolver pagos dudosos, crear/desactivar usuarios, exportar CSV, ver bitácora. |

Nadie puede ver ni modificar el código desde la app: solo se sirve la carpeta `public/`.

## Requisitos

- Node.js **22.13 o superior** (usa `node:sqlite` incluido; sin compiladores).
- Cuenta en [portal.pey.mx](https://portal.pey.mx) con una cuenta bancaria vinculada y una API key.

## Instalación

```bash
git clone <tu-repo> zenbill && cd zenbill
npm install
cp .env.example .env        # (Windows: copy .env.example .env) y edita PEY_API_KEY
npm run crear-admin         # crea el primer administrador
npm start                   # http://localhost:3000
```

Pruebas automáticas (usan un pey simulado, **no mueven dinero**): `npm test`.

### Webhook (recomendado en producción)

1. En el portal de pey → Desarrollador → engrane de tu API key → URL: `https://TU-DOMINIO/webhooks/pey`.
2. Copia el secreto (`whsec_...`) a `PEY_WEBHOOK_SECRET` en `.env` y reinicia.
3. Para probar en tu PC: expón el puerto con un túnel HTTPS (p. ej. Cloudflare Tunnel o ngrok).

Sin webhook la app funciona igual (consulta a pey periódicamente).

### Primera prueba real

pey **no tiene sandbox**: prueba en producción con **$0.01 MXN** pagando desde tu propia app bancaria.

## Qué pasa cuando algo falla

| Situación | Resultado |
|---|---|
| pey rechaza o no responde al crear | Estado `ERROR`, sin cargo, queda en el historial y la bitácora. |
| Nadie paga a tiempo | `EXPIRADO` (pey no avisa los vencimientos; la app lo deduce). Sin cargo. |
| Llega un pago por monto distinto | `REVISION`: el admin lo resuelve. |
| Un QR se paga dos veces (pey permite pagar un QR varias veces hasta que vence) | `PAGADO` + marca de revisión "pago duplicado": **devolución manual**. |
| Pago que llega con el cobro ya expirado | `PAGADO` + marca de revisión "pago tardío". |
| Webhook repetido | Se ignora (idempotente). |

**Devoluciones:** CoDi es una transferencia directa; la app no puede revertirla. Se devuelve manualmente desde la cuenta bancaria del negocio y el admin lo anota con "Marcar resuelto" (p. ej. con la clave de rastreo). No vi un endpoint de devolución ni de cancelación en la API pública de pey; confírmalo con ellos.

## Estructura

```
server.js            rutas, seguridad, recibos
lib/cobros.js        lógica: crear cobro, registrar pagos, conciliar
lib/pey.js           cliente de la API de pey
lib/webhook.js       verificación de firma (Standard Webhooks)
lib/auth.js          contraseñas (scrypt), sesiones, límite de intentos
lib/db.js            esquema SQLite + bitácora
public/              interfaz (sin librerías externas)
scripts/crear-admin.js
test/                pruebas con pey simulado
docs/                guía de usuario
```

## Despliegue (resumen)

HTTPS obligatorio; `COOKIE_SECURE=true`; `TRUST_PROXY=true` si hay proxy; respalda `data/cobros.db`; mantén `.env` fuera de Git. Ver [SECURITY.md](SECURITY.md).

## Documentos del proyecto

[CHANGELOG](CHANGELOG.md) · [SECURITY](SECURITY.md) · [CONTRIBUTING](CONTRIBUTING.md) · [Guía de usuario](docs/GUIA-USUARIO.md) · [Despliegue](docs/DESPLIEGUE.md) · [Entrega del Hackatón](docs/ENTREGA-HACKATON.md)
