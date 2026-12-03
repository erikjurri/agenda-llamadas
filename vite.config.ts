import { fileURLToPath, URL } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Con `npm run local` en otra terminal, /functions/v1 va al servidor local (puerto 8787): la base, Google de mentira y
// los correos en memoria. Con Supabase, la web llama directamente a https://xxxx.supabase.co/functions/v1.
export default defineConfig({
  plugins: [react()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: {
    port: 5173,
    proxy: { "/functions/v1": { target: "http://localhost:8787", changeOrigin: true } },
  },
});
