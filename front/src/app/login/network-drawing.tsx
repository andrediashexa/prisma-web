/**
 * The sign-in page's drawing (#179, #180, #183): routers on a flat-top hexagon, as the Hexa logo. A hub at
 * the centre, an inner ring of six, an outer hexagon of twelve (its corners and the middles of its
 * sides), linked symmetrically; traffic runs out from the centre in turn and around the rings.
 * Decorative and invented; every movement stands still for prefers-reduced-motion.
 */

const C = { x: 330, y: 210 }
const R_OUTER = 180
/** Half the outer radius: an inner router then stands straight over the middle of an outer side, an isometric lattice. */
const R_INNER = R_OUTER / 2

type P = { x: number; y: number }

const at = (deg: number, r: number): P => {
  const a = (deg * Math.PI) / 180
  return { x: +(C.x + r * Math.cos(a)).toFixed(2), y: +(C.y + r * Math.sin(a)).toFixed(2) }
}

/** Where the corners start: 0°, a flat-top hexagon lying on a side, as the Hexa Networks logo (#183). */
const START = 0
/** The inner ring and the outer hexagon's corners, at START + 60°·k. */
const INNER = Array.from({ length: 6 }, (_, k) => at(START + 60 * k, R_INNER))
const CORNERS = Array.from({ length: 6 }, (_, k) => at(START + 60 * k, R_OUTER))
/** The middle of each outer side, between corner k and corner k+1. */
const MIDDLES = CORNERS.map((p, k) => {
  const q = CORNERS[(k + 1) % 6]
  return { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }
})

type Link = { a: P; b: P; flow?: number }

const LINKS: Link[] = [
  // Spokes from the hub, each carrying traffic, in turn around the circle.
  ...INNER.map((p, k) => ({ a: C, b: p, flow: k * 0.45 })),
  // The inner ring.
  ...INNER.map((p, k) => ({ a: p, b: INNER[(k + 1) % 6] })),
  // Inner to the corner behind it, carrying traffic on after the spoke.
  ...INNER.map((p, k) => ({ a: p, b: CORNERS[k], flow: k * 0.45 + 0.9 })),
  // Inner to the middles either side: a band of triangles.
  ...INNER.flatMap((p, k) => [
    { a: p, b: MIDDLES[k] },
    { a: p, b: MIDDLES[(k + 5) % 6] },
  ]),
  // The outer hexagon, by its halves, with traffic running round it.
  ...CORNERS.flatMap((p, k) => [
    { a: p, b: MIDDLES[k], flow: k % 2 ? undefined : 1.4 + k * 0.45 },
    { a: MIDDLES[k], b: CORNERS[(k + 1) % 6] },
  ]),
]

/** A hexagon's outline around a point, for the hub and the faint rings. */
function hexagon(c: P, r: number, deg0 = START): string {
  return Array.from({ length: 6 }, (_, k) => {
    const a = ((deg0 + 60 * k) * Math.PI) / 180
    return `${(c.x + r * Math.cos(a)).toFixed(2)},${(c.y + r * Math.sin(a)).toFixed(2)}`
  }).join(" ")
}

export function NetworkDrawing({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 660 420" className={className} fill="none" data-network-drawing>
      <defs>
        <radialGradient id="login-glow">
          <stop offset="0%" stopColor="#33CC33" stopOpacity="0.5" />
          <stop offset="100%" stopColor="#33CC33" stopOpacity="0" />
        </radialGradient>
        {/* In the drawing's own units: in objectBoundingBox an upright link has no width and is not painted (#181). */}
        <linearGradient id="login-link" gradientUnits="userSpaceOnUse" x1="0" y1="20" x2="0" y2="400">
          <stop offset="0%" stopColor="white" stopOpacity="0.2" />
          <stop offset="100%" stopColor="white" stopOpacity="0.1" />
        </linearGradient>
      </defs>

      {/* Faint rings beyond the drawing, one turning slowly. */}
      <polygon points={hexagon(C, 205, START + 30)} stroke="white" strokeOpacity="0.06" strokeDasharray="2 6" className="login-turn" />
      <circle cx={C.x} cy={C.y} r="56" fill="url(#login-glow)" />

      {LINKS.map((l, i) => (
        <line key={i} x1={l.a.x} y1={l.a.y} x2={l.b.x} y2={l.b.y} stroke="url(#login-link)" strokeWidth="1" data-link />
      ))}
      {/* The hexagon itself, a step brighter than the lattice inside it. */}
      <polygon points={hexagon(C, R_OUTER)} stroke="white" strokeOpacity="0.32" strokeWidth="1.25" strokeLinejoin="round" data-outline />
      {LINKS.filter((l) => l.flow !== undefined).map((l, i) => (
        <line
          key={i}
          x1={l.a.x}
          y1={l.a.y}
          x2={l.b.x}
          y2={l.b.y}
          pathLength={100}
          stroke="#33CC33"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeDasharray="14 100"
          className="login-flow"
          style={{ animationDelay: `${l.flow}s` }}
        />
      ))}

      {MIDDLES.map((p, k) => (
        <circle key={`m${k}`} cx={p.x} cy={p.y} r="3.5" fill="#080B0A" stroke="white" strokeOpacity="0.35" />
      ))}
      {INNER.map((p, k) => (
        <circle key={`i${k}`} cx={p.x} cy={p.y} r="5" fill="#080B0A" stroke="white" strokeOpacity="0.55" strokeWidth="1.25" />
      ))}
      {CORNERS.map((p, k) => (
        <g key={`c${k}`}>
          <circle cx={p.x} cy={p.y} r="14" fill="url(#login-glow)" />
          <circle cx={p.x} cy={p.y} r="9" stroke="#33CC33" strokeOpacity="0.6" className="login-ping" style={{ animationDelay: `${k * 0.45 + 1.6}s` }} />
          <circle cx={p.x} cy={p.y} r="5.5" fill="#080B0A" stroke="#33CC33" strokeWidth="1.5" />
          <circle cx={p.x} cy={p.y} r="2" fill="#33CC33" />
        </g>
      ))}

      {/* The hub, a hexagon as the symbol. */}
      <polygon points={hexagon(C, 20)} fill="#080B0A" stroke="#33CC33" strokeWidth="1.75" />
      <polygon points={hexagon(C, 11)} fill="#33CC33" fillOpacity="0.9" />
    </svg>
  )
}
