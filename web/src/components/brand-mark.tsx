/** ExeBox wordmark: theme-aware mark + label. Favicon uses black (light) mark only. */
export function BrandMark({
  className = "",
  compact = false,
}: {
  className?: string;
  /** Icon only (collapsed sidebar). */
  compact?: boolean;
}) {
  return (
    <span
      className={`inline-flex items-center gap-2.5 text-foreground ${className}`}
    >
      {/* Light: black mark; dark: white mark */}
      <img
        src="/exebox_black.svg"
        alt={compact ? "ExeBox" : ""}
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
        <span className="text-2xl font-semibold tracking-tight">ExeBox</span>
      ) : null}
    </span>
  );
}
