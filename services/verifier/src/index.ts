import { DurableObject } from 'cloudflare:workers'
import { Files } from '@cloudflare/sandbox'
import { handle } from './api.ts'
import { execute } from './provider.ts'

interface Env {
  POTTY_TOKEN?: string
  RUNNER: DurableObjectNamespace<FilterRunner>
}

export class FilterRunner extends DurableObject<Env> {
  async filter(script: Uint8Array, input: Uint8Array) {
    const container = this.ctx.container
    if (!container) throw Error('Missing sandbox')
    return execute(container, new Files(container), script, input)
  }
}

export default {
  fetch(request: Request, env: Env) {
    return handle(request, env, (script, input) => {
      const isolated = env.RUNNER.get(env.RUNNER.newUniqueId())
      return isolated.filter(script, input)
    })
  },
} satisfies ExportedHandler<Env>
