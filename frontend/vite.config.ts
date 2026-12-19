import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";

// Dev only: serve the roadshow homepage (docs/pitch.html) at /roadshow; its "工作台 →" entry links back to the workbench at /.
const PITCH = fileURLToPath(new URL("../docs/pitch.html", import.meta.url));
const roadshow = (): Plugin => ({
  name: "starwarp-roadshow",
  configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      const path = (req.url || "").split("?")[0];
      if (path !== "/roadshow" && path !== "/roadshow/" && path !== "/pitch.html") return next();
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(await readFile(PITCH, "utf-8"));
    });
  },
});

export default defineConfig({
  plugins: [roadshow()],
  server: {
    port: 5173,
    proxy: { "/api": { target: "http://127.0.0.1:8000", changeOrigin: true } },
  },
});
