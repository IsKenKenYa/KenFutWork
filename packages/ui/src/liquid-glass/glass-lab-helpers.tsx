"use client";

import {
  type CSSProperties,
  isValidElement,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { getOverlayGlassEngine } from "./overlay-engine";
import {
  type GlassTempo,
  onGlassTempo,
  TEMPO_CSS,
  tempoOf,
} from "./overlay-math";

const GLASS_LAB_CSS = `${TEMPO_CSS}
@keyframes glass-marquee{to{transform:translateX(-50%)}}[data-glass-marquee]{animation:glass-marquee var(--glass-marquee-duration,5s) linear infinite}
@keyframes glass-in{from{opacity:0;filter:blur(3px);transform:translateY(4px)}}[data-glass-in]{animation:glass-in var(--glass-swap-time,.38s) var(--glass-swap-ease,cubic-bezier(.2,.8,.2,1)) both}
@keyframes glass-letter{from{opacity:0;filter:blur(10px) brightness(0)}}[data-glass-letter]{animation:glass-letter var(--glass-letter-time,.4s) var(--glass-letter-ease,ease-out) both;animation-delay:calc(var(--glass-c,0) * .01s)}
@keyframes glass-draw{from{stroke-dashoffset:25}}[data-glass-draw]{stroke-dasharray:25;animation:glass-draw .42s cubic-bezier(.65,0,.35,1) .12s both}
@keyframes glass-spin{to{transform:rotate(1turn)}}[data-glass-spin]{animation:glass-spin .8s linear infinite}
[data-glass-ready=""] [data-glass-fallback]{visibility:hidden}[data-glass-ready=""] [data-glass-fallback] [data-glass-marquee]{animation:none}
@keyframes glass-fade{from{opacity:0}}@keyframes glass-breathe{50%{opacity:.35}}
@media (prefers-reduced-motion:reduce){[data-glass-marquee],[data-glass-draw]{animation:none}[data-glass-in],[data-glass-letter]{animation:glass-fade .15s ease-out both}[data-glass-spin]{animation:glass-breathe 1.6s ease-in-out infinite}}`;

export function GlassLabStyles() {
  return (
    <style href="liquid-glass-lab-styles" precedence="default">
      {GLASS_LAB_CSS}
    </style>
  );
}

const SETTLE = { after: 120, apart: 50 };
let settleFrom = 0;

export function whenSettled(hold: (timer: number) => void, take: () => void) {
  const settle = () => {
    const wait = settleFrom - performance.now();
    if (wait > 0) return hold(window.setTimeout(settle, wait));
    settleFrom = performance.now() + SETTLE.apart;
    hold(0);
    take();
  };
  hold(window.setTimeout(settle, SETTLE.after));
}

function sameLook(a: ReactNode, b: ReactNode): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((item, i) => sameLook(item, b[i]));
  if (!isValidElement(a) || !isValidElement(b)) return false;
  if (a.type !== b.type || a.key !== b.key) return false;
  const pa = a.props as Record<string, unknown>;
  const pb = b.props as Record<string, unknown>;
  for (const key of new Set([...Object.keys(pa), ...Object.keys(pb)])) {
    const x = pa[key];
    const y = pb[key];
    if (key === "children") {
      if (!sameLook(x as ReactNode, y as ReactNode)) return false;
    } else if (
      key === "icon" ||
      ((x === null || typeof x !== "object") && typeof x !== "function") ||
      ((y === null || typeof y !== "object") && typeof y !== "function")
    ) {
      if (
        !Object.is(x, y) &&
        !(typeof x === "function" && typeof y === "function")
      )
        return false;
    }
  }
  return true;
}

export function useGlassTempo(own?: GlassTempo): GlassTempo {
  return useSyncExternalStore(
    onGlassTempo,
    () => tempoOf(own),
    () => own ?? "default",
  );
}

