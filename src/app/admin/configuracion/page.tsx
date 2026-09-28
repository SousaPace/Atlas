import type { Metadata } from "next";
import Link from "next/link";
import {
  getConfigAudit,
  getProcessesConfig,
  getProductsConfig,
  getReasonsConfig,
  getShiftVersions,
  getTargetsConfig,
  getUsersConfig,
} from "@/application/queries/config";
import { REASON_CATEGORY_LABELS } from "@/application/reasons";
import { requirePermission } from "@/app/lib/session";
import { plantDateOf, plantTimeZone, scheduleOn, shiftNames } from "@/domain/shifts";
import { ASSIGNABLE_ROLES, ROLE_LABELS } from "@/domain/states";
import { addDays } from "@/domain/stats/filters";
import { getShiftHistory } from "@/infrastructure/config/shift-schedule";
import { getConfig } from "@/infrastructure/config/system-config";
import { prisma } from "@/infrastructure/db/prisma";
import { formatDateTime, formatMoney } from "@/ui/format";
import { Section } from "@/ui/section";
import { StatTable } from "@/ui/stats";
import { ConfigForm, type Field } from "./config-form";
import { ShiftEditor } from "./shift-editor";

export const metadata: Metadata = { title: "Configuración" };

const TABS = {
  productos: "Productos y precios",
  procesos: "Procesos",
  metas: "Metas",
  usuarios: "Usuarios",
  motivos: "Motivos",
  turnos: "Turnos",
  parametros: "Parámetros",
} as const;
type Tab = keyof typeof TABS;

const AUDIT_TYPES: Record<Tab, string[]> = {
  productos: ["product"],
  procesos: ["process"],
  metas: ["production_target"],
  usuarios: ["user"],
  motivos: ["reason"],
  turnos: ["shift_schedule"],
  parametros: ["system_config"],
};

const reasonField: Field = { name: "reason", label: "Motivo", required: true };
const DAYS = ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"];
const money = (v: string | null) => (v === null ? "—" : `$${formatMoney(Number(v))}`);

function Pill({ on, yes = "Activo", no = "Inactivo" }: { on: boolean; yes?: string; no?: string }) {
  return (
    <span
      className={`rounded px-1.5 text-xs font-black ${on ? "bg-ok-bg text-ok" : "bg-done-bg text-done"}`}
    >
      {on ? yes : no}
    </span>
  );
}

function Row({ summary, children }: { summary: React.ReactNode; children: React.ReactNode }) {
  return (
    <details className="border-b border-line">
      <summary className="flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 px-2 py-1.5 text-sm hover:bg-canvas">
        {summary}
      </summary>
      <div className="flex flex-col gap-2 bg-panel px-2 pb-3">{children}</div>
    </details>
  );
}

