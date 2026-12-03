import { NextResponse } from 'next/server'
import { loadPresets } from '@/lib/presets'

export const dynamic = 'force-dynamic'

export async function GET() {
  try {
    return NextResponse.json(await loadPresets())
  } catch (e: any) {
    return NextResponse.json({ error: e.message ?? String(e) }, { status: 500 })
  }
}
