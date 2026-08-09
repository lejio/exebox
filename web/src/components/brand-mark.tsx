/** ExeBox wordmark: theme-aware mark + label. Favicon uses black (light) mark only. */
export function BrandMark({
  className = "",
  compact = false,
  label = "ExeBox",
  stacked = false,
}: {
  className?: string;
  /** Icon only (collapsed sidebar). */
  compact?: boolean;
  /** Wordmark text (dashboard: ExeBox; marketing: execute sandbox). */
  label?: string;
  /**
   * Marketing lockup: two lines with “exe” / “box” emphasized
   * (execute / sandbox).
   */
  stacked?: boolean;
}) {
  return (
    <span
      className={`inline-flex items-center gap-2.5 text-foreground ${className}`}
    >
      {/* Light: black mark; dark: white mark */}
      <img
        src="/exebox_black.svg"
        alt={compact ? label : ""}
        width={compact ? 24 : 28}
        height={compact ? 24 : 28}
        className={compact ? "size-6 dark:hidden" : "size-7 dark:hidden"}
      />
      <img
        src="/exebox_white.svg"
        alt=""
        width={compact ? 24 : 28}
        height={compact ? 24 : 28}
        className={
          compact ? "hidden size-6 dark:block" : "hidden size-7 dark:block"
        }
      />
      {!compact ? (
        stacked ? (
          <span className="flex flex-col text-lg font-semibold leading-[1.05] tracking-tight">
            <span>
              <span className="text-foreground">exe</span>
              <span className="text-muted">cute</span>
            </span>
            <span>
              <span className="text-muted">sand</span>
              <span className="text-foreground">box</span>
            </span>
          </span>
        ) : (
          <span className="text-2xl font-semibold tracking-tight">{label}</span>
        )
      ) : null}
    </span>
  );
}
