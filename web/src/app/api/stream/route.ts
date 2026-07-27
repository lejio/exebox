import { collectDashboardSnapshot } from "@/lib/incus/client";
import { streamIntervalMs } from "@/lib/incus/config";
import { postMetricSamples } from "@/lib/provisioner/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const interval = streamIntervalMs();
  const encoder = new TextEncoder();
  let timer: ReturnType<typeof setInterval> | undefined;
  let closed = false;

  const stream = new ReadableStream({
    async start(controller) {
      const send = async () => {
        if (closed) return;
        try {
          const snapshot = await collectDashboardSnapshot();
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify(snapshot)}\n\n`),
          );
          // Persist samples for sparkline replay — never block or fail the stream
          void postMetricSamples({
            ts: snapshot.ts,
            samples: snapshot.workers.map((w) => ({
              worker: w.name,
              ramRatio: w.memory?.usedRatio ?? null,
              diskRatio: w.disk?.usedRatio ?? null,
              envCount: w.runningCount,
            })),
          }).catch(() => {
            /* provisioner optional during local-only UI */
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          controller.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({
                ts: Date.now(),
                error: message,
                workers: [],
                environments: [],
              })}\n\n`,
            ),
          );
        }
      };

      await send();
      timer = setInterval(() => {
        void send();
      }, interval);
    },
    cancel() {
      closed = true;
      if (timer) clearInterval(timer);
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
