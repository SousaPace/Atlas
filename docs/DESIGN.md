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

- **Next.js 16 (App Router) + React 19 + TypeScript**: una sola app para admin, piso,
  estadísticas y configuración. Server Actions para mutaciones desde la UI; Route Handlers
  (`/api/...`) para health, impresión y futuras integraciones.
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
    configuracion/
    api/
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
| `Process` | code (único, p.ej. `900`), name, targetMinutes, requiresQualitySeal, active | Catálogo; sólo 900 requiere Quality (BR-05) |
| `Product` | partNumber (único), description, unitPrice (decimal), active | Cambios de precio → auditoría |
| `ProductRouteVersion` | productId, version, createdBy, createdAt, isCurrent | **Nunca se edita**: cambiar ruta = nueva versión |
| `ProductRouteStep` | routeVersionId, sequence, processId | UNIQUE(routeVersionId, sequence); 1–15 pasos |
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

1. Una carga no avanza de paso sin sello CYCLE; si el paso requiere Quality (900), además sello QUALITY posterior al CYCLE.
2. Un paso tiene como máximo un sello de cada tipo (dominio + UNIQUE en BD).
3. Sólo el rol autorizado puede sellar (servidor; la UI sólo oculta).
4. La ruta de una carga es inmutable desde su creación; el retrabajo **agrega** pasos
   (kind=REWORK), nunca borra ni reescribe los originales.
5. Pre-almacén sólo después de completar el último paso de la ruta.
6. RCV sólo en pre-almacén. Entrada a almacén sólo con RCV aprobado vigente. Un rechazo de RCV
   exige motivo y coloca un HOLD; nunca regresa la carga a un proceso automáticamente (BR-12).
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
| 2 ✅ | Flujo principal: crear carga → ticket → escanear → sellos → mover → … → RCV → almacén | flujo completo probado end-to-end contra BD |
| 3 ✅ | Admin: dashboard, buscador global, inventario, ficha de carga, timeline | consultas con tests de integración + e2e laptop/tablet |
| 4 ✅ | Piso: login por turno, scanner (HID con/sin Enter, cámara), acciones por rol | adelantado en Fase 2; e2e en viewport móvil |
| 5 ✅ | Enlace, hold, retrabajo, scrap, embarques, devoluciones, corrección de PN | dominio + integración + e2e (teléfono y laptop) |
| 6 ✅ | Inventario físico por campañas (conteo ciego, conciliación, validación, historial) | dominio + integración + e2e |
| 7 | Estadísticas | |
| 8 | Configuración (productos, rutas versionadas, procesos, precios, metas, usuarios, parámetros) | |
| 9 | Hardening | |

## 8. Reglas de negocio

### 8.1 Decididas

