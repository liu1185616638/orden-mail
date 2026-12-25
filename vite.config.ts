import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Tauri v2 默认开发端口固定为 1420，关闭 clearScreen 以便保留 Rust 编译日志
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      // 忽略 Rust 目录避免 Vite 无谓热重载
      ignored: ["**/src-tauri/**"]
    }
  }
});
