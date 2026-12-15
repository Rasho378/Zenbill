# Cómo colaborar

## Ramas
- `main`: siempre estable y desplegable. Protegida: solo por Pull Request con CI en verde.
- `feature/<tema>`, `fix/<tema>`, `docs/<tema>`: trabajo diario, salen de `main`.
- Releases: etiqueta `vX.Y.Z` sobre `main`.

## Commits (Conventional Commits)
`feat: ...`, `fix: ...`, `docs: ...`, `test: ...`, `refactor: ...`, `chore: ...`

## Antes de abrir un PR
1. `npm test` en verde.
2. Anota el cambio en `CHANGELOG.md`.
3. Nunca incluyas `.env`, bases de datos ni API keys.

## Subir por primera vez a GitHub
```bash
git init -b main && git add . && git commit -m "feat: version 2.0.0"
git remote add origin <url-del-repo> && git push -u origin main
git tag v2.0.0 && git push --tags
```
Activa en GitHub: protección de `main`, Dependabot y "Secret scanning".

## Backlog sugerido
Restablecer contraseña, 2FA para admin, reportes diarios, varias sucursales, enlace de pago con tarjeta (`/payment-link`), ticket impreso.
