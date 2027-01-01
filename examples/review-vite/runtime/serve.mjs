// Fixed offline launcher in the trusted ARM64 image. Vite serves files
// from the selected review directory and listens on guest loopback only.
import { createServer } from 'vite'

const port = Number(process.env.PORT)
const server = await createServer({
  root: process.cwd(),
  configFile: false,
  envFile: false,
  publicDir: false,
  optimizeDeps: { noDiscovery: true, include: [] },
  server: {
    host: '127.0.0.1',
    port,
    strictPort: true,
    cors: false,
    hmr: { path: '/__vite_hmr' },
    proxy: { '/api': 'http://127.0.0.1:3000' },
  },
})
await server.listen()
console.log('Vite ready on guest loopback, port ' + port)
