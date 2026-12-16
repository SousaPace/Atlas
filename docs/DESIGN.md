# Diseño — ATLAS — Manufacturing Traceability

Documento vivo. Registra decisiones de arquitectura, modelo de datos, invariantes y
reglas de negocio pendientes (`BUSINESS RULE REQUIRED`).

## 1. Ambiente de desarrollo detectado (2026-09-25)

| Herramienta | Versión | Nota |
| ----------- | ------- | ---- |
| SO | Ubuntu 26.04 sobre WSL2 | proyecto en `/mnt/c/...` (disco de Windows) |
| Node.js | 24.21 (mise) | |
| pnpm | 12.6 | store en `/mnt/c/.pnpm-store` |
| PostgreSQL | 18.6, cluster `main` en `localhost:5432` | ya estaba corriendo |
| Git | 2.53 | sin identidad global; se configuró a nivel repo |
| Docker | no disponible | no es necesario |

Nota de rendimiento: en WSL2, trabajar en `/mnt/c` es notablemente más lento (I/O de
`node_modules`, file watching) que en el filesystem Linux (`~/...`). Funciona, pero si el
servidor de desarrollo se siente lento conviene mover el repo a `~/works/...`.

## 2. Stack final

- **Next.js 16 (App Router) + React 19 + TypeScript**: una sola app para admin, piso
  y estadísticas (la configuración se administra en OLYMPUS, §11). Server Actions para mutaciones desde
  la UI; Route Handlers (`/api/...`) para health, impresión, exportes y la API administrativa de OLYMPUS.
- **PostgreSQL** como única infraestructura. Sin Redis, colas ni microservicios.
- **Prisma 7.10** (estable; `latest` en npm apunta a un RC de Prisma 8, que se evita) con
  el driver adapter `pg`. Para `SELECT … FOR UPDATE`, triggers e índices parciales se usa
  SQL crudo dentro de las migraciones / transacciones.
- **Zod 4** para validar toda entrada del cliente.
- **Tailwind CSS 4**.
- **Vitest**: tests de dominio (puros, rápidos) y de integración contra PostgreSQL real
  (base `*_test` separada).
- **Autenticación propia** con sesiones en BD (cookie httpOnly con token aleatorio; en BD
  sólo el hash). Razón: necesitamos sesiones persistentes, revocables y auditables; una
  librería completa (NextAuth/Auth.js) añade complejidad sin beneficio para usuario+password
  internos. Hash de password con `scrypt` de Node (sin dependencias nativas).
- **bwip-js** para QR y Code 128 (SVG en navegador) y generación **ZPL** nativa
  (`^BQ` / `^BC`) para Zebra 105SLPlus.

## 3. Arquitectura en capas

```text
UI (React: src/app, src/ui)
  ↓ llama
Server Actions / Route Handlers   → autentica, valida con Zod, arma el comando
  ↓
Application (src/application)     → casos de uso; orquesta executor + dominio
  ↓
Domain (src/domain)               → reglas puras: decide(estado, comando, actor) → eventos | error
  ↓
Executor / Persistence (src/infrastructure)
  → transacción, idempotencia, lock de fila, persistir eventos + proyección
  ↓
PostgreSQL                        → constraints, índices únicos, triggers anti-edición
```

El dominio no importa React, Prisma, SQL ni HTTP. Es TypeScript puro y se prueba sin BD.

### Patrón de ejecución de comandos (núcleo)

```text
executeLoadCommand(cmd):
  BEGIN
    INSERT client_action(client_action_id, …)           -- idempotencia (PK única)
      ON CONFLICT → devolver resultado ya guardado, sin re-ejecutar
    SELECT … FROM load WHERE id = $1 FOR UPDATE          -- serializa operaciones sobre la carga
    si cmd.expectedVersion ≠ load.version → error "La carga cambió"   -- OBLIGATORIO en todo comando
    snapshot = cargar agregado (carga + pasos + sellos + holds …)
    eventos  = domain.decide(snapshot, cmd, actor)        -- puede lanzar DomainError
    INSERT load_event(…, load_version = version+1 …)      -- UNIQUE(load_id, load_version)
    UPDATE proyección (load, load_route_step, seal, hold …), version = version+1
    INSERT audit_log(…)
    UPDATE client_action SET result = …
  COMMIT
```

- Las **dos** protecciones de concurrencia se combinan: `FOR UPDATE` evita carreras entre
  operadores; `expectedVersion` evita que un operador actúe sobre una pantalla vieja.
- `UNIQUE(load_id, load_version)` en eventos es una tercera red de seguridad a nivel BD.
- Si el comando falla, la transacción revierte **también** el registro de idempotencia, así
  que un reintento legítimo puede volver a intentarse.

**No es event sourcing puro**: los eventos son el historial inmutable y auditable; las
tablas de proyección (`load`, `load_route_step`, …) se actualizan en la misma transacción y
son la fuente para consultas. Esto mantiene consultas simples y el historial completo.

## 4. Estructura de carpetas

```text
prisma/
  schema.prisma
  migrations/              incluye SQL manual: triggers, índices parciales, checks
  seed.ts
src/
  domain/                  PURO
    load/                  estados, agregado, decide(), invariantes
    route/                 congelado de rutas, avance, retrabajo
    permissions.ts         matriz rol → acción (única fuente de verdad)
    events.ts              tipos de evento
    errors.ts              DomainError con mensajes operativos en español
    ids.ts                 formato LOAD-000001, parsing de escaneos
  application/
    commands/              un archivo por caso de uso (createLoad, sealCycle, …)
    queries/               lecturas para vistas (dashboard, ficha, piso)
    ports.ts               interfaces (repositorios, impresora, fuentes externas)
  infrastructure/
    db/                    prisma client, executor transaccional, repositorios
    auth/                  sesiones, hashing
    printing/              ZPL, SVG, adaptador de impresora
    integrations/          adaptadores externos (vacíos por ahora, sólo interfaces)
  app/
    (auth)/login
    admin/                 desktop-first
    piso/                  mobile-first
    estadisticas/
    api/                   incl. v1/admin/config/[command] (OLYMPUS)
  ui/                      componentes compartidos (badges de estado, scanner input, …)
tests/integration/
docs/
```

## 5. Modelo de datos inicial

Convenciones: PK `uuid` salvo eventos/auditoría (`bigserial` para orden global). Timestamps
`timestamptz` asignados por el **servidor**. Snapshots (`*_snapshot`) donde la auditoría no
debe depender de datos maestros que pueden cambiar.

### Maestros / configuración

| Entidad | Campos clave | Notas |
| ------- | ------------ | ----- |
| `User` | username (único), displayName, passwordHash, role, active | Un rol por usuario |
| `Session` | tokenHash (único), userId, createdAt, expiresAt, lastSeenAt, revokedAt, userAgent | Vence al fin del turno (BR-01); logout revoca |
| `Process` | code (único, `process_no` de la fuente, p.ej. `42SH000`), name?, department?, targetMinutes, active, data_review_status | Operación. **No** decide Quality (eso es del paso, BR-05) |
| `Product` | partNumber (único), description, unitPrice (decimal), active | Cambios de precio → auditoría |
| `ProductRouteVersion` | productId, version, createdBy, createdAt, isCurrent | **Nunca se edita**: cambiar ruta = nueva versión |
| `ProductRouteStep` | routeVersionId, sequence (= step_order), processId, routing_seq?, requiresQualitySeal, step_class | UNIQUE(routeVersionId, sequence). `routing_seq` es dato de la fuente y puede repetirse. Límite técnico `MAX_ROUTE_STEPS = 50` (guard, no regla de planta) |
| `ShopOrder` | number (único), plannedQty, source (MANUAL/EXTERNAL) | **Sin PN fijo** (BR-10); el PN vive en cada carga |
| `InventorySection` | code, name, referenceImage, active | Croquis = imagen estática |
| `ProductionTarget` | period (DAY/WEEK/MONTH), productId nullable, quantity, effectiveFrom | |
| `SystemConfig` | key (PK), value jsonb, updatedBy, updatedAt | Impresora, tolerancias, dataMode… |

### Carga y ruta congelada

