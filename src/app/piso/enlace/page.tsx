import type { Metadata } from "next";
import { requirePermission } from "@/app/lib/session";
import { AppHeader } from "@/ui/app-header";
import { LinkWizard } from "./link-wizard";

export const metadata: Metadata = { title: "Enlazar cargas" };

export default async function LinkPage() {
  const user = await requirePermission("load.link");
  return (
    <>
      <AppHeader user={user} />
      <main className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-3 p-3">
        <h1 className="text-2xl font-semibold">Enlazar cargas</h1>
        <LinkWizard />
      </main>
    </>
  );
}
