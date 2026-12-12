export function canvasHarness(widthFor = () => 10) {
  const calls = [],
    sent = [],
    observers = []
  const context = {
    measureText() {
      return { width: widthFor(this.font) }
    },
    setTransform() {},
    fillRect(x, y, w, h) {
      calls.push({ op: 'rect', x, y, w, h, color: this.fillStyle })
    },
    strokeRect() {},
    fillText(text, x, y) {
      calls.push({ op: 'text', text, x, y, font: this.font })
    },
  }
  const doc = {
    fonts: {
      loads: [],
      load(font, text) {
        this.loads.push({ font, text })
        return Promise.resolve([])
      },
    },
    defaultView: {
      devicePixelRatio: 1,
      ResizeObserver: class {
        constructor(cb) {
          observers.push(cb)
        }
        observe() {}
        disconnect() {}
      },
    },
    createElement(tag) {
      return {
        tag,
        ownerDocument: doc,
        style: {},
        children: [],
        listeners: {},
        clientWidth: 100,
        clientHeight: 92,
        setAttribute() {},
        append(...c) {
          this.children.push(...c)
        },
        replaceChildren(...c) {
          this.children = c
        },
        addEventListener(t, cb) {
          this.listeners[t] = cb
        },
        getContext: () => context,
        focus() {},
        remove() {},
      }
    },
  }
  return { doc, calls, sent, context, observers }
}