| Entidad | Campos clave |
| ------- | ------------ |
| `Load` | code `LOAD-000001` (único, secuencia PG), revision (para enlaces), shopOrderId, productId (PN actual), quantity, routeVersionId, currentStepId, workflowState, qualityState, inventoryState, shipmentState, version, createdBy, timestamps |
| `LoadRouteStep` | loadId, position, processId, processNameSnapshot, targetMinutesSnapshot, kind (NORMAL/REWORK), reworkId, status (PENDING/IN_PROCESS/COMPLETED/SKIPPED), arrivedAt, startedAt, completedAt |

La ruta se **copia** al crear la carga (no sólo se referencia la versión), así el congelado
no depende de que nadie toque la versión en el futuro.

### Operaciones

| Entidad | Campos clave | Constraint relevante |
| ------- | ------------ | -------------------- |
| `Seal` | loadId, routeStepId, type (CYCLE/QUALITY), userId, countedQty, eventId | **UNIQUE(routeStepId, type)** |
| `RcvReview` | loadId, decision (APPROVED/REJECTED), reason, userId, comment, eventId | append-only; REJECTED exige motivo (CHECK) y va con HOLD (BR-12) |
| `Hold` | loadId, reason, comment, createdBy/At, releasedBy/At, releaseComment | campos de liberación sólo se escriben una vez (trigger) |
| `Rework` | loadId, quantity, reason, returnToProcessId, requestedBy, authorizedBy, status, timestamps | |
| `ScrapRecord` | loadId, routeStepId, quantity, reason, userId | CHECK quantity > 0 |
| `LoadLineage` | parentLoadId, childLoadId, quantity, kind (MERGE/SPLIT/RETURN), operationEventId | genealogía como grafo; consulta con CTE recursivo |
| `Shipment` | number, customer, status, shippedAt, createdBy | |
| `ShipmentItem` | shipmentId, loadId, quantity, partNumberSnapshot, shopOrderSnapshot, unitPriceSnapshot, valueSnapshot | sobrevive a un archivado futuro de datos de piso |
| `CustomerReturn` | shipmentItemId, quantity, reason (RMA/PHYSICAL_EXCHANGE/OTHER), resolution (SCRAP/RESTOCK/PENDING), resultingLoadId | Σ devoluciones ≤ cantidad embarcada |
| `BlindCountSession` | sectionId, status (OPEN/CLOSED/RECONCILED), openedBy, closedBy | |
| `BlindCountEntry` | sessionId, loadId, scannedCode, countedQty, systemQtySnapshot, countedBy | systemQty se guarda pero **nunca** se envía a la vista del operador |

### Historial, auditoría, idempotencia

| Entidad | Campos clave | Protección |
| ------- | ------------ | ---------- |
| `LoadEvent` | id bigserial, loadId, loadVersion, type, occurredAt, actorId, routeStepId, payload jsonb, clientActionId | UNIQUE(loadId, loadVersion); trigger bloquea UPDATE/DELETE |
| `AuditLog` | id bigserial, actorId, action, entityType, entityId, before jsonb, after jsonb, metadata, clientActionId, createdAt | trigger bloquea UPDATE/DELETE |
| `ClientAction` | clientActionId (PK uuid), userId, actionType, requestHash, result jsonb, createdAt | PK garantiza no-duplicado |

Permisos: `Role` es un enum en BD; la **matriz de permisos vive en código**
(`src/domain/permissions.ts`), como única fuente de verdad, versionada y testeada. No se crea
tabla `Permission` (sería una segunda fuente de verdad).

### Ejes de estado

| Eje | Valores |
| --- | ------- |
| `workflowState` | `IN_PROCESS` · `WAITING` (paso completado, espera movimiento) · `ROUTE_COMPLETED` · `CLOSED` (consumida por enlace o embarcada completa) · `DEPLETED` (llegó a 0 piezas, BR-23) |
| `qualityState` | `OK` · `HOLD` · `REWORK` · `SCRAP` |
| `inventoryState` | `PRODUCTION` · `PRE_WAREHOUSE` · `WAREHOUSE` · `OUT` |
| `shipmentState` | `NOT_SHIPPED` · `PARTIALLY_SHIPPED` · `SHIPPED` |

Estado visual derivado para UI (`OK/HOLD/REWORK/WAITING/COMPLETED/BLOCKED`) se calcula en
dominio a partir de los 4 ejes; nunca se guarda.

## 6. Invariantes del dominio

1. Una carga no avanza de paso sin sello CYCLE; si el paso requiere Quality (bandera congelada del paso; por regla, el último paso productivo, BR-54), además sello QUALITY posterior al CYCLE.
2. Un paso tiene como máximo un sello de cada tipo (dominio + UNIQUE en BD).
3. Sólo el rol autorizado puede sellar (servidor; la UI sólo oculta).
4. La ruta de una carga es inmutable desde su creación; el retrabajo **agrega** pasos
   (kind=REWORK), nunca borra ni reescribe los originales.
5. La entrada a almacén sólo después de completar el último paso productivo de la ruta (BR-54).
6. Entrada a almacén confirmada por Warehouse (sin RCV digital, BR-44); un HOLD abierto lo
   impide. 42SH000 SHIP se cumple después, al escanear la caja en el andén (BR-54).
7. Carga con HOLD abierto no puede moverse, sellarse, enlazarse, entrar a almacén ni
   embarcarse (ver BR-06 para excepciones).
8. `quantity ≥ 0`; toda variación de cantidad genera un evento (anterior → nueva → diferencia).
   Un aumento nunca se aplica sin aprobación de ADMIN (BR-17). Llegar a 0 exige motivo y deja la
   carga en `DEPLETED` (terminal, nunca se borra; CHECK en BD: 0 piezas ⇒ estado terminal) (BR-23).
9. Enlace: Σ cantidades de origen = incremento en destino; siempre queda genealogía.
10. Devoluciones: Σ devuelto de un ShipmentItem ≤ cantidad embarcada.
11. Cambio de PN: nunca sobrescribe silenciosamente; evento con PN anterior y nuevo. La identidad de
    trazabilidad es el Load ID, no el Shop Order: un Shop Order puede tener cargas de varios PN y
    eso queda como evento `SHOP_ORDER_PN_DIFFERS` (BR-10).
12. Eventos y auditoría son append-only (triggers en BD).
13. Toda mutación lleva `clientActionId`; el mismo ID nunca produce efectos dos veces.
14. Toda mutación sobre una carga incrementa `version` exactamente en 1 por comando, y **todo**
    comando debe enviar la versión que el operador tenía en pantalla (`expectedVersion`); si la carga
    cambió, se rechaza y el operador debe revisar la información actualizada.
15. Inventario ciego: la vista del operador nunca recibe la cantidad del sistema.

## 7. Plan de fases

| Fase | Contenido | Criterio de "terminado" |
| ---- | --------- | ----------------------- |
| 0 | Bootstrap: Next, Prisma, PG, Vitest, lint, README | ✅ app levanta, health `db: up`, lint/typecheck/tests verdes |
| 1 ✅ | Schema + migraciones + triggers; dominio (estados, eventos, permisos, rutas congeladas, sellos, guards); executor con idempotencia y locking | tests de dominio + integración (duplicado, concurrencia, ruta congelada) |
| 2 ✅ | Flujo principal: crear carga → ticket → escanear → sellos → mover → … → pre-almacén → almacén (RCV digital retirado en BR-44) | flujo completo probado end-to-end contra BD |
| 3 ✅ | Admin: dashboard, buscador global, inventario, ficha de carga, timeline | consultas con tests de integración + e2e laptop/tablet |
| 4 ✅ | Piso: login por turno, scanner (HID con/sin Enter, cámara), acciones por rol | adelantado en Fase 2; e2e en viewport móvil |
| 5 ✅ | Enlace, hold, retrabajo, scrap, embarques, devoluciones, corrección de PN | dominio + integración + e2e (teléfono y laptop) |
| 6 ✅ | Inventario físico por campañas (conteo ciego, conciliación, validación, historial) | dominio + integración + e2e |
| 7 ✅ | Estadísticas: resumen ejecutivo + secciones (producción, inventario, pérdidas, procesos, calidad, embarques, inventario físico, usuarios), filtros combinables, DATA GAP documentados (§10) | dominio + integración (incl. inventario reconstruido = proyección) + e2e |
| 8 ✅ | Configuración (desde 2026-12-11 en OLYMPUS, §11): productos, rutas versionadas, procesos, precios con vigencia, metas por PN/turno/proceso, usuarios y roles, catálogo de motivos, turnos con vigencia, impresión; todo auditado (BR-36…41) | dominio + integración (incl. guardas en BD) + e2e |
| 9 ✅ | Hardening (§13): seguridad PostgreSQL (TRUNCATE bloqueado, rol de app restringido), freno de login persistente, concurrencia e idempotencia de las operaciones críticas, migraciones y catálogo real en BD desechable, exportes de inventario físico e historial, e2e al día | lint/typecheck/build limpios; unitarias, integración y e2e en verde; verificación de migraciones y catálogo documentada en §13 |

