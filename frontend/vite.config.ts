import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// frontend には Node の型を入れていないので、使う分だけ宣言する
declare const process: { env: Record<string, string | undefined> };

// テストでは別のバックエンドにつなぐ画面を立てるため、転送先とポートを環境変数で変えられるようにする
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: Number(process.env.VITE_PORT ?? 5173),
    strictPort: true,
    proxy: { '/api': process.env.API_TARGET ?? 'http://127.0.0.1:3001' },
  },
});
