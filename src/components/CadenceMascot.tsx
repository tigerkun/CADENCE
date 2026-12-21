import React from 'react';

/**
 * Cadence mascot — "Cady": a cool gradient blob with headphones.
 * Pure inline SVG (zero assets), floats gently, blinks, fidgets, and reacts.
 *
 * Transform layers (nested, so they compose without fighting):
 *  .cadence-mascot-wrap   — float (translateY) or celebrate (scale) — outer div
 *  .cadence-mascot-inner  — fidget (rotate) or think-sway (rotate) — inner div
 *  .cadence-mascot-eyes   — blink (scaleY)
 *  .cadence-mascot-pupils — think-dart (translateX)
 * Motion disabled app-wide under prefers-reduced-motion (index.css).
 */
export const CadenceMascot: React.FC<{ size?: number; className?: string }> = ({
  size = 40,
  className,
}) => (
  <div
    className={`cadence-mascot-wrap ${className ?? ''}`.trim()}
    style={{ display: 'inline-block', flexShrink: 0 }}
  >
    <div className="cadence-mascot-inner">
      <svg
        width={size}
        height={size}
        viewBox="0 0 64 64"
        className="cadence-mascot-svg"
        role="img"
        aria-label="Cadence mascot"
        fill="none"
      >
        <defs>
          <linearGradient id="cadenceMascotBody" x1="12" y1="10" x2="52" y2="54" gradientUnits="userSpaceOnUse">
            <stop stopColor="#D4C9B8" />
            <stop offset="0.55" stopColor="#6F745B" />
            <stop offset="1" stopColor="#3E4237" />
          </linearGradient>
          <linearGradient id="cadenceMascotCup" x1="0" y1="0" x2="0" y2="1">
            <stop stopColor="#9E968A" />
            <stop offset="1" stopColor="#6E6962" />
          </linearGradient>
        </defs>

        {/* Headphone band (behind body top) */}
        <path
          d="M17 32c0-13 6.5-21 15-21s15 8 15 21"
          stroke="#312E81"
          strokeWidth="4.5"
          strokeLinecap="round"
        />

        {/* Body blob — hairline stroke keeps it visible on white */}
        <path
          className="cadence-mascot-body"
          d="M32 13c10.5 0 19 6.7 19 16.5 0 10.6-8.5 19.5-19 19.5s-19-8.9-19-19.5C13 19.7 21.5 13 32 13Z"
          fill="url(#cadenceMascotBody)"
          stroke="#BCB4A4"
          strokeWidth="1"
        />

        {/* Gloss highlight */}
        <ellipse cx="25" cy="23" rx="7.5" ry="4.2" fill="#FFFFFF" opacity="0.35" transform="rotate(-18 25 23)" />

        {/* Eyes (whites blink) */}
        <g className="cadence-mascot-eyes">
          <ellipse cx="25.5" cy="33" rx="3.3" ry="4" fill="#FFFFFF" />
          <ellipse cx="38.5" cy="33" rx="3.3" ry="4" fill="#FFFFFF" />
          {/* Pupils dart when thinking */}
          <g className="cadence-mascot-pupils">
            <circle cx="26.4" cy="34" r="1.85" fill="#1F1D1B" />
            <circle cx="39.4" cy="34" r="1.85" fill="#1F1D1B" />
            <circle cx="27.1" cy="33.2" r="0.65" fill="#FFFFFF" />
            <circle cx="40.1" cy="33.2" r="0.65" fill="#FFFFFF" />
          </g>
        </g>

        {/* Confident smirk */}
        <path
          d="M26.5 41.5c3.7 3 7.3 3 11 0"
          stroke="#1F1D1B"
          strokeWidth="2.2"
          strokeLinecap="round"
        />

        {/* Ear cups */}
        <rect x="7.5" y="29" width="9" height="15" rx="4.5" fill="url(#cadenceMascotCup)" />
        <rect x="47.5" y="29" width="9" height="15" rx="4.5" fill="url(#cadenceMascotCup)" />
        <circle cx="12" cy="36.5" r="2" fill="#C9A87F" />
        <circle cx="52" cy="36.5" r="2" fill="#C9A87F" />
      </svg>
    </div>
  </div>
);