## 8. Reglas de negocio

### 8.1 Decididas

| ID | Decisión (2026-09-25) |
| -- | --------------------- |
| BR-01 | **Sesión por turno.** La sesión dura hasta el fin del turno en que se inició y se cierra automáticamente en el cambio de turno (y también con logout manual). Turnos por defecto (configurables): L–V 07:30–15:30, 15:30–23:30, 23:30–07:30; sábado 07:30–15:30 y 15:30–22:00 (la operación termina el sábado a las 22:00); domingo sin turnos; se reanuda el lunes 07:30. Login fuera de turno: la sesión vence en el siguiente límite de turno. Zona horaria de planta configurable (default `America/Mexico_City`). Aplica a todos los roles. |
| BR-02 | **Enlace: B conserva su Load ID**; `revision` de B se incrementa (se muestra `LOAD-000002-m1`). El ticket físico de B sigue siendo válido (el QR codifica sólo `LOAD-000002`). |
| BR-03 | **Enlace: mismo PN y mismo paso actual, sin HOLD; retiro parcial de A permitido.** A queda activa con el remanente, o CERRADA si se retiró completa. Genealogía `A → B (cantidad)`. |
| BR-04 | **Retrabajo regresa al proceso X y repite X y todos los pasos siguientes** de la ruta congelada. Se agregan pasos `REWORK`; los originales pendientes quedan `SKIPPED`, nunca se borran. |
| BR-05 | **(Revisada 2026-09-29) Quality en el paso con `routing_seq = 900`.** "900" es el **routing_seq** (hoy `42SH000` SHIP (FINISH)), **no** un `process.code`. Pasos anteriores → sólo Cycle Counter; el paso routing_seq 900 → Cycle Counter y **después** Quality. La necesidad de Quality pertenece al **paso de la ruta** (`ProductRouteStep.requiresQualitySeal`, por defecto `routing_seq == 900`), se congela en `LoadRouteStep.requires_quality_seal` y una versión futura de la ruta puede cambiarla sin tocar cargas existentes. `step_order` = orden real; `routing_seq` = dato de la fuente; `process_no` = operación. **Sustituida en parte por BR-54 (2026-12-16):** Quality va en el último paso productivo (el anterior a 42SH000), no en SHIP. **Sustituida por BR-55 (2026-12-16): Calidad ya no forma parte del proceso; ningún paso pide su sello.** |
| BR-07 | **Validación de Cycle Counter en cada paso**: `Escanear → revisar cantidad → [Confirmar \| Cambiar cantidad \| Cancelar \| Hold]`. Confirmar = sello CC, no modifica cantidad. Cambiar cantidad (disminución) = evento con anterior → nueva → diferencia, proceso, usuario, timestamp; cuenta como pérdida en estadísticas; **no sella** (CC confirma después con la nueva cantidad). Aumento = solicitud de discrepancia que **bloquea** la carga hasta ser aprobada/rechazada (ver BR-17). Cancelar = no cambia estado; se registra evento con motivo. |
| BR-08 | **Cycle Counter crea cargas.** La impresión se rige por BR-27. |
| BR-06 | **Colocar HOLD: Cycle Counter, Quality y Admin, directamente** (sin aprobación). Motivo obligatorio, usuario, proceso/ubicación, timestamp, comentario opcional. Bloquea el avance de inmediato. **Liberar HOLD: Quality o Admin**, con comentario. **BR-55 (2026-12-16): colocan y liberan HOLD Cycle Counter y Admin (Calidad salió del proceso).** |
| BR-18 | **El 900 no es obligatorio en toda ruta.** La ruta congelada de cada carga determina qué es obligatorio (sus pasos con `requiresQualitySeal`). Nunca usar `routing_seq`/`process` 900 como condición universal de entrada a almacén. (Hoy las 416 rutas reales terminan en routing_seq 900.) |
| BR-17 | **Aumento de cantidad**: CC solicita (anterior, propuesta, diferencia, motivo, proceso, usuario, timestamp); la carga queda bloqueada. **ADMIN aprueba o rechaza** en V1. Aprobado → cambia la cantidad con evento. Rechazado → conserva la cantidad y registra el rechazo. Quality no participa. |
| BR-12 | ~~Rechazo de RCV~~ **Retirada por BR-44.** Si Quality detecta un problema en pre-almacén coloca un HOLD normal (BR-06). |
| BR-10 | **Shop Order**: captura manual o por escaneo. No está atado a un único PN; si se usa con otro PN se permite y se registra `SHOP_ORDER_PN_DIFFERS` (auditable). La identidad de trazabilidad es el Load ID. |
| BR-23 | **Cantidad 0**: CC puede llevar la carga a 0 con motivo obligatorio. Queda `DEPLETED` (terminal), no se borra, conserva todo el historial y no puede continuar ni entrar a almacén. |
| BR-24 | **FOB**: un embarque que salió es definitivo. No hay flujo de "reabrir embarque"; todo retorno pasa por devolución/RMA. |
| BR-22 | **FORKLIFT** mueve físicamente la carga al siguiente proceso y a pre-almacén; no valida nada (ni CC, ni Quality, ni RCV). Flujo: CC valida → FORKLIFT mueve → siguiente proceso; al terminar la ruta: última validación (routing_seq 900: CC + Quality) → FORKLIFT a pre-almacén → almacén. Cada movimiento registra carga, origen, destino, usuario y timestamp. **Ver BR-54 (2026-12-16):** la ruta productiva termina en el paso anterior a 42SH000; FORKLIFT lleva la carga al almacén y Almacén confirma la entrada. **Sustituida por BR-55 (2026-12-16): el montacarguista ya no registra movimientos en producción; el Cycle Counter confirma la ubicación.** |
| BR-20 | **Enlace: FORKLIFT** (escanea origen, luego destino, confirma). **Retrabajo: QUALITY** solicita/autoriza; **ADMIN** como excepción administrativa (queda marcado `administrative`). CC y FORKLIFT no autorizan retrabajos. |
| BR-04b | **Retrabajo parcial = carga hija** con Load ID nuevo `LOAD-000001-R1` (`-R2`, …; anidable) y ticket propio. El padre conserva su ID y el resto de piezas. El historial NO se copia: la hija referencia al padre por genealogía (`SPLIT`). La hija corre la ruta de retrabajo (X y siguientes, pasos `REWORK`). |
| Scrap | **QUALITY y ADMIN** registran scrap. CC registra *pérdida de conteo*, nunca scrap (eventos distintos: `QUANTITY_ADJUSTED` vs `SCRAP_RECORDED`). Con HOLD abierto el scrap normal está bloqueado; existe la acción explícita **"Resolver HOLD a scrap"** (libera con resolución `SCRAP` + registra scrap, auditado). Todo a scrap ⇒ cantidad 0, `DEPLETED` + calidad `SCRAP`. |
| BR-13 | **Embarque parcial permitido** sin crear carga nueva: el `ShipmentItem` registra la cantidad; la carga conserva el resto. **WAREHOUSE** crea y cierra; ADMIN puede intervenir. Al cerrar se congela precio y valor en la partida (nunca se recalcula). Los borradores no pueden apartar más piezas de las que hay. |
| BR-14 | **Devolución = carga nueva** `RETURN-LOAD-000001-R1` ligada a carga original, embarque y partida (genealogía `RETURN`). Nunca se reactiva la original (recibe solo el evento `RETURN_RECEIVED`). Parciales permitidas; Σ devuelto ≤ embarcado (app + trigger). **QUALITY** registra y decide disposición: `SCRAP` (explícito) o `RESTOCK`. **BR-55 (2026-12-16): registran y deciden devoluciones Almacén y Admin.** |
| BR-11 | **Corrección de PN (ADMIN)**: evento `PN_CORRECTED` con PN anterior, nuevo, motivo, usuario y hora; **la ruta congelada no cambia**. Cambiar la ruta de una carga existente sería otra operación administrativa explícita (no implementada en V1). |
| Login | Auditoría de acceso: `LOGIN_SUCCESS`, `LOGIN_FAILED` (con razón: usuario desconocido/inactivo/contraseña), `LOGIN_BLOCKED` (intentos durante el bloqueo), con usuario intentado, IP y user agent. Nunca se guardan contraseñas. (Registros previos al 2026-09-25 usan `LOGIN`.) |
| BR-25 | **Enlace (V1, sin excepciones):** ambas cargas en **producción**, **mismo PN** (aunque otra PN tenga la misma ruta), **mismo proceso**, **mismo estado de validación**, **misma ruta restante**, ninguna en **HOLD**, **retrabajo**, **almacén** ni **embarcada**. Se suman cantidades; ambas conservan ID, historial y genealogía; el origen vaciado queda `CLOSED`, nunca se borra. Otros estados serán una regla independiente. |
| BR-26 | **Devolución que vuelve a inventario pasa por pre-almacén:** devolución → carga de devolución (HOLD) → disposición de Calidad → pre-almacén → almacén (RCV en papel, BR-44). Nunca aparece como inventario disponible antes. Vínculos conservados: carga original, embarque, ShipmentItem, cantidad, motivo, disposición. El HOLD automático de la devolución **solo** se resuelve con la disposición (no con "liberar HOLD" ni "HOLD a scrap"). |
| BR-27 | **Impresión:** crear carga ≠ imprimir. Permisos: **Cycle Counter** (cualquier carga), **Warehouse** (devoluciones y material en pre-almacén/almacén), **Admin** (cualquiera). Quality/Forklift no imprimen (el rol RCV es legado, BR-44). El servidor decide PRINT vs **REPRINT** (según historial); la reimpresión exige **motivo**, nunca crea otra carga ni otro Load ID. Auditoría `TICKET_PRINT` / `TICKET_REPRINT` con Load ID, usuario, timestamp y motivo. |
| BR-28 | **Un retrabajo abierto a la vez** por carga, y **nunca con HOLD abierto** (total o parcial). Primero se resuelve la situación actual. Una **devolución** puede ir a retrabajo por disposición (`REWORK`), **como la carga de devolución**, usando la ruta congelada de la carga original como referencia; la original nunca se reabre. (Interpretación: el retrabajo de una carga hija es de la hija; el padre puede separar otra hija si él mismo no tiene retrabajo ni HOLD abiertos.) |
| BR-15 | **Inventario físico = verificación, no ajuste.** Una diferencia (sistema 500, físico 487 → −13) se registra y concilia; ATLAS **nunca** modifica cantidades por el inventario. Cualquier corrección posterior se hace con los flujos operativos auditados. El resultado de cada campaña se conserva para medir precisión y detectar localizaciones con discrepancias recurrentes. |
| BR-29 | **Inventario mensual por campañas**, independiente de los roles globales. ADMIN crea la campaña, agrega localizaciones (catálogo con alcance esperado: procesos y/o etapas) y asigna personas por localización con **funciones temporales**: CONTADOR, AUDITOR, VALIDADOR, CORREDOR, recolección de marbetes, coordinación (varias personas por función). Ciclo: Preparación → Conteo (se toma el **corte** de ATLAS) → Conciliación → Cerrada. **CONTADOR** captura a ciegas (nunca ve sistema ni diferencia). **AUDITOR** concilia línea por línea; **VALIDADOR** valida la localización (todas las líneas con diferencia/alerta conciliadas); **ADMIN** supervisa todo. Quien fue contador de una localización (asignado o con capturas) no audita ni valida esa localización. Capturas inmutables (solo anulación propia con motivo mientras el conteo está abierto). |
| BR-30 | **Duplicados:** se conservan todas las capturas, no se bloquean ni reemplazan, y **no se suman**. Misma localización → "posible doble conteo"; distinta → "posible error de ubicación". El Auditor elige la captura válida o la cantidad verificada. También se marcan: fuera de su localización, cambió durante el conteo, creada después del corte, inactiva en ATLAS, código desconocido, no contada (faltante). |
| BR-16 | Almacén es una etapa posterior a la ruta (pre-almacén → almacén), no un paso de la ruta. `42SH000` SHIP (FINISH) es el **último paso productivo** de la ruta, no el embarque: no crea un Shipment (BR-13 sigue siendo independiente). **Sustituida por BR-54 (2026-12-16):** 42SH000 ya no es paso productivo; se cumple en el andén. |
| BR-36 | **Precios con historial y vigencia (2026-09-28).** Cada PN tiene registros `precio + vigente desde`; un cambio nunca sobrescribe ni borra el anterior. Se pueden programar precios futuros. Nunca dos precios vigentes al mismo tiempo para un PN (único por PN + vigencia). Un precio ya vigente no se borra: se **corrige** con motivo (queda el registro reemplazado); un precio futuro que aún no aplica se puede **cancelar** con motivo. Todo auditado (usuario, hora). Estadísticas valúan con el precio vigente en la fecha del evento; los embarques conservan su precio congelado. Cierra DG-01. |
| BR-37 | **Cambio de rol permitido.** ADMIN puede cambiar el rol de un usuario (se cierran sus sesiones). Cada evento guarda el rol del actor en ese momento (`actor_role`). Cierra DG-02 (eventos anteriores sin rol: se muestra el rol actual, marcado). |
| BR-38 | **Desactivación lógica, nunca borrado.** Producto inactivo: no aparece para nuevas operaciones, pero **sí permite cargas nuevas** (decisión del usuario 2026-12-09, OLY-013: "siempre debo de poder imprimir tickets"; aparece en Crear ticket); las cargas existentes siguen normal y conserva rutas, precios e historial. Proceso inactivo: no se agrega a rutas nuevas; **no puede desactivarse mientras esté en una ruta vigente** (primero se publica una ruta sin él); las cargas con ese proceso en su ruta congelada lo completan normal. Nunca se modifica una ruta congelada. Activar/desactivar exige motivo y queda auditado; reactivar es la misma entidad. |
| BR-39 | **Catálogo de motivos (DG-04).** Motivos configurables por categoría (HOLD, retrabajo, pérdida de conteo, scrap; "rechazo RCV" sólo como histórico, BR-44). En piso se elige un motivo del catálogo y se puede agregar comentario libre. Los motivos se desactivan, nunca se borran; los registros guardan el motivo usado (id + texto al momento). |
| BR-40 | **Metas por PN y opcionalmente turno/proceso (DG-05).** No se exige configurar todas las combinaciones; se usa la meta más específica que exista (ver §10). Una meta nueva con vigencia reemplaza a la anterior desde su fecha; nunca se borra historial. |
| BR-41 | **Turnos con vigencia (DG-06).** El horario de turnos tiene fecha de vigencia; un cambio no modifica el histórico: cada evento se interpreta con el horario vigente el día en que ocurrió. Todo cambio de configuración queda auditado y no se borra configuración histórica referenciada. |
| BR-44 | **RCV se realiza externamente en papel por Quality y no forma parte del workflow digital de ATLAS (2026-09-29).** Flujo: … → routing_seq 900 (CC + Quality) → FORKLIFT → pre-almacén → almacén (Warehouse). No hay sello, aprobación ni rechazo RCV digital; la entrada a almacén no lo exige. Legado conservado sólo para historia/auditoría: eventos `RCV_APPROVED`/`RCV_REJECTED`, tabla `rcv_review`, enum `RcvDecision`, categoría de motivo `RCV_REJECT` y el rol `RCV` (no asignable; usuarios existentes sólo consultan). **Ver BR-54 (2026-12-16):** CC + Quality en el último paso productivo → FORKLIFT → entrada a almacén → 42SH000 en el andén. |
| BR-45 | **Basurero de cargas (2026-12-14, decisión del dueño).** ADMIN y SUPERADMIN pueden mandar al basurero una carga **sin actividad** (solo creada y con ticket impreso: sin sellos, movimientos, cambios de cantidad, HOLD, scrap, retrabajo, enlaces, conteos, devoluciones ni embarques), con **motivo y su propia contraseña**. En el basurero la carga no aparece en inventario, piso, búsquedas, dashboard, conteos ni estadísticas; al escanearla se ve "EN BASURERO" y no se puede operar. Se puede **reactivar** (sin contraseña) durante **7 días**; después se **elimina por completo** sola (revisión cada hora y al abrir la pantalla Basurero). "Eliminar ya" la borra antes, con contraseña. El borrado quita la carga, su ruta congelada y sus eventos; solo queda una línea `LOAD_PURGED` en `audit_log`. El código LOAD-xxxxxx no se reutiliza. 5 contraseñas incorrectas en 15 min bloquean la acción (`TRASH_PASSWORD_FAILED`). Guardas en BD: `load_purge_guard()` (migración `20261214120000_load_trash`). |
| BR-46 | **Conversión a variantes M (2026-12-14, decisión del dueño).** Un número de parte `X-M1`, `X-M2`… es la misma pieza `X` después de un cambio en maquinado; cada variante es un número de parte propio con su ruta ERP. La conversión se hace **solo en el paso de maquinado** de la carga base (proceso del departamento CNC 101: 42MC…, 42CN…), con la validación de Cycle Counter pendiente, y **la hace Cycle Counter** (y SUPERADMIN). **La conversión es la validación.** De una carga pueden salir varias variantes (p. ej. 300 → 100 M1 + 100 M2 + 100 M3). Cada una es una **carga nueva** (Load ID nuevo y ticket propio, mismo Shop Order, genealogía `CONVERSION`) que sigue **su propia ruta**: los pasos anteriores a su maquinado quedan omitidos (`42OT999` incluido), su maquinado queda validado con la cantidad convertida y lo siguiente es lo que diga su ruta (SHIP, SAND/FILE…). Lo que no se convierte se queda en la carga base, validado en su maquinado, y sigue su ruta; si no queda nada, la base se **cierra** (nunca se borra). Pendiente: DR-293 y DR-296 tienen variantes M pero su ruta base no tiene paso de maquinado. |
| BR-47 | **Un solo inventario: carga FG ↔ cajas del almacén (2026-12-15, decisión del dueño).** Una carga FG entra al almacén **solo** colocándola en su caja: **una carga = un ticket = una caja** (2026-12-16, decisión del dueño). Warehouse captura un lugar (rack·lado·posición o área AD que acepte FG); la caja lleva todas las piezas de la carga. La caja queda ligada a la carga (`warehouse_box.load_id`), es FG, con el número de parte de la carga y fecha de hoy; mismas validaciones que la captura (6 cajas por posición, zona). El comando genérico ENTER_WAREHOUSE ya no se acepta. Embarque completo (la carga queda en 0) → su caja se da de baja con motivo "Embarcada en SH-…". Las 1,528 cajas del inventario inicial (importadas de Argos) quedan sin carga. Solo FG; las cajas WIP no se ligan. Pendiente: embarque parcial, scrap o HOLD de una carga ya en almacén (qué caja se reduce). Argos lo ve por el contrato v1 (`loadCode`). |
| BR-50 | **Programación de embarques: andén y ventana de atención (2026-12-15, decisión del dueño).** Los embarques próximos se capturan en ATLAS (WAREHOUSE/ADMIN, permiso `shipment.manage`): a un embarque en borrador se le asigna andén (1–4) y ventana de atención en fecha de planta (`window_start`–`window_end`, p. ej. 10:00–11:00); la hora del embarque es el inicio de la ventana. Ambos o ninguno; solo borradores (uno embarcado o cancelado conserva lo que tenía). Se puede quitar de la agenda. Tablero de almacén y TV de andén leen esto. Auditoría `SHIPMENT_SCHEDULED`. Migración `20261215140000_shipment_schedule`. |
| BR-51 | **Tablero de almacén (2026-12-15, decisión del dueño).** Pantalla de TV `/tablero/almacen`, una sola pantalla sin scroll, se actualiza cada 30 s. **Por llegar** = dos cifras separadas: cargas en pre-almacén (ruta terminada, `PRE_WAREHOUSE`) y cargas en su último paso (no queda paso PENDING después del actual). **Embarques de hoy** = embarques en borrador o embarcados con ventana en el día de planta, por hora: ventana, andén, cliente, cargas, cajas (cajas del almacén ligadas a esas cargas, BR-47) y piezas. **WIP listo para acabado / maquinado** = cajas WIP según el departamento del SIGUIENTE paso de la ruta vigente del PN después del paso donde se quedó la caja: 120 = acabado; 100 y 101 = maquinado (ojo: 42RB granalla está en 100 en el catálogo ERP). Otro departamento o sin paso siguiente = "otro WIP"; sin ruta o sin paso registrado = DATA GAP ("sin dato"), nunca se adivina. Acceso: usuario con `warehouse.boxes.view` o enlace con clave (`?k=`, sha256 en `TABLERO_TOKEN_SHA256`) para TVs sin sesión (BR-01 cierra sesiones en cada cambio de turno). |
| BR-52 | **Andén: checklist, escaneo y salida (2026-12-15, decisión del dueño).** Una carga = un ticket = una caja; varias cajas pueden tener mismo SO, PN y cantidad. TV por andén `/tablero/anden/N`: andén, cliente, ventana, contenido por SO+PN y checklist de cajas del embarque que el andén atiende (el borrador más próximo de cualquier fecha con cajas pendientes: atrasados, de hoy o futuros). El montacarguista escanea cada caja al subirla (`/piso/anden`, permiso `shipment.load`: FORKLIFT, WAREHOUSE, ADMIN, SUPERADMIN); una caja que no va en ese camión se rechaza. Completo → se imprime la hoja de confirmación carta (SO/PN, detalle de cajas, firmas almacén/montacarguista/transportista) y se registra la impresión. Solo con todas las cajas escaneadas y la hoja impresa se puede marcar embarcado (`shipment.ship`: FORKLIFT, WAREHOUSE, ADMIN, SUPERADMIN). Agregar o quitar una caja anula la hoja impresa. Migraciones `20261215160000_shipment_item_loaded`, `20261215170000_shipment_confirmation_print`. |
| BR-53 | **Embarques tarde (2026-12-15, decisión del dueño).** Un borrador cuya ventana ya terminó y sin cajas escaneadas se mueve solo (cada minuto) al primer hueco de su mismo andén, desde ahora, que dure lo mismo que su ventana; si no hay hueco antes de fin del día de planta, va al final de la cola del andén. Los que se están cargando o van a tiempo no se mueven. Se guarda la ventana acordada (`original_window_*`) y se audita `SHIPMENT_RESCHEDULED` (sistema). Almacén puede reacomodar a mano (acuerdos con clientes): eso borra la ventana original. Migración `20261215180000_shipment_reschedule`. |
| BR-54 | **SHIP al embarcar, no en producción (2026-12-16, decisión del dueño).** `42SH000` SHIP (FINISH) deja de ser paso productivo. La ruta productiva termina en el paso anterior (p. ej. la CNC): ahí valida Cycle Counter **y Calidad** (la bandera de Calidad se congela en ese paso al crear la carga; SHIP nunca lleva sellos). FORKLIFT mueve la carga al almacén y queda el paso **"Entrada a almacén"**: Almacén confirma que llegó escogiendo su lugar (BR-47); desde ahí es FG. Ya no existe "pre-almacén" como lugar: el estado interno `PRE_WAREHOUSE` significa "por confirmar entrada a almacén". SHIP se cumple cuando el montacarguista escanea la caja al subirla al camión en el andén (BR-52; evento `SHIP_STEP_COMPLETED`); si la caja se quita del embarque o el embarque se cancela antes de salir, SHIP vuelve a pendiente (`SHIP_STEP_REOPENED`). SHIP no cuenta en tiempos de proceso ni en cumplimiento de validaciones. Aplica a cargas nuevas; las existentes eran de prueba. Rutas sin 42SH000: terminan igual en la entrada a almacén. Migración `20261216100000_ship_step_at_dock`. **BR-55 (2026-12-16): sin Calidad; contar el último paso productivo manda la carga sola a la entrada a almacén.** |
| BR-55 | **Sin Calidad; el Cycle Counter confirma dónde está la carga (2026-12-16, decisión del dueño).** (1) Calidad sale del proceso: ningún paso pide su sello (las banderas congeladas antes se ignoran), el rol QUALITY deja de asignarse y sus usuarios se desactivan (historial conservado). HOLD lo colocan y liberan Cycle Counter y Admin; retrabajo, scrap y HOLD→scrap son de Admin; las devoluciones las registran y deciden Almacén y Admin. (2) El montacarguista ya no registra movimientos en producción. Antes de contar, el Cycle Counter ve "Estás escaneando LOAD-… en <proceso>. ¿Confirmas que la carga se encuentra aquí?": confirmar mueve la carga a ese proceso si venía del anterior (`PROCESS_MOVED` por el CC) o confirma el proceso donde ya estaba (`LOCATION_CONFIRMED`); sin confirmación no se puede contar (`location_confirmed_at`). Crear la carga confirma su primer paso. Contar el último paso productivo manda la carga sola a la entrada a almacén. (3) "No está aquí": no deja contar, el Cycle Counter indica dónde está (un proceso de la ruta o texto libre) y queda un aviso abierto (`misplacement_report`) en el tablero de administración ("Fuera de lugar") para Admin y Superadmin. Admin lo descarta (la carga se queda donde estaba) o acomoda la carga con su contraseña en el proceso actual o uno posterior (o al fin de la ruta): los pasos que se saltó se rellenan con un sello CC a su nombre y la cantidad de la carga (`STEP_FILLED_BY_ADMIN`, sin hora de llegada), y el aviso queda resuelto (`LOAD_RELOCATED`). Para regresar a un proceso ya hecho se usa Retrabajo. Migración `20261216120000_cc_location_no_quality`. |
| BR-45 | **Clase del paso de ruta** (`OPERATIONAL` / `SYSTEM` / `REVIEW_REQUIRED`), versionada con la ruta y congelada en la carga. Definición conceptual (2026-09-29): **OPERATIONAL** → puede requerir CC y movimiento físico según la ruta; **SYSTEM** → paso administrativo/de sistema, por defecto sin sello CC ni movimiento físico; **REVIEW_REQUIRED** → comportamiento no confirmado. La importación no decide por el nombre: todo paso importado queda `REVIEW_REQUIRED`. Reclasificar = publicar una nueva versión de la ruta (nunca cambia rutas congeladas). La mecánica de piso de SYSTEM y REVIEW_REQUIRED sigue pendiente (BR-48), pero ya no impide crear cargas (2026-12-09). |
| BR-46 | **Calidad del dato ≠ estado operativo.** `data_review_status` (OK / REVIEW) + notas en Product y Process; `REVIEW` no desactiva nada. Los PN importados quedan activos. |
| BR-47 | **Precio desconocido ≠ $0.** Un PN puede no tener precio (NULL). Ningún valor monetario lo suma como $0: se excluye del monto y se indica cuántas piezas/líneas quedan sin precio ("incompleto"). Los embarques guardan `unit_price_snapshot` NULL si no había precio. |
| BR-49 | **Administrador de solo lectura** (`ADMIN_READONLY`, 2026-10-08). Ve todas las pantallas de administración (dashboard, inventario, fichas, inventario físico incl. conciliación global, estadísticas) y descarga todos los exportes; **no** puede ejecutar ninguna acción: está sólo en `load.view`, `admin.view` y `stats.view`. Interpretación a confirmar: no se le asignan funciones de inventario físico (contar/auditar/validar) y, si tuviera una previa, no puede usarla. |
| B6 | **Datos simulados vs reales.** Además de `DATA_MODE` del entorno, la base guarda su marca en `system_config.dataMode` (el seed pone `MOCK`; la importación real pone `REAL`). El seed se niega en una base `REAL`; el importador se niega con `DATA_MODE≠REAL`, en una base `MOCK`, o en una base sin marca que ya tenga productos/procesos. |