| ID | Decisión (2026-09-25) |
| -- | --------------------- |
| BR-01 | **Sesión por turno.** La sesión dura hasta el fin del turno en que se inició y se cierra automáticamente en el cambio de turno (y también con logout manual). Turnos por defecto (configurables): L–V 07:30–15:30, 15:30–23:30, 23:30–07:30; sábado 07:30–15:30 y 15:30–22:00 (la operación termina el sábado a las 22:00); domingo sin turnos; se reanuda el lunes 07:30. Login fuera de turno: la sesión vence en el siguiente límite de turno. Zona horaria de planta configurable (default `America/Mexico_City`). Aplica a todos los roles. |
| BR-02 | **Enlace: B conserva su Load ID**; `revision` de B se incrementa (se muestra `LOAD-000002-m1`). El ticket físico de B sigue siendo válido (el QR codifica sólo `LOAD-000002`). |
| BR-03 | **Enlace: mismo PN y mismo paso actual, sin HOLD; retiro parcial de A permitido.** A queda activa con el remanente, o CERRADA si se retiró completa. Genealogía `A → B (cantidad)`. |
| BR-04 | **Retrabajo regresa al proceso X y repite X y todos los pasos siguientes** de la ruta congelada. Se agregan pasos `REWORK`; los originales pendientes quedan `SKIPPED`, nunca se borran. |
| BR-05 | **Sello Quality sólo en el proceso 900.** Procesos que no son 900 → sólo Cycle Counter; Quality no aparece como pendiente. Proceso 900 → Cycle Counter y **después** Quality; el paso se completa sólo con ambos. Implementación: bandera `requiresQualitySeal` en `Process` (activa sólo en 900 en el seed), **copiada a cada paso** al congelar la ruta. |
| BR-07 | **Validación de Cycle Counter en cada paso**: `Escanear → revisar cantidad → [Confirmar \| Cambiar cantidad \| Cancelar \| Hold]`. Confirmar = sello CC, no modifica cantidad. Cambiar cantidad (disminución) = evento con anterior → nueva → diferencia, proceso, usuario, timestamp; cuenta como pérdida en estadísticas; **no sella** (CC confirma después con la nueva cantidad). Aumento = solicitud de discrepancia que **bloquea** la carga hasta ser aprobada/rechazada (ver BR-17). Cancelar = no cambia estado; se registra evento con motivo. |
| BR-08 | **Cycle Counter crea cargas.** La impresión se rige por BR-27. |
| BR-06 | **Colocar HOLD: Cycle Counter, Quality y Admin, directamente** (sin aprobación). Motivo obligatorio, usuario, proceso/ubicación, timestamp, comentario opcional. Bloquea el avance de inmediato. **Liberar HOLD: Quality o Admin**, con comentario. |
| BR-18 | **El 900 no es obligatorio en toda ruta.** La ruta congelada de cada carga determina qué es obligatorio. Si la ruta incluye 900 → CC + Quality en ese paso. Si no lo incluye → puede llegar a almacén sin 900. Nunca usar `process === 900` como condición universal de entrada a almacén. |
| BR-17 | **Aumento de cantidad**: CC solicita (anterior, propuesta, diferencia, motivo, proceso, usuario, timestamp); la carga queda bloqueada. **ADMIN aprueba o rechaza** en V1. Aprobado → cambia la cantidad con evento. Rechazado → conserva la cantidad y registra el rechazo. Quality no participa. |
| BR-12 | **Rechazo de RCV**: motivo obligatorio; la carga queda en **HOLD** en pre-almacén, sin poder entrar a almacén. No regresa automáticamente a ningún proceso. Quality o Admin liberan el HOLD; después RCV vuelve a revisar. |
| BR-10 | **Shop Order**: captura manual o por escaneo. No está atado a un único PN; si se usa con otro PN se permite y se registra `SHOP_ORDER_PN_DIFFERS` (auditable). La identidad de trazabilidad es el Load ID. |
| BR-23 | **Cantidad 0**: CC puede llevar la carga a 0 con motivo obligatorio. Queda `DEPLETED` (terminal), no se borra, conserva todo el historial y no puede continuar ni entrar a almacén. |
| BR-24 | **FOB**: un embarque que salió es definitivo. No hay flujo de "reabrir embarque"; todo retorno pasa por devolución/RMA. |
| BR-22 | **FORKLIFT** mueve físicamente la carga al siguiente proceso y a pre-almacén; no valida nada (ni CC, ni Quality, ni RCV). Flujo: CC valida → FORKLIFT mueve → siguiente proceso; al terminar la ruta: última validación → FORKLIFT a pre-almacén → RCV → almacén. Cada movimiento registra carga, origen, destino, usuario y timestamp. |
| BR-20 | **Enlace: FORKLIFT** (escanea origen, luego destino, confirma). **Retrabajo: QUALITY** solicita/autoriza; **ADMIN** como excepción administrativa (queda marcado `administrative`). CC y FORKLIFT no autorizan retrabajos. |
| BR-04b | **Retrabajo parcial = carga hija** con Load ID nuevo `LOAD-000001-R1` (`-R2`, …; anidable) y ticket propio. El padre conserva su ID y el resto de piezas. El historial NO se copia: la hija referencia al padre por genealogía (`SPLIT`). La hija corre la ruta de retrabajo (X y siguientes, pasos `REWORK`). |
| Scrap | **QUALITY y ADMIN** registran scrap. CC registra *pérdida de conteo*, nunca scrap (eventos distintos: `QUANTITY_ADJUSTED` vs `SCRAP_RECORDED`). Con HOLD abierto el scrap normal está bloqueado; existe la acción explícita **"Resolver HOLD a scrap"** (libera con resolución `SCRAP` + registra scrap, auditado). Todo a scrap ⇒ cantidad 0, `DEPLETED` + calidad `SCRAP`. |
| BR-13 | **Embarque parcial permitido** sin crear carga nueva: el `ShipmentItem` registra la cantidad; la carga conserva el resto. **WAREHOUSE** crea y cierra; ADMIN puede intervenir. Al cerrar se congela precio y valor en la partida (nunca se recalcula). Los borradores no pueden apartar más piezas de las que hay. |
| BR-14 | **Devolución = carga nueva** `RETURN-LOAD-000001-R1` ligada a carga original, embarque y partida (genealogía `RETURN`). Nunca se reactiva la original (recibe solo el evento `RETURN_RECEIVED`). Parciales permitidas; Σ devuelto ≤ embarcado (app + trigger). **QUALITY** registra y decide disposición: `SCRAP` (explícito) o `RESTOCK`. |
| BR-11 | **Corrección de PN (ADMIN)**: evento `PN_CORRECTED` con PN anterior, nuevo, motivo, usuario y hora; **la ruta congelada no cambia**. Cambiar la ruta de una carga existente sería otra operación administrativa explícita (no implementada en V1). |
| Login | Auditoría de acceso: `LOGIN_SUCCESS`, `LOGIN_FAILED` (con razón: usuario desconocido/inactivo/contraseña), `LOGIN_BLOCKED` (intentos durante el bloqueo), con usuario intentado, IP y user agent. Nunca se guardan contraseñas. (Registros previos al 2026-09-25 usan `LOGIN`.) |
| BR-25 | **Enlace (V1, sin excepciones):** ambas cargas en **producción**, **mismo PN** (aunque otra PN tenga la misma ruta), **mismo proceso**, **mismo estado de validación**, **misma ruta restante**, ninguna en **HOLD**, **retrabajo**, **almacén** ni **embarcada**. Se suman cantidades; ambas conservan ID, historial y genealogía; el origen vaciado queda `CLOSED`, nunca se borra. Otros estados serán una regla independiente. |
| BR-26 | **Devolución que vuelve a inventario pasa por RCV:** devolución → carga de devolución (HOLD) → disposición de Calidad → pre-almacén → **RCV** → almacén. Nunca aparece como inventario disponible antes. Si RCV rechaza: HOLD (BR-12). Vínculos conservados: carga original, embarque, ShipmentItem, cantidad, motivo, disposición. El HOLD automático de la devolución **solo** se resuelve con la disposición (no con "liberar HOLD" ni "HOLD a scrap"). |
| BR-27 | **Impresión:** crear carga ≠ imprimir. Permisos: **Cycle Counter** (cualquier carga), **Warehouse** (devoluciones y material en pre-almacén/almacén), **Admin** (cualquiera). Quality/Forklift/RCV no imprimen. El servidor decide PRINT vs **REPRINT** (según historial); la reimpresión exige **motivo**, nunca crea otra carga ni otro Load ID. Auditoría `TICKET_PRINT` / `TICKET_REPRINT` con Load ID, usuario, timestamp y motivo. |
| BR-28 | **Un retrabajo abierto a la vez** por carga, y **nunca con HOLD abierto** (total o parcial). Primero se resuelve la situación actual. Una **devolución** puede ir a retrabajo por disposición (`REWORK`), **como la carga de devolución**, usando la ruta congelada de la carga original como referencia; la original nunca se reabre. (Interpretación: el retrabajo de una carga hija es de la hija; el padre puede separar otra hija si él mismo no tiene retrabajo ni HOLD abiertos.) |
| BR-15 | **Inventario físico = verificación, no ajuste.** Una diferencia (sistema 500, físico 487 → −13) se registra y concilia; ATLAS **nunca** modifica cantidades por el inventario. Cualquier corrección posterior se hace con los flujos operativos auditados. El resultado de cada campaña se conserva para medir precisión y detectar localizaciones con discrepancias recurrentes. |
| BR-29 | **Inventario mensual por campañas**, independiente de los roles globales. ADMIN crea la campaña, agrega localizaciones (catálogo con alcance esperado: procesos y/o etapas) y asigna personas por localización con **funciones temporales**: CONTADOR, AUDITOR, VALIDADOR, CORREDOR, recolección de marbetes, coordinación (varias personas por función). Ciclo: Preparación → Conteo (se toma el **corte** de ATLAS) → Conciliación → Cerrada. **CONTADOR** captura a ciegas (nunca ve sistema ni diferencia). **AUDITOR** concilia línea por línea; **VALIDADOR** valida la localización (todas las líneas con diferencia/alerta conciliadas); **ADMIN** supervisa todo. Quien fue contador de una localización (asignado o con capturas) no audita ni valida esa localización. Capturas inmutables (solo anulación propia con motivo mientras el conteo está abierto). |
| BR-30 | **Duplicados:** se conservan todas las capturas, no se bloquean ni reemplazan, y **no se suman**. Misma localización → "posible doble conteo"; distinta → "posible error de ubicación". El Auditor elige la captura válida o la cantidad verificada. También se marcan: fuera de su localización, cambió durante el conteo, creada después del corte, inactiva en ATLAS, código desconocido, no contada (faltante). |
| BR-16 | Almacén es una etapa posterior a la ruta (pre-almacén → RCV → almacén), no un paso de la ruta. RCV aplica a toda carga antes de almacén (requisito del documento maestro). |

