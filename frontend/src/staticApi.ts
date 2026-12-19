/**
 * Offline API for the static Qoder Site build (no backend). build_site.py sets
 * window.__STARWARP_STATIC__ and copies the demo recording and cached data to /static-api/;
 * this module answers /api/* from those files, replaying the recording as SSE the same way
 * backend/replay/player.py does.
 */
import { isEn } from "./i18n";

export const STATIC = Boolean((window as any).__STARWARP_STATIC__);

const realFetch = window.fetch.bind(window);
const enc = new TextEncoder();
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const json = (obj: unknown, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json; charset=utf-8" } });

type RecLine = { turn: number; message: string; dt: number; event: string; data: any };
type TraceRow = { "@timestamp": string; turn: number; tool: string; total: number; took_ms: number; status: string; mode: string };
type Session = { id: string; replay_turn: number; replay_confirms: number; drafts: Map<string, any>; trace: TraceRow[] };

const AUDIT_ESQL = `FROM logs-starwarp.trace-default
| WHERE session_id == ?
| KEEP @timestamp, turn, tool, total, took_ms, status, mode
| SORT @timestamp
| LIMIT 200`;

const sessions = new Map<string, Session>();
let recPromise: Promise<RecLine[]> | null = null;

function recording(): Promise<RecLine[]> {
  if (!recPromise) {
    recPromise = realFetch("/static-api/demo.json")
      .then((r) => {
        if (!r.ok) throw new Error(`recording HTTP ${r.status}`);
        return r.json();
      })
      .then((d) => d as RecLine[]);
  }
  return recPromise;
}

/** Same order as backend.replay.player.turn_messages: first message seen per turn, confirm lines excluded. */
function turnMessages(rec: RecLine[]): string[] {
  const seen = new Map<number, string>();
  for (const l of rec) if (l.event !== "confirm_response" && !seen.has(l.turn)) seen.set(l.turn, l.message);
  return [...seen.keys()].sort((a, b) => a - b).map((k) => seen.get(k)!);
}

function getSession(id?: string | null): Session {
  const sid = id || (crypto.randomUUID ? crypto.randomUUID() : `s-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  let s = sessions.get(sid);
  if (!s) {
    s = { id: sid, replay_turn: 0, replay_confirms: 0, drafts: new Map(), trace: [] };
    sessions.set(sid, s);
  }
  return s;
}

const mark = (data: any) => (data && typeof data === "object" && !Array.isArray(data) && "mode" in data ? { ...data, mode: "replay" } : data);

function traceRow(session: Session, turn: number, tool: string, total: number, took_ms: number, status: string) {
  session.trace.push({ "@timestamp": new Date().toISOString(), turn, tool, total, took_ms, status, mode: "replay" });
}

async function chatSSE(body: { session_id?: string | null }): Promise<Response> {
  const rec = await recording();
  const session = getSession(body.session_id);
  session.replay_turn += 1;
  const turn = session.replay_turn;
  const lines = rec.filter((l) => l.turn === turn && l.event !== "confirm_response");
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true;
      const send = (event: string, data: unknown) => {
        if (open) controller.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };
      try {
        send("session", { session_id: session.id, mode: "replay" });
        if (!lines.length) {
          send("error", { reason: isEn ? `Replay scene "demo" has no recorded turn ${turn}` : `回放场景“demo”没有第 ${turn} 轮录制` });
          send("done", { turn });
        } else {
          // Pace against an absolute timeline instead of sleeping l.dt sequentially, so throttled
          // timers in a background tab catch up rather than stretching playback to minutes.
          const t0 = performance.now();
          let due = 0;
          for (const l of lines) {
            due += Math.min(Number(l.dt) || 0, 3.0) * 1000;
            const wait = due - (performance.now() - t0);
            if (wait > 0) await sleep(wait);
            const data = mark(l.data);
            if (l.event === "ui_action" && data?.type === "show_draft") session.drafts.set(data.draft.draft_id, data.draft);
            if (l.event === "tool_result" && data) traceRow(session, l.turn, data.tool, data.total, data.took_ms, data.status);
            send(l.event, data);
          }
        }
      } catch {
        open = false; // the page closed or cancelled the stream
      }
      try {
        controller.close();
      } catch {}
    },
  });
  return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" } });
}

async function handle(method: string, url: URL, init?: RequestInit): Promise<Response> {
  const path = url.pathname;
  let body: any = {};
  if (typeof init?.body === "string" && init.body) {
    try {
      body = JSON.parse(init.body);
    } catch {}
  }

  if (path === "/api/health" && method === "GET") {
    return json({ mode: "replay", scene: "demo", scenes: ["demo"], static: true, model: "", model_configured: false, es: { ok: false, error: "static site" } });
  }
  if (path === "/api/mode" && method === "POST") {
    const rec = await recording();
    return json({ mode: "replay", scene: "demo", turns: turnMessages(rec) });
  }
  if (path.startsWith("/api/replay/") && method === "GET") {
    const rec = await recording();
    return json({ scene: decodeURIComponent(path.slice("/api/replay/".length)), turns: turnMessages(rec) });
  }
  if (path === "/api/chat" && method === "POST") return chatSSE(body);
  if (path === "/api/solar" && method === "GET") return realFetch("/static-api/solar.json");
  if (path === "/api/milkyway" && method === "GET") return realFetch("/static-api/milkyway.json");
  if (path === "/api/starmap" && method === "GET") return realFetch("/static-api/starmap.json");

  let m = path.match(/^\/api\/session\/([^/]+)\/(reset|target|audit)$/);
  if (m) {
    const sid = decodeURIComponent(m[1]);
    if (m[2] === "reset" && method === "POST") {
      sessions.delete(sid);
      return json({ ok: true });
    }
    if (m[2] === "target" && method === "POST") {
      getSession(sid);
      return json({ current_target: body.name, mode: "replay" });
    }
    if (m[2] === "audit" && method === "GET") {
      const s = getSession(sid);
      return json({ esql: AUDIT_ESQL, params: [sid], took_ms: 1, static: true, rows: [...s.trace] });
    }
  }

  m = path.match(/^\/api\/proposals\/([^/]+)(\/confirm)?$/);
  if (m) {
    const id = decodeURIComponent(m[1]);
    if (m[2] && method === "POST") {
      const session = getSession(body.session_id);
      const rec = await recording();
      const items = rec.filter((l) => l.event === "confirm_response");
      const n = session.replay_confirms;
      session.replay_confirms += 1;
      const data = items[n]?.data;
      if (!data) return json({ detail: isEn ? "No recorded confirmation write in this replay scene" : "回放场景中没有录制确认写入" }, 404);
      traceRow(session, session.replay_turn, "proposal_write", 1, data.write_ms ?? 0, "ok");
      traceRow(session, session.replay_turn, "proposal_readback", 1, data.read_ms ?? 0, "ok");
      return json({ ...mark(data), mode: "replay" });
    }
    if (!m[2] && method === "DELETE") {
      const session = getSession(url.searchParams.get("session_id"));
      return json({ cancelled: session.drafts.delete(id), written: false });
    }
    if (!m[2] && method === "GET") {
      const rec = await recording();
      const hit = rec.find((l) => l.event === "confirm_response" && l.data?.proposal_id === id);
      if (!hit) return json({ detail: isEn ? "Not found (replay)" : "未找到（回放）" }, 404);
      return json({ ...hit.data.readback, mode: "replay" });
    }
  }
  return json({ detail: "Not found" }, 404);
}

/** Replace window.fetch for same-origin /api/* requests; everything else still hits the network. */
export function installStaticApi() {
  if (!STATIC) return;
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    let url: URL;
    try {
      const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      url = new URL(raw, location.href);
    } catch {
      return realFetch(input, init);
    }
    if (url.origin === location.origin && url.pathname.startsWith("/api/")) {
      const method = (init?.method || (typeof input !== "string" && !(input instanceof URL) ? input.method : "GET")).toUpperCase();
      return handle(method, url, init).catch((e) => json({ detail: String(e?.message || e) }, 500));
    }
    return realFetch(input, init);
  };
  document.documentElement.dataset.static = "1";
}
