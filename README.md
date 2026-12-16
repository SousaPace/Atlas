# ATLAS — Manufacturing Traceability

**ATLAS** es el sistema de trazabilidad e inventario de cargas para una planta de inyección de
aluminio.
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
git clone https://github.com/SousaPace/Atlas.git && cd Atlas
pnpm install              # también ejecuta `prisma generate`
cp .env.example .env      # editar credenciales y SESSION_SECRET
```

### Base de datos

Crear un rol y tres bases (desarrollo, pruebas de integración y pruebas de navegador). Ejemplo
con `psql` como superusuario:

```sql
CREATE ROLE trazabilidad LOGIN PASSWORD '<password>' CREATEDB;
CREATE DATABASE trazabilidad OWNER trazabilidad;
CREATE DATABASE trazabilidad_test OWNER trazabilidad;
CREATE DATABASE trazabilidad_e2e OWNER trazabilidad;
```

Después: `pnpm db:deploy` (migraciones) y `pnpm db:seed` (datos simulados) en la de desarrollo.

`CREATEDB` es necesario para la *shadow database* que usa `prisma migrate dev`.

### Variables de entorno

| Variable            | Descripción                                                        |
| ------------------- | ------------------------------------------------------------------ |
| `DATABASE_URL`      | Conexión PostgreSQL de la app (y de las migraciones si no hay `MIGRATE_DATABASE_URL`) |
| `MIGRATE_DATABASE_URL` | Opcional (producción). Conexión del dueño del esquema para `pnpm db:deploy`; la app usa el rol restringido de `DATABASE_URL` |
| `TEST_DATABASE_URL` | Base **separada** para tests de integración (se trunca en cada test) |
| `SESSION_SECRET`    | Secreto aleatorio ≥ 32 caracteres                                   |
| `E2E_DATABASE_URL`  | Base **separada** para pruebas de navegador (se re-siembra en cada corrida; su nombre debe terminar en `_e2e`) |
| `DATA_MODE`         | `MOCK` (datos seed, banner visible) o `REAL`                       |
| `SEED_PASSWORD`     | Opcional. Contraseña de los usuarios del seed (default `planta123`) |
| `INSECURE_COOKIES`  | Solo para despliegues en HTTP sin TLS (ver Deployment)             |

> **WSL con el repo en `/mnt/c`:** los cambios de archivos no generan eventos y el servidor de
> desarrollo no recarga (el polling `NEXT_WATCH_POLL_MS=1000 pnpm dev` no siempre funciona con
> Turbopack). Recomendado: clonar el repo dentro de Linux, en `~/`.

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
pnpm test:e2e           # navegador (Playwright): teléfono Pixel 5 + laptop
pnpm build && pnpm start
```

### Datos de desarrollo (seed)

`pnpm db:seed` crea datos **simulados** (se niega a correr si `DATA_MODE=REAL` o si la base ya
tiene datos). Las cargas se generan con los mismos casos de uso de la app, así que cada etapa
tiene eventos, sellos y auditoría reales.

| Usuario | Rol | Contraseña |
| ------- | --- | ---------- |
| `admin` | ADMIN | `planta123` |
| `consulta1` | ADMIN_READONLY (solo lectura) | `planta123` |
| `cc1`, `cc2` | CYCLE_COUNTER | `planta123` |
| `calidad1` | QUALITY (retirado, BR-55: solo auditor del inventario físico demo) | `planta123` |
| `monta1` | FORKLIFT | `planta123` |
| `almacen1` | WAREHOUSE | `planta123` |

Para recrear la base de desarrollo desde cero: `pnpm db:reset` (**borra todos los datos**; solo
en desarrollo). RCV ya no es un rol digital: se hace en papel fuera de ATLAS (BR-44).

### Catálogo real (importación inicial)

Los archivos fuente están versionados en [`data/source/`](data/source/README.md). El importador
carga Part Numbers, procesos y rutas en PostgreSQL; la app nunca lee Excel.

