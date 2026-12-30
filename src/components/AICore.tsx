interface AICoreProps {
  /** Pixel size of the orb (width/height). */
  size?: number;
  /** When true the core glows a bit warmer (used while a request is in flight). */
  thinking?: boolean;
  /** Glyph rendered in the center. Defaults to "N" for NEXUS. */
  glyph?: string;
}

/**
 * AICore — a clean, static AI core emblem: a solid radial-gradient orb with a
 * centered glyph. Shifts to a warmer glow while `thinking` is true.
 */
export default function AICore({ size = 36, thinking = false, glyph = 'N' }: AICoreProps) {
  return (
    <div
      className={`ai-core ${thinking ? 'ai-core--thinking' : ''}`}
      style={{ width: size, height: size }}
      title={thinking ? 'NEXUS is thinking…' : 'NEXUS AI core'}
      aria-label="NEXUS AI core"
    >
      <div className="ai-core__glow" />
      <span className="ai-core__glyph" style={{ fontSize: size * 0.42 }}>
        {glyph}
      </span>
    </div>
  );
}
