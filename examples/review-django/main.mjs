import { mount } from 'svelte'
import Workshop from './Workshop.svelte'

const target = document.querySelector('main')
if (!target) throw Error('Missing workshop container')
mount(Workshop, { target })