### 8.2 BUSINESS RULE REQUIRED (pendientes)

| ID | Situación | Comportamiento provisional (sin inventar regla) |
| -- | --------- | ------------------------------------------------ |
| BR-31 | **Canal lateral del conteo ciego:** un Contador con rol global (p. ej. Calidad o Cycle Counter) puede abrir la ficha de piso de una carga y ver su cantidad mientras la campaña está en conteo. ¿Se oculta la cantidad en todas las pantallas para quien es Contador durante el conteo, o basta con la disciplina operativa (normalmente la operación se detiene durante el inventario)? | Hoy la pantalla de conteo no revela cantidades; las fichas de piso sí (sin cambios). |
| BR-19 | ¿Se requiere alguna validación adicional para entrar a almacén cuando la ruta no incluye 900? | Sólo aplica lo general: ruta completa + pre-almacén, sin HOLD. |
| BR-06c | ¿Qué acciones siguen permitidas con HOLD abierto (scrap, retrabajo)? | Bloquea todo excepto consultar, liberar y colocar otro HOLD. |
| BR-09 | ¿Alguien marca "inicio de proceso" o el tiempo se mide desde la llegada al paso? | Se registra llegada (movimiento) y completado (sello). No hay acción "iniciar". |
| BR-21 | ¿ADMIN puede dar sellos CC/Quality o crear cargas? | No (sólo los roles nombrados). |
| BR-32 | **¿Qué cuenta como "producción"?** (estadísticas, metas) | Piezas que **entran a almacén** (cantidad de la carga en ese momento). Solo la primera entrada de cada carga; no cuentan cargas de devolución ni hijas de retrabajo cuyo padre ya había entrado a almacén. |
| BR-33 | **¿Cómo se aplican las metas?** ¿Se prorratean entre día/semana/mes? ¿La meta diaria aplica a días sin turno? ¿Periodo en curso = meta completa o proporcional? | Cada agrupación usa solo metas de su periodo (sin conversión ni prorrateo); la diaria solo en días con turnos; periodo parcial = meta completa marcada "parcial"; el cumplimiento solo cuenta periodos iniciados; sin PN = meta global, con PN = meta del PN. |
| BR-34 | **¿Qué es una carga "detenida"?** ¿Esperar al montacargas cuenta? ¿Con qué límite? | HOLD abierto, bloqueada por aumento pendiente, o más tiempo en su proceso actual que su meta. La espera de montacargas no cuenta (no hay límite definido). |
| BR-35 | **Fórmulas**: % de cumplimiento de validaciones (¿cantidad o también oportunidad/tiempo?) y % de producción que entra a retrabajo (¿sobre qué base?). | Validaciones = sellos dados ÷ sellos requeridos de los pasos alcanzados en el periodo (sin límite de tiempo). Retrabajo = piezas enviadas a retrabajo ÷ piezas producidas (BR-32) en el mismo periodo. |
| BR-42 | **Catálogo de motivos vacío.** ¿Qué pasa si una categoría no tiene motivos configurados? | Se acepta texto libre en esa categoría (no se bloquea la planta). En cuanto hay un motivo activo, la lista es obligatoria y el texto libre se rechaza. |
| BR-43 | **Vigencias y correcciones de configuración.** ¿Quién/cuándo? | Horario de turnos: desde mañana o después (cancelable antes de iniciar). Metas: desde hoy o después; una meta ya aplicada no se corrige, se reemplaza con otra fila (no hay corrección retroactiva de metas). Precio: futuro o "desde ahora"; corregir un precio aplicado revalúa lo que se valuó con él (excepto embarques). Un Admin no puede cambiar su propio rol ni desactivarse. Contraseña mínima 8 caracteres. |
| BR-48 | **Qué hacen en piso los pasos `SYSTEM` y `REVIEW_REQUIRED`** (qué representan `42OT999` System Generated Inventory, `42CM000` y demás ambiguos; ¿cómo avanza la carga por un paso SYSTEM?). | **Decisión del usuario 2026-12-09 (OLY-013): "siempre debo de poder imprimir tickets".** Se quitó el candado: crear una carga (y su ticket) ya no se rechaza por pasos SYSTEM/REVIEW_REQUIRED, por un proceso inactivo en la ruta ni por rutas de más de 50 pasos; la ruta se congela tal cual, con su clase. Hoy el piso no distingue la clase: un paso SYSTEM/REVIEW_REQUIRED se trabaja igual que uno OPERATIONAL (confirmación CC, movimiento de montacargas y Calidad si el paso la pide). Qué debe hacer cada clase en piso sigue pendiente (BUSINESS RULE REQUIRED). |

