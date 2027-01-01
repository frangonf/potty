import { BaseDisk, createKernel } from 'unkernel/web'
import { parseReview, serviceOrder } from '../../protocol/src/review.ts'
import { GUEST_BUILD, digest } from '../../protocol/src/files.ts'
import { installedWasm } from './review-cache.ts'
import { bootWithTemplate } from './review-warm.ts'
import { openReviewDisk } from './review-disk.ts'
import {
  installReview,
  runServices,
  reviewFiles,
  REVIEW_ROOT,
} from './review-runtime.ts'
import { serveWebSocket } from './review-ws.ts'
import { createReviewEgress } from './review-egress-backend.ts'
import { createAppServer } from './app.ts'
import type {
  ReviewInput,
  ReviewGuest,
  ReviewStep,
  RuntimePlan,
  ReviewDisk,
} from './review-types.ts'
import { runtimeTarget, samePlan } from './review-prepare.ts'
import { reviewOperations } from './review-operations.ts'
import { guestListeners } from './review-listeners.ts'
import { startStandby } from './review-standby.ts'
import type { ProviderOptions } from './types.ts'

type Progress = (step: ReviewStep) => void
async function startMachine(
  input: { disk: ReviewDisk; cache?: boolean },
  memoryMiB: number,
  assets: string,
  progress: Progress,
  egress?: ReturnType<typeof createReviewEgress>,
) {
  const pack = input.disk.segments ?? input.disk.template
  const { base } = openReviewDisk(input.disk, {
    cache: input.cache,
    prefetch: !pack,
  })
  try {
    const machine = {
      net: egress?.backend,
      kernel: await installedWasm({
        url: assets + 'unkernel.wasm',
        expected: GUEST_BUILD,
        size: KERNEL_BYTES,
        cache: input.cache,
      }),
      distro: new BaseDisk(base),
      worker: false,
      cpus: 1,
      memoryMiB,
    } as const
    progress('kernel')
    const { vm } = await bootWithTemplate(machine, pack)
    return { machine, base, vm }
  } catch (error) {
    base.close()
    throw error
  }
}

export async function prepareReview(plan: RuntimePlan, progress: Progress) {
  const guest = await startMachine(
    plan,
    plan.target.memoryMiB,
    plan.assets,
    progress,
  )
  try {
    progress('preload')
    const process = await startStandby(guest.vm, plan.target)
    return { guest, process, plan }
  } catch (error) {
    guest.base.close()
    await guest.vm.stop()
    throw error
  }
}

