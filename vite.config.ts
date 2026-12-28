import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd())
  // A phone on the same Wi-Fi can't call the laptop's localhost directly.
  const target = env.VITE_CAPTURE_API || 'http://127.0.0.1:8000'
  const proxy = { '/captures': { target, changeOrigin: true } }
  return { plugins: [react()], server: { proxy } }
})
