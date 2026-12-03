'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Dagre from '@dagrejs/dagre'
import ReactFlow, {
  Background, Controls, MiniMap,
  Handle, Position,
  BaseEdge, EdgeLabelRenderer, getBezierPath,
  type EdgeProps, type NodeProps,
  type Node, type Edge,
} from 'reactflow'
import 'reactflow/dist/style.css'
import {
  Activity, AlertTriangle, ChevronDown, ChevronUp, Eye,
  Loader2, Network, ShieldAlert, ShieldCheck, Upload, X,
} from 'lucide-react'
import {
  AGENTS, AGENT_BLURB, MAJORITY, baseName, buildValueMap, conflictRefs, explainDropped, fmt, idleAgents, unionProposals,
  type AgentStates, type BuildEvent, type BuildResult, type Graph, type Preset,
} from '../lib/graph'
import { FileViewer, type ViewFile } from './components/FileViewer'

// ─── Types ──────────────────────────────────────────────────────────────────

type ViewMode = 'PROPOSALS' | 'CONSENSUS'

// ─── Helpers ────────────────────────────────────────────────────────────────

const NODE_W = 120
const NODE_H = 90

function computeLayout(
  nodes: Array<{ id: string }>,
  edges: Array<{ from: string; to: string }>,
): Map<string, { x: number; y: number }> {
  const g = new Dagre.graphlib.Graph()
  g.setDefaultEdgeLabel(() => ({}))
  g.setGraph({ rankdir: 'LR', nodesep: 60, ranksep: 140, edgesep: 20 })
  for (const n of nodes) g.setNode(n.id, { width: NODE_W, height: NODE_H })
  for (const e of edges) g.setEdge(e.from, e.to)
  Dagre.layout(g)
  return new Map(
    nodes.map(n => {
      const pos = g.node(n.id)
      return [n.id, { x: pos.x - NODE_W / 2, y: pos.y - NODE_H / 2 }]
    }),
  )
}

function inferNodeType(nodeId: string, edges: Array<{ from: string; to: string }>): string {
  const hasIncoming = edges.some(e => e.to === nodeId)
  return hasIncoming ? 'junction' : 'source'
}

const NODE_COLOR: Record<string, string> = {
  source: '#5b8def', junction: '#5ec2b7', unknown: '#9aa3b5',
}

// ─── ReactFlow: Node ────────────────────────────────────────────────────────

function GraphNode({ data }: NodeProps) {
  const color = NODE_COLOR[data.type] || NODE_COLOR.unknown
  const size = data.type === 'source' ? 48 : 42

  // Below the majority (only in the proposals view): amber, same treatment ORB
  // gives a corrected value.
  const weak = data.view === 'PROPOSALS' && data.weak
  // Reporters disagree on this site's stock (consensus view only): red.
  const conflict = data.view === 'CONSENSUS' && data.conflict
  const glow = weak
    ? '0 0 24px #e8952a99, 0 0 10px #e8952a66'
    : conflict
      ? '0 0 24px #e8404099, 0 0 10px #e8404066'
      : `0 0 16px ${color}55`
  const border = weak ? '#e8952a' : conflict ? '#e84040' : color

  return (
    <div
      className="orb-node-body"
      style={{
        display: 'flex', flexDirection: 'column', alignItems: 'center', width: 110,
        ['--enter-i' as string]: data.enterIndex ?? 0,
      }}
    >
      <Handle type="target" position={Position.Left}
        style={{ top: size / 2, opacity: 0, width: 6, height: 6 }} />
      <Handle type="source" position={Position.Right}
        style={{ top: size / 2, opacity: 0, width: 6, height: 6 }} />
      <div className="orb-node-core" style={{
        width: size, height: size, borderRadius: '50%',
        background: `radial-gradient(circle at 35% 32%, ${border}44 0%, ${border}11 70%)`,
        border: `2px ${weak ? 'dashed' : 'solid'} ${border}`, boxShadow: glow, flexShrink: 0,
      }} />
      <div style={{
        marginTop: 6, fontSize: 10,
        fontFamily: 'var(--font-mono, ui-monospace, monospace)',
        fontWeight: 600,
        color: weak ? '#e8952a' : conflict ? '#e84040' : '#c8d1dc',
        textAlign: 'center', lineHeight: 1.3, whiteSpace: 'nowrap',
        maxWidth: 110, overflow: 'hidden', textOverflow: 'ellipsis',
      }}>
        {data.label}
      </div>
      {data.qtyLabel && (
        <div style={{
          fontSize: 9, color: weak ? '#e8952a' : conflict ? '#e84040' : '#7a8a9a',
          fontFamily: 'var(--font-mono, ui-monospace, monospace)',
          marginTop: 2,
        }}>
          {data.qtyLabel}
        </div>
      )}
      {data.subLabel && (
        <div style={{
          fontSize: 8, color: '#9d6d42',
          fontFamily: 'var(--font-mono, ui-monospace, monospace)',
          marginTop: 1, opacity: 0.8,
        }}>
          {data.subLabel}
        </div>
      )}
    </div>
  )
}

