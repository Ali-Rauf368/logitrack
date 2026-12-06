import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const api = process.env.API_URL ?? "http://localhost:4300";
export default defineConfig({
  plugins: [react()],
  resolve: { alias: { "@": new URL("./src", import.meta.url).pathname } },
  server: { port: 3300, strictPort: true, proxy: { "/api": api, "/socket.io": { target: api, ws: true } } },
  preview: { port: 3300, proxy: { "/api": api, "/socket.io": { target: api, ws: true } } },
  build: { chunkSizeWarningLimit: 1200 },
});
