import { redirect } from "next/navigation";
import { homeFor, requireUser } from "@/app/lib/session";

export default async function Home() {
  const user = await requireUser();
  redirect(homeFor(user));
}
