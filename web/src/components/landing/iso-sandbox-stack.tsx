"use client";

import { useEffect, useId, useMemo, useState } from "react";

type Phase = "idle" | "claim" | "label" | "exit" | "refill";

type Cube = {
  id: number;
  col: number;
  level: number;
};

const COLUMN_HEIGHTS = [4, 5, 3, 4] as const;
const COLS = COLUMN_HEIGHTS.length;

const EDGE = 78;
const DX = EDGE * Math.cos(Math.PI / 6);
const DY = EDGE * Math.sin(Math.PI / 6);
const H = EDGE * 0.85;

const LABELS = ["mybox", "agent-1", "warm-claim", "sandbox"];

const VIEW_W = 720;
const VIEW_H = 700;

const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
const MOVE_MS = 780;
const FADE_MS = 620;

function buildWarehouse(seed: number): Cube[] {
  const cubes: Cube[] = [];
  let id = seed;
  for (let col = 0; col < COLS; col++) {
    const height = COLUMN_HEIGHTS[col] ?? 3;
    for (let level = 0; level < height; level++) {
      cubes.push({ id: id++, col, level });
    }
  }
  return cubes;
}

function project(col: number, level: number) {
  // Center the column row in the viewBox; sit high so the hero reads top-right.
  const spanX = (COLS - 1) * DX;
  const ox = (VIEW_W - spanX) / 2;
  const oy = VIEW_H * 0.66;
  return {
    x: ox + col * DX,
    y: oy + col * DY - level * H,
  };
}

function paintOrder(a: Cube, b: Cube): number {
  if (a.col !== b.col) return a.col - b.col;
  return a.level - b.level;
}

function topCubeIndex(cubes: Cube[], col: number): number {
  let best = -1;
  let bestLevel = -1;
  for (let i = 0; i < cubes.length; i++) {
    const c = cubes[i];
    if (!c || c.col !== col) continue;
    if (c.level > bestLevel) {
      bestLevel = c.level;
      best = i;
    }
  }
  return best;
}

/**
 * Warehouse stacks keep a stable SVG paint order (so CSS transitions are not
 * reset by DOM reordering). The claimed cube is cloned into a float layer
 * inserted between cubes behind and in front of its column (correct iso z).
 */
