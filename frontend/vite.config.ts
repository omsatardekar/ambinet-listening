import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

/** The clinic web app (app.html, starts at the sign-in page) is the front door at "/". The earlier single-page demo (index.html) stays reachable at "/previous". */
function entryPages(): Plugin {
  const rewrite = (req: { url?: string }, _res: unknown, next: () => void) => {
    const [path, query] = (req.url ?? "/").split("?");
    const tail = query ? `?${query}` : "";
    if (path === "/" || path === "/index.html") req.url = `/app.html${tail}`;
    else if (path === "/previous" || path === "/previous/") req.url = `/index.html${tail}`;
    next();
  };
  return {
    name: "entry-pages",
    configureServer: (server) => { server.middlewares.use(rewrite); },
    configurePreviewServer: (server) => { server.middlewares.use(rewrite); },
  };
}

export default defineConfig({
  plugins: [react(), entryPages()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
        ws: true,
      },
    },
  },
});
