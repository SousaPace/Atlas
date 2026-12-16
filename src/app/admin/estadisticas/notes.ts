import type { StatsTab } from "@/domain/stats/filters";
import type { StatNote } from "@/ui/stats";

/** Filters each section can use (the date range always applies). docs/DESIGN.md §10. */
export type FilterKey = "pn" | "proc" | "turno" | "loc" | "usr" | "g";

export const FILTERS_BY_TAB: Record<StatsTab, FilterKey[]> = {
  produccion: ["pn", "proc", "turno", "g"],
  inventario: ["pn", "proc", "g"],
  perdidas: ["pn", "proc", "turno", "usr", "g"],
  procesos: ["pn", "proc", "turno"],
  calidad: ["pn", "proc", "turno", "usr"],
  embarques: ["pn", "turno", "usr", "g"],
  "inventario-fisico": ["pn", "loc"],
  usuarios: ["pn", "proc", "turno", "usr"],
};

export const FILTER_LABELS: Record<FilterKey, string> = {
  pn: "Número de parte",
  proc: "Proceso",
  turno: "Turno",
  loc: "Localización",
  usr: "Usuario",
  g: "Agrupar por",
};

/** Data ATLAS does not capture yet (each names the exact missing field). */
export const DATA_GAPS = {
  location: {
    kind: "DATA_GAP",
    id: "DG-03",
    title: "Localización física fuera del inventario",
    body: "Durante la operación las cargas solo registran proceso y etapa; la localización física (AD20, DC01…) solo existe en las campañas de inventario. Por eso el filtro Localización solo aplica a Inventario físico. Falta: localización en cada movimiento (PROCESS_MOVED / entradas).",
  },
  start: {
    kind: "DATA_GAP",
    id: "DG-07",
    title: "Inicio de proceso",
    body: "No existe la acción 'iniciar proceso' (BR-09 pendiente): el tiempo por proceso va de la llegada al paso hasta que se completa (sellos), e incluye la espera antes de empezar. Falta: evento de inicio de proceso.",
  },
  sales: {
    kind: "DATA_GAP",
    id: "DG-08",
    title: "Venta",
    body: "'Vendido' = piezas embarcadas (FOB, BR-24) al precio congelado del embarque. No se captura precio de venta, factura ni cliente estructurado (cliente es texto libre). Falta: precio/factura de venta si se requiere venta real.",
  },
} satisfies Record<string, StatNote>;

const info = (title: string, body: string): StatNote => ({ kind: "INFO", title, body });

/** How the configuration history is used (DG-01, 02, 04, 05, 06 closed in Fase 8). */
export const HISTORY_NOTES = {
  price: info(
    "Valores (BR-36)",
    'Cada evento se valúa con el precio vigente en su fecha (historial de precios, administrado en OLYMPUS): pérdidas y scrap a la fecha del evento, producción a la entrada a almacén, evolución de inventario al cierre de cada periodo; inventario actual al precio de hoy. Embarques, devoluciones e inventario físico conservan su precio congelado. Un PN sin precio es valor DESCONOCIDO, nunca $0: esas piezas se excluyen del monto y se indica cuántas faltan ("incompleto").',
  ),
  role: info(
    "Rol (BR-37)",
    "Cada acción guarda el rol que tenía el usuario en ese momento. Solo las acciones anteriores a ese registro usan el rol actual (se indica en la tabla).",
  ),
  reasons: info(
    "Motivos (BR-39)",
    "Se agrupan por motivo del catálogo con su nombre actual. Los registros anteriores al catálogo (texto libre) se agrupan por texto, sin mezclarse con los del catálogo.",
  ),
  targets: info(
    "Metas (BR-40)",
    "Se usa la meta de la combinación exacta (PN, turno, proceso); si no existe, la suma de metas más específicas (marcada 'compuesta'). Una meta general nunca se reparte hacia un PN, turno o proceso.",
  ),
  shifts: info(
    "Turnos (BR-41)",
    "Cada evento se asigna al turno con el horario vigente el día en que ocurrió; los cambios de horario no mueven el histórico.",
  ),
};