## 9. Deuda técnica conocida

| Tema | Detalle | Acción |
| ---- | ------- | ------ |
| `pg` DeprecationWarning | `@prisma/adapter-pg` 7.10 encola consultas en la conexión de una transacción interactiva; `pg` 8 las serializa (correcto) pero advierte que `pg@9` lo prohibirá. | Mantener `pg` en `^8` hasta que Prisma lo resuelva; revisar al actualizar Prisma. |
| TRUNCATE | ~~Los triggers append-only no cubren `TRUNCATE`.~~ Resuelto en Fase 9 (§13): trigger `forbid_truncate` en todas las tablas + rol de app sin `TRUNCATE`. | Tablas nuevas: agregar su trigger `<tabla>_no_truncate` en la misma migración. |
| Bloqueo de login | ~~En memoria.~~ Resuelto en Fase 9 (§13): se lee de `audit_log`. | — |
| Números de carga | `load_code_seq` no es transaccional: una creación rechazada (p. ej. shop order o producto inválido) o revertida consume un número, así que puede haber saltos (LOAD-000001 rechazada → la siguiente es LOAD-000002). No se pierde ningún dato. | Si el negocio exige folios sin huecos, es una regla nueva (BUSINESS RULE REQUIRED). |
| Zona horaria de la sesión PG | `@prisma/adapter-pg` escribe fechas como hora UTC sin zona y lee `timestamptz` como UTC: con la sesión en otra zona (el servidor local usa `America/Mexico_City`) cada instante quedaba corrido por el offset. Corregido (2026-09-28) forzando `TimeZone=UTC` en todas las conexiones (app, seed, tests + prueba de regresión). | Los datos de desarrollo creados antes quedan 6 h corridos: re-sembrar (`pnpm db:reset`). |
| Estadísticas: evolución de inventario | Se reconstruye desde `load_event` (subconsultas laterales por carga × periodo). Bien para el volumen actual. | Si crece el volumen, snapshot diario materializado. |
| Acciones pendientes por rol | Lee el snapshot de cada carga viva (N consultas en lotes de 20). | Si crece el volumen, derivarlo en SQL. |

