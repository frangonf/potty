// Trusted site build. Workload builds and publication run independently.
import { imageRoot, orderedProfile, reviewProfile } from './review-images.mjs'
import { hash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { brotliCompressSync, constants } from 'node:zlib'
import { build } from 'esbuild'
import {
  install,
  buildDiskPlan,
  buildReviewWarm,
  splitReviewWarm,
} from '../apps/review/install.mjs'
import { resolveSite, sitePolicy } from './review-policy.mjs'
import { precompressible } from './review-compression.mjs'

const readJSON = (path) => JSON.parse(readFileSync(path, 'utf8'))
const application = resolve('apps/review')
const lab = resolve('dist/review')
const stamp = 'potty-review-demo-v1\n'

function imagePlans(name, host, options, memory = 384) {
  const source = join(imageRoot(name), 'base.erofs')
  const image = readFileSync(source)
  const digest = hash('sha256', image)
  const url = '/' + name + '-' + digest.slice(0, 16) + '.erofs'
  copyFileSync(source, join(host, url))
  const plans = {}
  const budgets = name === 'fastapi' && options.segments ? [384, 512] : [memory]
  for (const budget of budgets) {
    const profile = reviewProfile(name, digest, image.length, budget)
    if (!profile && budget !== memory) continue
    const plan = buildDiskPlan(
      image,
      url,
      options.segments ? orderedProfile(name, profile) : profile,
    )
    plans[budget === memory ? name : name + budget] = plan
    if (!options.pack && !options.optimize && !options.segments) continue
    const generated = buildReviewWarm(image, plan, undefined, budget)
    if (!generated) {
      console.warn(
        'Omitted the ' +
          name +
          ' startup pack because no matching read profile exists.',
      )
      continue
    }
    // Keep offset-sorted profiles together for compression. Only profiles
    // ordered by first use can release the critical guest reads early.
    const firstUse = plan.prefetch.some(
      (index, i, all) => i > 0 && index < all[i - 1],
    )
    if (options.segments && firstUse) {
      const { segments, files } = splitReviewWarm(plan, generated)
      for (const file of files) writeFileSync(join(host, file.url), file.bytes)
      plan.segments = segments
    } else {
      writeFileSync(join(host, generated.template.url), generated.bytes)
      plan.template = generated.template
    }
  }
  return plans
}

// Resolve precisely the published subpaths. Refuse accidental imports of
// private runtime sources even if a relative path happens to work in-tree.
const published = {
  name: 'published-potty-entry-points',
  setup(build) {
    build.onResolve({ filter: /^@potty\// }, ({ path }) => {
      const [, pkg, ...parts] = path.split('/')
      if (!['session', 'react', 'network'].includes(pkg))
        throw Error('Unknown public package ' + path)
      const root = resolve('packages', pkg)
      const key = ['.', ...parts].join('/')
      const entry = readJSON(join(root, 'package.json')).publishConfig.exports[
        key
      ]
      if (!entry || entry.browser === null)
        throw Error('Unsupported browser entry ' + path)
      return { path: join(root, entry.import) }
    })
    build.onResolve({ filter: /.*/ }, ({ path, importer, resolveDir }) => {
      if (!importer.startsWith(application + '/')) return
      if (
        [
          'react',
          'react/jsx-runtime',
          'react-dom',
          'react-dom/client',
        ].includes(path)
      )
        return
      if (
        !path.startsWith('.') ||
        !resolve(resolveDir, path).startsWith(application + '/src/')
      )
        throw Error('Review UI requires a public package entry ' + path)
    })
  },
}

async function bundle(host) {
  await build({
    entryPoints: [join(application, 'src/main.tsx')],
    bundle: true,
    platform: 'browser',
    format: 'esm',
    splitting: true,
    outdir: host,
    chunkNames: 'module-[hash]',
    minify: true,
    target: 'es2024',
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [published],
  })
  for (const file of ['index.html', 'review.css'])
    copyFileSync(join(application, file), join(host, file))
  for (const file of ['LICENSE', 'THIRD_PARTY.md'])
    copyFileSync(file, join(host, file))
  for (const name of ['react', 'react-dom'])
    copyFileSync(
      join('node_modules', name, 'LICENSE'),
      join(host, 'potty', name + '-LICENSE'),
    )
  const scheduler = dirname(fileURLToPath(import.meta.resolve('react-dom')))
  copyFileSync(
    join(scheduler, '../scheduler/LICENSE'),
    join(host, 'potty/scheduler-LICENSE'),
  )
}

function compress(host, optimize) {
  for (const file of readdirSync(host, { recursive: true })) {
    if (!precompressible('/' + file)) continue
    const dense = optimize && /\.(?:wasm|pack)$/.test(file)
    const path = join(host, file)
    const input = readFileSync(path)
    writeFileSync(
      path + '.br',
      brotliCompressSync(input, {
        params: {
          [constants.BROTLI_PARAM_QUALITY]: dense ? 11 : 5,
          ...(dense && { [constants.BROTLI_PARAM_LGWIN]: 24 }),
        },
      }),
    )
  }
}

export async function buildReviewSite(out, options) {
  const { demo, vite, optimize, services, django, next } = options
  const fastapi = options.fastapi || django
  const site = resolveSite({
    origin: demo ? 'https://owner.invalid' : options.host,
    preview: demo ? 'https://{slot}.preview.invalid' : options.preview,
    local: Boolean(demo || options.local),
    gateway: Boolean(options.gateway),
    relay: demo && options.peer ? 'https://relay.invalid' : options.relay,
  })
  if (
    ((options.peer || services || django || next) && !demo) ||
    (demo &&
      (options.host || options.preview || options.gateway || options.relay))
  )
    throw Error(
      'Use --demo with optional --peer, --services, --django or --next for the local site only',
    )
  out = resolve(out)
  if (
    existsSync(out) &&
    (!demo ||
      out !== lab ||
      !lstatSync(out).isDirectory() ||
      readFileSync(join(out, '.demo'), 'utf8') !== stamp)
  )
    throw Error('Choose a new site directory')
  mkdirSync(dirname(out), { recursive: true })
  const root = mkdtempSync(join(dirname(out), '.site-'))
  const host = join(root, 'host')
  try {
    mkdirSync(host)
    await install(root, site.origin)
    await bundle(host)
    if (site.relay) {
      for (const file of ['iroh.js', 'iroh_bg.wasm', 'iroh-crates.txt'])
        copyFileSync(join('dist/iroh/potty', file), join(host, 'potty', file))
    }
    const config = {
      ...site,
      publicLayers: options.layers === true,
      ...imagePlans(
        'node',
        host,
        options,
        vite || services || next ? 512 : 384,
      ),
    }
    if (fastapi) Object.assign(config, imagePlans('fastapi', host, options))
    if (vite) Object.assign(config, imagePlans('vite', host, options, 512))
    if (demo) {
      const { demoReviews } = await import('./review-demo.mjs')
      Object.assign(
        config,
        await demoReviews(join(host, 'reviews'), {
          vite,
          fastapi,
          services,
          django,
          next,
          layers: config.publicLayers,
        }),
      )
      writeFileSync(join(root, '.demo'), stamp)
    }
    writeFileSync(join(host, 'config.json'), JSON.stringify(config))
    writeFileSync(
      join(root, 'headers.json'),
      JSON.stringify(sitePolicy(site), null, 2) + '\n',
    )
    compress(host, optimize)
    if (
      out === lab &&
      demo &&
      existsSync(out) &&
      readFileSync(join(out, '.demo'), 'utf8') === stamp
    )
      rmSync(out, { recursive: true })
    renameSync(root, out)
    return {
      directory: out,
      images: ['node', 'fastapi', 'vite'].filter((key) => config[key]),
      demo: Boolean(demo),
    }
  } finally {
    if (existsSync(root)) rmSync(root, { recursive: true, force: true })
  }
}
if (import.meta.main) {
  const { values: options } = parseArgs({
    options: {
      host: { type: 'string' },
      preview: { type: 'string' },
      out: { type: 'string' },
      relay: { type: 'string' },
      peer: { type: 'boolean' },
      services: { type: 'boolean' },
      django: { type: 'boolean' },
      next: { type: 'boolean' },
      layers: { type: 'boolean' },
      local: { type: 'boolean' },
      gateway: { type: 'boolean' },
      demo: { type: 'boolean' },
      vite: { type: 'boolean' },
      fastapi: { type: 'boolean' },
      pack: { type: 'boolean' },
      segments: { type: 'boolean' },
      optimize: { type: 'boolean' },
    },
  })
  if (!options.demo && (!options.host || !options.preview || !options.out))
    throw Error(
      'Use --host https://reviews.example.org --preview https://{slot}.apps.example.net --out NEW_DIRECTORY or --demo',
    )
  console.log(await buildReviewSite(options.out ?? lab, options))
}
