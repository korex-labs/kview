import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import product from "../../vite.config";

export default defineConfig({
  root: "e2e/capture-panels",
  base: "/__capture_panels__/",
  publicDir: false,
  plugins: [react()],
  resolve: product.resolve,
  build: { outDir: "/capture-output", emptyOutDir: true },
});
