// Draws Telegram custom emoji and stickers (static webp, animated tgs, video webm) into elements with class "ce".
// Animations run only while visible, to keep long chats light.
// The animation player is a separate file, not part of the app's main file. It is loaded a few seconds after the feed is first
// shown (or at the first animated emoji): an app left open across an update would not find this version's file on the site later.
let lottiePromise = null;
const lottieLib = () => (lottiePromise ||= import('lottie-web/build/player/esm/lottie_light.min.js').then((m) => m.default)
  .catch((e) => { lottiePromise = null; throw e; }));
let preloadAsked = false;
function preloadLottie() {
  if (preloadAsked) return;
  preloadAsked = true;
  setTimeout(() => lottieLib().catch(() => {}), 3000);
}
import * as tg from './telegram.js';

const docs = new Map(); // document id -> Document
const waiting = new Map(); // document id -> [elements]
const loads = new Map(); // document id -> Promise<{ type, url?, json? }>
let flushTimer = null;
const live = new Set(); // elements that hold an animation or a video

// Re-renders drop elements without telling us, so their animations are stopped and freed here.
function sweep() {
  for (const el of live) {
    if (el.isConnected) continue;
    live.delete(el);
    observerOf(el).unobserve(el);
    el._anim?.destroy();
    el._anim = null;
    if (el._video) { el._video.pause(); el._video.removeAttribute('src'); el._video.load(); el._video = null; }
  }
}
setInterval(sweep, 3000);

// An element with data-still lives in the emoji panel (hundreds of them): it animates only while it is on the screen
// and is released when scrolled away, so the phone holds a few dozen animations at a time.
function release(el) {
  el._anim?.destroy();
  el._anim = null;
  if (el._video) { el._video.pause(); el._video.removeAttribute('src'); el._video.load(); el._video = null; }
  live.delete(el);
  el.textContent = '';
  el._started = false;
}

function onSight(entries) {
  for (const e of entries) {
    const el = e.target;
    if (e.isIntersecting) {
      if (!el._started) { el._started = true; request(el); } else play(el, true);
    } else if (el.dataset.still) release(el);
    else play(el, false);
  }
}
// The feed preloads 200px around the screen; the panel only 50px (it holds hundreds of elements).
const feedObserver = new IntersectionObserver(onSight, { rootMargin: '200px' });
const panelObserver = new IntersectionObserver(onSight, { rootMargin: '50px' });
const observerOf = (el) => (el.dataset.still ? panelObserver : feedObserver);

export function addDocs(list) {
  for (const d of list) docs.set(d.id.toString(), d);
}

export function altOf(doc) {
  return doc.attributes?.find((a) => a.className === 'DocumentAttributeCustomEmoji' || a.className === 'DocumentAttributeSticker')?.alt || '🙂';
}

export const hasDoc = (id) => docs.has(id);

export function altOfId(id) {
  return docs.has(id) ? altOf(docs.get(id)) : '🙂';
}

export function hydrate(root) {
  preloadLottie();
  sweep();
  root.querySelectorAll('.ce:not([data-h])').forEach((el) => {
    el.dataset.h = '1';
    observerOf(el).observe(el);
  });
}

function request(el) {
  const id = el.dataset.ce;
  if (docs.has(id)) { draw(el, docs.get(id)); return; }
  if (!waiting.has(id)) waiting.set(id, []);
  waiting.get(id).push(el);
  clearTimeout(flushTimer);
  flushTimer = setTimeout(flush, 60);
}

// Documents are requested in batches, never one by one.
async function flush() {
  const ids = [...waiting.keys()];
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    try { addDocs(await tg.getCustomEmojiDocs(chunk)); } catch {}
    for (const id of chunk) {
      const els = waiting.get(id) || [];
      waiting.delete(id);
      if (docs.has(id)) els.forEach((el) => draw(el, docs.get(id)));
    }
  }
}

async function gunzipJson(buf) {
  const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
  return JSON.parse(await new Response(stream).text());
}

function load(doc) {
  const id = doc.id.toString();
  if (!loads.has(id)) {
    loads.set(id, (async () => {
      const buf = await tg.downloadDocument(doc);
      if (doc.mimeType === 'application/x-tgsticker') return { type: 'lottie', json: await gunzipJson(buf) };
      const url = URL.createObjectURL(new Blob([buf], { type: doc.mimeType }));
      return { type: doc.mimeType.startsWith('video/') ? 'video' : 'img', url };
    })().catch(() => { loads.delete(id); return null; }));
  }
  return loads.get(id);
}

export async function draw(el, doc) {
  const data = await load(doc);
  const lottie = data?.type === 'lottie' ? await lottieLib().catch(() => null) : null;
  if (!data || (data.type === 'lottie' && !lottie) || !el.isConnected || !el._started || el._anim || el._video) return;
  el.textContent = '';
  if (data.type === 'lottie') {
    // lottie mutates its input, so every instance gets its own copy.
    el._anim = lottie.loadAnimation({ container: el, renderer: 'svg', loop: true, autoplay: true, animationData: structuredClone(data.json) });
    live.add(el);
  } else if (data.type === 'video') {
    const v = document.createElement('video');
    Object.assign(v, { src: data.url, muted: true, loop: true, autoplay: true, playsInline: true });
    el.appendChild(v);
    el._video = v;
    live.add(el);
  } else {
    const img = new Image();
    img.src = data.url;
    img.alt = el.dataset.alt || '';
    el.appendChild(img);
  }
}

function play(el, on) {
  if (el._anim) on ? el._anim.play() : el._anim.pause();
  if (el._video) on ? el._video.play().catch(() => {}) : el._video.pause();
}