export function IsoSandboxStack({ className = "" }: { className?: string }) {
  const reactId = useId();
  const [cubes] = useState(() => buildWarehouse(0));
  const [phase, setPhase] = useState<Phase>("idle");
  const [claimCol, setClaimCol] = useState(1);
  const [labelIdx, setLabelIdx] = useState(0);
  const [reduced, setReduced] = useState(false);
  /** Claim lift: reset on phase enter; raised after double-rAF. */
  const [claimLifted, setClaimLifted] = useState(false);
  /** Refill: false until double-rAF so the cube can teleport then settle. */
  const [teleportDone, setTeleportDone] = useState(true);

  const claimIndex = useMemo(
    () => topCubeIndex(cubes, claimCol),
    [cubes, claimCol],
  );

  const claimCube = claimIndex >= 0 ? cubes[claimIndex] : null;

  /** Stable painter order — never reorder for claim (that caused teleports). */
  const sorted = useMemo(() => {
    return cubes
      .map((c, i) => ({ c, i }))
      .sort((a, b) => paintOrder(a.c, b.c));
  }, [cubes]);

  /** Float raised: derived from phase; claim uses claimLifted after rAF. */
  const floatRaised =
    !reduced &&
    (phase === "label" ||
      phase === "exit" ||
      (phase === "claim" && claimLifted));
  const teleport = !reduced && phase === "refill" && !teleportDone;
  const refillSettling = !reduced && phase === "refill" && teleportDone;

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReduced(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  // Claim: mount float at rest, then raise on next frames (smooth lift).
  useEffect(() => {
    if (reduced || phase !== "claim") return;
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => setClaimLifted(true));
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, [phase, reduced, claimCol]);

  // Refill: hold teleport pose for two frames, then settle.
  useEffect(() => {
    if (reduced || phase !== "refill") return;
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => setTeleportDone(true));
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, [phase, reduced, claimCol]);

  useEffect(() => {
    if (reduced) return;

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const schedule = (next: Phase, ms: number) => {
      timer = setTimeout(() => {
        if (cancelled) return;
        if (document.visibilityState === "hidden") {
          schedule(next, ms);
          return;
        }
        if (next === "claim") setClaimLifted(false);
        if (next === "refill") setTeleportDone(false);
        setPhase(next);
      }, ms);
    };

    if (phase === "idle") schedule("claim", 1600);
    else if (phase === "claim") schedule("label", MOVE_MS + 120);
    else if (phase === "label") schedule("exit", 1400);
    else if (phase === "exit") schedule("refill", MOVE_MS + 40);
    else if (phase === "refill") {
      timer = setTimeout(() => {
        if (cancelled) return;
        setLabelIdx((i) => (i + 1) % LABELS.length);
        setClaimCol((c) => (c + 1) % COLS);
        setPhase("idle");
      }, MOVE_MS + 120);
    }

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [phase, reduced, claimCol]);

  const label = LABELS[labelIdx] ?? "mybox";
  const floating =
    !reduced && (phase === "claim" || phase === "label" || phase === "exit");
  const exiting = !reduced && phase === "exit";
  const refilling = !reduced && phase === "refill";
  const showLabel = !reduced && phase === "label" && claimCube != null;

  // Float pose
  let floatLift = 0;
  let floatDrift = 0;
  let floatOpacity = 1;
  if (floating) {
    if (exiting) {
      floatLift = 128;
      floatDrift = 64;
      floatOpacity = 0;
    } else if (floatRaised) {
      floatLift = 44;
    }
  }

  const behind: { c: Cube; i: number }[] = [];
  const front: { c: Cube; i: number }[] = [];
  for (const item of sorted) {
    if (floating && claimCube && paintOrder(item.c, claimCube) > 0) {
      front.push(item);
    } else {
      behind.push(item);
    }
  }

  const renderStackCube = ({ c, i }: { c: Cube; i: number }) => {
    const isClaim = i === claimIndex;
    const { x, y } = project(c.col, c.level);

    let lift = 0;
    let opacity = 1;
    if (isClaim && floating) {
      opacity = 0;
    } else if (isClaim && refilling) {
      if (!refillSettling) {
        lift = -52;
        opacity = 0.35;
      } else {
        lift = 0;
        opacity = 1;
      }
    }

    return (
      <IsoCube
        key={`${reactId}-stack-${c.id}`}
        x={x}
        y={y - lift}
        opacity={opacity}
        claimed={false}
        showMark={false}
        label={null}
        smooth={!reduced && isClaim && refilling && !teleport}
        instant={Boolean(isClaim && (floating || (refilling && teleport)))}
      />
    );
  };

  return (
    <div
      className={`pointer-events-none relative select-none ${className}`}
      aria-hidden
    >
      <svg
        viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
        className="mx-auto h-[min(85svh,720px)] w-full max-w-[min(100%,720px)] overflow-visible"
        role="presentation"
      >
        {/* Cubes behind the claim column (stable order). */}
        {behind.map(renderStackCube)}

        {/* Float sits in column paint order — not always on top. */}
        {floating && claimCube ? (
          <IsoCube
            key={`${reactId}-float-${claimCube.id}`}
            x={project(claimCube.col, claimCube.level).x + floatDrift}
            y={project(claimCube.col, claimCube.level).y - floatLift}
            opacity={floatOpacity}
            claimed={!exiting}
            showMark={showLabel && floatRaised && !exiting}
            label={showLabel && floatRaised && !exiting ? label : null}
            smooth={!reduced && floatRaised}
            instant={!reduced && !floatRaised && phase === "claim"}
          />
        ) : null}

        {/* Cubes in front of the claim column keep correct occlusion. */}
        {front.map(renderStackCube)}
      </svg>
    </div>
  );
}

function IsoCube({
  x,
  y,
  opacity,
  claimed,
  showMark,
  label,
  smooth,
  instant,
}: {
  x: number;
  y: number;
  opacity: number;
  claimed: boolean;
  showMark: boolean;
  label: string | null;
  smooth: boolean;
  instant: boolean;
}) {
  const dx = DX;
  const dy = DY;
  const h = H + 0.75;

  const top = [
    [0, -dy],
    [dx, 0],
    [0, dy],
    [-dx, 0],
  ] as const;
  const left = [
    [-dx, 0],
    [0, dy],
    [0, dy + h],
    [-dx, h],
  ] as const;
  const right = [
    [dx, 0],
    [0, dy],
    [0, dy + h],
    [dx, h],
  ] as const;

  const poly = (pts: readonly (readonly [number, number])[]) =>
    pts.map(([px, py]) => `${px},${py}`).join(" ");

  const topFill = claimed
    ? "color-mix(in srgb, var(--foreground) 12%, var(--background))"
    : "var(--secondary)";
  const leftFill = claimed
    ? "color-mix(in srgb, var(--foreground) 5%, var(--background))"
    : "var(--background)";
  const rightFill = claimed
    ? "color-mix(in srgb, var(--foreground) 16%, var(--background))"
    : "color-mix(in srgb, var(--foreground) 5%, var(--background))";
  const stroke = claimed
    ? "color-mix(in srgb, var(--foreground) 55%, var(--border))"
    : "var(--border)";

  const transition = instant
    ? "none"
    : smooth
      ? `transform ${MOVE_MS}ms ${EASE}, opacity ${FADE_MS}ms ease`
      : `fill ${FADE_MS}ms ease, stroke ${FADE_MS}ms ease`;

  return (
    <g
      style={{
        transform: `translate(${x}px, ${y}px)`,
        opacity,
        transition,
        transformBox: "view-box",
        transformOrigin: "0 0",
      }}
    >
      <polygon
        points={poly(left)}
        fill={leftFill}
        stroke={stroke}
        strokeWidth={1}
        strokeLinejoin="miter"
        vectorEffect="non-scaling-stroke"
        style={{
          transition: instant
            ? "none"
            : `fill ${FADE_MS}ms ease, stroke ${FADE_MS}ms ease`,
        }}
      />
      <polygon
        points={poly(right)}
        fill={rightFill}
        stroke={stroke}
        strokeWidth={1}
        strokeLinejoin="miter"
        vectorEffect="non-scaling-stroke"
        style={{
          transition: instant
            ? "none"
            : `fill ${FADE_MS}ms ease, stroke ${FADE_MS}ms ease`,
        }}
      />
      <polygon
        points={poly(top)}
        fill={topFill}
        stroke={stroke}
        strokeWidth={1}
        strokeLinejoin="miter"
        vectorEffect="non-scaling-stroke"
        style={{
          transition: instant
            ? "none"
            : `fill ${FADE_MS}ms ease, stroke ${FADE_MS}ms ease`,
        }}
      />
      <g
        style={{
          opacity: showMark || label ? 1 : 0,
          transition: instant ? "none" : `opacity ${FADE_MS}ms ease`,
        }}
      >
        {showMark ? (
          <>
            <image
              href="/exebox_black.svg"
              x={-18}
              y={-18}
              width={36}
              height={36}
              opacity={0.72}
              className="dark:hidden"
            />
            <image
              href="/exebox_white.svg"
              x={-18}
              y={-18}
              width={36}
              height={36}
              opacity={0.72}
              className="hidden dark:inline"
            />
          </>
        ) : null}
        {label ? (
          <text
            x={0}
            y={-dy - 16}
            textAnchor="middle"
            fill="var(--foreground)"
            style={{
              fontSize: 14,
              fontFamily: "var(--font-ibm-plex-mono), ui-monospace, monospace",
              fontWeight: 500,
              letterSpacing: "0.04em",
            }}
          >
            {label}
          </text>
        ) : null}
      </g>
    </g>
  );
}
