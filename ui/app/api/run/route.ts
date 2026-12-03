import { NextRequest, NextResponse } from 'next/server'
import path from 'path'
import fs from 'fs'
import os from 'os'
import { REPO_ROOT, spawnPy } from '@/lib/python'
import { fixturePaths, loadPresets } from '@/lib/presets'

export const dynamic = 'force-dynamic'

const TIMEOUT_MS = 240_000

/**
 * Build a graph and stream progress back as newline-delimited JSON.
 *
 * multipart body: either `preset=<id>` (fixture files read in place) or one or
 * more `file` parts (written to a temp dir for the duration of the run).
 * Every run goes through the full pipeline in graph_builder.py; the events are
 * exactly what `graph_builder.py --events` prints, preceded by one `received`
 * event from this route.
 */
export async function POST(req: NextRequest) {
  let tmpDir: string | null = null
  let paths: string[] = []
  let names: string[] = []

  try {
    const form = await req.formData()
    const presetId = String(form.get('preset') ?? '')

    if (presetId) {
      if (!/^[a-z0-9-]+$/.test(presetId)) {
        return NextResponse.json({ error: 'Invalid preset id' }, { status: 400 })
      }
      const preset = (await loadPresets()).find(p => p.id === presetId)
      if (!preset) return NextResponse.json({ error: `Unknown preset ${presetId}` }, { status: 404 })
      paths = fixturePaths(preset)
      names = preset.files
    } else {
      const files = form.getAll('file') as File[]
      if (!files.length) return NextResponse.json({ error: 'No file uploaded' }, { status: 400 })
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'graph-builder-'))
      for (const file of files) {
        const safe = path.basename(file.name).replace(/[^\w.\-]+/g, '_') || 'report.txt'
        const p = path.join(tmpDir, safe)
        fs.writeFileSync(p, Buffer.from(await file.arrayBuffer()))
        paths.push(p)
        names.push(file.name)
      }
    }
  } catch (e: any) {
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true })
    return NextResponse.json({ error: e.message ?? String(e) }, { status: 500 })
  }

  const chars = paths.reduce((n, p) => n + fs.readFileSync(p, 'utf8').length, 0)
  const enc = new TextEncoder()
  const line = (ev: object) => enc.encode(JSON.stringify(ev) + '\n')

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false
      const send = (ev: object) => { if (!closed) controller.enqueue(line(ev)) }
      const finish = () => {
        if (closed) return
        closed = true
        if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true })
        controller.close()
      }

      send({ event: 'received', files: names, chars })

      let child
      try {
        child = await spawnPy(['graph_builder.py', '--events', ...paths], { cwd: REPO_ROOT })
      } catch (e: any) {
        send({ event: 'error', error: e.message ?? String(e) })
        send({ event: 'done' })
        return finish()
      }

      let sawDone = false
      let stderr = ''
      let buf = ''
      const timer = setTimeout(() => {
        send({ event: 'error', error: `Pipeline timed out after ${TIMEOUT_MS / 1000}s` })
        child.kill()
      }, TIMEOUT_MS)

      child.stdout!.on('data', (chunk: Buffer) => {
        buf += chunk.toString('utf8')
        let i: number
        while ((i = buf.indexOf('\n')) >= 0) {
          const raw = buf.slice(0, i).trim()
          buf = buf.slice(i + 1)
          if (!raw) continue
          try {
            const ev = JSON.parse(raw)
            if (ev.event === 'done') { sawDone = true; continue }   // we send our own
            send(ev)
          } catch {
            stderr += raw + '\n'                                     // stray print; keep for diagnostics
          }
        }
      })
      child.stderr!.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })

      child.on('close', (code) => {
        clearTimeout(timer)
        if (!sawDone) {
          const detail = stderr.trim().slice(-3000)
          send({ event: 'error', error: detail || `graph_builder.py exited with code ${code}` })
        }
        send({ event: 'done' })
        finish()
      })
      child.on('error', (e) => {
        clearTimeout(timer)
        send({ event: 'error', error: e.message })
        send({ event: 'done' })
        finish()
      })
    },
  })

  return new Response(stream, {
    headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-cache' },
  })
}
