import path from 'path'
import fs from 'fs'
import { REPO_ROOT, runPy } from './python'
import type { Preset } from './graph'

export const FIXTURES = path.resolve(REPO_ROOT, 'tests', 'fixtures')
const PRESETS_PY = path.join(REPO_ROOT, 'presets.py')

// The preset list lives in presets.py (single source of truth). Cache it per
// mtime of that file so editing presets.py shows up without a server restart.
let presetList: Preset[] | null = null
let presetMtime = 0

export async function loadPresets(): Promise<Preset[]> {
  const mtime = fs.statSync(PRESETS_PY).mtimeMs
  if (!presetList || mtime !== presetMtime) {
    const { stdout } = await runPy(['presets.py', '--json'], { cwd: REPO_ROOT, timeout: 30_000 })
    presetList = JSON.parse(stdout)
    presetMtime = mtime
  }
  return presetList!
}

/** Absolute fixture paths for a preset, refusing anything outside tests/fixtures. */
export function fixturePaths(preset: Preset): string[] {
  return (preset.paths ?? preset.files).map(rel => {
    const abs = path.resolve(FIXTURES, rel)
    if (!abs.startsWith(FIXTURES + path.sep)) throw new Error(`Refusing path outside fixtures: ${rel}`)
    return abs
  })
}
