import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BookWorkspaceManager } from "../app/book-manager.js";
import type { EngineEvent } from "../domain/index.js";
import { GuiRpcRouter } from "./rpc-router.js";

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

export interface GuiServerHandle {
  port: number;
  url: string;
  router: GuiRpcRouter;
  workspaceManager: BookWorkspaceManager;
  close(): Promise<void>;
}

export function resolveRendererDir(): string {
  const currentDir = fileURLToPath(new URL(".", import.meta.url));
  const srcRenderer = resolve(currentDir, "../../src/gui/renderer");
  if (existsSync(srcRenderer)) {
    return srcRenderer;
  }
  return resolve(currentDir, "./renderer");
}

export function resolvePreloadPath(): string {
  const currentDir = fileURLToPath(new URL(".", import.meta.url));
  const srcPreload = resolve(currentDir, "../../src/gui/preload.cjs");
  if (existsSync(srcPreload)) {
    return srcPreload;
  }
  return resolve(currentDir, "./preload.cjs");
}

export async function startGuiLocalServer(options?: {
  port?: number;
  projectRootDir?: string;
  router?: GuiRpcRouter;
}): Promise<GuiServerHandle> {
  const workspaceManager =
    options?.router?.workspaceManager ??
    new BookWorkspaceManager({
      projectRootDir: options?.projectRootDir,
    });
  const router = options?.router ?? new GuiRpcRouter(workspaceManager);
  const rendererDir = resolveRendererDir();

  const sseClients = new Set<ServerResponse>();
  const unsubEvents = router.subscribe((event: EngineEvent) => {
    const payload = `data: ${JSON.stringify(event)}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(payload);
      } catch {
        sseClients.delete(client);
      }
    }
  });

  const readJsonBody = (req: IncomingMessage): Promise<Record<string, unknown>> =>
    new Promise((resolveBody, rejectBody) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        try {
          const text = Buffer.concat(chunks).toString("utf8");
          resolveBody(text ? (JSON.parse(text) as Record<string, unknown>) : {});
        } catch (err) {
          rejectBody(err);
        }
      });
      req.on("error", rejectBody);
    });

  const server = createServer(async (req, res) => {
    const urlObj = new URL(req.url ?? "/", "http://127.0.0.1");

    // SSE stream endpoint
    if (req.method === "GET" && urlObj.pathname === "/api/events") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      });
      res.write(`data: ${JSON.stringify({ type: "connected", timestamp: Date.now() })}\n\n`);
      sseClients.add(res);
      req.on("close", () => {
        sseClients.delete(res);
      });
      return;
    }

    // Unified JSON-RPC endpoint
    if (req.method === "POST" && urlObj.pathname === "/api/rpc") {
      try {
        const body = await readJsonBody(req);
        const method = String(body.method ?? "");
        const params =
          typeof body.params === "object" && body.params !== null
            ? (body.params as Record<string, unknown>)
            : {};
        const result = await router.dispatch(method, params);
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: true, result }));
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, error: message }));
      }
      return;
    }

    // Static Renderer assets
    const rawPath = urlObj.pathname === "/" ? "/index.html" : urlObj.pathname;
    const safeRel = normalize(rawPath).replace(/^(\.\.(\/|\\|$))+/, "");
    const filePath = join(rendererDir, safeRel);

    if (!filePath.startsWith(rendererDir) || !existsSync(filePath)) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }

    const ext = extname(filePath);
    const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
    res.writeHead(200, {
      "Content-Type": contentType,
      "Cache-Control": "no-cache",
    });
    res.end(readFileSync(filePath));
  });

  const targetPort = options?.port ?? 0;
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(targetPort, "127.0.0.1", () => resolveListen());
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : targetPort;
  const url = `http://127.0.0.1:${actualPort}`;

  return {
    port: actualPort,
    url,
    router,
    workspaceManager,
    async close() {
      unsubEvents();
      for (const client of sseClients) {
        try {
          client.end();
        } catch {
          // Ignore
        }
      }
      sseClients.clear();
      await new Promise<void>((r) => server.close(() => r()));
      await workspaceManager.shutdown();
    },
  };
}

// Allow running `node dist/gui/local-server.js` directly
if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1])
) {
  const port = Number(process.env.NOVETOOLS_GUI_PORT ?? 4173);
  startGuiLocalServer({ port }).then((handle) => {
    console.log(`[Novetools GUI] 本地工作台已启动: ${handle.url}`);
  });
}
