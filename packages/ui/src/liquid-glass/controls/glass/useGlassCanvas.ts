'use client'

import { type RefObject, useEffect, useRef, useState } from 'react'

import type { GlassViewHandle, GlassViewSpec } from './runtime.js'

/**
 * Registers a canvas with the shared glass renderer. The spec is read fresh every
 * frame, so callers keep animation state in refs and simply return a new spec.
 *
 * `failed`: the glass cannot be drawn (no WebGL2, or its context was lost and has not come
 * back). The control then hides its canvas and shows a plain CSS look in its place.
 */
export function useGlassCanvas(canvasRef: RefObject<HTMLCanvasElement | null>, spec: GlassViewSpec) {
  const specRef = useRef(spec)
  specRef.current = spec
  const handle = useRef<GlassViewHandle | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    let disposed = false
    // The renderer loads lazily: it is the control's own chunk, fetched when one is on the page.
    void import('./runtime.js').then(({ getGlassRuntime }) => {
      if (disposed) return
      const runtime = getGlassRuntime(specRef.current)
      if (runtime) handle.current = runtime.createView(canvas, () => specRef.current, setFailed)
      else setFailed(true)
    })
    return () => {
      disposed = true
      handle.current?.dispose()
      handle.current = null
    }
  }, [canvasRef])

  // Any React render (new props, theme, size) repaints once.
  useEffect(() => {
    handle.current?.invalidate()
  })

  return {
    ref: canvasRef,
    hidden: failed,
    'aria-hidden': true,
    'data-glass-control': '',
    'data-glass-skip': '',
  } as const
}
