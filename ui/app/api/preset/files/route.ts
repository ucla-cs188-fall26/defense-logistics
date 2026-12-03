import { NextRequest, NextResponse } from 'next/server'
import fs from 'fs'
import path from 'path'
import { fixturePaths, loadPresets } from '@/lib/presets'

export const dynamic = 'force-dynamic'

const MAX_BYTES = 400_000

function kindOf(name: string): string {
  const ext = name.split('.').pop()?.toLowerCase()
  if (ext === 'txt' || ext === 'log' || ext === 'md') return 'free text'
  if (ext === 'jsonl') return 'JSON lines'
  if (ext === 'csv' || ext === 'tsv') return 'table'
  if (ext === 'json') return 'JSON'
  return ext ?? 'file'
}

/** Raw contents of a preset's fixture files, read in place (read-only, fixtures dir only). */
export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get('id') ?? ''
  if (!/^[a-z0-9-]+$/.test(id)) {
    return NextResponse.json({ error: 'Missing or invalid preset id' }, { status: 400 })
  }
  try {
    const preset = (await loadPresets()).find(p => p.id === id)
    if (!preset) return NextResponse.json({ error: `Unknown preset ${id}` }, { status: 404 })

    const files = fixturePaths(preset).map(abs => {
      const stat = fs.statSync(abs)
      const raw = fs.readFileSync(abs, 'utf8')
      const truncated = raw.length > MAX_BYTES
      return {
        name: path.basename(abs),
        kind: kindOf(abs),
        bytes: stat.size,
        lines: raw.split(/\r?\n/).filter(l => l.trim()).length,
        truncated,
        content: truncated ? raw.slice(0, MAX_BYTES) : raw,
      }
    })
    return NextResponse.json({ id, files })
  } catch (e: any) {
    return NextResponse.json({ error: e.message ?? String(e) }, { status: 500 })
  }
}