export function GlassSwap({ children }: { children?: ReactNode }) {
  const [shown, setShown] = useState({ look: children, turn: 0 });
  const many = Array.isArray(children);
  if (!many && !sameLook(shown.look, children))
    setShown({ look: children, turn: shown.turn + 1 });
  if (many)
    return (
      <>
        {children.map((child, i) => (
          <GlassSwap key={i}>{child}</GlassSwap>
        ))}
      </>
    );
  if (
    shown.turn === 0 ||
    children === null ||
    children === undefined ||
    typeof children === "boolean"
  )
    return <>{children}</>;
  if (typeof children === "string" || typeof children === "number") {
    const text = String(children);
    return (
      <>
        <GlassLabStyles />
        <span key={shown.turn} aria-hidden>
          {Array.from(text, (char, i) => (
            <span
              key={i}
              data-glass-letter=""
              style={{ "--glass-c": i } as CSSProperties}
            >
              {char}
            </span>
          ))}
        </span>
        <span className="sr-only">{text}</span>
      </>
    );
  }
  return (
    <span key={shown.turn} data-glass-in="" style={{ display: "inline-flex" }}>
      {children}
    </span>
  );
}

export const GLASS_REVEAL =
  "duration-[320ms] ease-[cubic-bezier(0.4,0,0.6,1)] motion-reduce:transition-none";

export function GlassReveal({
  word,
  shown,
  keep = false,
  children,
}: {
  word: ReactNode;
  shown: boolean;
  keep?: boolean;
  children?: ReactNode;
}) {
  const text = useRef<HTMLSpanElement>(null);
  const mark = useRef<HTMLSpanElement>(null);
  const [wide, setWide] = useState<{ word: number; icon: number }>();
  useLayoutEffect(() => {
    const a = text.current;
    const b = mark.current;
    if (!a) return;
    const measure = () => {
      const wordW = parseFloat(getComputedStyle(a).width);
      const iconW = b ? parseFloat(getComputedStyle(b).width) : 0;
      if (wordW > 0 && (iconW > 0 || !b))
        setWide((was) =>
          was && was.word === wordW && was.icon === iconW
            ? was
            : { word: wordW, icon: iconW },
        );
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(a);
    if (b) watch.observe(b);
    return () => watch.disconnect();
  }, [keep]);
  if (keep) {
    const open = `max(var(--glass-open, 0), ${shown ? 1 : 0})`;
    return (
      <span className="inline-flex items-center">
        {children}
        <span
          aria-hidden={!shown}
          className={`block overflow-hidden [interpolate-size:numeric-only] transition-[width,opacity] ${GLASS_REVEAL}`}
          style={
            wide
              ? { width: `calc(${wide.word}px * ${open})`, opacity: open }
              : { maxWidth: `calc(999px * ${open})`, opacity: open }
          }
        >
          <span
            ref={text}
            className="block w-max ps-[var(--glass-gap,0.5em)] whitespace-nowrap"
          >
            {word}
          </span>
        </span>
      </span>
    );
  }
  const unseen = wide || shown ? "" : "w-0";
  const fade = `col-start-1 row-start-1 transition-opacity ${GLASS_REVEAL}`;
  return (
    <span
      className={`relative grid items-center overflow-hidden [interpolate-size:numeric-only] transition-[width] ${GLASS_REVEAL}`}
      style={{ width: wide && (shown ? wide.word : wide.icon) }}
    >
      <span
        aria-hidden={!shown}
        className={`block ${fade} ${unseen}`}
        style={{ opacity: shown ? 1 : 0 }}
      >
        <span ref={text} className="block w-max whitespace-nowrap">
          {word}
        </span>
      </span>
      <span
        ref={mark}
        aria-hidden={shown}
        className={`flex w-max items-center justify-self-start ${fade}`}
        style={{ opacity: shown ? 0 : 1 }}
      >
        {children}
      </span>
    </span>
  );
}

const followed = new WeakSet<Element>();
export function followGlass(root: Element) {
  const engine = getOverlayGlassEngine();
  if (!engine || followed.has(root)) return;
  const placed = new Map<Element, string>();
  let still = 0;
  const scheduled = engine.drive((dt) => {
    let moved = false;
    const hosts = root.querySelectorAll("[data-glass-host]");
    for (const el of root.matches("[data-glass-host]")
      ? [root, ...hosts]
      : hosts) {
      const box = el.getBoundingClientRect();
      const at = `${box.left.toFixed(2)}|${box.top.toFixed(2)}|${box.width.toFixed(2)}|${box.height.toFixed(2)}`;
      if (at === placed.get(el)) continue;
      placed.set(el, at);
      el.dispatchEvent(new Event("glass-measure"));
      moved = true;
    }
    still = moved ? 0 : still + dt;
    if (still < 0.25 && root.isConnected) return true;
    followed.delete(root);
    return false;
  });
  if (scheduled) followed.add(root);
}