### 8.2 BUSINESS RULE REQUIRED (pendientes)

| ID | Situación | Comportamiento provisional (sin inventar regla) |
| -- | --------- | ------------------------------------------------ |
| BR-31 | **Canal lateral del conteo ciego:** un Contador con rol global (p. ej. Calidad o Cycle Counter) puede abrir la ficha de piso de una carga y ver su cantidad mientras la campaña está en conteo. ¿Se oculta la cantidad en todas las pantallas para quien es Contador durante el conteo, o basta con la disciplina operativa (normalmente la operación se detiene durante el inventario)? | Hoy la pantalla de conteo no revela cantidades; las fichas de piso sí (sin cambios). |
| BR-19 | ¿Se requiere alguna validación adicional para entrar a almacén cuando la ruta no incluye 900? | Sólo aplica lo general: ruta completa + pre-almacén + RCV. |
| BR-06c | ¿Qué acciones siguen permitidas con HOLD abierto (scrap, retrabajo)? | Bloquea todo excepto consultar, liberar y colocar otro HOLD. |
| BR-09 | ¿Alguien marca "inicio de proceso" o el tiempo se mide desde la llegada al paso? | Se registra llegada (movimiento) y completado (sello). No hay acción "iniciar". |
| BR-21 | ¿ADMIN puede dar sellos CC/Quality o crear cargas? | No (sólo los roles nombrados). |

## 9. Deuda técnica conocida

| Tema | Detalle | Acción |
| ---- | ------- | ------ |
| `pg` DeprecationWarning | `@prisma/adapter-pg` 7.10 encola consultas en la conexión de una transacción interactiva; `pg` 8 las serializa (correcto) pero advierte que `pg@9` lo prohibirá. | Mantener `pg` en `^8` hasta que Prisma lo resuelva; revisar al actualizar Prisma. |
| TRUNCATE | Los triggers append-only no cubren `TRUNCATE`. | En producción, el rol de la app sin privilegio `TRUNCATE`. |
| Bloqueo de login | El freno de fuerza bruta es en memoria (1 servidor). | Si se escala a varios servidores, moverlo a la BD. |
