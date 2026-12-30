import type { CSSProperties } from 'react';

interface AICoreProps {
  /** Pixel size of the orb (width/height). */
  size?: number;
  /** When true the rings spin faster (used while a request is in flight). */
  thinking?: boolean;
  /** Glyph rendered in the center. Defaults to "N" for NEXUS. */
  glyph?: string;
}

/**
 * AICore — animated AI core orb. Pure CSS: rotating conic-gradient rings,
 * a pulsing radial core and three orbiting particles. Speeds up while
 * `thinking` is true.
 */
export default function AICore({ size = 36, thinking = false, glyph = 'N' }: AICoreProps) {
  const orbitRadius = Math.round(size * 0.5) - 2;

  return (
    <div
      className={`ai-core ${thinking ? 'ai-core--thinking' : ''}`}
      style={{ width: size, height: size }}
      title={thinking ? 'NEXUS is thinking…' : 'NEXUS AI core'}
      aria-label="NEXUS AI core"
    >
      <div className="ai-core__rings" />
      <div className="ai-core__rings ai-core__rings--inner" />
      <div className="ai-core__glow" />
      <span className="ai-core__glyph" style={{ fontSize: size * 0.42 }}>
        {glyph}
      </span>
      <span className="ai-core__particle" style={{ '--orbit-radius': `${orbitRadius}px` } as CSSProperties} />
      <span className="ai-core__particle ai-core__particle--2" style={{ '--orbit-radius': `${Math.round(orbitRadius * 0.8)}px` } as CSSProperties} />
      <span className="ai-core__particle ai-core__particle--3" style={{ '--orbit-radius': `${orbitRadius + 3}px` } as CSSProperties} />
    </div>
  );
}