## 10. Estadísticas (Fase 7)

`/admin/estadisticas` (permiso `stats.view`). Resumen ejecutivo arriba y secciones por pestaña. Toda
cifra sale de datos que ATLAS registra; lo que no se puede calcular se marca **DATA GAP** (con el dato
exacto que falta) y las definiciones no decididas son **BUSINESS RULE REQUIRED** (BR-32…35). Ambos se
muestran en la propia pantalla ("Cómo se calcula · DATA GAP · reglas pendientes").

**Filtros** (en la URL; solo se consultan al presionar *Aplicar filtros*): periodo (Hoy, 7 días,
Este mes —default—, Mes anterior, rango ≤ 366 días), número de parte (PN actual de la carga: una
corrección de PN corrige la identificación), proceso, turno (ocurrencias reales del turno en el
periodo, incluidos los que cruzan medianoche), localización, usuario y agrupación (día/semana/mes).
Cada sección muestra solo los filtros que puede usar; los demás se conservan y se avisa "No aplica a
esta sección". Un valor inexistente vacía solo las métricas que usan ese filtro.

| Sección | Filtros | Fuente |
| ------- | ------- | ------ |
| Producción | PN, proceso (solo "por proceso"), turno | `WAREHOUSE_ENTERED` (BR-32), cantidad reconstruida del historial; metas de `production_target` (BR-33) |
| Inventario | PN, proceso | proyección `load` (actual) y reconstrucción desde `load_event` (evolución) |
| Pérdidas | PN, proceso, turno, usuario | `QUANTITY_ADJUSTED` (DECREASE_BY_CC) y `scrap_record`, siempre separados |
| Procesos | PN, proceso, turno | `load_route_step` (llegada → completado vs meta congelada); WIP y detenidas ahora (BR-34) |
| Calidad | PN, proceso, turno, usuario | `hold`, `rework`, `rcv_review` |
| Embarques | PN, turno, usuario | `shipment_item` (precio congelado), `customer_return` |
| Inventario físico | PN, localización | campañas CERRADAS, conciliación recalculada; precios del corte |
| Usuarios | PN, proceso, turno, usuario | `load_event`, `seal`, `inventory_count`; pendientes con `nextRequirement` |

