import { tokenMatches } from "@/application/configuration/admin-api";
import { can, type Action } from "@/domain/permissions";
import { getSessionUser } from "./session";

/**
 * TV boards (warehouse, docks) run on screens nobody signs in to: sessions end at every shift
 * change (BR-01). A board opens either with a signed-in user who has `action`, or with the
 * board token in the URL (`?k=`), whose sha256 must match TABLERO_TOKEN_SHA256 (only the hash
 * lives in Atlas; unset = boards need a session). Boards are read-only.
 */
export async function boardAccess(k: string | string[] | undefined, action: Action) {
  const token = typeof k === "string" ? k : undefined;
  if (token && tokenMatches(`Bearer ${token}`, process.env.TABLERO_TOKEN_SHA256)) return true;
  const user = await getSessionUser();
  return !!user && can(user.role, action);
}
