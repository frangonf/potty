import React, { createRoot, Notebook } from './react.js'
import Card from './Card.jsx'

// Keep the form and loaded data mounted across a title module replacement.
const root = createRoot(document.querySelector('#root'))
root.render(<Notebook Title={Card} live />)
if (import.meta.hot) {
  import.meta.hot.accept('./Card.jsx', (module) => {
    if (module) root.render(<Notebook Title={module.default} live />)
  })
}
