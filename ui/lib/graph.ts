/**
 * Shared types + pure helpers for the graph-builder dashboard. No Node APIs here.
 * The shapes mirror what graph_builder.py emits: per-agent extractions and the
 * majority-merged graph.
 */

export const AGENTS = ['scout', 'receiver', 'auditor'] as const
export type AgentName = (typeof AGENTS)[number]
export const MAJORITY = 2   // out of 3 extractors — same constant as graph_builder.py

export const AGENT_BLURB: Record<AgentName, string> = {
  scout: 'sweeps the whole report for every site and movement',
  receiver: 'focuses on what each site has on hand and signed for',
  auditor: 'strict: only explicit numbers, no plans or hearsay',
}

export interface Stock { site: string; value: number; reporter: string }
export interface Transfer { from_site: string; to_site: string; value: number; reporter: string }
export interface Extraction { sites: string[]; stocks: Stock[]; transfers: Transfer[] }

export interface Claim {
  id: string
  type: 'node' | 'edge' | string
  ref: string
  value: number
  source: string
  weight: number
}

/** A node or edge whose kept claims disagree (driver loaded 60, gate counted 58). */
export interface Conflict {
  id: string
  type: 'node' | 'edge' | string
  ref: string
  values: number[]
  sources: string[]
  spread: number
  claims: string[]
}

export interface Graph {
  nodes: Array<{ id: string }>
  edges: Array<{ id: string; from: string; to: string }>
  claims: Claim[]
  /** ["node", "DEPOT", 740] | ["edge", ["DEPOT","BASE_A"], 80] | ["site", "BASE_C"] */
  dropped: Array<any[]>
  /** Kept claims that disagree with each other, one entry per node/edge. */
  conflicts?: Conflict[]
  agents?: Partial<Record<AgentName, Extraction>>
}

export type PresetKind = 'clean' | 'merge' | 'corruption' | 'correlated' | 'overload' | 'leak' | 'mode'

export interface Preset {
  id: string
  name: string
  tag: string
  kind: PresetKind
  caption: string
  warning?: string | null
  files: string[]
  paths?: string[]
}

export type AgentStatus = 'idle' | 'running' | 'done' | 'failed'
export interface AgentState {
  status: AgentStatus
  extraction?: Extraction
  seconds?: number
  error?: string
}
export type AgentStates = Record<AgentName, AgentState>

export const idleAgents = (): AgentStates => ({
  scout: { status: 'idle' }, receiver: { status: 'idle' }, auditor: { status: 'idle' },
})

export interface BuildResult {
  preset?: Preset
  files: string[]
  chars: number
  graph: Graph
  agents: AgentStates
  seconds: number
}

/** Events streamed by `graph_builder.py --events` (plus `received` from the API route). */
export type BuildEvent =
  | { event: 'received'; files: string[]; chars: number }
  | { event: 'agent_start'; agent: AgentName }
  | { event: 'agent_done'; agent: AgentName; extraction: Extraction; seconds: number }
  | { event: 'agent_error'; agent: AgentName | '?'; error: string }
  | { event: 'merged'; graph: Graph }
  | { event: 'error'; error: string }
  | { event: 'done' }

// ─── helpers ────────────────────────────────────────────────────────────────

/** Same normalisation as graph_builder._norm. */
export function norm(site: string): string {
  return site.trim().toUpperCase().replace(/ /g, '_')
}

export const edgeKey = (from: string, to: string) => `${from}>${to}`

export function baseName(p: string | undefined | null): string {
  if (!p) return '?'
  const parts = p.split(/[\\/]/)
  return parts[parts.length - 1] || p
}

export function fmt(v: number): string {
  return Number.isInteger(v) ? String(v) : v.toFixed(1)
}

/** Refs (node ids / edge ids) that carry a disagreement, keyed by claim type. */
export function conflictRefs(conflicts: Conflict[] | undefined): { nodes: Set<string>; edges: Set<string> } {
  const nodes = new Set<string>(), edges = new Set<string>()
  for (const x of conflicts ?? []) (x.type === 'edge' ? edges : nodes).add(x.ref)
  return { nodes, edges }
}

/** All claimed values of a given type per ref, in claim order (duplicates kept). */
export function buildValueMap(claims: Claim[], type: string): Map<string, number[]> {
  const out = new Map<string, number[]>()
  for (const c of claims) {
    if (c.type !== type) continue
    const v = Number(c.value)
    if (isNaN(v)) continue
    out.set(c.ref, [...(out.get(c.ref) ?? []), v])
  }
  return out
}

