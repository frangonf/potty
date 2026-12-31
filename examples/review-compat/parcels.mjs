import express from 'express'

const app = express()
const parcels = ['Crate 4']
app.disable('x-powered-by')
app.use(express.json({ limit: 1024 }))
app.get('/parcels', (_req, res) => res.json(parcels))
app.post('/parcels', (req, res) => {
  const label = req.body?.label
  if (typeof label !== 'string' || !label.trim() || label.length > 40)
    return res.sendStatus(400)
  if (parcels.length >= 24) return res.sendStatus(409)
  parcels.push(label.trim())
  res.status(201).json(parcels)
})
app.listen(Number(process.env.PORT), '127.0.0.1')
