import { isAuthorizedCronRequest } from "@/server/auth/cron";
import { pushDispatchRuntime } from "@/server/modules/notifications/schedule";

export const maxDuration = 30;

export async function POST(request: Request) {
  const headers = { "Cache-Control": "no-store" };
  if (!isAuthorizedCronRequest(request)) {
    return new Response("Unauthorized", { status: 401, headers });
  }

  const dispatch = await pushDispatchRuntime.dispatch();
  const ok = !dispatch.reason || dispatch.reason === "disabled";
  return Response.json({ ok, dispatch }, { status: ok ? 200 : 503, headers });
}
