# Trazabilidad de Planta

Sistema de trazabilidad e inventario de cargas para una planta de inyección de aluminio.
La trazabilidad se construye con **eventos inmutables**; el estado actual de cada carga se
deriva/proyecta a partir de esos eventos.

> Estado: en construcción por fases. Ver [`docs/DESIGN.md`](docs/DESIGN.md) para el plan,
> el modelo de datos y las reglas de negocio pendientes.

## Stack

| Capa          | Tecnología                                   |
| ------------- | -------------------------------------------- |
| App / UI      | Next.js 16 (App Router), React 19, TypeScript |
| Estilos       | Tailwind CSS 4                               |
| Validación    | Zod 4                                        |
| Base de datos | PostgreSQL ≥ 15 (desarrollado con 18)        |
| ORM / migr.   | Prisma 7 (driver adapter `pg`)               |
| Tests         | Vitest (unit de dominio + integración con PostgreSQL real) |
| Códigos       | bwip-js (QR + Code 128), ZPL para Zebra      |

## Requisitos

- Node.js 24+
- pnpm 12+ (`corepack enable`)
- PostgreSQL 15+ accesible

## Instalación

```bash
git clone <repo> && cd <repo>
pnpm install              # también ejecuta `prisma generate`
cp .env.example .env      # editar credenciales y SESSION_SECRET
```

### Base de datos

Crear un rol y dos bases (desarrollo y test). Ejemplo con `psql` como superusuario:

```sql
CREATE ROLE trazabilidad LOGIN PASSWORD '<password>' CREATEDB;
CREATE DATABASE trazabilidad OWNER trazabilidad;
CREATE DATABASE trazabilidad_test OWNER trazabilidad;
```

`CREATEDB` es necesario para la *shadow database* que usa `prisma migrate dev`.

### Variables de entorno

| Variable            | Descripción                                                        |
| ------------------- | ------------------------------------------------------------------ |
| `DATABASE_URL`      | Conexión PostgreSQL de la app y migraciones                        |
| `TEST_DATABASE_URL` | Base **separada** para tests de integración (se trunca en cada test) |
| `SESSION_SECRET`    | Secreto aleatorio ≥ 32 caracteres                                   |
| `DATA_MODE`         | `MOCK` (datos seed, banner visible) o `REAL`                       |

## Comandos

```bash
pnpm dev                # servidor de desarrollo (http://localhost:3000)
pnpm db:migrate         # crear/aplicar migraciones en desarrollo
pnpm db:deploy          # aplicar migraciones (producción/CI)
pnpm db:test:deploy     # aplicar migraciones a TEST_DATABASE_URL
pnpm db:seed            # cargar datos simulados
pnpm db:reset           # borrar y recrear la BD de desarrollo + seed
pnpm lint
pnpm typecheck
pnpm test               # unit + integración
pnpm test:unit
pnpm test:integration
pnpm build && pnpm start
```

Health check: `GET /api/health` → `{"status":"ok","db":"up"}`.

## Estructura

```text
prisma/                 schema y migraciones
scripts/                utilidades de desarrollo
src/
  app/                  rutas Next.js (UI + server actions + API)
  domain/               reglas de negocio puras (sin React/Prisma/HTTP)
  application/          casos de uso, puertos
  infrastructure/       Prisma, executor, impresión, adaptadores externos
  generated/prisma/     cliente Prisma generado (no se versiona)
tests/integration/      tests contra PostgreSQL real
docs/                   diseño, decisiones y reglas de negocio
```

Las secciones de deployment e impresión se completarán en fases posteriores.
