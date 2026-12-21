// Zoom of the open photo: two fingers pinch it (and move it), one finger moves a zoomed photo, a double tap zooms in and out, the mouse wheel and a touchpad pinch zoom on a computer, a touchpad swipe sideways turns the photos of an album.
// A tap on a photo that is not zoomed closes the viewer; the state is reset each time a photo is opened or closed.
const MAX = 5;
const DOUBLE = 2.5;

// swipe(step): a horizontal swipe on a photo that is not zoomed goes to the next (1) or the previous (-1) photo of an album.
export function wireZoom(viewer, close, swipe = () => {}) {
  let s = 1, tx = 0, ty = 0;
  const pointers = new Map();
  let pinch = null; // { dist, s, tx, ty, cx, cy } at the start of a pinch
  let down = null; // { x, y, t, moved } of a single finger/button
  let lastTap = 0;
  let many = false; // two fingers were put on a video: the touch does nothing till all are up
  let onVideo = null; // { id, x, y } of a finger or button put down on a video (only a swipe sideways is taken from it)
  // A video (and its small picture while it loads) is not zoomed.
  const isVideo = () => viewer.dataset.kind === 'video';

  const img = () => viewer.querySelector('img');
  const apply = () => {
    viewer.style.setProperty('--s', s);
    viewer.style.setProperty('--tx', tx + 'px');
    viewer.style.setProperty('--ty', ty + 'px');
  };
  const clamp = () => {
    const i = img();
    if (!i || s <= 1) { tx = 0; ty = 0; return; }
    const mx = Math.max(0, (i.offsetWidth * s - viewer.clientWidth) / 2);
    const my = Math.max(0, (i.offsetHeight * s - viewer.clientHeight) / 2);
    tx = Math.min(mx, Math.max(-mx, tx));
    ty = Math.min(my, Math.max(-my, ty));
  };
  // Zooms to the new scale keeping the point under (cx, cy) (relative to the middle of the screen) where it was.
  const zoomAt = (ns, cx, cy) => {
    ns = Math.min(MAX, Math.max(1, ns));
    tx = cx - ((cx - tx) * ns) / s;
    ty = cy - ((cy - ty) * ns) / s;
    s = ns;
    clamp();
    apply();
  };
  const mid = (e) => ({ x: e.clientX - viewer.clientWidth / 2, y: e.clientY - viewer.clientHeight / 2 });
  const two = () => { const [a, b] = [...pointers.values()]; return { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, cx: (a.x + b.x) / 2 - viewer.clientWidth / 2, cy: (a.y + b.y) / 2 - viewer.clientHeight / 2 }; };

  viewer.addEventListener('pointerdown', (e) => {
    // The viewer's buttons (close, previous, next) get their own click.
    if (e.target.closest('button')) return;
    // On a video only a swipe sideways counts (to the next or previous one of an album): a tap is the video's own (play, pause),
    // and the bar of its controls at the bottom (the time line, the volume) is left to it entirely.
    const vid = e.target.closest('video');
    // A second finger on a video (a pinch there) makes the whole touch nothing: no swipe, no tap, until all fingers are up.
    if (isVideo() && (onVideo || pointers.size)) { many = true; onVideo = null; down = null; }
    if (vid) {
      if (many) return;
      const r = vid.getBoundingClientRect();
      if (e.clientY > r.bottom - 56) return;
      onVideo = { id: e.pointerId, x: e.clientX, y: e.clientY };
      return;
    }
    if (many) { pointers.set(e.pointerId, { x: e.clientX, y: e.clientY }); return; }
    try { viewer.setPointerCapture(e.pointerId); } catch {}
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2 && !isVideo()) { const p = two(); pinch = { dist: p.dist, s, tx, ty, cx: p.cx, cy: p.cy }; down = null; }
    else if (pointers.size === 1) down = { x: e.clientX, y: e.clientY, t: Date.now(), moved: false, tx, ty };
  });
  viewer.addEventListener('pointermove', (e) => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    p.x = e.clientX;
    p.y = e.clientY;
    if (pinch && pointers.size === 2) {
      const q = two();
      s = Math.min(MAX, Math.max(1, (pinch.s * q.dist) / pinch.dist));
      // The photo follows the middle between the fingers.
      tx = q.cx - ((pinch.cx - pinch.tx) * s) / pinch.s;
      ty = q.cy - ((pinch.cy - pinch.ty) * s) / pinch.s;
      clamp();
      apply();
    } else if (down) {
      if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 10) down.moved = true;
      if (s > 1 && down.moved) { tx += dx; ty += dy; clamp(); apply(); }
    }
  });
  const up = (e) => {
    if (many) {
      pointers.delete(e.pointerId);
      if (!pointers.size) many = false;
      return;
    }
    if (onVideo && onVideo.id === e.pointerId) {
      const dx = e.clientX - onVideo.x;
      const dy = e.clientY - onVideo.y;
      onVideo = null;
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy)) swipe(dx < 0 ? 1 : -1);
      return;
    }
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    if (pinch) {
      if (pointers.size < 2) pinch = null;
      if (s < 1.05) { s = 1; clamp(); apply(); }
      down = null;
      return;
    }
    const d = down;
    down = null;
    // A phone may send no moves during a swipe: where the finger went down and came up decides too, so a swipe is never taken for a tap
    // (two of them for a double tap that zooms).
    if (d && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 10) d.moved = true;
    if (d && d.moved && s === 1) {
      const dx = e.clientX - d.x;
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(e.clientY - d.y)) swipe(dx < 0 ? 1 : -1);
      return;
    }
    if (!d || d.moved || Date.now() - d.t > 400) return;
    // A tap: a second one soon after zooms in and out, a single one closes the photo that is not zoomed.
    const now = Date.now();
    if (now - lastTap < 300 && !isVideo()) {
      lastTap = 0;
      const c = mid(e);
      if (s > 1) { s = 1; tx = 0; ty = 0; apply(); } else zoomAt(DOUBLE, c.x, c.y);
      return;
    }
    lastTap = now;
    if (s === 1) setTimeout(() => { if (lastTap === now && s === 1 && !viewer.hidden) { lastTap = 0; close(); } }, 300);
  };
  viewer.addEventListener('pointerup', up);
  viewer.addEventListener('pointercancel', (e) => { onVideo = null; pointers.delete(e.pointerId); if (!pointers.size) many = false; pinch = null; down = null; });
  // A two-finger swipe sideways on a touchpad comes as wheel events with deltaX: it goes to the next photo, once per gesture
  // (the sum of one gesture over 80 px; a pause of 300 ms ends the gesture). A pinch on a touchpad (ctrlKey) and the wheel up and down zoom.
  let side = 0;
  let sideAt = 0;
  let sideDone = false;
  viewer.addEventListener('wheel', (e) => {
    e.preventDefault();
    // A video is not zoomed (and a touchpad pinch on it does not zoom the page either); a swipe sideways still turns the album.
    if (isVideo() && (e.ctrlKey || Math.abs(e.deltaY) >= Math.abs(e.deltaX))) return;
    if (!e.ctrlKey && Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      const now = Date.now();
      if (now - sideAt > 300) { side = 0; sideDone = false; }
      sideAt = now;
      if (s > 1) { tx -= e.deltaX; clamp(); apply(); return; }
      side += e.deltaX;
      if (!sideDone && Math.abs(side) > 80) { sideDone = true; swipe(side > 0 ? 1 : -1); }
      return;
    }
    // A sideways gesture that ends with a little up or down is not taken for zoom.
    if (!e.ctrlKey && Date.now() - sideAt < 300) return;
    const c = mid(e);
    zoomAt(s * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002)), c.x, c.y);
  }, { passive: false });

  return () => { s = 1; tx = 0; ty = 0; pointers.clear(); pinch = null; down = null; onVideo = null; many = false; lastTap = 0; apply(); };
}
