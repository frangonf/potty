import Head from 'next/head'
import { useEffect, useState } from 'react'
import { arch, platform } from 'node:os'

export async function getServerSideProps({ query }) {
  const moon = query.target === 'moon'
  return {
    props: {
      guest: platform() + ' ' + arch(),
      name: moon ? 'The Moon' : 'Orion Nebula',
      seconds: moon ? 10 : 30,
      moon,
    },
  }
}

export default function Sequence({ guest, name, seconds, moon }) {
  const [frames, setFrames] = useState(2)
  const [ready, setReady] = useState(false)
  useEffect(() => setReady(true), [])
  return (
    <>
      <Head>
        <title>Night shift · Exposure planner</title>
      </Head>
      <main>
        <header>
          Night shift<span>Exposure planner</span>
        </header>
        <section>
          <div className={moon ? 'moon' : 'nebula'} aria-hidden="true" />
          <aside>
            <nav aria-label="Target">
              <a href="/" aria-current={!moon ? 'page' : undefined}>
                Orion Nebula
              </a>
              <a href="/?target=moon" aria-current={moon ? 'page' : undefined}>
                The Moon
              </a>
            </nav>
            <h1>{name}</h1>
            <p>
              {frames} exposures × {seconds} seconds
            </p>
            <output aria-live="polite">{frames * seconds} seconds</output>
            <div className="controls">
              <button
                onClick={() => setFrames((n) => n + 1)}
                disabled={!ready || frames >= 30}
              >
                Add exposure
              </button>
              <button
                onClick={() => setFrames((n) => n - 1)}
                disabled={!ready || frames <= 1}
              >
                Remove
              </button>
            </div>
          </aside>
        </section>
        <footer>Rendered by Next.js on {guest} · Simulated exposures</footer>
      </main>
      <style jsx global>{`
        * {
          box-sizing: border-box;
        }
        body {
          margin: 0;
          display: grid;
          place-items: center;
          min-height: 100dvh;
          background: #101421;
          color: #f5f2ea;
          font:
            16px/1.5 system-ui,
            sans-serif;
        }
        main {
          width: min(90vw, 780px);
          margin: 24px auto;
        }
        header {
          display: flex;
          align-items: baseline;
          gap: 14px;
          font-weight: 650;
          font-size: 1.35rem;
        }
        header span,
        footer,
        p {
          color: #b4c1d9;
          font-size: 0.95rem;
          font-weight: 400;
        }
        section {
          margin: 24px 0;
          display: grid;
          grid-template-columns: 1fr 1.4fr;
          align-items: center;
          gap: 24px;
        }
        section > div {
          width: 100%;
          aspect-ratio: 1;
          border-radius: 50%;
          box-shadow: 0 0 42px #889dff1a;
        }
        .nebula {
          background:
            radial-gradient(ellipse at 42% 52%, #fff5cd, transparent 4%),
            radial-gradient(
              ellipse at 42% 60%,
              #ffb1ad,
              #d870a9 24%,
              transparent 47%
            ),
            radial-gradient(
              ellipse at 72% 42%,
              #9fb5f5,
              #765aa3 35%,
              transparent 62%
            ),
            #242546;
        }
        .moon {
          background:
            radial-gradient(ellipse at 38% 38%, #e0dbca 3%, transparent 4%),
            radial-gradient(ellipse at 32% 40%, #656877 12%, transparent 14%),
            radial-gradient(
              ellipse at 24% 26%,
              #fff8dd,
              #a39e8b 45%,
              #202841 74%
            );
        }
        aside {
          padding: 8px;
          min-width: 0;
        }
        nav,
        .controls {
          display: flex;
          flex-wrap: wrap;
          gap: 12px;
        }
        nav a {
          color: #b4c1d9;
          text-decoration: none;
          padding: 6px 0;
          border-bottom: 2px solid transparent;
        }
        nav a[aria-current] {
          color: #fff;
          border-color: #ffc68d;
        }
        h1 {
          font-size: clamp(2rem, 4vw, 3rem);
          letter-spacing: -0.04em;
          margin: 28px 0 0;
          line-height: 1.1;
        }
        p {
          margin: 18px 0 0;
        }
        output {
          display: block;
          font-size: 1.65rem;
          letter-spacing: -0.02em;
          color: #ffcf9f;
          font-variant-numeric: tabular-nums;
        }
        button {
          border: 0;
          border-radius: 8px;
          cursor: pointer;
          background: #ffc68d;
          color: #181827;
          padding: 11px 16px;
          font: inherit;
          font-weight: 600;
        }
        button + button {
          background: #292f42;
          color: #eee;
        }
        button:disabled {
          opacity: 0.5;
          cursor: default;
        }
        .controls {
          margin-top: 24px;
        }
        @media (max-width: 620px) {
          section {
            grid-template-columns: 1fr;
            gap: 12px;
          }
          section > div {
            width: min(38vw, 180px);
            margin: auto;
          }
          aside {
            padding: 0;
          }
          header {
            flex-wrap: wrap;
            gap: 4px 12px;
          }
          button {
            font-size: 0.92rem;
            padding: 12px;
          }
        }
      `}</style>
    </>
  )
}
