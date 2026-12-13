// 江上三帆与月下双人亭沿用原画的坐标，远山和水纹由 InkLandscape 绘制。
export function Pavilion() {
  return <g transform="translate(313 128)" fill="currentColor">
    <path d="M-99 4Q-67 0 -46 -1L-23 -8 12 -7 42 -3 71 3 15 7Z" opacity=".8" />
    <path d="M-40 0H45M-47 2H55M-31 -7H32M-24 -7V-35M-14 -7V-34M15 -7V-34M25 -7V-35" stroke="currentColor" strokeWidth="3" />
    <path d="M-43 -42Q-34 -34 -17 -44Q-3 -54 0 -62Q4 -54 17 -44Q34 -34 43 -42L31 -32H-31Z" />
    <path d="M-40 -44Q-19 -34 0 -63Q20 -34 41 -44M-30 -29H30M-29 -14H-9M9 -14H30M0 -60V-67" fill="none" stroke="currentColor" strokeWidth="1.6" />
    <path d="M-16 -38L0 -54 16 -38" stroke="#171622" opacity=".6" fill="none" />
    <g fill="var(--desk-accent)"><circle cx="-30" cy="-25" r="3.4" /><circle cx="30" cy="-25" r="3.4" /></g>
    <path d="M-10 -8V-16L-7 -20L-3 -17L0 -14L-5 -13V-8ZM9 -8V-16L6 -19L2 -16L-1 -14L4 -12V-8Z" />
    <circle cx="-7" cy="-21" r="2.6" /><circle cx="6" cy="-21" r="2.6" />
    <path d="M-60 10H38M-18 14H75M-44 18H-8M2 21H42" stroke="currentColor" opacity=".48" fill="none" />
  </g>;
}

function SailingBoat({ paint, transform, opacity }: { paint: string; transform: string; opacity: number }) {
  return <g transform={transform} opacity={opacity} strokeLinejoin="round">
    <g fill="currentColor">
      <path d="M-36 -6Q-18 0 36 -7L29 0Q5 5-28 1Z M-26 -6l4-6 12-1 5 5h14l4-3 9 1 2 4Q2-3-26-6Z" />
      <path d="M-5-8L-1-74 0-72-3-7Z M16-7l1-48 1 1v47Z" />
    </g>
    <path d="M-3-69L-18-66Q-33-42-28-22L-4-17Z M-3-67L9-66Q18-41 11-23L-4-18Z M18-51L25-49Q33-33 29-18L18-15Z"
      fill={paint} stroke="currentColor" strokeWidth=".85" />
    <g stroke="currentColor" fill="none" strokeWidth=".7">
      <path d="M-34-5L-2-71 29-6M16-52 35-4M-4-7l-23-15m27 10 10-11M-25-5l2 4M-19-5l2 4" opacity=".79" />
      <path d="M-20-61Q-5-64 12-60M-24-54Q-5-56 13-54M-26-47Q-5-49 13-48M-28-40Q-5-41 13-41M-28-33Q-5-32 12-35M-28-27Q-5-24 12-29M17-44l10 1m-10 7 12 0m-12 7 13-1m-13 8 13-1" opacity=".68" />
      <path d="M-32 4h67m-61 3h21m6 0h20M-7 11h13m-29 3h19m-2 4h18m-23 3h11" />
    </g>
    <path d="M-1-73Q-11-77-23-69L-15-70Q-10-69-1-70Z" fill="var(--desk-seal)" />
  </g>;
}

export function Sails({ id }: { id: string }) {
  const paint = `url(#${id}sail)`;
  return <>
    <defs>
      <linearGradient id={id + 'sail'} x2="0" y2="1">
        <stop stopColor="var(--desk-bg)" />
        <stop offset="1" stopColor="currentColor" stopOpacity=".52" />
      </linearGradient>
    </defs>
    <path d="M55 116Q85 119 144 106T219 106L238 113L294 116Z" fill="currentColor" opacity=".12" />
    <path d="M430 111L470 108Q505 104 524 88L542 92L566 75L577 80L600 69V109Z" fill={`url(#${id}wash)`} opacity=".55" />
    <SailingBoat paint={paint} transform="translate(213 113) scale(.37)" opacity={.48} />
    <SailingBoat paint={paint} transform="translate(270 123) scale(.57)" opacity={.77} />
    <SailingBoat paint={paint} transform="translate(389 136) scale(1.24)" opacity={.98} />
  </>;
}

export function Study() {
  return <g transform="translate(360 124)" stroke="currentColor" fill="var(--desk-bg)" strokeLinejoin="round">
    <path d="M-138 14H118M-77 18H58M79 18h52M-26 22h56" opacity=".52" />
    <path d="M-105 6l31-48Q-40-47 0-32Q41-47 74-42L105 6Q48 1 0 13Q-49 1-105 6Z" strokeWidth="4" />
    <path d="M-102 4l30-49Q-38-53 0-35Q38-53 72-45L102 4Q49-2 0 10Q-49-2-102 4Z" />
    <path d="M-97 1l27-51Q-45-58 0-36Q41-57 70-50L97 1Q53-11 0 8Q-45-10-97 1ZM0-35V8" />
    <path d="M-65-41l-18 33m28-34-15 28m25-26-13 31m21-30-9 24m18-21-7 30m15-27-4 21m14-17-2 24
      M10-30l2 17m7-20 4 26m5-29 6 24m2-27 4 12" opacity=".54" strokeWidth="1.8" strokeDasharray="4 2 1 3" />
    <g transform="translate(43 -16) rotate(34)">
      <path d="M-3-20V-126Q0-132 3-126V-20Z" fill="currentColor" />
      <path d="M-3-29H3M-3-26H3M-3-115H3" stroke="var(--desk-bg)" />
      <path d="M-3-20Q-9-13 0 1Q7-12 3-20Z" />
      <path d="M-4-11Q-2-6 4-11L0 1Z" fill="currentColor" />
    </g>
    <rect x="64" y="-20" width="9" height="11" stroke="var(--desk-seal)" strokeWidth="2" />
  </g>;
}

export function Letters() {
  return <g transform="translate(365 91) rotate(-9)" stroke="currentColor" strokeLinejoin="round">
    <path d="M-73-31H57V42H-73Z" fill="var(--desk-bg)" transform="rotate(13)" />
    <path d="M-68-38H68V35H-68Z" fill="var(--desk-bg)" strokeWidth="2" />
    <path d="M-64 31L-17-5M64 31L17-5M-68-38L-5 5Q0 8 5 5L68-38" fill="none" />
    <circle r="8" cy="5" stroke="none" fill="var(--desk-seal)" />
    <circle r="5" cy="5" fill="none" stroke="var(--desk-bg)" />
  </g>;
}
