import type { AgentName, AgentState } from "@/lib/game";

/**
 * Mascottes des agents (SVG pur, sans JavaScript côté client).
 * États : idle (flotte doucement), working (accessoire animé : mission en cours),
 * sleeping (agent désactivé : grisé, yeux fermés, « Zz »).
 * Animations définies dans globals.css (classes vitro-*), coupées si prefers-reduced-motion.
 */

const COLORS: Record<AgentName, string> = {
  HUNTER: "#d97706",
  COPYWRITER: "#8b5cf6",
  OUTREACH: "#059669",
  CONCIERGE: "#3b82f6",
};

const STATE_LABEL: Record<AgentState, string> = {
  idle: "au repos",
  working: "en mission",
  sleeping: "désactivé",
};

function Accessory({ agent, working }: { agent: AgentName; working: boolean }) {
  const anim = working ? "vitro-accessory-active" : "";
  switch (agent) {
    case "HUNTER": // longue-vue
      return (
        <g className={working ? "vitro-sweep" : ""} style={{ transformOrigin: "86px 66px" }}>
          <rect x="84" y="52" width="30" height="11" rx="3" fill="#334155" transform="rotate(-24 86 66)" />
          <rect x="108" y="49" width="8" height="16" rx="2" fill="#475569" transform="rotate(-24 86 66)" />
          <circle cx="115" cy="45" r="3" fill="#bae6fd" className={anim} />
        </g>
      );
    case "COPYWRITER": // plume
      return (
        <g className={working ? "vitro-write" : ""} style={{ transformOrigin: "92px 84px" }}>
          <path d="M92 84 C 98 64, 108 48, 118 40 C 114 56, 106 70, 94 86 Z" fill="#f5f3ff" stroke="#c4b5fd" strokeWidth="1.5" />
          <path d="M92 84 L 112 48" stroke="#a78bfa" strokeWidth="1.5" />
          <circle cx="92" cy="86" r="2.5" fill="#1e1b4b" />
        </g>
      );
    case "OUTREACH": // porte-voix + ondes
      return (
        <g>
          <path d="M88 62 L 108 52 L 108 78 L 88 70 Z" fill="#e2e8f0" stroke="#94a3b8" strokeWidth="1.5" />
          <rect x="83" y="61" width="7" height="10" rx="2" fill="#64748b" />
          {working && (
            <g className="vitro-waves" fill="none" stroke="#6ee7b7" strokeWidth="2.5" strokeLinecap="round">
              <path d="M113 56 Q 119 65 113 74" />
              <path d="M117 50 Q 127 65 117 80" />
            </g>
          )}
        </g>
      );
    case "CONCIERGE": // cloche
      return (
        <g className={working ? "vitro-ring" : ""} style={{ transformOrigin: "102px 34px" }}>
          <path d="M92 56 C 92 42, 112 42, 112 56 L 115 60 L 89 60 Z" fill="#fde68a" stroke="#f59e0b" strokeWidth="1.5" />
          <circle cx="102" cy="40" r="2.5" fill="#f59e0b" />
          <circle cx="102" cy="62" r="2.5" fill="#b45309" />
        </g>
      );
  }
}

export function AgentAvatar({
  agent,
  state = "idle",
  size = 96,
  className = "",
}: {
  agent: AgentName;
  state?: AgentState;
  size?: number;
  className?: string;
}) {
  const color = COLORS[agent];
  const sleeping = state === "sleeping";
  const working = state === "working";

  return (
    <svg
      viewBox="0 0 128 128"
      width={size}
      height={size}
      role="img"
      aria-label={`${agent.charAt(0)}${agent.slice(1).toLowerCase()} — ${STATE_LABEL[state]}`}
      className={`${sleeping ? "" : "vitro-float"} ${className}`}
    >
      <g className={sleeping ? "vitro-asleep" : ""}>
        {/* ombre */}
        <ellipse cx="60" cy="118" rx="30" ry="5" fill="black" opacity="0.25" />
        {/* antenne */}
        <line x1="60" y1="30" x2="60" y2="16" stroke={color} strokeWidth="4" strokeLinecap="round" />
        <circle cx="60" cy="13" r="6" fill={color} className={working ? "vitro-blink" : ""} />
        {/* corps */}
        <rect x="22" y="28" width="76" height="80" rx="34" fill={color} />
        <ellipse cx="60" cy="84" rx="24" ry="16" fill="white" opacity="0.16" />
        {/* visage */}
        {sleeping ? (
          <g stroke="white" strokeWidth="3.5" strokeLinecap="round" fill="none">
            <path d="M40 62 Q 46 67 52 62" />
            <path d="M68 62 Q 74 67 80 62" />
          </g>
        ) : (
          <g>
            <circle cx="46" cy="60" r="9" fill="white" />
            <circle cx="74" cy="60" r="9" fill="white" />
            <circle cx={working ? 49 : 47} cy="61" r="4.5" fill="#0f172a" />
            <circle cx={working ? 77 : 75} cy="61" r="4.5" fill="#0f172a" />
          </g>
        )}
        <path
          d={sleeping ? "M54 82 Q 60 84 66 82" : "M50 80 Q 60 89 70 80"}
          stroke="white"
          strokeWidth="3.5"
          strokeLinecap="round"
          fill="none"
        />
        <circle cx="38" cy="74" r="4" fill="white" opacity="0.18" />
        <circle cx="82" cy="74" r="4" fill="white" opacity="0.18" />
        {/* accessoire */}
        <Accessory agent={agent} working={working} />
      </g>
      {sleeping && (
        <g fill="#cbd5e1" fontFamily="var(--font-display), sans-serif" fontWeight="700">
          <text x="92" y="34" fontSize="16" className="vitro-zzz">
            Z
          </text>
          <text x="104" y="20" fontSize="11" className="vitro-zzz vitro-zzz-delay">
            z
          </text>
        </g>
      )}
    </svg>
  );
}
