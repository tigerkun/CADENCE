import React from 'react';

/**
 * Cadence mascot — "Cady": a cool gradient blob with headphones.
 * Pure inline SVG (zero assets), floats gently and blinks.
 * Motion is disabled app-wide under prefers-reduced-motion (index.css).
 */
export const CadenceMascot: React.FC<{ size?: number; className?: string }> = ({
  size = 40,
  className,
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 64 64"
    className={className ? `cadence-mascot ${className}` : 'cadence-mascot'}
    role="img"
    aria-label="Cadence mascot"
    fill="none"
  >
    <defs>
      <linearGradient id="cadenceMascotBody" x1="12" y1="10" x2="52" y2="54" gradientUnits="userSpaceOnUse">
        <stop stopColor="#6366F1" />
        <stop offset="0.55" stopColor="#8B5CF6" />
        <stop offset="1" stopColor="#22D3EE" />
      </linearGradient>
      <linearGradient id="cadenceMascotCup" x1="0" y1="0" x2="0" y2="1">
        <stop stopColor="#4338CA" />
        <stop offset="1" stopColor="#312E81" />
      </linearGradient>
    </defs>

    {/* Headphone band (behind body top) */}
    <path
      d="M17 32c0-13 6.5-21 15-21s15 8 15 21"
      stroke="#312E81"
      strokeWidth="4.5"
      strokeLinecap="round"
    />

    {/* Body blob */}
    <path
      d="M32 13c10.5 0 19 6.7 19 16.5 0 10.6-8.5 19.5-19 19.5s-19-8.9-19-19.5C13 19.7 21.5 13 32 13Z"
      fill="url(#cadenceMascotBody)"
    />

    {/* Gloss highlight */}
    <ellipse cx="25" cy="23" rx="7.5" ry="4.2" fill="#FFFFFF" opacity="0.35" transform="rotate(-18 25 23)" />

    {/* Eyes */}
    <g className="cadence-mascot-eyes">
      <ellipse cx="25.5" cy="33" rx="3.3" ry="4" fill="#FFFFFF" />
      <ellipse cx="38.5" cy="33" rx="3.3" ry="4" fill="#FFFFFF" />
      <circle cx="26.4" cy="34" r="1.85" fill="#1E1B4B" />
      <circle cx="39.4" cy="34" r="1.85" fill="#1E1B4B" />
      <circle cx="27.1" cy="33.2" r="0.65" fill="#FFFFFF" />
      <circle cx="40.1" cy="33.2" r="0.65" fill="#FFFFFF" />
    </g>

    {/* Confident smirk */}
    <path
      d="M26.5 41.5c3.7 3 7.3 3 11 0"
      stroke="#1E1B4B"
      strokeWidth="2.2"
      strokeLinecap="round"
    />

    {/* Ear cups */}
    <rect x="7.5" y="29" width="9" height="15" rx="4.5" fill="url(#cadenceMascotCup)" />
    <rect x="47.5" y="29" width="9" height="15" rx="4.5" fill="url(#cadenceMascotCup)" />
    <circle cx="12" cy="36.5" r="2" fill="#22D3EE" />
    <circle cx="52" cy="36.5" r="2" fill="#22D3EE" />
  </svg>
);
