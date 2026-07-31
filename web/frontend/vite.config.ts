import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": {
        // Defaults to the standard backend port; override with VITE_API_TARGET
        // to point at an alternate backend instance (e.g. for isolated testing).
        target: process.env.VITE_API_TARGET || "http://127.0.0.1:8077",
        changeOrigin: true,
      },
    },
  },
});
