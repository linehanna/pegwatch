import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// In development, /api is proxied to the .NET Decision API (dotnet run → http://localhost:5080),
// so the browser only talks to one origin.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": { target: process.env.PEGWATCH_API ?? "http://localhost:5080", changeOrigin: true },
    },
  },
});
