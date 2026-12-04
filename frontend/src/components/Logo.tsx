export function Logo({ size = 30, className = "" }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      className={className}
      aria-hidden="true"
      role="img"
    >
      <rect
        x="1"
        y="1"
        width="62"
        height="62"
        rx="15"
        fill="#111318"
        stroke="rgba(255,255,255,0.10)"
        strokeWidth="1"
      />
      <path
        d="M18.5 45.5V18.5L45.5 45.5V18.5"
        fill="none"
        stroke="#e7e8ea"
        strokeWidth="5.5"
        strokeLinecap="square"
        strokeLinejoin="miter"
      />
      <circle cx="45.5" cy="18.5" r="3.2" fill="#8b9dff" />
    </svg>
  );
}
