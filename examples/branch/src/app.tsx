import React from 'react'
import { createRoot } from 'react-dom/client'
import { Notebook } from './Notebook.tsx'

function Title() {
  return <h1>Field notes</h1>
}

createRoot(document.querySelector('#root')!).render(<Notebook Title={Title} />)