/** Provisional definitions pending the owner's decision (docs/DESIGN.md §8.2). */
export const BUSINESS_RULES = {
  production: {
    kind: "BR",
    id: "BR-32",
    title: "Qué cuenta como producción",
    body: "Provisional: piezas que ENTRAN A ALMACÉN, con la cantidad de la carga en ese momento. Solo cuenta la primera entrada de cada carga (una re-entrada tras retrabajo no es producción nueva); no cuentan las cargas de devolución ni las hijas de retrabajo cuyo padre ya había entrado a almacén.",
  },
  targets: {
    kind: "BR",
    id: "BR-33",
    title: "Cómo se aplican las metas",
    body: "Provisional: cada agrupación usa solo metas de su mismo periodo (día↔diaria, semana↔semanal, mes↔mensual), nunca se prorratean ni convierten. La meta diaria solo aplica a días con turnos. Un periodo parcial o en curso muestra la meta completa. El cumplimiento solo cuenta periodos ya iniciados. Qué meta aplica a cada combinación: ver Metas (BR-40).",
  },
  stopped: {
    kind: "BR",
    id: "BR-34",
    title: "Qué es una carga detenida",
    body: "Provisional: HOLD abierto, bloqueada por aumento pendiente, o más tiempo en su proceso actual que la meta del proceso. Esperar al montacargas NO se considera detenida porque no hay un límite definido.",
  },
  formulas: {
    kind: "BR",
    id: "BR-35",
    title: "Fórmulas de cumplimiento y retrabajo",
    body: "Provisional: % de validaciones = sellos dados ÷ sellos requeridos (un sello CC en cada paso; Calidad ya no forma parte del proceso desde el 16 dic 2026) de los pasos a los que llegó material en el periodo. No mide oportunidad (no hay tiempo límite definido). % de producción a retrabajo = piezas enviadas a retrabajo ÷ piezas producidas (BR-32) en el mismo periodo.",
  },
} satisfies Record<string, StatNote>;

export const TAB_NOTES: Record<StatsTab, StatNote[]> = {
  produccion: [
    BUSINESS_RULES.production,
    BUSINESS_RULES.targets,
    info(
      "Producción por proceso",
      "Piezas de cada paso completado en el periodo (cantidad al completarse, con ambos sellos cuando aplica). Los pasos de retrabajo se muestran aparte. Es la única parte de esta sección que usa el filtro de proceso.",
    ),
    HISTORY_NOTES.targets,
    HISTORY_NOTES.price,
    HISTORY_NOTES.shifts,
  ],
  inventario: [
    info(
      "Inventario actual",
      "Cargas vivas con piezas (no vacías, cerradas ni embarcadas), igual que el dashboard. Con filtro de proceso, solo el material en producción que está en ese proceso.",
    ),
    info(
      "Evolución",
      "Se reconstruye desde el historial de eventos: cantidad y etapa de cada carga al cierre de cada periodo (el periodo en curso se mide ahora). No se inventan puntos: cada valor sale de eventos registrados.",
    ),
    HISTORY_NOTES.price,
  ],
  perdidas: [
    info(
      "Pérdida de conteo vs scrap",
      "Pérdida de conteo = disminución registrada por Cycle Counter. Scrap = declarado por Admin. Nunca se suman en una misma cifra sin distinguirlas. Los aumentos aprobados se muestran aparte y no se restan.",
    ),
    HISTORY_NOTES.price,
    HISTORY_NOTES.reasons,
  ],
  procesos: [
    info(
      "Tiempo por proceso",
      "Del arribo al paso hasta que se completa. Meta = tiempo meta del proceso congelado en la ruta de cada carga. 'Retraso' = pasos que excedieron su meta.",
    ),
    info(
      "Tiempo total de una carga",
      "Del primer evento de la carga hasta su primera entrada a almacén (mismas cargas que Producción). No se calcula con filtro de proceso.",
    ),
    BUSINESS_RULES.stopped,
    DATA_GAPS.start,
  ],
  calidad: [
    info(
      "HOLD",
      "Creados = HOLDs colocados en el periodo (incluye devoluciones y rechazos RCV históricos). Tiempo promedio = HOLDs liberados en el periodo. Activos = abiertos ahora.",
    ),
    BUSINESS_RULES.formulas,
    HISTORY_NOTES.reasons,
  ],
  embarques: [
    info(
      "Valores",
      "Embarcado y devuelto usan el precio congelado al cerrar el embarque (nunca se recalcula). Stock = piezas en almacén ahora.",
    ),
    DATA_GAPS.sales,
  ],
  "inventario-fisico": [
    DATA_GAPS.location,
    DATA_GAPS.location,
    info(
      "Precisión (Inventory Accuracy)",
      "Líneas que coinciden ÷ líneas registradas en ATLAS, solo campañas CERRADAS (resultado final). La campaña pertenece al periodo de su corte. Valores al precio del corte. Faltantes = líneas con menos físico o no encontradas; sobrantes = más físico o material que ATLAS no conoce.",
    ),
  ],
  usuarios: [
    BUSINESS_RULES.formulas,
    info(
      "Acciones pendientes",
      "Lo que espera cada carga ahora mismo según la misma lógica del piso; el rol sale de la matriz de permisos.",
    ),
    HISTORY_NOTES.role,
  ],
};

/** Notes for the executive summary: every provisional rule it depends on. */
export const SUMMARY_NOTES: StatNote[] = [
  info(
    "Filtros",
    "Cada indicador aplica los filtros que le corresponden (ver cada sección). Inventario, HOLDs activos y acciones pendientes son 'ahora'; el resto usa el periodo.",
  ),
  BUSINESS_RULES.production,
  BUSINESS_RULES.targets,
  HISTORY_NOTES.price,
];
