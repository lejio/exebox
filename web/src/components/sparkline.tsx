"use client";

import { useEffect, useRef } from "react";
import uPlot from "uplot";

const WINDOW = 100;

type Props = {
  values: number[];
  className?: string;
};

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

function sparkFill(el: HTMLElement): string {
  return getComputedStyle(el).getPropertyValue("--spark-fill").trim() || "rgba(17,17,17,0.14)";
}

function buildAlignedData(values: number[]): uPlot.AlignedData {
  const xs = Array.from({ length: WINDOW }, (_, i) => i);
  const ys: (number | null)[] = Array(WINDOW).fill(null);
  const slice = values.slice(-WINDOW);
  const start = WINDOW - slice.length;
  for (let i = 0; i < slice.length; i++) {
    ys[start + i] = clamp01(slice[i]);
  }
  return [xs, ys];
}

/** Fixed 100-sample streaming sparkline (ratios 0–1). Linear fill, no stroke. */
export function Sparkline({ values, className }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const plotRef = useRef<uPlot | null>(null);
  const valuesRef = useRef(values);
  const fillRef = useRef("rgba(17,17,17,0.14)");

  useEffect(() => {
    valuesRef.current = values;
  }, [values]);

  useEffect(() => {
    if (!ref.current) return;
    const el = ref.current;
    fillRef.current = sparkFill(el);

    // uPlot may invoke fill as a function during draw — never replace it with a
    // bare string after init (that causes "s.stroke/fill is not a function").
    const plot = new uPlot(
      {
        width: el.clientWidth || 120,
        height: 28,
        legend: { show: false },
        cursor: { show: false },
        axes: [{ show: false }, { show: false }],
        scales: {
          x: { time: false, min: 0, max: WINDOW - 1 },
          y: { min: 0, max: 1 },
        },
        series: [
          {},
          {
            // Default linear segments (not spline / not stepped).
            width: 0,
            fill: () => fillRef.current,
            points: { show: false },
          },
        ],
      },
      buildAlignedData(valuesRef.current),
      el,
    );
    plotRef.current = plot;

    const onTheme = () => {
      if (!plotRef.current || !ref.current) return;
      fillRef.current = sparkFill(ref.current);
      plotRef.current.redraw(false, false);
    };

    const onResize = () => {
      if (!ref.current || !plotRef.current) return;
      plotRef.current.setSize({
        width: ref.current.clientWidth || 120,
        height: 28,
      });
    };

    const mo = new MutationObserver(onTheme);
    mo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });

    window.addEventListener("resize", onResize);

    return () => {
      mo.disconnect();
      window.removeEventListener("resize", onResize);
      plot.destroy();
      plotRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!plotRef.current || !ref.current) return;
    fillRef.current = sparkFill(ref.current);
    plotRef.current.setData(buildAlignedData(values));
  }, [values]);

  return <div ref={ref} className={className} />;
}
