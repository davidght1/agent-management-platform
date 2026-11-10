export function AgentAvatar({ name, color = '#7c5cdb', avatar = 0, size = 40 }: { name: string; color?: string; avatar?: number; size?: number }) {
  const variant = Math.abs(avatar) % 12;
  const outfit = /^#[0-9a-f]{6}$/i.test(color) ? color : '#7c5cdb';
  const hair = ['#242331', '#33262d', '#7b472d', '#39323b'][variant % 4]!;
  const frames = variant % 4 === 1 ? '#408c94' : '#63727e';
  const pupilOffset = (variant % 3 - 1) * 0.5;
  return <span className="agent-avatar" style={{ width: size, height: size }}>
    <svg width={size} height={size} viewBox="0 0 64 64" role="img" aria-label={`${name} avatar`}>
      <circle cx="32" cy="32" r="31" fill="#fff6b5" />
      <ellipse cx="32" cy="59" rx="15" ry="2.3" fill="#b7aa61" opacity=".19" />
      <path d="M22 49h9v9h-9zM34 49h9v9h-9z" fill="#397ed0" />
      <rect x="20.5" y="56" width="11" height="5" rx="2.4" fill="#273145" />
      <rect x="33.5" y="56" width="11" height="5" rx="2.4" fill="#273145" />
      {(variant === 7 || variant === 11) && <path d="M42 13c12 1 12 15 4 24l-5-2c5-7 7-14 0-16z" fill={hair} />}
      <path d="M21 36c-5 1-7 6-7 13M43 36c5 1 7 6 7 13" fill="none" stroke="#efd02f" strokeWidth="5.5" strokeLinecap="round" />
      <path d="M20 36c-3 1-4 4-4 7M44 36c3 1 4 4 4 7" fill="none" stroke={outfit} strokeWidth="6" strokeLinecap="round" />
      <ellipse cx="14" cy="49" rx="3.5" ry="4" fill="#2b3341" /><ellipse cx="50" cy="49" rx="3.5" ry="4" fill="#2b3341" />
      <rect x="19" y="10" width="26" height="43" rx="12.5" fill="#f7d835" />
      <path d="M42 19v24c0 5-3 8-7 9h-8c9-2 12-8 12-15V15z" fill="#ddb51f" opacity=".22" />
      <path d="M19 36h26v10c0 6-5 9-13 9s-13-3-13-9z" fill={outfit} />
      <path d="M25 36l7 5 7-5-3 9h-8z" fill="#fff" />
      <path d="M31 40h2l1 8-2 2-2-2z" fill={variant === 0 ? '#42385d' : '#566b85'} />
      <path d="M19 49h26v2c-2 4-6 5-13 5s-11-1-13-5z" fill="#397ed0" />
      {variant === 0 && <><path d="M21 17c-2-8 6-12 13-10 8-1 11 4 10 10l-5-5c-5 4-10 3-14 1z" fill={hair} /><path d="M21 30c2 2 3 2 4 0v3c3 3 11 3 14 0v-3c1 2 2 2 4 0-1 8-5 11-11 11s-10-3-11-11" fill={hair} /></>}
      {(variant === 1 || variant === 11) && <><circle cx="32" cy="8" r="6.5" fill={hair} /><path d="M20 18c-1-8 5-11 12-11s14 4 12 12l-5-6H25z" fill={hair} /><path d="M21 14h22" stroke="#d2a82d" strokeWidth="2" /></>}
      {variant === 2 && <path d="M20 19c-2-9 6-13 15-11 8 0 12 5 9 12l-5-7c-2 4-12 3-15 1z" fill={hair} />}
      {variant === 3 && <><path d="M18 17c0-9 6-13 14-13s14 4 14 13z" fill="#f7fbff" /><path d="M32 5v10" stroke="#d6e3ef" strokeWidth="3" /><rect x="16" y="15" width="32" height="4" rx="2" fill="#e5edf4" /></>}
      {variant === 4 && <path d="M20 18c-1-6 3-9 8-9l3-5 4 4 5-1 4 8-4 3-4-5-5 3-5-2z" fill="#9b4c28" />}
      {variant === 5 && <><path d="M19 17c0-10 7-14 13-14s13 4 13 14z" fill={outfit} /><circle cx="32" cy="4" r="3" fill={outfit} /><rect x="18" y="13" width="28" height="6" rx="3" fill="#484463" /></>}
      {variant === 6 && <path d="M20 20l-2-8 5 1 1-7 5 4 4-7 3 7 7-4-1 8 5 1-4 6-4-7-12 2-4-2z" fill={hair} />}
      {variant === 7 && <path d="M20 20c-3-10 4-15 13-14 9-1 15 4 12 15l-6-8-12 3-4-3z" fill={hair} />}
      {variant === 8 && <><path d="M26 11l-2-5M31 10V4M36 11l3-5" fill="none" stroke={hair} strokeWidth="2.2" strokeLinecap="round" /><path d="M23 32c2 1 2 1 3 0 2 4 10 4 12 0 1 1 1 1 3 0-1 7-5 9-9 9s-8-2-9-9" fill={hair} /></>}
      {variant === 9 && <><path d="M20 16c0-9 5-13 12-13s13 4 13 13z" fill="#284f82" /><path d="M30 14h20c1 0 2 3 0 4H29z" fill="#193959" /></>}
      {variant === 10 && <><path d="M19 18c-2-10 6-15 13-15s15 5 13 15z" fill={outfit} /><path d="M23 7l18 11M32 4l-9 13" fill="none" stroke="#fff" strokeOpacity=".4" strokeWidth="2" /><circle cx="32" cy="13" r="2" fill="#f5db6b" /></>}
      <path d="M19 23h26" stroke="#343d47" strokeWidth="4.5" />
      <circle cx="26" cy="24" r="7" fill={frames} /><circle cx="38" cy="24" r="7" fill={frames} />
      <circle cx="26" cy="24" r="5.1" fill="#fffef2" /><circle cx="38" cy="24" r="5.1" fill="#fffef2" />
      <circle cx={26 + pupilOffset} cy="24.5" r="2.3" fill="#493e2c" /><circle cx={38 + pupilOffset} cy="24.5" r="2.3" fill="#493e2c" />
      <circle cx={26.7 + pupilOffset} cy="23.7" r=".8" fill="#fff" /><circle cx={38.7 + pupilOffset} cy="23.7" r=".8" fill="#fff" />
      <path d="M30 30q2 1 4 0" fill="none" stroke="#c39a22" strokeWidth="1.4" strokeLinecap="round" />
      <path d="M28 33q4 4 8 0" fill={variant === 0 || variant === 8 ? '#fff9e5' : 'none'} stroke={variant === 0 || variant === 8 ? '#fff9e5' : '#815b23'} strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  </span>;
}
