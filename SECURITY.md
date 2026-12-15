# Seguridad

## Modelo
- La app **no custodia dinero**: CoDi transfiere del banco del cliente a la cuenta del negocio.
- Secretos (`PEY_API_KEY`, `PEY_WEBHOOK_SECRET`) solo en `.env` / variables de entorno; nunca se registran en logs ni se envían al navegador.
- Confirmación de pago solo por webhook **firmado** o consulta directa a pey; el navegador jamás puede marcar un cobro como pagado.
- Datos mínimos del cliente: solo los últimos 4 dígitos del celular.

## Antes de producción
- [ ] HTTPS activo y `COOKIE_SECURE=true`
- [ ] `PEY_WEBHOOK_SECRET` configurado
- [ ] Contraseñas de admin largas y únicas; un usuario por persona
- [ ] `MAX_MONTO` ajustado a tu negocio
- [ ] Respaldo periódico de `data/cobros.db`
- [ ] Revisar "Requieren revisión" a diario
- [ ] Rotar la API key si alguna vez se expuso

## Límites conocidos
- Un QR de monto fijo puede pagarse varias veces hasta vencer; se detecta pero la devolución es manual.
- Sin cancelación de cobros (no la vi en la API pública).
- Límite de intentos de login en memoria (se reinicia con el servidor); con varias instancias usa un almacén compartido.
- Sin recuperación de contraseña por correo (pendiente en el backlog).
- Cumplimiento fiscal (CFDI) y legal de tu negocio está fuera del alcance de esta app.

## Reportar una vulnerabilidad
Escribe en privado al responsable del repositorio (agrega aquí tu correo). No abras un issue público.
