# Archivos fuente del catálogo real

Datos de planta usados **solo** para la importación inicial (`pnpm catalog:import`). ATLAS opera
desde PostgreSQL y nunca lee estos archivos en ejecución. Contienen información interna de la
planta: el repositorio debe permanecer **privado**.

| Archivo                        | Uso                                                                                                  | sha256                                                             |
| ------------------------------ | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `bd_inicial_trazabilidad.xlsx` | **Fuente de la importación.** Hojas `parts`, `processes`, `routes`, `core_source_107`, `validation`. | `35ffa1ac639e756a000dfff793d51bec052280a54f042ef32aa913f4cb25d3a0` |
| `process colored 1.xlsb`       | Fuente original (Sheet1–Sheet4). Solo referencia y validación; se usa Sheet4.                        | `50d21a245c8175771b447ec8676a807c4da45bdbe70243d7822881e5a7388ffd` |

Pendientes de revisión con planta (DATA REVIEW), registrados en `docs/DESIGN.md` §12: discrepancias
Sheet1 vs Sheet4 (AC126X01R0, AC205X15, AC206X05R1), 38 operaciones sin descripción/departamento,
pasos repetidos y `routing_seq` compartidos. No editar estos archivos a mano: una versión corregida
debe entrar como archivo nuevo (el hash queda registrado en `catalog_import`).
