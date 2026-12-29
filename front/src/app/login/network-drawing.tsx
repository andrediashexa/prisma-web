/**
 * A drawing of linked routers for the sign-in page's panel (#179): decorative, invented, and not
 * any real network. Traffic runs along a few links; it stands still for prefers-reduced-motion.
 */

const NODES: [number, number, boolean][] = [
  [90, 90, false],
  [250, 50, true],
  [420, 110, false],
  [560, 60, false],
  [160, 230, false],
  [330, 220, true],
  [500, 250, false],
  [80, 360, false],
  [260, 350, false],
  [440, 370, true],
  [580, 330, false],
]

const LINKS: [number, number][] = [
  [0, 1], [1, 2], [2, 3], [0, 4], [1, 5], [2, 5], [2, 6], [3, 6], [4, 5], [5, 6],
  [4, 7], [4, 8], [5, 8], [5, 9], [6, 9], [6, 10], [7, 8], [8, 9], [9, 10],
]

/** The links traffic runs along, with each one's delay. */
const FLOWS: [number, number][] = [
  [1, 0],
  [5, 1.2],
  [13, 0.6],
  [16, 2],
  [9, 1.6],
]

export function NetworkDrawing({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 660 420" className={className} fill="none" data-network-drawing>
      <defs>
        <radialGradient id="login-node-glow">
          <stop offset="0%" stopColor="#33CC33" stopOpacity="0.55" />
          <stop offset="100%" stopColor="#33CC33" stopOpacity="0" />
        </radialGradient>
      </defs>
      {LINKS.map(([a, b], i) => (
        <line key={i} x1={NODES[a][0]} y1={NODES[a][1]} x2={NODES[b][0]} y2={NODES[b][1]} stroke="white" strokeOpacity="0.12" strokeWidth="1" />
      ))}
      {FLOWS.map(([l, delay]) => {
        const [a, b] = LINKS[l]
        return (
          <line
            key={l}
            x1={NODES[a][0]}
            y1={NODES[a][1]}
            x2={NODES[b][0]}
            y2={NODES[b][1]}
            stroke="#33CC33"
            strokeOpacity="0.8"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeDasharray="6 194"
            className="login-flow"
            style={{ animationDelay: `${delay}s` }}
          />
        )
      })}
      {NODES.map(([x, y, hub], i) => (
        <g key={i}>
          {hub && <circle cx={x} cy={y} r="28" fill="url(#login-node-glow)" />}
          <rect
            x={x - (hub ? 9 : 6)}
            y={y - (hub ? 9 : 6)}
            width={hub ? 18 : 12}
            height={hub ? 18 : 12}
            rx="3"
            fill="#080B0A"
            stroke={hub ? "#33CC33" : "white"}
            strokeOpacity={hub ? 0.9 : 0.35}
            strokeWidth="1.25"
          />
          {hub && <circle cx={x} cy={y} r="2.5" fill="#33CC33" />}
        </g>
      ))}
    </svg>
  )
}