// ─── ReactFlow: Edge ────────────────────────────────────────────────────────

function GraphEdge({
  id, sourceX, sourceY, targetX, targetY,
  sourcePosition, targetPosition, data, selected,
}: EdgeProps) {
  const [path, lx, ly] = getBezierPath({
    sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition,
  })
  const weak = data.view === 'PROPOSALS' && data.weak
  const conflict = data.view === 'CONSENSUS' && data.conflict
  const color = weak ? '#e8952a' : conflict ? '#e84040' : '#788395'

  return (
    <>
      <g className={weak ? 'edge-flow orb-edge-path' : 'orb-edge-path'}>
        <BaseEdge id={id} path={path} style={{
          stroke: color,
          strokeWidth: weak || conflict ? 2.5 : 1.5,
          strokeDasharray: weak ? '7 5' : undefined,
          filter: selected ? `drop-shadow(0 0 6px ${color})` : undefined,
        }} />
      </g>
      {data.flowLabel && (
        <EdgeLabelRenderer>
          <div className="edge-label" style={{
            position: 'absolute',
            transform: `translate(-50%,-50%) translate(${lx}px,${ly}px)`,
            borderColor: color, pointerEvents: 'all',
          }}>
            {weak ? <span style={{ color: '#f0b967' }}>{data.flowLabel}</span>
              : conflict ? <span style={{ color: '#e84040' }}>{data.flowLabel}</span>
              : data.flowLabel}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  )
}

const nodeTypes = { orb: GraphNode }
const edgeTypes = { orb: GraphEdge }

// ─── Page ───────────────────────────────────────────────────────────────────

export default function Page() {
  const [status, setStatus]         = useState<'IDLE' | 'RUNNING' | 'DONE'>('IDLE')
  const [view, setView]             = useState<ViewMode>('CONSENSUS')
  const [rawFiles, setRawFiles]     = useState<File[]>([])
  const [presets, setPresets]       = useState<Preset[]>([])
  const [activePreset, setActivePreset] = useState<Preset | null>(null)
  const [viewer, setViewer] = useState<{ title: string; files: ViewFile[] } | null>(null)

  const kindOf = (name: string) => {
    const ext = name.split('.').pop()?.toLowerCase()
    return ext === 'txt' || ext === 'log' || ext === 'md' ? 'free text' : ext ?? 'file'
  }

  /** Show a preset's raw fixture files, read in place on the server. */
  const openPresetFiles = async (p: Preset) => {
    try {
      const r = await fetch(`/api/preset/files?id=${encodeURIComponent(p.id)}`)
      const d = await r.json()
      if (d.error) throw new Error(d.error)
      setViewer({ title: p.name, files: d.files })
    } catch (e: any) {
      setRunError(String(e.message || e))
    }
  }

  /** Show the user's own uploads, read in the browser. */
  const openUploadFiles = async (only?: File) => {
    const list = only ? [only] : rawFiles
    const files: ViewFile[] = await Promise.all(list.map(async f => {
      const content = await f.text()
      return {
        name: f.name, kind: kindOf(f.name), bytes: f.size,
        lines: content.split(/\r?\n/).filter(l => l.trim()).length,
        truncated: content.length > 400_000,
        content: content.slice(0, 400_000),
      }
    }))
    setViewer({ title: only ? only.name : 'uploaded files', files })
  }

  useEffect(() => {
    fetch('/api/presets').then(r => r.json()).then(d => { if (Array.isArray(d)) setPresets(d) }).catch(() => {})
  }, [])
  const [isDragging, setIsDragging] = useState(false)
  const [agents, setAgents]         = useState<AgentStates>(idleAgents())
  const [received, setReceived]     = useState<{ files: string[]; chars: number } | null>(null)
  const [result, setResult]         = useState<BuildResult | null>(null)
  const [runError, setRunError]     = useState<string | null>(null)
  const [claimsOpen, setClaimsOpen] = useState(false)
  const [edgesOpen, setEdgesOpen]   = useState(false)
  const [nodesOpen, setNodesOpen]   = useState(false)
  const fileInputRef                = useRef<HTMLInputElement>(null)

  const [graphEnterKey, setGraphEnterKey] = useState(0)
  const [graphEntering, setGraphEntering] = useState(false)

  // New merged graph → play the entrance and land on the consensus view.
  useEffect(() => {
    if (!result) return
    setView('CONSENSUS')
    setGraphEnterKey(k => k + 1)
    setGraphEntering(true)
    const t = window.setTimeout(() => setGraphEntering(false), 620)
    return () => window.clearTimeout(t)
  }, [result])

  const acceptFiles = (list: FileList | null | undefined) => {
    if (!list) return
    setActivePreset(null)
    const valid = Array.from(list).filter(f => /\.(txt|md|log)$/i.test(f.name))
    setRawFiles(prev => {
      const names = new Set(prev.map(f => f.name))
      const fresh = valid.filter(f => !names.has(f.name))
      return [...prev, ...fresh]
    })
  }

  /**
   * Stream one build. The server runs graph_builder.py and relays its events;
   * we update the agent cards as they land and keep the merged graph at the end.
   */
  const streamBuild = useCallback(async (form: FormData, preset: Preset | null) => {
    setStatus('RUNNING'); setRunError(null); setResult(null)
    setAgents(idleAgents()); setReceived(null); setView('PROPOSALS')
    const t0 = performance.now()
    let live: AgentStates = idleAgents()
    let recv: { files: string[]; chars: number } = { files: [], chars: 0 }
    let graph: Graph | null = null
    let error: string | null = null

    const handle = (ev: BuildEvent) => {
      switch (ev.event) {
        case 'received':
          recv = { files: ev.files, chars: ev.chars }
          setReceived(recv)
          break
        case 'agent_start':
          live = { ...live, [ev.agent]: { status: 'running' } }
          setAgents(live)
          break
        case 'agent_done':
          live = { ...live, [ev.agent]: { status: 'done', extraction: ev.extraction, seconds: ev.seconds } }
          setAgents(live)
          break
        case 'agent_error':
          if (ev.agent !== '?') {
            live = { ...live, [ev.agent]: { status: 'failed', error: ev.error } }
            setAgents(live)
          }
          break
        case 'merged':
          graph = ev.graph
          break
        case 'error':
          error = ev.error
          break
        case 'done':
          break
      }
    }

    try {
      const r = await fetch('/api/run', { method: 'POST', body: form })
      if (!r.ok || !r.body) {
        let msg = `HTTP ${r.status}`
        try { msg = (await r.json()).error ?? msg } catch { /* ignore */ }
        throw new Error(msg)
      }
      const reader = r.body.getReader()
      const dec = new TextDecoder()
      let buf = ''
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buf += dec.decode(value, { stream: true })
        let i: number
        while ((i = buf.indexOf('\n')) >= 0) {
          const raw = buf.slice(0, i).trim()
          buf = buf.slice(i + 1)
          if (raw) handle(JSON.parse(raw))
        }
      }
      if (error) throw new Error(error)
      if (!graph) throw new Error('build finished without a merged graph')
      setResult({
        preset: preset ?? undefined, files: recv.files, chars: recv.chars,
        graph, agents: live, seconds: (performance.now() - t0) / 1000,
      })
      setStatus('DONE')
    } catch (e: any) {
      setRunError(String(e.message || e)); setStatus('IDLE')
    }
  }, [])

  const handleRun = async () => {
    if (rawFiles.length === 0) {
      if (activePreset) return runPreset(activePreset)
      return
    }
    setActivePreset(null)
    const form = new FormData()
    for (const f of rawFiles) form.append('file', f)
    await streamBuild(form, null)
  }

  /** Run a demo preset: its fixture files through the full pipeline every time. */
  const runPreset = async (p: Preset) => {
    if (status === 'RUNNING') return
    setActivePreset(p)
    setRawFiles([])
    const form = new FormData()
    form.append('preset', p.id)
    await streamBuild(form, p)
  }

  // ── Claimed value maps (consensus) ──
  const { stockValues, flowValues } = useMemo(() => {
    if (!result) return { stockValues: new Map<string, number[]>(), flowValues: new Map<string, number[]>() }
    return {
      stockValues: buildValueMap(result.graph.claims, 'node'),
      flowValues:  buildValueMap(result.graph.claims, 'edge'),
    }
  }, [result])

  // ── Union of what the agents proposed (live during the run, or toggled after) ──
  const liveAgents = result?.agents ?? agents
  const proposals = useMemo(() => unionProposals(liveAgents), [liveAgents])
  const agentsDone = AGENTS.filter(a => liveAgents[a].status === 'done').length
  const agentsFailed = AGENTS.filter(a => liveAgents[a].status === 'failed').length

  // ── Build ReactFlow graph — depends on result, agents AND view ──
  const { flowNodes, flowEdges } = useMemo(() => {
    const showConsensus = view === 'CONSENSUS' && result
    if (showConsensus) {
      const { graph } = result
      const conflicted = conflictRefs(graph.conflicts)
      const pos = computeLayout(graph.nodes, graph.edges)
      const flowNodes: Node[] = graph.nodes.map((n, i) => {
        const vals = stockValues.get(n.id)
        return {
          id: n.id, type: 'orb',
          position: pos.get(n.id) ?? { x: 0, y: 0 },
          data: {
            label: n.id,
            type: inferNodeType(n.id, graph.edges),
            view, weak: false, conflict: conflicted.nodes.has(n.id),
            qtyLabel: vals ? `stock ${vals.map(fmt).join(' / ')}` : undefined,
            enterIndex: i,
          },
        }
      })
      const flowEdges: Edge[] = graph.edges.map(e => {
        const vals = flowValues.get(e.id)
        return {
          id: e.id, source: e.from, target: e.to, type: 'orb',
          data: {
            flowLabel: vals ? vals.map(fmt).join(' / ') : undefined,
            view, weak: false, conflict: conflicted.edges.has(e.id),
          },
        }
      })
      return { flowNodes, flowEdges }
    }

    if (proposals.nodes.size === 0) return { flowNodes: [] as Node[], flowEdges: [] as Edge[] }
    const nodes = [...proposals.nodes.keys()].sort().map(id => ({ id }))
    const edges = [...proposals.edges.values()]
    const pos = computeLayout(nodes, edges)
    const n = Math.max(proposals.nAgents, 1)

    const flowNodes: Node[] = nodes.map((nd, i) => {
      const votes = proposals.nodes.get(nd.id) ?? 0
      const stocks = proposals.stocks.get(nd.id)
      const stockText = stocks
        ? [...stocks.entries()].map(([v, c]) => `${fmt(v)}${c < MAJORITY ? '?' : ''}`).join(' / ')
        : undefined
      return {
        id: nd.id, type: 'orb',
        position: pos.get(nd.id) ?? { x: 0, y: 0 },
        data: {
          label: nd.id,
          type: inferNodeType(nd.id, edges),
          view, weak: votes < MAJORITY,
          qtyLabel: `${votes}/${n} agents`,
          subLabel: stockText ? `stock ${stockText}` : undefined,
          enterIndex: i,
        },
      }
    })
    const flowEdges: Edge[] = edges.map(e => ({
      id: `${e.from}>${e.to}`, source: e.from, target: e.to, type: 'orb',
      data: { flowLabel: `${e.votes}/${n}`, view, weak: e.votes < MAJORITY },
    }))
    return { flowNodes, flowEdges }
  }, [result, view, stockValues, flowValues, proposals])

  const graph = result?.graph

  const dropped = useMemo(
    () => (result ? result.graph.dropped.map(d => explainDropped(d, result.agents)) : []),
    [result],
  )

  const edgeLabel = useMemo(() => {
    const m = new Map<string, string>()
    for (const e of graph?.edges ?? []) m.set(e.id, `${e.from} → ${e.to}`)
    return m
  }, [graph])

  const conflicts = graph?.conflicts ?? []

  const VIEW_LABELS: Record<ViewMode, string> = {
    PROPOSALS: 'Proposals',
    CONSENSUS: 'Consensus',
  }

  const canToggleView = !!result || agentsDone > 0
  const emptyHint = status === 'RUNNING'
    ? 'Waiting for the first agent to report…'
    : 'Upload a report and build the graph'

  return (
    <main className="orb-shell">

      {/* ── Header ── */}
      <header className="orb-header">
        <div className="brand">
          <span className="brand-sub">supply graph builder</span>
        </div>
        <div className="header-status">
          {status === 'IDLE' && <><span className="status-dot idle" /> awaiting data</>}
          {status === 'RUNNING' && <><span className="status-dot running" /> building... · {agentsDone}/{AGENTS.length} agents</>}
          {status === 'DONE' && result && (
            <>
              <span className="status-dot complete" />
              {result.files.length} file{result.files.length !== 1 ? 's' : ''} · {agentsDone}/{AGENTS.length} agents ·{' '}
              {graph!.claims.length} claims · {graph!.dropped.length} dropped
              {conflicts.length > 0 && <> · <span style={{ color: 'var(--red)' }}>{conflicts.length} disagree</span></>}
            </>
          )}
        </div>
      </header>

      <section className="orb-workspace">

        {/* ── Left: upload + demos + record info ── */}
        <aside className="side-panel left-panel">
          <div className="section-label">upload</div>
          <div
            className={`drop-zone ${isDragging ? 'dragging' : ''}`}
            onDragOver={e => { e.preventDefault(); setIsDragging(true) }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={e => { e.preventDefault(); setIsDragging(false); acceptFiles(e.dataTransfer.files) }}
            onClick={() => fileInputRef.current?.click()}
          >
            <input ref={fileInputRef} type="file" multiple
              accept=".txt,.md,.log"
              style={{ display: 'none' }}
              onChange={e => acceptFiles(e.target.files)} />
            <Upload size={16} style={{ color: 'var(--text3)', flexShrink: 0 }} />
            <span className="drop-zone-hint">drop report files</span>
            <span className="drop-zone-sub">.txt  .md  .log</span>
          </div>

          {rawFiles.length === 0 && activePreset && (
            <div className="file-list">
              {activePreset.files.map(f => (
                <div key={f} className="file-item preset-file" title="demo fixture">
                  <span className="file-ext">{f.split('.').pop()}</span>
                  <span className="file-name">{f}</span>
                  <button className="file-view" title="View file" onClick={() => openPresetFiles(activePreset)}>
                    <Eye size={11} />
                  </button>
                </div>
              ))}
            </div>
          )}
          {rawFiles.length > 0 && (
            <div className="file-list">
              {rawFiles.map(f => (
                <div key={f.name} className="file-item">
                  <span className="file-ext">{f.name.split('.').pop()}</span>
                  <span className="file-name">{f.name}</span>
                  <button className="file-view" title="View file" onClick={() => openUploadFiles(f)}>
                    <Eye size={11} />
                  </button>
                  <button className="file-remove"
                    onClick={() => setRawFiles(p => p.filter(x => x.name !== f.name))}
                  ><X size={10} /></button>
                </div>
              ))}
            </div>
          )}

          <button className="run-button"
            disabled={(rawFiles.length === 0 && !activePreset) || status === 'RUNNING'}
            onClick={handleRun}
          >
            {status === 'RUNNING'
              ? <><Loader2 className="spin" size={15} /> building...</>
              : <><Activity size={15} /> build graph</>}
          </button>

          {runError && (
            <pre style={{
              color: '#e84040', fontSize: 9, marginTop: 8, lineHeight: 1.5,
              whiteSpace: 'pre-wrap', wordBreak: 'break-word',
              background: 'rgba(232,64,64,0.06)', borderRadius: 4, padding: '6px 8px',
              maxHeight: 120, overflow: 'auto',
              fontFamily: 'var(--font-mono), ui-monospace, monospace',
            }}>{runError}</pre>
          )}

          {/* ── Try a demo: fixture files through the full pipeline each click ── */}
          {presets.length > 0 && (
            <>
              <div className="section-label" style={{ marginTop: 24 }}>try a demo</div>
              <div className="preset-list">
                {presets.map(p => (
                  <button key={p.id}
                    className={`preset-item ${activePreset?.id === p.id ? 'active' : ''}`}
                    disabled={status === 'RUNNING'}
                    onClick={() => runPreset(p)}
                    title={p.caption}
                  >
                    <span className="preset-name">{p.name}</span>
                    <span className={`preset-tag preset-kind-${p.kind}`}>{p.tag}</span>
                    <span className="preset-meta">
                      <span className="preset-files">{p.files.length} file{p.files.length > 1 ? 's' : ''}</span>
                      <span className="preset-view" role="button" tabIndex={0}
                        onClick={e => { e.stopPropagation(); openPresetFiles(p) }}
                        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); openPresetFiles(p) } }}
                      >
                        <Eye size={10} /> view files
                      </span>
                    </span>
                    <span className="preset-caption">{p.caption}</span>
                    {p.warning && <span className="preset-warning">⚠ {p.warning}</span>}
                  </button>
                ))}
              </div>
            </>
          )}

          {/* ── Record info ── */}
          {(result || received) && (
            <>
              <div className="section-label" style={{ marginTop: 24 }}>record info</div>
              <div className="mode-info">
                <div className="mode-info-row">
                  <span className="mode-info-key">files</span>
                  <span className="mode-info-val">{(result?.files ?? received?.files ?? []).length}</span>
                </div>
                <div className="mode-info-row">
                  <span className="mode-info-key">characters</span>
                  <span className="mode-info-val">{(result?.chars ?? received?.chars ?? 0).toLocaleString()}</span>
                </div>
                <div className="mode-info-row">
                  <span className="mode-info-key">agents</span>
                  <span className="mode-info-val">{agentsDone} / {AGENTS.length}</span>
                </div>
                {result && (
                  <>
                    <div className="mode-info-row">
                      <span className="mode-info-key">sites</span>
                      <span className="mode-info-val">{graph!.nodes.length}</span>
                    </div>
                    <div className="mode-info-row">
                      <span className="mode-info-key">edges</span>
                      <span className="mode-info-val">{graph!.edges.length}</span>
                    </div>
                    <div className="mode-info-row">
                      <span className="mode-info-key">claims kept</span>
                      <span className="mode-info-val">{graph!.claims.length}</span>
                    </div>
                    <div className="mode-info-row">
                      <span className="mode-info-key">dropped</span>
                      <span className="mode-info-val">{graph!.dropped.length}</span>
                    </div>
                    <div className="mode-info-row">
                      <span className="mode-info-key">wall time</span>
                      <span className="mode-info-val">{result.seconds.toFixed(1)}s</span>
                    </div>
                  </>
                )}
              </div>
            </>
          )}
        </aside>

        {/* ── Centre: graph ── */}
        <section className="graph-panel">
          <div className="graph-toolbar">
            <div className="graph-toolbar-left">
              <div className="graph-title">supply graph</div>
              {result ? (
                <div className="graph-meta">
                  {graph!.nodes.length} nodes · {graph!.edges.length} edges ·{' '}
                  {graph!.dropped.length} dropped
                </div>
              ) : agentsDone > 0 ? (
                <div className="graph-meta">
                  proposals from {agentsDone}/{AGENTS.length} agents · dashed = not yet a majority
                </div>
              ) : null}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              {canToggleView && (
                <div className="view-toggle">
                  {(['PROPOSALS', 'CONSENSUS'] as ViewMode[]).map(v => (
                    <button key={v}
                      className={view === v ? 'active' : ''}
                      disabled={v === 'CONSENSUS' && !result}
                      style={v === 'CONSENSUS' && !result ? { opacity: 0.4, cursor: 'default' } : undefined}
                      onClick={() => setView(v)}
                    >
                      {VIEW_LABELS[v]}
                    </button>
                  ))}
                </div>
              )}
              {(result || status === 'RUNNING') && (
                <span className="mode-badge">MAJORITY {MAJORITY}/{AGENTS.length}</span>
              )}
            </div>
          </div>

          <div className={`flow-wrap ${graphEntering ? 'graph-enter' : ''}`} key={`${graphEnterKey}-${result ? 'r' : agentsDone}`}>
            {flowNodes.length > 0 ? (
              <>
                <div className="graph-enter-fx" aria-hidden />
                <ReactFlow
                  nodes={flowNodes} edges={flowEdges}
                  nodeTypes={nodeTypes} edgeTypes={edgeTypes}
                  fitView minZoom={0.25}
                >
                  <Background color="#1a2230" gap={24} size={1} />
                  <Controls showInteractive={false} />
                  <MiniMap
                    nodeColor={n =>
                      n.data?.weak && n.data?.view === 'PROPOSALS' ? '#e8952a'
                        : n.data?.conflict && n.data?.view === 'CONSENSUS' ? '#e84040'
                        : n.data?.type === 'source' ? '#5b8def' : '#5ec2b7'}
                    maskColor="rgba(7,9,13,.8)"
                  />
                </ReactFlow>
              </>
            ) : (
              <div style={{
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                height: '100%', color: '#3d4e60', flexDirection: 'column', gap: 14,
              }}>
                {status === 'RUNNING'
                  ? <Loader2 className="spin" size={30} strokeWidth={1} />
                  : <Network size={36} strokeWidth={1} />}
                <span style={{ fontSize: 11 }}>{emptyHint}</span>
              </div>
            )}
          </div>

          {flowNodes.length > 0 && (
            <div className="legend">
              {view === 'CONSENSUS' ? (
                <>
                  <span><i className="dot match" /> kept by majority</span>
                  <span><i className="dot ghost" /> {conflicts.length} reporters disagree</span>
                  <span><i className="dot corrupted" /> {graph?.dropped.length ?? 0} dropped (see right)</span>
                </>
              ) : (
                <>
                  <span><i className="dot match" /> majority ({MAJORITY}+ agents)</span>
                  <span><i className="dot corrupted" /> single agent</span>
                </>
              )}
            </div>
          )}
        </section>

        {/* ── Right: results ── */}
        <aside className="side-panel right-panel">
          {status === 'IDLE' && !result ? (
            <div style={{
              color: 'var(--text3)', fontSize: 11, textAlign: 'center', padding: '40px 10px',
            }}>
              Results will appear here after building the graph.
            </div>
          ) : (
            <>
              {result?.preset && (
                <div className="scenario-card">
                  <div className="scenario-label">scenario</div>
                  <div className="scenario-name">{result.preset.name}</div>
                  <div className={`preset-tag preset-kind-${result.preset.kind}`} style={{ marginBottom: 6 }}>
                    {result.preset.tag}
                  </div>
                  <div className="scenario-caption">{result.preset.caption}</div>
                  {result.preset.warning && <div className="preset-warning">⚠ {result.preset.warning}</div>}
                  <div className="scenario-files">
                    {result.preset.files.join(' · ')}
                  </div>
                  <button className="scenario-view" onClick={() => openPresetFiles(result.preset!)}>
                    <Eye size={11} /> view the raw files
                  </button>
                </div>
              )}

              {/* ── Consensus card ── */}
              {result && (
                <div className="ident-card">
                  <div className="ident-header">
                    <span className="section-label" style={{ margin: 0 }}>consensus</span>
                    {agentsFailed > 0 || graph!.claims.length === 0 || conflicts.length > 0
                      ? <ShieldAlert size={16} style={{ color: 'var(--red)' }} />
                      : graph!.dropped.length > 0
                        ? <ShieldAlert size={16} style={{ color: 'var(--amber)' }} />
                        : <ShieldCheck size={16} style={{ color: 'var(--green)' }} />}
                  </div>
                  <div className="ident-k">
                    <span className="ident-k-label">claims_kept</span>
                    <span className={`ident-k-value ${graph!.claims.length > 0 ? 'green' : 'red'}`}>
                      {graph!.claims.length}
                    </span>
                  </div>
                  {agentsFailed > 0 && (
                    <div className="ident-warning ident-warning-over">
                      <AlertTriangle size={11} />
                      {agentsFailed} agent{agentsFailed > 1 ? 's' : ''} failed. Only {agentsDone} read the report, so every kept
                      claim needed {agentsDone >= MAJORITY ? 'all of them' : 'a majority it could not reach'} to agree.
                    </div>
                  )}
                  {agentsFailed === 0 && graph!.claims.length === 0 && (
                    <div className="ident-warning ident-warning-over">
                      <AlertTriangle size={11} />
                      No claim reached a majority. The agents read this report very differently.
                    </div>
                  )}
                  {graph!.dropped.length > 0 && agentsFailed === 0 && graph!.claims.length > 0 && (
                    <div className="ident-warning">
                      <AlertTriangle size={11} />
                      {graph!.dropped.length} item{graph!.dropped.length > 1 ? 's' : ''} seen by only one agent dropped
                    </div>
                  )}
                  {conflicts.length > 0 && (
                    <div className="ident-warning ident-warning-over">
                      <AlertTriangle size={11} />
                      {conflicts.length} place{conflicts.length > 1 ? 's' : ''} where reporters disagree on the number
                    </div>
                  )}
                  <div className="ident-details">
                    <span>{agentsDone} / {AGENTS.length} agents</span>
                    <span>{graph!.dropped.length} dropped</span>
                    <span>{conflicts.length} disagree</span>
                  </div>
                  <div className="ident-mode">
                    <span className="ident-mode-key">merge</span>
                    <span className="ident-mode-val">majority</span>
                    <span className="ident-mode-desc">{MAJORITY} of {AGENTS.length} must agree exactly</span>
                  </div>
                </div>
              )}

              {/* ── Agents ── */}
              <div className="section-label" style={{ marginTop: result ? 18 : 0 }}>
                agents
                <span style={{
                  float: 'right', fontFamily: 'var(--font-mono)', letterSpacing: 0,
                }}>{agentsDone}/{AGENTS.length}</span>
              </div>
              <div className="result-table">
                {AGENTS.map((name, i) => {
                  const a = liveAgents[name]
                  const x = a.extraction
                  return (
                    <div key={name} className={`result-row ${a.status === 'failed' ? 'highlight' : ''}`}
                      title={AGENT_BLURB[name]} style={{ alignItems: 'flex-start' }}>
                      <span className="result-rank">#{i + 1}</span>
                      <span className="result-id" style={{ display: 'flex', flexDirection: 'column', gap: 2, whiteSpace: 'normal' }}>
                        <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          {name}
                          {a.status === 'running' && <Loader2 className="spin" size={10} style={{ color: 'var(--amber)' }} />}
                          {a.status === 'done' && <span className="status-dot complete" style={{ width: 5, height: 5 }} />}
                          {a.status === 'failed' && <span className="status-dot" style={{ width: 5, height: 5, background: 'var(--red)' }} />}
                        </span>
                        <span style={{ fontSize: 9, color: a.status === 'failed' ? 'var(--red)' : 'var(--text3)' }}>
                          {a.status === 'idle' && 'waiting'}
                          {a.status === 'running' && 'reading report'}
                          {a.status === 'done' && x && `${x.sites.length} sites · ${x.stocks.length} stocks · ${x.transfers.length} transfers`}
                          {a.status === 'failed' && (a.error ?? 'failed')}
                        </span>
                      </span>
                      <span className="result-val" style={{ color: 'var(--text3)' }}>
                        {a.seconds != null ? `${a.seconds.toFixed(1)}s` : ''}
                      </span>
                    </div>
                  )
                })}
              </div>

              {result && (
                <>
                  {/* ── Disagreements ── */}
                  <div className="section-label" style={{ marginTop: 18 }}>
                    disagreements
                    <span style={{
                      float: 'right', fontFamily: 'var(--font-mono)', letterSpacing: 0,
                    }}>{conflicts.length}</span>
                  </div>
                  {conflicts.length > 0 ? (
                    <div className="claims">
                      {conflicts.map(x => {
                        const ref = x.type === 'edge' ? edgeLabel.get(x.ref) ?? x.ref : x.ref
                        return (
                          <div key={x.id} className="claim ghost-border">
                            <span className="claim-content">
                              <span className="claim-edge">
                                {ref} = {x.values.map(fmt).join(' vs ')}
                              </span>
                              <span className="claim-residual">
                                {x.type === 'edge' ? 'transfer' : 'stock'} · spread {fmt(x.spread)}
                              </span>
                              {x.values.map((v, i) => (
                                <span key={i} className="claim-residual">
                                  {fmt(v)} — {x.sources[i] ?? '?'}
                                </span>
                              ))}
                            </span>
                          </div>
                        )
                      })}
                    </div>
                  ) : (
                    <div style={{
                      color: 'var(--green)', fontSize: 10, padding: '8px 0',
                      fontFamily: 'var(--font-mono)',
                    }}>
                      No disagreements — every kept number has one value
                    </div>
                  )}

                  {/* ── Dropped claims ── */}
                  <div className="section-label" style={{ marginTop: 18 }}>
                    dropped claims
                    <span style={{
                      float: 'right', fontFamily: 'var(--font-mono)', letterSpacing: 0,
                    }}>{dropped.length}</span>
                  </div>
                  {dropped.length > 0 ? (
                    <div className="claims">
                      {dropped.map(d => (
                        <div key={d.key} className="claim corrupted-border">
                          <span className="claim-content">
                            <span className="claim-edge">{d.label}</span>
                            <span className="claim-residual">
                              {d.kind} · seen by {d.voters.length ? d.voters.join(', ') : 'no agent'} only
                            </span>
                            {d.reporter && (
                              <span className="claim-residual">reporter: {d.reporter}</span>
                            )}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div style={{
                      color: 'var(--green)', fontSize: 10, padding: '8px 0',
                      fontFamily: 'var(--font-mono)',
                    }}>
                      Nothing dropped — every proposal reached a majority
                    </div>
                  )}

                  {/* ── Nodes (collapsible) ── */}
                  <button className="table-toggle" onClick={() => setNodesOpen(o => !o)}>
                    {nodesOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                    nodes ({graph!.nodes.length})
                  </button>
                  {nodesOpen && (
                    <div className="result-table">
                      {graph!.nodes.map(n => {
                        const vals = stockValues.get(n.id)
                        return (
                          <div key={n.id} className="result-row">
                            <span className="result-id">{n.id}</span>
                            <span className="result-val">{vals ? vals.map(fmt).join(' / ') : '—'}</span>
                          </div>
                        )
                      })}
                    </div>
                  )}

                  {/* ── Edges (collapsible) ── */}
                  <button className="table-toggle" onClick={() => setEdgesOpen(o => !o)}>
                    {edgesOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                    edges ({graph!.edges.length})
                  </button>
                  {edgesOpen && (
                    <div className="result-table">
                      {graph!.edges.map(e => {
                        const vals = flowValues.get(e.id)
                        return (
                          <div key={e.id} className="result-row">
                            <span className="result-rank" style={{ width: 24 }}>{e.id}</span>
                            <span className="result-id" style={{ flex: 2 }}>
                              {e.from} → {e.to}
                            </span>
                            <span className="result-val">{vals ? vals.map(fmt).join(' / ') : '—'}</span>
                          </div>
                        )
                      })}
                    </div>
                  )}

                  {/* ── All claims (collapsible) ── */}
                  <button className="table-toggle" onClick={() => setClaimsOpen(o => !o)}>
                    {claimsOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                    all claims ({graph!.claims.length})
                  </button>
                  {claimsOpen && (
                    <div className="result-table">
                      {graph!.claims.map(c => {
                        const ref = c.type === 'edge' ? edgeLabel.get(c.ref) ?? c.ref : c.ref
                        return (
                          <div key={c.id} className="result-row" style={{ flexWrap: 'wrap', rowGap: 1 }}
                            title={`${c.type} ${ref} = ${c.value} · ${c.source}`}>
                            <span className="result-rank" style={{ width: 22 }}>{c.id}</span>
                            <span className="result-id" style={{ flex: 1, minWidth: 0 }}>{ref}</span>
                            <span className="result-val" style={{ width: 44, textAlign: 'right' }}>
                              {typeof c.value === 'number' ? fmt(c.value) : c.value}
                            </span>
                            <span style={{
                              width: '100%', paddingLeft: 28, fontSize: 9, color: 'var(--text3)',
                              whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
                            }}>
                              {c.type} · {baseName(c.source)}
                            </span>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </aside>

      </section>
      {viewer && <FileViewer title={viewer.title} files={viewer.files} onClose={() => setViewer(null)} />}
    </main>
  )
}