**DATA GAP**

| ID | Falta | Efecto hoy |
| -- | ----- | ---------- |
| ~~DG-01~~ | ✅ Cerrado (BR-36): `product_price` con vigencia + `product_price_at()` | Cada evento se valúa al precio de su fecha. |
| ~~DG-02~~ | ✅ Cerrado (BR-37): `load_event.actor_role` | Eventos anteriores sin rol: se muestra el rol actual, marcado. |
| DG-03 | Localización física en los movimientos | El filtro Localización solo aplica a Inventario físico. |
| ~~DG-04~~ | ✅ Cerrado (BR-39): tabla `reason` + `reason_id` en registros/eventos | Agrupa por motivo de catálogo; el texto libre anterior va aparte. |
| ~~DG-05~~ | ✅ Cerrado (BR-40): `production_target.shift_name/process_id` | Jerarquía: exacta → suma de más específicas; nunca se reparte una general. |
| ~~DG-06~~ | ✅ Cerrado (BR-41): `shift_schedule_version` | Cada día usa el horario vigente ese día. |
| DG-07 | Evento "inicio de proceso" (BR-09) | Tiempo por proceso incluye la espera antes de empezar. |
| DG-08 | Precio de venta / factura / cliente estructurado | "Vendido" = embarcado (FOB) al precio congelado del embarque. |

## 11. Configuración (Fase 8 → OLYMPUS)

**Desde 2026-12-11 (OLY-021, decisión del dueño) ATLAS ya no tiene pantallas de configuración: se administra
en OLYMPUS.** La dirección vieja sólo muestra un aviso con enlace a OLYMPUS (variable `OLYMPUS_URL`; sin ella,
sólo el texto). El CLI `pnpm user:create` se conserva para el primer usuario de una base vacía.

OLYMPUS escribe por `POST /api/v1/admin/config/{command}` (OLY-019): token de servicio Bearer (ATLAS guarda
sólo su sha256 en `OLYMPUS_SERVICE_TOKEN_SHA256`), actor = `app_user.id` de ATLAS en `X-Olympus-Actor` (debe
existir, estar activo y tener `config.manage`), cuerpo `{ input, olympus: { userId, username, requestId } }`.
Los comandos son la lista `COMMANDS` de `src/application/configuration/commands.ts`: productos (alta,
descripción, activar/desactivar, precios con vigencia, versiones de ruta), procesos, metas, usuarios, motivos,
turnos e impresión. Cada cambio pasa por `configAction` (permiso → validación Zod → idempotencia →
transacción → `audit_log` con antes/después, usuario, hora y `metadata.olympus`). OLYMPUS lee la base de
ATLAS en solo lectura; la API no expone lecturas.

Guardas en la base (además de la aplicación): `product_price` y `shift_schedule_version` nunca se borran y solo
pasan de ACTIVE a SUPERSEDED/CANCELLED; `production_target` es inmutable; `reason` no se borra; índices únicos
parciales impiden dos precios u horarios vigentes a la vez y dos metas de la misma serie en la misma fecha.

En piso, HOLD, pérdida de conteo (disminución), scrap y retrabajo eligen motivo del catálogo
(+ comentario libre); los registros guardan id y texto del motivo al momento (BR-39, BR-42).