```bash
pnpm catalog:import data/source/bd_inicial_trazabilidad.xlsx                    # DRY-RUN (no escribe)
pnpm catalog:import data/source/bd_inicial_trazabilidad.xlsx --report r.json    # + reporte completo
DATA_MODE=REAL pnpm catalog:import data/source/bd_inicial_trazabilidad.xlsx --apply
```

`--apply` solo escribe con `DATA_MODE=REAL` y en una base que no esté marcada como simulada
(`MOCK`); es idempotente (repetirlo no duplica nada). Detalles y reglas: `docs/DESIGN.md` §12.
**Pendiente antes de producción:** BR-48 (qué hacen en piso los pasos `SYSTEM`/`REVIEW_REQUIRED`; ya no bloquean crear cargas desde 2026-12-09).

### Migrar a otra computadora (Ubuntu / WSL2)

```bash
git clone https://github.com/SousaPace/Atlas.git ~/works/Atlas   # en WSL: dentro de Linux, no en /mnt/c
cd ~/works/Atlas
./setup.sh            # opciones: --no-system, --no-e2e, --check
```

`setup.sh` instala paquetes del sistema (PostgreSQL, compiladores), Node 24.21.0 con
[mise](https://mise.jdx.dev) (versión fijada en `mise.toml`) y pnpm 12.6.0 con corepack; crea `.env`
con contraseña y `SESSION_SECRET` aleatorios, el rol y las tres bases, aplica migraciones, carga
los datos simulados e instala el navegador de pruebas. Se puede correr varias veces: nunca
sobrescribe un `.env` existente ni borra bases. Lo que **no** viaja con git: `.env` y los datos de
las bases (los simulados se regeneran; el catálogo real se importa con `pnpm catalog:import`).

### Pruebas de navegador (e2e)

`pnpm test:e2e` compila la app en `.next-e2e`, la levanta en el puerto 3210 contra
`E2E_DATABASE_URL`, re-siembra esa base y ejecuta los escenarios en viewport de teléfono y de
laptop. Primera vez: `pnpm exec playwright install chromium`. En Linux/WSL sin las librerías del
sistema de Chromium: `sudo pnpm exec playwright install-deps chromium`. Sin `sudo`, se pueden bajar a una
carpeta local y apuntar `LD_LIBRARY_PATH` a ella:

```bash
mkdir -p ~/.local/pwlibs && cd ~/.local/pwlibs && apt-get download libnspr4 libnss3 libasound2t64 \
  && for d in *.deb; do dpkg-deb -x "$d" root; done && cd -
LD_LIBRARY_PATH=~/.local/pwlibs/root/usr/lib/x86_64-linux-gnu pnpm test:e2e
```

Health check: `GET /api/health` → `{"status":"ok","db":"up"}`.

## Configuración (en OLYMPUS)

Desde 2026-12-11 ATLAS no tiene pantallas de configuración: números de parte, precios, rutas, procesos,
metas, motivos, turnos, impresión y cuentas de usuario se administran en OLYMPUS, que escribe por
`POST /api/v1/admin/config/{command}` (detalle en `docs/DESIGN.md` §11). Variables en `.env`:

- `OLYMPUS_URL`: dirección de OLYMPUS para el aviso que queda en la dirección vieja de configuración
  (sin ella sólo se muestra el texto).
- `OLYMPUS_SERVICE_TOKEN_SHA256`: sha256 del token de servicio de OLYMPUS (sin ella la API responde 401).

`pnpm user:create` sigue disponible para el primer usuario de una base vacía.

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

## Branding

El nombre del producto es **ATLAS — Manufacturing Traceability**. Logo oficial (2026-12-09):
`docs/branding/source/atlas-logo-2026-12-09.png`. La copia web `public/brand/atlas-lockup-2026-12-09.png`
y los íconos `src/app/icon.png` / `apple-icon.png` (la primera A) solo tienen el fondo blanco
vuelto transparente, recorte y reducción; nunca recoloreados ni deformados (detalle en
`docs/DESIGN_SYSTEM.md` §2). El arte es azul marino: va siempre sobre superficie clara.
Uso: logo completo en login y en el encabezado.
Los nombres técnicos (base de datos `trazabilidad`, tablas, rutas) no cambian.

## Sesiones por turno

La sesión dura hasta el fin del turno en que se inició y se cierra sola en el cambio de turno
(regla BR-01). Horario por defecto (se cambia en OLYMPUS, zona `America/Mexico_City`): L–V 07:30–15:30,
15:30–23:30 y 23:30–07:30; sábado 07:30–15:30 y 15:30–22:00; domingo sin turnos. El encabezado
muestra siempre quién está conectado y hasta qué hora.

## Escáner

Cualquier campo de escaneo acepta:

- lectores HID (USB/Bluetooth) que terminan con Enter o Tab;
- lectores **sin** terminador: un código completo seguido de ~150 ms sin teclas se envía solo;
- captura manual (botón IR);
- cámara del teléfono (API `BarcodeDetector` de Chrome Android; requiere HTTPS).

El QR y el Code 128 contienen **solo** el Load ID (`LOAD-000001`).

## Impresión de tickets

- Pantalla **Crear ticket** (`/tickets/nuevo`, rol Cycle Counter): crea la carga y abre la vista
  del ticket.
- Formato: **100 × 150 mm vertical**. La Zebra 105SLPlus imprime máximo 104 mm de ancho, así que
  la etiqueta de 15 × 10 cm se alimenta en vertical. QR arriba (~64 mm), Code 128 abajo (~92 mm
  de ancho). No se imprime cantidad, descripción ni estación.
- **IMPRIMIR** registra el evento `TICKET_PRINTED` en el servidor y después abre el diálogo de
  impresión del navegador (driver Zebra de Windows; escala 100 %, sin márgenes).
- Quién imprime (BR-27): Cycle Counter y Admin cualquier carga; Almacén devoluciones y material
  en pre-almacén/almacén. Si el ticket ya se imprimió, es **REIMPRESIÓN**: exige motivo, no crea
  otra carga ni otro Load ID y queda auditada como `TICKET_REPRINT`.
- **ZPL**: `GET /api/tickets/LOAD-000001/zpl` (con sesión y permiso). El QR va como bitmap
  `^GFA` porque `^BQ` nativo no pasa de ~26 mm. Los datos del usuario se sanean para que no puedan
  inyectar comandos ZPL.
- Impresión directa por red (puerto 9100): en OLYMPUS (Impresión) o en `system_config.printing` con
  `{"mode":"NETWORK_ZPL","host":"10.0.0.50","port":9100,"dpi":203,"darkness":0}`. Aparece el botón
  "Enviar directo a Zebra".

## Módulos de operación (Fase 5)

| Pantalla | Rol | Qué hace |
| -------- | --- | -------- |
| `/piso/enlace` | FORKLIFT | Enlazar cargas: origen → cantidad → destino → confirmar. El destino conserva su ID (`-m1`). |
| Ficha de carga (piso) | CYCLE_COUNTER | Antes de contar: "¿confirmas que la carga se encuentra aquí?" (mueve la carga al proceso) o "No está aquí" (avisa a Admin, BR-55). |
| Ficha de carga (piso/admin) | ADMIN | Retrabajo total o parcial (carga hija `LOAD-…-R1`), scrap, resolver HOLD a scrap; acomodar una carga con contraseña y descartar avisos de fuera de lugar (BR-55). |
| `/embarques` | WAREHOUSE (ADMIN) | Borrador → agregar cargas (parciales) → cerrar embarque (FOB, precio congelado). |
| `/devoluciones` | WAREHOUSE, ADMIN | Devolución parcial como carga nueva `RETURN-LOAD-…-R1`, en HOLD hasta su disposición. |
| Ficha admin | ADMIN | Corregir número de parte (la ruta congelada no cambia). |

Formatos de Load ID: `LOAD-000001`, hija de retrabajo `LOAD-000001-R1`, devolución
`RETURN-LOAD-000001-R1`. El sufijo `-m1` en pantalla es solo la revisión por enlace.

## Inventario físico mensual (Fase 6)

Campañas independientes de los roles globales (ver `docs/DESIGN.md`, BR-15, BR-29, BR-30):

1. **Admin** (`/admin/inventario-fisico`): crea la campaña, mantiene el catálogo de
   localizaciones (con su alcance esperado), agrega localizaciones y asigna personas con
   funciones temporales (Contador, Auditor, Validador, Corredor, …).
2. **Abrir conteo** toma el corte inmutable de ATLAS. Quien tenga asignaciones ve el botón
   **INVENTARIO FÍSICO** en `/piso`.
3. **Contador** (`/inventario` → CONTAR): escanea, ve solo identidad (PN), captura piezas. Nunca
   ve la cantidad del sistema ni diferencias.
4. **Cerrar conteo** → **Auditor** concilia (sistema vs físico, duplicados, faltantes,
   sobrantes, no registradas) → **Validador** valida cada localización.
5. **Cerrar campaña** congela el resultado; el historial de exactitud por localización queda en
   la lista de campañas. ATLAS no ajusta cantidades por el inventario.

## Exportes a Excel

ADMIN y Administrador (solo lectura) descargan en Excel lo que ven: historial de una carga, conciliación de
una campaña de inventario físico, inventario (con sus filtros), actividad (rango de fechas en el dashboard) y
estadísticas (selector de secciones, con los filtros aplicados y las notas DATA GAP). Detalle en
docs/DESIGN.md §13.

## Deployment

### Producción: instalar y actualizar desde GitHub

Producción es un clon de este repositorio en la rama `main`; **no** se copian carpetas. Ahí no se edita
nada: todo cambio llega por GitHub.

Primera vez (Linux/WSL con Node vía mise, pnpm y PostgreSQL, ver Instalación):

```bash
git clone https://github.com/SousaPace/Atlas.git ~/apps/atlas
cd ~/apps/atlas
cp .env.example .env          # llenar: DATABASE_URL de la base real, DATA_MODE=REAL, SESSION_SECRET, tokens…
scripts/prod/deploy.sh --install
```

Actualizar (cada vez que haya cambios en `main`):

```bash
~/apps/atlas/scripts/prod/deploy.sh
```

Baja `main`, instala dependencias, aplica migraciones, compila **mientras la versión anterior sigue
atendiendo** y reinicia (unos segundos sin servicio). Si algo falla, la versión anterior sigue arriba.
El servicio `atlas` (systemd de usuario) se reinicia solo si se cae y arranca con el sistema:
`systemctl --user status atlas`, log en `logs/web.log`.

### Requisitos del servidor

- Servidor Node 24 + PostgreSQL. A mano: `pnpm install && pnpm db:deploy && pnpm build && pnpm start`.
- Usa **HTTPS** en la red de planta (certificado interno): la cookie de sesión es `Secure` en
  producción y la cámara del teléfono requiere contexto seguro. Si temporalmente se sirve por HTTP,
  define `INSECURE_COOKIES=1` (no recomendado).
- `DATA_MODE=REAL` en producción (quita el banner MOCK e impide correr el seed).
- Rol de base de datos restringido (docs/DESIGN.md §13). Una vez por servidor, como superusuario:

  ```bash
  sudo -u postgres psql -v ON_ERROR_STOP=1 -v db=trazabilidad -v owner=trazabilidad \
    -v app_role=trazabilidad_app -v app_password='<contraseña aleatoria>' -f scripts/db/app-role.sql
  ```

  Luego en `.env`: `DATABASE_URL` con `trazabilidad_app` y `MIGRATE_DATABASE_URL` con `trazabilidad`
  (dueño). La app queda sin TRUNCATE, sin DDL y sin poder modificar el historial; las migraciones
  siguen corriendo con el dueño. Volver a correr el script si la base se recrea desde cero.
- `TRUNCATE` está bloqueado por trigger en toda base cuyo nombre no termine en `_test`/`_e2e`.