export interface Proposals {
  nodes: Map<string, number>                                    // id -> agents that listed it as a site
  edges: Map<string, { from: string; to: string; votes: number }>
  stocks: Map<string, Map<number, number>>                      // site -> value -> votes
  flows: Map<string, Map<number, number>>                       // edge key -> value -> votes
  nAgents: number
}

/** Union of everything the agents proposed, with per-agent vote counts (one vote per agent). */
export function unionProposals(agents: AgentStates): Proposals {
  const nodes = new Map<string, number>()
  const edges = new Map<string, { from: string; to: string; votes: number }>()
  const stocks = new Map<string, Map<number, number>>()
  const flows = new Map<string, Map<number, number>>()
  let nAgents = 0

  const bump = (m: Map<string, Map<number, number>>, k: string, v: number) => {
    const inner = m.get(k) ?? new Map<number, number>()
    inner.set(v, (inner.get(v) ?? 0) + 1)
    m.set(k, inner)
  }

  for (const name of AGENTS) {
    const ext = agents[name].extraction
    if (!ext) continue
    nAgents++
    for (const s of new Set(ext.sites.map(norm))) nodes.set(s, (nodes.get(s) ?? 0) + 1)
    const seenEdges = new Set<string>()
    const seenStocks = new Set<string>()
    const seenFlows = new Set<string>()
    for (const t of ext.transfers) {
      const from = norm(t.from_site), to = norm(t.to_site), k = edgeKey(from, to)
      if (!nodes.has(from)) nodes.set(from, 0)
      if (!nodes.has(to)) nodes.set(to, 0)
      if (!seenEdges.has(k)) {
        seenEdges.add(k)
        const prev = edges.get(k)
        edges.set(k, { from, to, votes: (prev?.votes ?? 0) + 1 })
      }
      const v = Math.round(t.value * 100) / 100
      const fk = `${k}=${v}`
      if (!seenFlows.has(fk)) { seenFlows.add(fk); bump(flows, k, v) }
    }
    for (const s of ext.stocks) {
      const site = norm(s.site)
      if (!nodes.has(site)) nodes.set(site, 0)
      const v = Math.round(s.value * 100) / 100
      const sk = `${site}=${v}`
      if (!seenStocks.has(sk)) { seenStocks.add(sk); bump(stocks, site, v) }
    }
  }
  return { nodes, edges, stocks, flows, nAgents }
}

export interface DroppedDetail {
  key: string
  kind: 'node' | 'edge' | 'site'
  label: string
  ref: string
  value?: number
  voters: AgentName[]
  reporter?: string
}

/** Explain a dropped entry: what it was and which agent(s) proposed it. */
export function explainDropped(d: any[], agents: AgentStates): DroppedDetail {
  const [kind, ref, value] = d as [string, any, number | undefined]
  const voters: AgentName[] = []
  let reporter: string | undefined

  for (const name of AGENTS) {
    const ext = agents[name].extraction
    if (!ext) continue
    if (kind === 'site') {
      if (ext.sites.some(s => norm(s) === ref)) voters.push(name)
    } else if (kind === 'node') {
      const hit = ext.stocks.find(s => norm(s.site) === ref && Math.round(s.value * 100) / 100 === value)
      if (hit) { voters.push(name); reporter ??= hit.reporter }
    } else if (kind === 'edge') {
      const [from, to] = ref as [string, string]
      const hit = ext.transfers.find(t =>
        norm(t.from_site) === from && norm(t.to_site) === to && Math.round(t.value * 100) / 100 === value)
      if (hit) { voters.push(name); reporter ??= hit.reporter }
    }
  }

  if (kind === 'site') {
    return { key: `site:${ref}`, kind: 'site', label: `site ${ref}`, ref, voters, reporter }
  }
  if (kind === 'edge') {
    const [from, to] = ref as [string, string]
    return {
      key: `edge:${from}>${to}=${value}`, kind: 'edge',
      label: `${from} → ${to} = ${fmt(value!)}`, ref: `${from} → ${to}`, value, voters, reporter,
    }
  }
  return {
    key: `node:${ref}=${value}`, kind: 'node',
    label: `${ref} stock = ${fmt(value!)}`, ref, value, voters, reporter,
  }
}
