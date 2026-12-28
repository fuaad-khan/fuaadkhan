import { useCallback, useLayoutEffect, useRef } from 'react'
import { afterPaint, gsap, MOTION_OK, setupGsap } from '../../hooks/useChapter'

// Seconds: a beat before the first leg, each leg's draw, the gap between legs, and the fade of the stop a leg reaches
const LEAD = 0.25
const LEGS = [1, 1.15, 1.7]
const GAP = 0.15
const ARRIVE = 0.35
// The camera: how far it closes in on the last stop, when it starts (share of the last leg), how long it takes, and its ease back out and in when a card points at a stop off the zoomed map
const ZOOM = 8
const ZOOM_FROM = 0.5
const ZOOM_TIME = 1.7
const GLANCE = 0.8
const GLANCE_HOLD = 0.25
// Points sampled along each leg for the marker's keyframes (linear between them, eased as a whole like the drawn line)
const SAMPLES = 32
// Share of the map that must be on screen before the route plays
const SHOWN = 0.45
// Opacity a map still rising in (useRise) must reach before its route plays, so the first leg is never drawn unseen
const VISIBLE = 0.6

// Camera over the map svg: t runs from 0 (whole route) to 1 (last stop centred at ZOOM), at a steady perceived zoom speed
function createCamera(svg) {
  const [fx, fy] = svg.dataset.focus.split(' ').map(Number)
  const { width, height } = svg.viewBox.baseVal
  const camera = {
    t: 0,
    apply() {
      const zoom = ZOOM ** camera.t
      svg.style.setProperty('--zoom', zoom)
      svg.style.setProperty('--pan-x', `${fx + (width / 2 - fx) * camera.t - fx * zoom}px`)
      svg.style.setProperty('--pan-y', `${fy + (height / 2 - fy) * camera.t - fy * zoom}px`)
    },
    reset() {
      for (const name of ['--zoom', '--pan-x', '--pan-y']) svg.style.removeProperty(name)
    },
  }
  return camera
}

// The paused route draw (about 5 s): per leg the line and the marker riding it, then the stop it reaches; the camera closes in during the last leg and a halo pulses on arrival
function buildDraw(root, camera) {
  const q = gsap.utils.selector(root)
  const routes = q('[data-route]')
  const pins = q('[data-pin]')
  const [marker] = q('[data-marker]')
  const [halo] = q('[data-halo]')
  const tl = gsap.timeline({ paused: true })
  let at = LEAD

  routes.forEach((route, k) => {
    const span = LEGS[Math.min(k, LEGS.length - 1)]
    const length = route.getTotalLength()
    const path = Array.from({ length: SAMPLES + 1 }, (_, n) => route.getPointAtLength((length * n) / SAMPLES))
    // fromTo mirrors the undrawn, hidden states declared in CSS, so first paint and the timeline agree
    tl.fromTo(route, { drawSVG: 0 }, { drawSVG: '100%', duration: span, ease: 'power1.inOut' }, at)
      .to(
        marker,
        {
          keyframes: { '--mx': path.map((p) => `${p.x}px`), '--my': path.map((p) => `${p.y}px`), easeEach: 'none' },
          duration: span,
          ease: 'power1.inOut',
        },
        at,
      )
      .fromTo(pins[k + 1], { autoAlpha: 0 }, { autoAlpha: 1, duration: ARRIVE, ease: 'power1.out' }, at + span - 0.1)
    if (k === routes.length - 1) {
      tl.to(camera, { t: 1, duration: ZOOM_TIME, ease: 'power2.inOut', onUpdate: camera.apply }, at + span * ZOOM_FROM)
    }
    at += span + GAP
  })

  // The pulse grows from the halo's own radius (MapInset), then the ring settles back around the last badge
  const r = Number(halo.getAttribute('r'))
  return tl
    .fromTo(halo, { attr: { r }, opacity: 0.55 }, { attr: { r: r * 2.4 }, opacity: 0, duration: 1, ease: 'power2.out' }, at - GAP)
    .set(halo, { attr: { r } })
    .to(halo, { opacity: 0.55, duration: 0.5, ease: 'power1.out' })
    .set(marker, { '--settled': 1 })
}

// Plays the Journey route once when the map comes into view and has faded in; a map already scrolled past shows the finished route. Returns glance(index): shows the whole route while a card points at a stop the zoomed map leaves out, null returns to the last stop
export function useDrawOnView(ref) {
  const glanceRef = useRef(null)

  useLayoutEffect(() => {
    const root = ref.current
    if (!root) return
    const mm = gsap.matchMedia()

    const cancel = afterPaint(() => {
      setupGsap()
      mm.add(MOTION_OK, () => {
        const svg = root.querySelector('[data-map]')
        const camera = createCamera(svg)
        const tl = buildDraw(root, camera)
        const pins = [...root.querySelectorAll('[data-pin]')]
        const [focusX] = svg.dataset.focus.split(' ').map(Number)
        const { width } = svg.viewBox.baseVal
        // Whether the zoomed map still shows a stop: every stop off it lies far to the east, so x alone decides
        const inZoom = (pin) => Math.abs(parseFloat(pin.style.getPropertyValue('--x')) - focusX) * ZOOM < width / 2
        glanceRef.current = (index) => {
          if (tl.progress() < 1 || !window.matchMedia('(hover: hover)').matches) return
          const out = index !== null && !inZoom(pins[index])
          gsap.to(camera, { t: out ? 0 : 1, duration: GLANCE, delay: out ? 0 : GLANCE_HOLD, ease: 'power2.inOut', onUpdate: camera.apply, overwrite: true })
        }
        const release = () => {
          glanceRef.current = null
          gsap.killTweensOf(camera)
          camera.reset()
        }
        if (root.getBoundingClientRect().bottom < 0) {
          tl.progress(1)
          return release
        }
        const wrap = root.closest('[data-reveal]')
        const visible = () => !wrap || gsap.getProperty(wrap, 'opacity') >= VISIBLE
        // Checked every frame until the rise has caught up (it may start a frame later, from its own observer)
        const wait = () => {
          if (!visible()) return
          gsap.ticker.remove(wait)
          tl.play()
        }
        const io = new IntersectionObserver(
          ([entry]) => {
            if (entry.intersectionRatio < SHOWN - 0.01) return
            io.disconnect()
            gsap.ticker.add(wait)
          },
          { threshold: [SHOWN] },
        )
        io.observe(root)
        return () => {
          io.disconnect()
          gsap.ticker.remove(wait)
          release()
        }
      })
    })

    return () => {
      cancel()
      mm.revert()
    }
  }, [ref])

  return useCallback((index) => glanceRef.current?.(index), [])
}
