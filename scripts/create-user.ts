/**
 * Creates one Atlas user from the command line. Meant for the FIRST admin of a database with no
 * users (e.g. trazabilidad_real, whose users Argos also uses); after that, users are managed in
 * OLYMPUS (Cuentas de ATLAS). The password is typed (not shown) and never logged.
 *
 *   DATABASE_URL=postgresql://…/trazabilidad_real pnpm user:create <usuario> "<Nombre>" <ROL>
 *
 * ROL: ADMIN, ADMIN_READONLY, CYCLE_COUNTER, QUALITY, FORKLIFT, WAREHOUSE, PLANNER, SUPERADMIN, VISOR.
 * NEW_USER_PASSWORD=… skips the prompt (for scripted setups; it is never printed).
 */
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { config } from "dotenv";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";
import { ASSIGNABLE_ROLES, type Role } from "../src/domain/states";
import { hashPassword } from "../src/infrastructure/auth/password";

config({ quiet: true });
const [usernameRaw, displayName, role] = process.argv.slice(2);
const username = usernameRaw?.trim().toLowerCase() ?? "";
if (!/^[a-z0-9._-]{3,40}$/.test(username) || !displayName?.trim() || !role) {
  console.error('Uso: pnpm user:create <usuario> "<Nombre>" <ROL>');
  process.exit(1);
}
if (!(ASSIGNABLE_ROLES as readonly string[]).includes(role)) {
  console.error(`ROL inválido. Usa uno de: ${ASSIGNABLE_ROLES.join(", ")}`);
  process.exit(1);
}

/** Reads a line without echoing it. */
function ask(question: string): Promise<string> {
  process.stdout.write(question);
  let muted = true;
  const out = new Writable({ write: (c, _e, cb) => (muted ? cb() : process.stdout.write(c, cb)) });
  const rl = createInterface({ input: process.stdin, output: out, terminal: true });
  return new Promise((resolve) =>
    rl.question("", (answer) => {
      muted = false;
      rl.close();
      process.stdout.write("\n");
      resolve(answer);
    }),
  );
}

// tsx runs this file as CommonJS here: no top-level await.
async function main() {
  const fromEnv = process.env.NEW_USER_PASSWORD;
  const password = fromEnv ?? (await ask("Contraseña (mín. 8): "));
  if (password.length < 8) {
    console.error("La contraseña debe tener al menos 8 caracteres.");
    process.exit(1);
  }
  if (!fromEnv && (await ask("Repítela: ")) !== password) {
    console.error("No coinciden.");
    process.exit(1);
  }

  const db = new PrismaClient({
    // Same session as the app: adapter-pg writes Dates as UTC wall-clock text.
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL!, options: "-c TimeZone=UTC" }),
  });
  try {
    if (await db.user.findUnique({ where: { username } })) {
      console.error(`El usuario ${username} ya existe.`);
      process.exit(1);
    }
    const u = await db.user.create({
      data: {
        username,
        displayName: displayName.trim(),
        role: role as Role,
        passwordHash: await hashPassword(password),
      },
    });
    await db.auditLog.create({
      data: {
        action: "CREATE_USER",
        entityType: "user",
        entityId: u.id,
        after: { username: u.username, displayName: u.displayName, role: u.role },
        metadata: { via: "scripts/create-user.ts" },
      },
    });
    const where = new URL(process.env.DATABASE_URL!).pathname.slice(1);
    console.log(`✓ ${u.username} (${u.displayName}, ${u.role}) creado en ${where}.`);
  } finally {
    await db.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