export default async function ConfigPage({ searchParams }: PageProps<"/admin/configuracion">) {
  await requirePermission("config.manage");
  const sp = await searchParams;
  const tab: Tab = typeof sp.tab === "string" && sp.tab in TABS ? (sp.tab as Tab) : "productos";
  const now = new Date();
  const history = await getShiftHistory(prisma);
  const tz = plantTimeZone(history);
  const today = plantDateOf(now, tz);
  const audit = await getConfigAudit(prisma, AUDIT_TYPES[tab]);

  return (
    <>
      <h1 className="text-2xl font-black">Configuración</h1>
      <nav
        aria-label="Secciones de configuración"
        className="flex flex-wrap gap-1 border-b-2 border-ink"
      >
        {(Object.keys(TABS) as Tab[]).map((t) => (
          <Link
            key={t}
            href={`/admin/configuracion?tab=${t}`}
            aria-current={t === tab ? "page" : undefined}
            className={`-mb-0.5 rounded-t border-2 px-3 py-1.5 text-sm font-bold ${
              t === tab
                ? "border-ink border-b-canvas bg-canvas"
                : "border-transparent text-ink-2 hover:bg-panel"
            }`}
          >
            {TABS[t]}
          </Link>
        ))}
      </nav>

      {tab === "productos" && (
        <ProductsTab
          now={now}
          q={typeof sp.q === "string" ? sp.q.trim() : ""}
          review={sp.rev === "REVIEW" || sp.rev === "OK" ? sp.rev : ""}
        />
      )}
      {tab === "procesos" && <ProcessesTab />}
      {tab === "metas" && <TargetsTab today={today} shifts={shiftNames(history)} />}
      {tab === "usuarios" && <UsersTab now={now} />}
      {tab === "motivos" && <ReasonsTab />}
      {tab === "turnos" && (
        <ShiftsTab
          current={scheduleOn(history, today).shifts}
          timeZone={tz}
          minDate={addDays(today, 1)}
        />
      )}
      {tab === "parametros" && <ParametersTab timeZone={tz} />}

      <Section title="Cambios recientes (auditoría)" count={audit.length}>
        <StatTable
          rows={audit}
          rowKey={(r) => r.id}
          empty="Sin cambios registrados."
          columns={[
            {
              header: "Fecha",
              cell: (r) => <span className="whitespace-nowrap">{formatDateTime(r.at, tz)}</span>,
            },
            { header: "Usuario", cell: (r) => r.actor },
            { header: "Acción", cell: (r) => r.action },
            {
              header: "Detalle",
              cell: (r) => (
                <span className="font-mono text-xs break-all text-ink-2">
                  {[
                    r.before ? `antes ${JSON.stringify(r.before)}` : null,
                    r.after ? `después ${JSON.stringify(r.after)}` : null,
                    r.metadata?.reason ? `motivo: ${String(r.metadata.reason)}` : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              ),
            },
          ]}
        />
      </Section>
    </>
  );
}

// ───────────────────────── Productos y precios ─────────────────────────

async function ProductsTab({ now, q, review }: { now: Date; q: string; review: string }) {
  const all = await getProductsConfig(prisma, now);
  const matching = all.filter(
    (p) =>
      (!q || p.partNumber.includes(q.toUpperCase())) && (!review || p.dataReviewStatus === review),
  );
  const total = matching.length;
  const products = matching.slice(0, 50);
  const processes = await getProcessesConfig(prisma);
  const activeCodes = processes.filter((p) => p.active).map((p) => `${p.code} ${p.name}`);
  return (
    <>
      <Section title="Nuevo número de parte">
        <div className="p-1">
          <ConfigForm
            command="createProduct"
            submitLabel="Crear"
            fields={[
              { name: "partNumber", label: "Número de parte", required: true },
              { name: "description", label: "Descripción" },
              {
                name: "unitPrice",
                label: "Precio inicial",
                help: "Opcional. Sin precio = desconocido (nunca $0).",
              },
            ]}
          />
          <p className="px-2 pt-1 text-xs text-ink-2">
            Después publica su ruta para poder crear cargas.
          </p>
        </div>
      </Section>
      <Section title="Números de parte" count={total}>
        <form className="flex flex-wrap items-end gap-2 p-2 text-xs font-bold uppercase text-ink-2">
          <input type="hidden" name="tab" value="productos" />
          <label className="flex flex-col">
            Buscar PN
            <input
              name="q"
              defaultValue={q}
              className="h-9 rounded border-2 border-ink px-2 font-mono text-sm normal-case"
            />
          </label>
          <label className="flex flex-col">
            Datos
            <select
              name="rev"
              defaultValue={review}
              className="h-9 rounded border-2 border-ink bg-white px-2 text-sm normal-case"
            >
              <option value="">Todos</option>
              <option value="REVIEW">Con revisión pendiente</option>
              <option value="OK">Sin pendientes</option>
            </select>
          </label>
          <button className="h-9 rounded bg-brand px-3 text-sm font-black text-white">
            Filtrar
          </button>
          <span className="normal-case">
            {products.length < total ? `Mostrando ${products.length} de ${total}` : ""}
          </span>
        </form>
        {products.map((p) => {
          const route = p.routes.find((r) => r.isCurrent);
          return (
            <Row
              key={p.id}
              summary={
                <>
                  <b className="font-mono">{p.partNumber}</b>
                  <span className={p.description ? "" : "text-ink-3"}>
                    {p.description ?? "Sin descripción"}
                  </span>
                  <Pill on={p.active} />
                  {p.dataReviewStatus === "REVIEW" && (
                    <span className="rounded bg-warn-bg px-1.5 text-xs font-black text-warn">
                      DATA REVIEW
                    </span>
                  )}
                  <span className="text-ink-2">
                    Precio: {p.currentPrice === null ? "sin precio" : money(p.currentPrice)}
                  </span>
                  {p.nextPrice && (
                    <span className="text-wait">
                      → {money(p.nextPrice.price)} desde {formatDateTime(p.nextPrice.from)}
                    </span>
                  )}
                  <span className="text-ink-2">
                    Ruta: {route ? `v${route.version} ${route.codes.join(" → ")}` : "sin ruta"}
                  </span>
                  <span className="text-ink-3">{p.liveLoads} cargas vivas</span>
                </>
              }
            >
              {p.dataReviewNotes.length > 0 && (
                <ul className="mt-2 rounded border border-warn bg-warn-bg p-2 text-xs text-warn">
                  {p.dataReviewNotes.map((n) => (
                    <li key={n}>DATA REVIEW REQUIRED: {n}</li>
                  ))}
                </ul>
              )}
              <h3 className="pt-2 text-xs font-black uppercase text-ink-2">Precio (BR-36)</h3>
              <ConfigForm
                command="schedulePrice"
                fixed={{ productId: p.id }}
                submitLabel="Programar precio"
                fields={[
                  { name: "unitPrice", label: "Nuevo precio", required: true },
                  {
                    name: "effectiveDate",
                    label: "Vigente desde",
                    type: "date",
                    help: "Vacío = desde ahora. Nunca hacia atrás.",
                  },
                  { name: "reason", label: "Motivo (opcional)" },
                ]}
              />
              <StatTable
                rows={p.prices}
                rowKey={(r) => r.id}
                columns={[
                  { header: "Precio", cell: (r) => money(r.unitPrice), align: "right" },
                  {
                    header: "Vigente desde",
                    cell: (r) =>
                      new Date(r.effectiveFrom).getTime() === 0
                        ? "Inicio"
                        : formatDateTime(r.effectiveFrom),
                  },
                  { header: "Estado", cell: (r) => r.state },
                  { header: "Motivo", cell: (r) => r.reason ?? "" },
                  {
                    header: "Acción",
                    cell: (r) =>
                      r.state === "PROGRAMADO" ? (
                        <ConfigForm
                          compact
                          command="cancelPrice"
                          fixed={{ priceId: r.id }}
                          tone="danger"
                          submitLabel="Cancelar"
                          fields={[reasonField]}
                        />
                      ) : r.state === "EN VIGOR" || r.state === "HISTÓRICO" ? (
                        <ConfigForm
                          compact
                          command="correctPrice"
                          fixed={{ priceId: r.id }}
                          submitLabel="Corregir"
                          confirm="La corrección cambia el valor de todo lo valuado con este precio (los embarques conservan el suyo). ¿Continuar?"
                          fields={[
                            { name: "unitPrice", label: "Precio correcto", required: true },
                            reasonField,
                          ]}
                        />
                      ) : null,
                  },
                ]}
              />
              <h3 className="pt-2 text-xs font-black uppercase text-ink-2">
                Ruta (versiones inmutables)
              </h3>
              <ConfigForm
                command="publishRoute"
                fixed={{ partNumber: p.partNumber }}
                submitLabel="Publicar nueva versión"
                confirm="Solo las cargas nuevas usarán esta ruta; las existentes conservan la suya. ¿Publicar?"
                fields={[
                  {
                    name: "routeText",
                    label: "Pasos en orden (uno por línea)",
                    type: "textarea",
                    required: true,
                    value:
                      route?.steps
                        .map((st) =>
                          [
                            st.code,
                            st.routingSeq ?? "",
                            st.requiresQualitySeal !== (st.routingSeq === 900)
                              ? st.requiresQualitySeal
                                ? "Q"
                                : "NOQ"
                              : "",
                            st.stepClass === "OPERATIONAL"
                              ? ""
                              : st.stepClass === "SYSTEM"
                                ? "SYS"
                                : "REV",
                          ]
                            .filter((x) => x !== "")
                            .join(" "),
                        )
                        .join("\n") ?? "",
                    help: `Formato: CÓDIGO [routing_seq] [Q|NOQ] [OP|SYS|REV]. Sin Q/NOQ, el paso con routing_seq 900 requiere Calidad. Activos: ${activeCodes.length} procesos.`,
                  },
                ]}
              />
              {p.routes.map((r) => (
                <details key={r.version} open={r.isCurrent} className="text-xs">
                  <summary className="cursor-pointer text-ink-2">
                    v{r.version} {r.isCurrent ? "(vigente)" : ""} · {r.steps.length} pasos ·{" "}
                    {formatDateTime(r.createdAt)}
                  </summary>
                  <StatTable
                    rows={r.steps}
                    rowKey={(st) => String(st.order)}
                    columns={[
                      { header: "Orden", cell: (st) => st.order, align: "right" },
                      { header: "Routing seq", cell: (st) => st.routingSeq ?? "—", align: "right" },
                      {
                        header: "Proceso",
                        cell: (st) => <span className="font-mono">{st.code}</span>,
                      },
                      { header: "Calidad", cell: (st) => (st.requiresQualitySeal ? "Sí" : "") },
                      {
                        header: "Clase",
                        cell: (st) =>
                          st.stepClass === "OPERATIONAL"
                            ? "Operativo"
                            : st.stepClass === "SYSTEM"
                              ? "Sistema"
                              : "Por revisar",
                      },
                    ]}
                  />
                </details>
              ))}
              <h3 className="pt-2 text-xs font-black uppercase text-ink-2">Datos y estado</h3>
              <ConfigForm
                command="updateProduct"
                fixed={{ productId: p.id }}
                submitLabel="Guardar descripción"
                fields={[
                  {
                    name: "description",
                    label: "Descripción",
                    value: p.description ?? "",
                  },
                ]}
              />
              <ConfigForm
                command="setProductActive"
                fixed={{ productId: p.id, active: !p.active }}
                tone={p.active ? "danger" : "brand"}
                submitLabel={p.active ? "Desactivar" : "Reactivar"}
                confirm={
                  p.active
                    ? "No se podrán crear cargas nuevas de este PN; las existentes continúan. ¿Desactivar?"
                    : undefined
                }
                fields={[reasonField]}
              />
            </Row>
          );
        })}
      </Section>
    </>
  );
}

// ───────────────────────── Procesos ─────────────────────────

async function ProcessesTab() {
  const processes = await getProcessesConfig(prisma);
  const fields = (p?: (typeof processes)[number]): Field[] => [
    { name: "name", label: "Descripción", value: p?.name ?? "", help: "Vacío = desconocida." },
    {
      name: "department",
      label: "Departamento",
      type: "number",
      value: p?.department?.toString() ?? "",
    },
    {
      name: "targetMinutes",
      label: "Tiempo meta (min)",
      type: "number",
      value: p?.targetMinutes?.toString() ?? "",
      help: "Vacío = sin meta.",
    },
  ];
  return (
    <>
      <Section title="Nuevo proceso">
        <div className="p-1">
          <ConfigForm
            command="createProcess"
            submitLabel="Crear"
            fields={[{ name: "code", label: "Código", required: true }, ...fields()]}
          />
        </div>
      </Section>
      <Section title="Procesos" count={processes.length}>
        <p className="px-2 py-1 text-xs text-ink-2">
          Los cambios aplican a cargas creadas después: cada carga conserva la descripción y tiempo
          meta de su ruta congelada. El sello de Calidad se define en cada paso de la ruta, no en el
          proceso (BR-05).
        </p>
        {processes.map((p) => (
          <Row
            key={p.id}
            summary={
              <>
                <b className="font-mono">{p.code}</b>
                <span className={p.name ? "" : "text-ink-3"}>{p.name ?? "Sin descripción"}</span>
                <Pill on={p.active} />
                {p.department !== null && <span className="text-ink-2">Depto {p.department}</span>}
                {p.dataReviewStatus === "REVIEW" && (
                  <span className="rounded bg-warn-bg px-1.5 text-xs font-black text-warn">
                    DATA REVIEW
                  </span>
                )}
                <span className="text-ink-2">
                  Meta: {p.targetMinutes ? `${p.targetMinutes} min` : "—"}
                </span>
                <span className="text-ink-3">
                  {p.inCurrentRoutes.length
                    ? `En rutas vigentes: ${p.inCurrentRoutes.join(", ")}`
                    : "Sin rutas vigentes"}
                </span>
              </>
            }
          >
            <ConfigForm
              command="updateProcess"
              fixed={{ processId: p.id }}
              submitLabel="Guardar"
              fields={fields(p)}
            />
            {p.active && p.inCurrentRoutes.length ? (
              <p className="text-sm font-semibold text-warn">
                Para desactivarlo, primero publica rutas sin este proceso para:{" "}
                {p.inCurrentRoutes.join(", ")}.
              </p>
            ) : (
              <ConfigForm
                command="setProcessActive"
                fixed={{ processId: p.id, active: !p.active }}
                tone={p.active ? "danger" : "brand"}
                submitLabel={p.active ? "Desactivar" : "Reactivar"}
                fields={[reasonField]}
              />
            )}
          </Row>
        ))}
      </Section>
    </>
  );
}

// ───────────────────────── Metas ─────────────────────────

async function TargetsTab({ today, shifts }: { today: string; shifts: string[] }) {
  const [targets, products, processes] = await Promise.all([
    getTargetsConfig(prisma),
    prisma.product.findMany({ where: { active: true }, orderBy: { partNumber: "asc" } }),
    prisma.process.findMany({ where: { active: true }, orderBy: { code: "asc" } }),
  ]);
  const PERIOD = { DAY: "Diaria", WEEK: "Semanal", MONTH: "Mensual" } as const;
  // In force = latest row of its series with effectiveFrom <= today.
  const seriesKey = (t: (typeof targets)[number]) =>
    [t.period, t.partNumber, t.shiftName, t.process].join("|");
  const inForce = new Set<string>();
  const seen = new Set<string>();
  for (const t of targets) {
    if (t.effectiveFrom > today || seen.has(seriesKey(t))) continue;
    seen.add(seriesKey(t));
    if (t.quantity !== null) inForce.add(t.id);
  }
  return (
    <>
      <Section title="Nueva meta o cambio (BR-40)">
        <div className="p-1">
          <ConfigForm
            command="setTarget"
            submitLabel="Guardar meta"
            fields={[
              {
                name: "period",
                label: "Periodo",
                type: "select",
                value: "DAY",
                options: Object.entries(PERIOD).map(([value, label]) => ({ value, label })),
              },
              {
                name: "productId",
                label: "Número de parte",
                type: "select",
                options: [
                  { value: "", label: "Todos (planta)" },
                  ...products.map((p) => ({ value: p.id, label: p.partNumber })),
                ],
              },
              {
                name: "shiftName",
                label: "Turno",
                type: "select",
                options: [
                  { value: "", label: "Todos" },
                  ...shifts.map((s) => ({ value: s, label: s })),
                ],
              },
              {
                name: "processId",
                label: "Proceso",
                type: "select",
                options: [
                  { value: "", label: "Producción terminada" },
                  ...processes.map((p) => ({ value: p.id, label: `${p.code} ${p.name}` })),
                ],
              },
              {
                name: "quantity",
                label: "Piezas",
                type: "number",
                help: "Vacío = retirar la meta desde esa fecha.",
              },
              {
                name: "effectiveFrom",
                label: "Aplica desde",
                type: "date",
                value: today,
                required: true,
              },
            ]}
          />
          <p className="px-2 pt-1 text-xs text-ink-2">
            No hace falta configurar todas las combinaciones: se usa la meta más específica que
            exista y, si no hay, la suma de metas más específicas. Una meta general nunca se
            reparte. Nunca se borra historial: un cambio es una fila nueva desde su fecha.
          </p>
        </div>
      </Section>
      <Section title="Metas (historial)" count={targets.length}>
        <StatTable
          rows={targets}
          rowKey={(r) => r.id}
          empty="Sin metas configuradas."
          columns={[
            { header: "Periodo", cell: (r) => PERIOD[r.period] },
            { header: "PN", cell: (r) => r.partNumber ?? "Todos" },
            { header: "Turno", cell: (r) => r.shiftName ?? "Todos" },
            { header: "Proceso", cell: (r) => r.process ?? "Producción terminada" },
            {
              header: "Piezas",
              cell: (r) => (r.quantity === null ? "Retirada" : r.quantity.toLocaleString("es-MX")),
              align: "right",
            },
            { header: "Desde", cell: (r) => r.effectiveFrom },
            {
              header: "Estado",
              cell: (r) =>
                inForce.has(r.id) ? (
                  <Pill on yes="En vigor" />
                ) : r.effectiveFrom > today ? (
                  "Programada"
                ) : (
                  "Histórica"
                ),
            },
          ]}
        />
      </Section>
    </>
  );
}

// ───────────────────────── Usuarios ─────────────────────────

async function UsersTab({ now }: { now: Date }) {
  const users = await getUsersConfig(prisma, now);
  // BR-44: RCV is not assignable (legacy users keep it until changed).
  const roleOptions = ASSIGNABLE_ROLES.map((r) => ({ value: r, label: ROLE_LABELS[r] }));
  return (
    <>
      <Section title="Nuevo usuario">
        <div className="p-1">
          <ConfigForm
            command="createUser"
            submitLabel="Crear"
            fields={[
              { name: "username", label: "Usuario", required: true },
              { name: "displayName", label: "Nombre", required: true },
              {
                name: "role",
                label: "Rol",
                type: "select",
                value: "CYCLE_COUNTER",
                options: roleOptions,
              },
              {
                name: "password",
                label: "Contraseña inicial",
                type: "password",
                required: true,
                help: "Mínimo 8 caracteres.",
              },
            ]}
          />
        </div>
      </Section>
      <Section title="Usuarios" count={users.length}>
        {users.map((u) => (
          <Row
            key={u.id}
            summary={
              <>
                <b>{u.displayName}</b>
                <span className="font-mono text-ink-2">{u.username}</span>
                <span className="font-bold">{ROLE_LABELS[u.role]}</span>
                <Pill on={u.active} />
                <span className="text-ink-3">{u.openSessions} sesión(es) abierta(s)</span>
              </>
            }
          >
            <ConfigForm
              command="updateUserName"
              fixed={{ userId: u.id }}
              submitLabel="Guardar nombre"
              fields={[
                { name: "displayName", label: "Nombre", value: u.displayName, required: true },
              ]}
            />
            <ConfigForm
              command="changeUserRole"
              fixed={{ userId: u.id }}
              submitLabel="Cambiar rol"
              confirm="Se cerrarán sus sesiones abiertas. Sus acciones anteriores conservan el rol que tenía. ¿Continuar?"
              fields={[
                {
                  name: "role",
                  label: "Nuevo rol",
                  type: "select",
                  value: u.role,
                  options: roleOptions,
                },
                reasonField,
              ]}
            />
            <ConfigForm
              command="resetUserPassword"
              fixed={{ userId: u.id }}
              submitLabel="Restablecer contraseña"
              confirm="Se cerrarán sus sesiones abiertas. ¿Continuar?"
              fields={[
                { name: "password", label: "Nueva contraseña", type: "password", required: true },
              ]}
            />
            <ConfigForm
              command="setUserActive"
              fixed={{ userId: u.id, active: !u.active }}
              tone={u.active ? "danger" : "brand"}
              submitLabel={u.active ? "Desactivar" : "Reactivar"}
              confirm={
                u.active
                  ? "No podrá iniciar sesión y se cerrarán sus sesiones. ¿Desactivar?"
                  : undefined
              }
              fields={[reasonField]}
            />
          </Row>
        ))}
      </Section>
    </>
  );
}

// ───────────────────────── Motivos ─────────────────────────

async function ReasonsTab() {
  const reasons = await getReasonsConfig(prisma);
  const all = Object.keys(REASON_CATEGORY_LABELS) as (keyof typeof REASON_CATEGORY_LABELS)[];
  // BR-44: no new RCV rejection reasons; old ones are listed only if they exist (history).
  const creatable = all.filter((c) => c !== "RCV_REJECT");
  const categories = all.filter((c) => c !== "RCV_REJECT" || reasons.some((r) => r.category === c));
  return (
    <>
      <Section title="Nuevo motivo (BR-39)">
        <div className="p-1">
          <ConfigForm
            command="createReason"
            submitLabel="Crear"
            fields={[
              {
                name: "category",
                label: "Categoría",
                type: "select",
                value: "HOLD",
                options: creatable.map((c) => ({ value: c, label: REASON_CATEGORY_LABELS[c] })),
              },
              { name: "code", label: "Código", required: true },
              { name: "label", label: "Motivo", required: true },
              { name: "sortOrder", label: "Orden", type: "number", value: "0", emptyAs: "omit" },
            ]}
          />
          <p className="px-2 pt-1 text-xs text-ink-2">
            En piso se elige el motivo de la lista y se puede agregar un comentario. Mientras una
            categoría no tenga motivos activos se acepta texto libre (BR-42); en cuanto tenga uno,
            la lista es obligatoria. Renombrar no cambia registros anteriores.
          </p>
        </div>
      </Section>
      {categories.map((c) => {
        const list = reasons.filter((r) => r.category === c);
        const active = list.filter((r) => r.active).length;
        return (
          <Section key={c} title={REASON_CATEGORY_LABELS[c]} count={list.length}>
            {!active && (
              <p className="px-2 py-1 text-xs font-bold text-warn">
                Sin motivos activos: en piso se captura texto libre.
              </p>
            )}
            {list.map((r) => (
              <Row
                key={r.id}
                summary={
                  <>
                    <b className="font-mono">{r.code}</b>
                    <span>{r.label}</span>
                    <Pill on={r.active} />
                    <span className="text-ink-3">orden {r.sortOrder}</span>
                  </>
                }
              >
                <ConfigForm
                  command="updateReason"
                  fixed={{ reasonId: r.id }}
                  submitLabel="Guardar"
                  fields={[
                    { name: "label", label: "Motivo", value: r.label, required: true },
                    {
                      name: "sortOrder",
                      label: "Orden",
                      type: "number",
                      value: String(r.sortOrder),
                      required: true,
                    },
                  ]}
                />
                <ConfigForm
                  command="setReasonActive"
                  fixed={{ reasonId: r.id, active: !r.active }}
                  tone={r.active ? "danger" : "brand"}
                  submitLabel={r.active ? "Desactivar" : "Reactivar"}
                  fields={[reasonField]}
                />
              </Row>
            ))}
          </Section>
        );
      })}
    </>
  );
}

// ───────────────────────── Turnos ─────────────────────────

async function ShiftsTab({
  current,
  timeZone,
  minDate,
}: {
  current: { weekday: number; name: string; start: string; end: string }[];
  timeZone: string;
  minDate: string;
}) {
  const versions = await getShiftVersions(prisma);
  return (
    <>
      <Section title={`Horario vigente (${timeZone})`}>
        <div className="grid grid-cols-2 gap-2 p-2 text-sm md:grid-cols-7">
          {DAYS.map((d, i) => (
            <div key={d} className="rounded border border-line p-1">
              <b>{d}</b>
              {current
                .filter((s) => s.weekday === i + 1)
                .map((s) => (
                  <div key={s.name} className="text-ink-2">
                    {s.name}: {s.start}–{s.end}
                  </div>
                ))}
              {!current.some((s) => s.weekday === i + 1) && (
                <div className="text-ink-3">Sin turnos</div>
              )}
            </div>
          ))}
        </div>
      </Section>
      <Section title="Programar un horario nuevo (BR-41)">
        <p className="px-2 pt-1 text-xs text-ink-2">
          Aplica desde mañana o después: los días anteriores conservan su horario (sesiones,
          estadísticas por turno y metas diarias). Controla el cierre de sesión de todos los roles
          (BR-01).
        </p>
        <ShiftEditor current={current} timeZone={timeZone} minDate={minDate} />
      </Section>
      <Section title="Versiones" count={versions.length}>
        <StatTable
          rows={versions}
          rowKey={(r) => r.id}
          empty="Sin versiones guardadas: aplica el horario por defecto (BR-01)."
          columns={[
            {
              header: "Desde",
              cell: (r) => (r.effectiveFrom === "1970-01-01" ? "Inicio" : r.effectiveFrom),
            },
            { header: "Turnos", cell: (r) => `${r.shifts.length} turnos/semana` },
            { header: "Zona", cell: (r) => r.timeZone },
            { header: "Nota", cell: (r) => r.note ?? "" },
            {
              header: "Estado",
              cell: (r) =>
                r.status === "CANCELLED"
                  ? "Cancelada"
                  : r.effectiveFrom >= minDate
                    ? "Programada"
                    : "Aplicada",
            },
            {
              header: "",
              cell: (r) =>
                r.status === "ACTIVE" && r.effectiveFrom >= minDate ? (
                  <ConfigForm
                    compact
                    command="cancelShiftVersion"
                    fixed={{ versionId: r.id }}
                    tone="danger"
                    submitLabel="Cancelar"
                    fields={[reasonField]}
                  />
                ) : null,
            },
          ]}
        />
      </Section>
    </>
  );
}

// ───────────────────────── Parámetros ─────────────────────────

async function ParametersTab({ timeZone }: { timeZone: string }) {
  const printing = await getConfig(prisma, "printing");
  return (
    <>
      <Section title="Impresión de tickets">
        <div className="p-1">
          <ConfigForm
            command="setPrintingConfig"
            submitLabel="Guardar"
            fields={[
              {
                name: "mode",
                label: "Modo",
                type: "select",
                value: printing.mode,
                options: [
                  { value: "BROWSER", label: "Navegador (driver de Windows)" },
                  { value: "NETWORK_ZPL", label: "Red (ZPL al puerto 9100)" },
                ],
              },
              { name: "host", label: "IP de la impresora", value: printing.host ?? "" },
              { name: "port", label: "Puerto", type: "number", value: String(printing.port) },
              {
                name: "dpi",
                label: "Resolución",
                type: "select",
                value: String(printing.dpi),
                options: [
                  { value: "203", label: "203 dpi" },
                  { value: "300", label: "300 dpi" },
                ],
              },
              {
                name: "darkness",
                label: "Oscuridad (−30 a 30)",
                type: "number",
                value: String(printing.darkness),
              },
            ]}
          />
        </div>
      </Section>
      <Section title="Planta">
        <p className="p-2 text-sm">
          Zona horaria de la planta: <b>{timeZone}</b> (se cambia junto con el horario de turnos).
          Precios, metas, motivos y turnos se configuran en sus pestañas; localizaciones de
          inventario en{" "}
          <Link href="/admin/inventario-fisico" className="text-wait underline">
            Inventario físico
          </Link>
          .
        </p>
      </Section>
    </>
  );
}