export async function reviewMachine(
  input: ReviewInput,
  assets: string,
  closeSessions: () => Promise<void>,
  progress: Progress,
  standby?: Awaited<ReturnType<typeof prepareReview>>,
) {
  if ((await digest(input.bytes)) !== input.sha256)
    throw Error('Review artifact digest mismatch')
  const { manifest, files } = parseReview(input.bytes)
  const develop = input.mode === 'development'
  const order = serviceOrder(manifest, develop)
  if (standby) {
    const target = runtimeTarget(manifest, input.mode)
    if (
      input.egress ||
      !target ||
      !samePlan(standby.plan, {
        assets,
        disk: input.disk,
        cache: input.cache ?? true,
        target,
      })
    )
      throw Error('Incompatible prepared service')
  }
  let egress = input.egress ? createReviewEgress() : undefined
  const guest =
    standby?.guest ??
    (await startMachine(input, manifest.memoryMiB, assets, progress, egress))
  const { machine, base } = guest
  let { vm } = guest
  // Keep the old interpreter and its kernel out of later reset closures.
  async function prepare(process?: Awaited<ReturnType<typeof startStandby>>) {
    progress('install')
    await installReview(vm, files, !!process)
    const selection = reviewFiles(vm, manifest)
    for (const { path, bytes } of input.changes ?? [])
      await selection.write(path, bytes)
    progress('services')
    return runServices(vm, manifest, develop, {
      prepared: process,
      startup: input.startup,
    })
  }
  try {
    let services = await prepare(standby?.process)
    const pids = new Map(services.pids)
    // Only offline guests can have a reset point. It stays in the worker.
    if (!egress) progress('snapshot')
    const snapshot = egress ? undefined : await vm.snapshot()
    const endpoints = new Map<string, ReturnType<typeof createAppServer>>()
    const gate = reviewOperations(revoke)
    const { available } = gate
    const managed = order.map((name) => manifest.services[name]!.port)
    let listeners: ReturnType<typeof guestListeners> | undefined
    function ports() {
      available()
      return (listeners ??= guestListeners(vm, managed))
    }
    let generation = new AbortController()
    function revoke() {
      listeners?.dispose()
      listeners = undefined
      egress?.revoke()
      generation.abort()
      generation = new AbortController()
      for (const server of endpoints.values()) server.cancelAll()
      endpoints.clear()
    }
    async function shutdown() {
      gate.close()
      egress?.backend.close()
      base.close()
      await vm.stop()
    }
    const review: ReviewGuest = {
      listPorts: () => ports().listPorts(),
      async unavailableServices() {
        available()
        return order.filter((name) => !services.pids.has(name))
      },
      async servePort(key, request) {
        try {
          await ports().servePort(key, request)
        } catch (error) {
          request.channel.close()
          throw error
        }
      },
      async releasePort(key) {
        listeners?.releasePort(key)
      },
      async attachEgress(endpoint) {
        try {
          available()
          if (!egress) throw Error('This review is offline')
          egress.attach(endpoint)
        } catch (error) {
          endpoint.channel?.close()
          throw error
        }
      },
      async webSocket(name, path, protocols, channel, signal) {
        available()
        if (!services.pids.has(name)) throw Error('Unavailable review service')
        await serveWebSocket(
          vm,
          manifest.services[name]!.port,
          path,
          protocols,
          channel,
          AbortSignal.any([signal, generation.signal]),
        )
      },
      async serve(name, channel) {
        available()
        if (!services.pids.has(name)) throw Error('Unavailable review service')
        let server = endpoints.get(name)
        if (!server) {
          const port = manifest.services[name]!.port
          server = createAppServer((path, init) =>
            vm.fetch('http://localhost:' + port + path, init),
          )
          endpoints.set(name, server)
        }
        server.serve(channel)
      },
      reset: () =>
        gate.change(async () => {
          try {
            await closeSessions()
            if (!snapshot) base.cancelStartup()
            await vm.stop()
            if (gate.closed) throw Error('Review was disposed')
            if (snapshot) {
              progress('restore')
              vm = await createKernel({ ...machine, restore: snapshot })
              if (gate.closed) throw Error('Review was disposed')
              services = await runServices(vm, manifest, develop, {
                restored: pids,
              })
            } else {
              // No live device, writable layer or process can cross a reset.
              egress?.backend.close()
              egress = createReviewEgress()
              progress('kernel')
              vm = await createKernel({
                ...machine,
                distro: new BaseDisk(base),
                net: egress.backend,
              })
              if (gate.closed) throw Error('Review was disposed')
              services = await prepare()
            }
            progress('attach')
          } catch (e) {
            await shutdown()
            throw e
          }
        }),
      async restart(name) {
        if (!order.includes(name)) throw Error('Undeclared review service')
        return gate.change(async () => {
          progress('services')
          const result = await services.restart(name)
          progress('attach')
          return result
        })
      },
      write: (path, bytes) => gate.file(() => services.write(path, bytes)),
      files: () => gate.file(() => services.files()),
    }
    const spawn: ProviderOptions['spawn'] = ({ cols, rows, argv }) => {
      available()
      return vm.spawn(
        (argv ?? ['/bin/sh'])[0]!,
        argv ? argv.slice(1) : ['-i'],
        {
          cwd: REVIEW_ROOT,
          cols,
          rows,
          env: { TERM: 'xterm-256color', PS1: 'potty$ ' },
        },
      )
    }
    return { spawn, review, shutdown }
  } catch (error) {
    egress?.backend.close()
    base.close()
    await vm.stop()
    throw error
  }
}
