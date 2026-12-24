/* global process */
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { mockApiPlugin } from './mock/mockApi.js'

// `npm run dev:mock`: the web app with sample data and no backend.
// '/' makes the API client call this dev server instead of the deployed backend.
process.env.VITE_API_URL = '/'

// The sample times of day are Vietnam time, whatever the time zone of this machine
process.env.TZ = 'Asia/Ho_Chi_Minh'

export default defineConfig(({ command }) => {
  if (command === 'build') throw new Error('vite.mock.config.js is for local development only')
  return {
    base: './',
    plugins: [mockApiPlugin(), react()],
    // Own port, so browser storage is not shared with `npm run dev`.
    server: { port: 5174, strictPort: true },
    define: { __APP_NAME__: JSON.stringify('Smart Clock Gateway') },
  }
})
