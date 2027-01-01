<script>
  import { onMount } from 'svelte'

  let classes = $state([])
  let remaining = $state(0)
  let busy = $state(true)
  let failed = $state(false)

  async function load() {
    const response = await fetch('/workshops')
    if (!response.ok) throw Error()
    const { workshops } = await response.json()
    let used = 0
    let seats = 0
    for (const item of workshops) {
      seats += item.seats
      used += item.booked + Number(item.held)
    }
    const summary = await fetch('/capacity?seats=' + seats + '&used=' + used)
    if (!summary.ok) throw Error()
    remaining = (await summary.json()).remaining
    classes = workshops
  }

  async function update(item) {
    busy = true
    failed = false
    try {
      if (item) {
        const response = await fetch('/workshops/' + item.id, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Workshop-Action': 'seat' },
          body: JSON.stringify({ held: !item.held }),
        })
        if (!response.ok) throw Error()
      }
      await load()
    } catch {
      failed = true
    } finally {
      busy = false
    }
  }

  onMount(() => { void update() })
</script>

<header>
  <strong>
    <svg viewBox="0 0 42 32" width="38" height="30" aria-hidden="true">
      <path d="M1 3h40c-2 12-10 18-20 18S3 15 1 3M12 23h18l3 6H9z" fill="#ad4e34" />
      <path d="M6 9h30" fill="none" stroke="#fff4e3" stroke-width="2"/>
    </svg>
    Clay Club
  </strong>
  <span>Studio 01</span>
</header>

<h1>Saturday workshops</h1>
<p>Choose one seat per class. Clay, glaze and tools are included.</p>

{#if failed}
  <p role="alert">Couldn’t load the studio schedule.</p>
  <button onclick={() => update()}>Try again</button>
{:else if classes.length}
  <div class="summary" aria-live="polite">
    <strong>{remaining} seats left</strong>
    <span>{classes.filter(item => item.held).length} reserved by you</span>
  </div>
  {#each classes as item (item.id)}
    {const open = $derived(item.seats - item.booked - Number(item.held))}
    <article>
      <time>{item.starts}</time>
      <div>
        <h2>{item.title}</h2>
        <span>{open} of {item.seats} available</span>
      </div>
      <button
        class={{ held: item.held }}
        disabled={busy || (!item.held && !open)}
        aria-label={(item.held ? 'Release ' : 'Reserve ') + item.title}
        onclick={() => update(item)}>
        {item.held ? 'Release seat' : open ? 'Reserve seat' : 'Full'}
      </button>
    </article>
  {/each}
{:else}
  <p role="status">Opening the studio…</p>
{/if}
