type Props = {
  provider: string;
  className?: string;
};

/** Monochrome provider marks (Devicons-style inline SVG) + generic fallback. */
export function ProviderMark({ provider, className }: Props) {
  const p = provider.toLowerCase();
  if (p === "oci" || p.startsWith("oci-")) {
    return (
      <svg
        viewBox="0 0 32 32"
        className={className}
        aria-label="Oracle Cloud"
        role="img"
      >
        <rect
          x="4"
          y="8"
          width="24"
          height="16"
          rx="8"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
        />
      </svg>
    );
  }
  if (p === "contabo") {
    return (
      <svg
        viewBox="0 0 32 32"
        className={className}
        aria-label="Contabo"
        role="img"
      >
        <path
          d="M6 22 L16 6 L26 22 Z"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (p === "gcp" || p === "google") {
    return (
      <svg
        viewBox="0 0 32 32"
        className={className}
        aria-label="Google Cloud"
        role="img"
      >
        <path
          d="M8 22 L16 8 L24 22 Z"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinejoin="round"
        />
        <circle cx="16" cy="20" r="2.5" fill="currentColor" />
      </svg>
    );
  }
  if (p === "aws" || p === "amazon") {
    return (
      <svg
        viewBox="0 0 32 32"
        className={className}
        aria-label="AWS"
        role="img"
      >
        <path
          d="M6 18 C12 24, 20 24, 26 18"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
        />
        <path
          d="M10 12 H22"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  if (p === "azure") {
    return (
      <svg
        viewBox="0 0 32 32"
        className={className}
        aria-label="Azure"
        role="img"
      >
        <path
          d="M8 24 L14 8 L22 8 L18 24 Z"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (p === "bare_metal" || p === "bare-metal") {
    return (
      <svg
        viewBox="0 0 32 32"
        className={className}
        aria-label="Bare metal"
        role="img"
      >
        <rect
          x="6"
          y="10"
          width="20"
          height="12"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
        />
        <path
          d="M10 22 V26 M22 22 V26 M8 26 H24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  if (p === "custom" || p === "byo") {
    return (
      <svg
        viewBox="0 0 32 32"
        className={className}
        aria-label="Custom SSH"
        role="img"
      >
        <circle
          cx="12"
          cy="16"
          r="5"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
        />
        <path
          d="M17 16 H26 M23 13 L26 16 L23 19"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  return (
    <svg
      viewBox="0 0 32 32"
      className={className}
      aria-label="Host"
      role="img"
    >
      <circle
        cx="16"
        cy="16"
        r="10"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
      />
    </svg>
  );
}
