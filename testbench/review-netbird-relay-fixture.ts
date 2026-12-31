import { encodeReview } from '../packages/protocol/src/review.ts'

// A fixed offline application. No mesh address, credentials or control API.
// Use the existing target's bounded zero-filled /payload as an end-to-end
// oracle and return a visibly different answer from Linux after revocation.
export function relayReview() {
  const page = `<!doctype html><meta charset=utf-8><title>Transfer check</title>
  <main><h1>Transfer check</h1><output></output><button>Read again</button></main>
  <script>
    const message = document.querySelector('output')
    const again = document.querySelector('button')
    async function read() {
      again.disabled = true
      message.textContent = 'Reading'
      try {
        const response = await fetch('/payload',{cache:'no-store',signal:AbortSignal.timeout(35000)})
        if(!response.ok) throw Error()
        const data = new Uint8Array(await response.arrayBuffer())
        if (data.length===4194304 && data.every(n=>n===0)) message.textContent='Verified '+data.length+' bytes'
        else if(data.length<64) message.textContent=new TextDecoder().decode(data)
        else throw Error()
      } catch {
        message.textContent = 'Transfer stopped'
      } finally { again.disabled = false }
    }
    again.onclick=read
    read()
  </script>`
  const server = `require('node:http').createServer((req,res)=>{
    if(req.url!=='/payload'||req.method!=='GET')return res.writeHead(404).end()
    res.end('Local guest · '+process.platform+' '+process.arch)
  }).listen(Number(process.env.PORT),'127.0.0.1')`
  return encodeReview(
    {
      version: 1,
      runtime: 'node',
      memoryMiB: 384,
      network: 'offline',
      services: {
        api: {
          port: 3000,
          argv: ['/usr/local/bin/node', 'service.cjs'],
          paths: ['/payload', '/other'],
          health: '/payload',
        },
      },
      preview: { service: 'api', layout: 'app' },
      editable: [],
    },
    [
      { path: 'dist/index.html', bytes: Buffer.from(page) },
      { path: 'server/service.cjs', bytes: Buffer.from(server) },
    ],
  )
}
