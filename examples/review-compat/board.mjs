import { createApp, h, onMounted, onUnmounted, ref } from '@vue/runtime-dom'

createApp({
  setup() {
    const items = ref([]),
      label = ref(''),
      status = ref('Ready'),
      step = ref(0),
      error = ref('')
    let events
    function fail() {
      events?.close()
      step.value = 0
      status.value = 'Ready'
      error.value = 'Could not complete the request.'
    }
    async function list(init) {
      error.value = ''
      try {
        const response = await fetch('/parcels', init)
        if (!response.ok) throw Error()
        items.value = await response.json()
        label.value = ''
      } catch {
        fail()
      }
    }
    onMounted(() => list())
    onUnmounted(() => events?.close())
    function scan() {
      error.value = ''
      step.value = -1
      events = new EventSource('/events/sse')
      events.addEventListener('parcel', (event) => {
        status.value = event.lastEventId + ' · ' + event.data
        step.value = Number(event.lastEventId)
        if (step.value === 2) events.close()
      })
      events.onerror = fail
    }
    async function advance() {
      step.value = -1
      try {
        const res = await fetch('/events/continue', { method: 'POST' })
        if (!res.ok) fail()
      } catch {
        fail()
      }
    }
    return () => [
      h('small', 'Dispatch desk'),
      h('h1', 'Parcel board'),
      h(
        'form',
        {
          onSubmit: (event) => {
            event.preventDefault()
            void list({
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ label: label.value }),
            })
          },
        },
        [
          h('input', {
            'aria-label': 'Parcel',
            placeholder: 'Parcel name',
            required: true,
            maxlength: 40,
            value: label.value,
            onInput: (event) => (label.value = event.target.value),
          }),
          h(
            'button',
            { disabled: !label.value.trim() || items.value.length >= 24 },
            'Add',
          ),
        ],
      ),
      h(
        'ul',
        items.value.map((item, index) => h('li', { key: index }, item)),
      ),
      h('section', [
        h(
          'button',
          {
            disabled: step.value < 0,
            onClick: step.value === 1 ? advance : scan,
          },
          step.value === 1 ? 'Continue' : 'Scan',
        ),
        h('output', status.value),
      ]),
      error.value ? h('p', { role: 'alert' }, error.value) : null,
    ]
  },
}).mount('main')
