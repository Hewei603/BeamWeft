import React from 'react';

// Abstract interwoven optical-beam emblem ("Weft"): phase-locked coherent rays
// inside a precision aperture ring. Inherits active shimmer from parent status.
export default function AgentAvatar({size = 24, active = false}) {
  return (
    <svg
      className={active ? 'weft-emblem is-active' : 'weft-emblem'}
      viewBox="0 0 28 28"
      width={size}
      height={size}
      aria-hidden="true"
      focusable="false"
      style={{flexShrink:0, verticalAlign:'middle', display:'inline-block'}}
    >
      <circle
        className="weft-emblem-ring"
        cx="14" cy="14" r="11.5"
        fill="none" stroke="currentColor" strokeOpacity="0.28" strokeWidth="1"
      />
      <path
        className="weft-emblem-axis"
        d="M3.5 14h21"
        fill="none" stroke="currentColor" strokeOpacity="0.18" strokeWidth="0.75"
        strokeDasharray="1.5 2"
      />
      <path
        className="weft-emblem-ray weft-emblem-ray-a"
        d="M4.2 10.2C9.2 10.2 11 17.8 14 17.8C17 17.8 18.8 10.2 23.8 10.2"
        fill="none" stroke="var(--ui-accent, #9ff5e1)" strokeWidth="1.45" strokeLinecap="round"
      />
      <path
        className="weft-emblem-ray weft-emblem-ray-b"
        d="M4.2 17.8C9.2 17.8 11 10.2 14 10.2C17 10.2 18.8 17.8 23.8 17.8"
        fill="none" stroke="currentColor" strokeOpacity="0.82" strokeWidth="1.15" strokeLinecap="round"
      />
      <circle
        className="weft-emblem-node"
        cx="14" cy="14" r="1.65"
        fill="var(--ui-accent, #9ff5e1)"
      />
    </svg>
  );
}