## 12. Catálogo real: importación inicial (bootstrap)

Flujo: `bd_inicial_trazabilidad.xlsx` → `pnpm catalog:import` → PostgreSQL → ATLAS. La aplicación **nunca** lee
Excel; después de importar, el catálogo se administra en OLYMPUS (versiones de ruta, activar/desactivar,
precios). `process colored 1.xlsb` es sólo fuente original/validación.

- `pnpm catalog:import <archivo.xlsx>` → **DRY-RUN** por defecto (no escribe nada; `--report salida.json`).
  `--apply` escribe en una sola transacción (candados B6) y registra `catalog_import` (hash, fecha, quién,
  conteos, warnings, reporte) + `audit_log` por cada alta.
- Idempotente por claves naturales: Process por `code`, Product por `part_number`; nunca sobrescribe lo que
  ya existe (sólo completa campos NULL y reporta conflictos). Ruta idéntica (orden, operación, routing_seq) →
  nada; distinta → **nueva** `ProductRouteVersion`. Las cargas existentes conservan su ruta congelada.
- Fiel a la fuente: se conservan todas las filas en `step_order` (duplicados incluidos, B4); `routing_seq` no
  es clave; `requiresQualitySeal = (routing_seq == 900)`; clase `REVIEW_REQUIRED`; descripción de PN y precio
  NULL (D8, D9); procesos sin descripción/departamento con NULL y `REVIEW` (D4/D5); `is_core_107` sólo como
  `source_metadata` (D10); discrepancias Sheet1 vs Sheet4 (AC126X01R0, AC205X15, AC206X05R1) quedan como nota
  DATA REVIEW del PN (se usa Sheet4, D1–D3).
- Sin decisión humana nada se "limpia": todo lo sospechoso queda como **DATA REVIEW** en el reporte y en las
  notas del PN/proceso (visibles en OLYMPUS).

## 13. Hardening (Fase 9)

Rehecha el 2026-10-08 (la primera versión se perdió con el equipo en que se hizo). Sólo endurece lo existente:
**ninguna regla de negocio nueva**; lo no decidido sigue en §8.2.

**Seguridad PostgreSQL**

- `TRUNCATE` se salta los triggers append-only. Migración `20261008120000_hardening`: trigger de sentencia
  `<tabla>_no_truncate` (función `forbid_truncate`) en **todas** las tablas; sólo se permite en bases cuyo nombre
  termina en `_test` o `_e2e` (las suites se reinician con TRUNCATE). `prisma migrate reset` no usa TRUNCATE.
- Rol de aplicación restringido (`scripts/db/app-role.sql`, lo corre un superusuario): la app se conecta como
  `trazabilidad_app` (`DATABASE_URL`) con SELECT/INSERT/UPDATE/DELETE en tablas y uso de secuencias; **sin**
  TRUNCATE, DDL ni triggers, sin acceso a `_prisma_migrations`, y sin UPDATE/DELETE en `audit_log`, `load_event`
  y `catalog_import` (además de sus triggers). Las migraciones corren con el dueño (`MIGRATE_DATABASE_URL`);
  `ALTER DEFAULT PRIVILEGES` da los mismos permisos a tablas nuevas. Sin `MIGRATE_DATABASE_URL` todo usa
  `DATABASE_URL` (desarrollo). Los scripts de prueba fijan ambas URLs a la base de pruebas.
  Verificado sólo el bloque de permisos (en una base desechable): crear el rol requiere superusuario y se
  ejecuta al preparar el servidor (README → Producción).
- `schema.prisma` declara todas las llaves foráneas que existen en la base (motivos de catálogo,
  `production_target.process_id` RESTRICT): `prisma migrate diff` base ↔ schema queda vacío, así que un
  `prisma migrate dev` futuro no las borraría.

**Freno de login persistente.** 5 fallos seguidos (cada uno a menos de 5 min del anterior) bloquean la cuenta
hasta 5 min después del último; un acceso correcto reinicia la cuenta. Se lee de `audit_log`
(`LOGIN_FAILED`/`LOGIN_SUCCESS`, índice parcial), no de memoria: sobrevive reinicios y vale para varios procesos.
Los intentos durante el bloqueo quedan como `LOGIN_BLOCKED` y no lo alargan.

**Concurrencia e idempotencia** (`tests/integration/concurrency.test.ts`). Para cada operación crítica — crear
carga, sello CC, cambio de cantidad, sello Calidad, mover, HOLD, liberar HOLD, scrap, entrada a almacén, enlace,
retrabajo, corrección de PN, reservar/confirmar embarque, devolución y captura de inventario —:
la misma solicitud enviada N veces a la vez tiene **un** efecto (una versión, un registro de auditoría); dos
dispositivos con la misma pantalla → gana uno y el otro recibe `STALE_STATE`; las piezas nunca se duplican ni
quedan negativas. Encontró y corrigió un error: dos cargas creadas a la vez con una Shop Order **nueva** fallaban
por la llave única (ahora `INSERT … ON CONFLICT DO NOTHING`).

**Migraciones y catálogo real** (bases desechables, 2026-10-08):

| Prueba | Resultado |
| ------ | --------- |
| Todas las migraciones sobre una base vacía | OK; TRUNCATE rechazado (`TRUNCATE_FORBIDDEN`) en `audit_log` y `load` |
| Copia de la base de desarrollo (sin `real_catalog` ni `hardening`) | Ambas aplicadas; cargas, eventos, auditoría, piezas, productos y procesos sin cambio |
| `prisma migrate diff` base ↔ schema | Vacío (antes: FKs de motivos fuera del schema) |
| Catálogo real `--apply` en base REAL desechable | 416 PN, 141 procesos, 416 rutas, 2312 pasos; 0 errores, 440 DATA REVIEW |
| Segunda corrida | Plan vacío (0 altas, 416/141/416 sin cambio) |
| Crear carga con ruta importada | OK desde 2026-12-09 (OLY-013); antes la rechazaba el candado BR-48 |
| Clasificar la ruta (nueva versión OPERATIONAL) y crear carga | OK; ruta congelada con `routing_seq` y Calidad en 900 |

**Exportes a Excel** (`src/ui/exports.ts`, `src/app/admin/estadisticas/export.ts`, `/api/export/...`; ADMIN y
ADMIN_READONLY). Reflejan las tablas de la pantalla con las mismas etiquetas y filtros; celda vacía = desconocido
(nunca 0); cada hoja dice si los datos son SIMULADOS y, si se alcanzó un límite, lo avisa.

| Exporte | Dónde | Contenido |
| ------- | ----- | --------- |
| Historial de carga | Ficha de carga → "Descargar Excel" | Eventos inmutables, del más antiguo al más reciente |
| Inventario físico | Campaña → "Descargar Excel" | Conciliación global (sistema, capturas, físico, diferencia, estado, alertas, conciliación) |
| Inventario | Inventario → "Descargar Excel" | Cargas con los filtros de la pantalla (sin el tope de 1000; límite 100 000) + totales por PN y ubicación |
| Actividad | Dashboard → Actividad reciente (desde/hasta, default hoy) | Eventos de carga del rango en días de planta (máx. 366 días, 200 000 eventos) |
| Estadísticas | Estadísticas → "Descargar Excel" (selector de secciones) | Una hoja por sección elegida (Resumen + 8 pestañas) con indicadores y tablas, filtros aplicados, filtros que no aplican, y hoja "Notas" con DATA GAP / reglas pendientes |

**Administrador de solo lectura** (BR-49): rol `ADMIN_READONLY` (migración `20261008150000_admin_readonly`).
El servidor rechaza toda acción por la matriz de permisos; la interfaz (contexto `ReadOnlyProvider` del layout
de admin) oculta formularios y botones de acción y muestra "Solo lectura". Usuario de ejemplo en MOCK: `consulta1`.

**e2e.** Las 3 que fallaban (configuración, estadísticas, tickets) eran pruebas desactualizadas, no errores de
la app: textos repetidos por la bitácora de auditoría y el buscador global, el orden de parámetros de la URL, y
la ruta que ahora termina en "Pre-almacén → Almacén" (BR-44). Corregidas sin ocultar comportamientos.

