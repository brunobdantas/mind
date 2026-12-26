import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, handle_file } from '@gradio/client';
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';
import { initializeApp as initializeAdminApp, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const firebaseConfigPath = path.join(__dirname, 'firebase-applet-config.json');
const firebaseConfig = JSON.parse(fs.readFileSync(firebaseConfigPath, 'utf8'));

const adminApp =
  getApps().length > 0
    ? getApps()[0]
    : initializeAdminApp({ projectId: firebaseConfig.projectId });

const adminAuth = getAuth(adminApp);
const adminDb = getFirestore(adminApp, firebaseConfig.firestoreDatabaseId);

const app = express();
app.use(express.json({ limit: '24mb' }));

async function verifyIdTokenMiddleware(req, res, next) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Token de autenticação ausente.' });
  }
  const idToken = authHeader.slice(7).trim();
  if (!idToken) {
    return res.status(401).json({ error: 'Token de autenticação inválido.' });
  }
  try {
    const decoded = await adminAuth.verifyIdToken(idToken);
    req.user = decoded;
    return next();
  } catch (err) {
    console.error('Auth verification error:', err?.message || err);
    return res.status(401).json({ error: 'Sessão inválida ou expirada. Faça login novamente.' });
  }
}

function createRateLimiter({ windowMs, maxRequests, keyFn, message }) {
  const buckets = new Map();

  // Periodic cleanup to avoid unbounded memory growth
  const cleanupTimer = setInterval(() => {
    const cutoff = Date.now() - windowMs;
    for (const [key, timestamps] of buckets.entries()) {
      const fresh = timestamps.filter((t) => t > cutoff);
      if (fresh.length === 0) {
        buckets.delete(key);
      } else {
        buckets.set(key, fresh);
      }
    }
  }, Math.max(60_000, windowMs));
  cleanupTimer.unref?.();

  return (req, res, next) => {
    const key = keyFn(req);
    const now = Date.now();
    const cutoff = now - windowMs;
    const recent = (buckets.get(key) || []).filter((t) => t > cutoff);

    if (recent.length >= maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      return res.status(429).json({
        ok: false,
        code: 'RATE_LIMITED',
        message:
          message ||
          `Muitas requisições em pouco tempo. Aguarde ${retryAfterSec}s antes de tentar novamente.`,
      });
    }

    recent.push(now);
    buckets.set(key, recent);
    return next();
  };
}

const aiVideoRateLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  maxRequests: 8,
  keyFn: (req) => `uid:${req.user?.uid || req.ip}`,
  message:
    'Limite temporário de gerações atingido (8 clipes a cada 10 minutos). Aguarde alguns instantes e tente novamente.',
});

const composeSceneRateLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  maxRequests: 10,
  keyFn: (req) => `uid:${req.user?.uid || req.ip}`,
  message:
    'Limite temporário de composições de cena atingido (10 a cada 10 minutos). Aguarde alguns instantes.',
});

const referenceSearchRateLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  maxRequests: 30,
  keyFn: (req) => `ip:${req.headers['x-forwarded-for']?.toString().split(',')[0]?.trim() || req.ip}`,
  message: 'Muitas buscas em pouco tempo. Aguarde alguns segundos e tente novamente.',
});

function dataUrlToBlob(dataUrl) {
  const match = String(dataUrl).match(/^data:([^;]+);base64,(.+)$/);
  if (!match) {
    throw new Error('Formato de imagem inválido.');
  }
  const mime = match[1];
  const buffer = Buffer.from(match[2], 'base64');
  return new Blob([buffer], { type: mime });
}

function getLtxDimensions(aspectRatio) {
  switch (aspectRatio) {
    case '9:16':
      return { width: 512, height: 896 };
    case '1:1':
      return { width: 640, height: 640 };
    case '16:9':
    default:
      return { width: 896, height: 512 };
  }
}

function extractVideoUrlFromGradio(data) {
  if (!Array.isArray(data)) return null;
  for (const item of data) {
    if (!item) continue;
    if (typeof item === 'string' && /^https?:\/\//.test(item)) return item;
    if (typeof item === 'object') {
      if (item.video && typeof item.video === 'object' && item.video.url) {
        return item.video.url;
      }
      if (typeof item.url === 'string' && /^https?:\/\//.test(item.url)) {
        return item.url;
      }
      if (typeof item.video === 'string' && /^https?:\/\//.test(item.video)) {
        return item.video;
      }
    }
  }
  return null;
}

async function fetchVideoAsDataUrl(videoUrl, hfToken) {
  const headers = hfToken ? { Authorization: `Bearer ${hfToken}` } : {};
  const resp = await fetch(videoUrl, { headers });
  if (!resp.ok) {
    throw new Error(`Falha ao baixar o vídeo gerado (${resp.status}).`);
  }
  const contentType = resp.headers.get('content-type') || 'video/mp4';
  const arrayBuf = await resp.arrayBuffer();
  const base64 = Buffer.from(arrayBuf).toString('base64');
  return `data:${contentType.split(';')[0]};base64,${base64}`;
}

function formatZeroGpuError(err, modelLabel) {
  const raw = err?.message || err?.title || String(err || '');
  const lower = raw.toLowerCase();

  if (lower.includes('zerogpu') || lower.includes('quota') || lower.includes('limit')) {
    const quotaMatch = raw.match(/\([^)]*requested[^)]*\)|Try again in [0-9:]+/gi);
    const extra = quotaMatch ? ` (${quotaMatch.join(' · ')})` : '';
    return {
      code: 'ZEROGPU_QUOTA',
      message: `Cota gratuita de GPU (ZeroGPU) insuficiente para esta chamada${extra}. Use um token gratuito do Hugging Face (tipo Read) com cota disponível ou aguarde a renovação diária.`,
      detail: raw.slice(0, 300),
    };
  }
  if (lower.includes('401') || lower.includes('unauthorized') || lower.includes('invalid token')) {
    return {
      code: 'INVALID_TOKEN',
      message:
        'O token do Hugging Face informado parece inválido. Gere um token gratuito do tipo "Read" em huggingface.co/settings/tokens e tente novamente.',
      detail: raw.slice(0, 300),
    };
  }
  return {
    code: 'SPACE_ERROR',
    message: `O Space gratuito ${modelLabel} retornou um erro ou está temporariamente sobrecarregado. Tente trocar entre LTX-2.5 e Wan 2.2 ou tentar novamente em instantes.`,
    detail: raw.slice(0, 300),
  };
}

function extractImageUrlFromGradio(data) {
  if (!Array.isArray(data)) return null;
  for (const item of data) {
    if (!item) continue;
    if (typeof item === 'string' && /^https?:\/\//.test(item)) return item;
    if (typeof item === 'object') {
      if (typeof item.url === 'string' && /^https?:\/\//.test(item.url)) {
        return item.url;
      }
      if (item.image && typeof item.image === 'object' && item.image.url) {
        return item.image.url;
      }
    }
  }
  return null;
}

async function fetchMediaAsDataUrl(mediaUrl, hfToken, fallbackMime = 'image/jpeg') {
  const headers = hfToken ? { Authorization: `Bearer ${hfToken}` } : {};
  const resp = await fetch(mediaUrl, { headers });
  if (!resp.ok) {
    throw new Error(`Falha ao baixar mídia gerada (${resp.status}).`);
  }
  const contentType = (resp.headers.get('content-type') || fallbackMime).split(';')[0];
  const arrayBuf = await resp.arrayBuffer();
  const base64 = Buffer.from(arrayBuf).toString('base64');
  return `data:${contentType};base64,${base64}`;
}

function extractYouTubeId(input) {
  const str = String(input || '').trim();
  const match = str.match(
    /(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/
  );
  return match ? match[1] : null;
}

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, database: firebaseConfig.firestoreDatabaseId });
});

const ALLOWED_PT_VOICES = new Set([
  'pt-BR-AntonioNeural',
  'pt-BR-FabioNeural',
  'pt-BR-FranciscaNeural',
  'pt-BR-ThalitaMultilingualNeural',
]);

async function synthesizePortugueseSpeech(text, voice = 'pt-BR-AntonioNeural') {
  const cleanText = String(text || '').trim().slice(0, 600);
  if (cleanText.length < 2) {
    throw new Error('Digite um texto com pelo menos 2 caracteres para a voz.');
  }
  const safeVoice = ALLOWED_PT_VOICES.has(voice) ? voice : 'pt-BR-AntonioNeural';

  try {
    const tts = new MsEdgeTTS();
    await tts.setMetadata(safeVoice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
    const { audioStream } = tts.toStream(cleanText);
    const chunks = [];
    for await (const chunk of audioStream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const buf = Buffer.concat(chunks);
    if (buf.length > 500) {
      return { buffer: buf, mimeType: 'audio/mpeg', voice: safeVoice, provider: 'edge-neural' };
    }
  } catch (err) {
    console.warn('Edge TTS failed, falling back to Google TTS:', err?.message || err);
  }

  // Fallback: chunked Google Translate TTS (max ~180 chars per request)
  const parts = cleanText.match(/.{1,180}(?:\s|$)/g) || [cleanText.slice(0, 180)];
  const mp3Buffers = [];
  for (const part of parts.slice(0, 4)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const url = `https://translate.google.com/translate_tts?ie=UTF-8&tl=pt-BR&client=tw-ob&q=${encodeURIComponent(trimmed)}`;
    const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
    if (!r.ok) {
      throw new Error(`Falha ao gerar áudio em português (${r.status}).`);
    }
    mp3Buffers.push(Buffer.from(await r.arrayBuffer()));
  }
  const fallbackBuf = Buffer.concat(mp3Buffers);
  if (fallbackBuf.length < 100) {
    throw new Error('Não foi possível sintetizar a voz em português agora.');
  }
  return { buffer: fallbackBuf, mimeType: 'audio/mpeg', voice: 'google-pt-br', provider: 'google-tts' };
}

app.post('/api/tts-preview', verifyIdTokenMiddleware, referenceSearchRateLimiter, async (req, res) => {
  const { text = '', voice = 'pt-BR-AntonioNeural' } = req.body || {};
  try {
    const audio = await synthesizePortugueseSpeech(text, voice);
    const audioDataUrl = `data:${audio.mimeType};base64,${audio.buffer.toString('base64')}`;
    return res.json({
      ok: true,
      audioDataUrl,
      voice: audio.voice,
      provider: audio.provider,
    });
  } catch (err) {
    return res.status(400).json({
      ok: false,
      error: err?.message || 'Não foi possível gerar a prévia de voz.',
    });
  }
});

app.get('/api/search-scene-references', referenceSearchRateLimiter, async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 2) {
    return res.status(400).json({ ok: false, error: 'Digite um termo ou cole um link do YouTube.' });
  }

  try {
    const ytId = extractYouTubeId(q);
    if (ytId) {
      let title = 'Referência do YouTube';
      try {
        const oembed = await fetch(
          `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${ytId}`)}&format=json`
        );
        if (oembed.ok) {
          const meta = await oembed.json();
          if (meta?.title) title = meta.title;
        }
      } catch {
        // ignore oembed failure
      }
      return res.json({
        ok: true,
        items: [
          {
            id: `yt-${ytId}`,
            title,
            thumbUrl: `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`,
            source: 'YouTube',
          },
        ],
      });
    }

    // Primary keyword search: Openverse official public API (no key required)
    try {
      const ovResp = await fetch(
        `https://api.openverse.org/v1/images/?q=${encodeURIComponent(q)}&page_size=6`,
        { headers: { 'User-Agent': 'MindVideoApp/1.0 (https://mind-video.cloud.run)' } }
      );
      if (ovResp.ok) {
        const ovData = await ovResp.json();
        const ovItems = (ovData?.results || [])
          .filter((r) => typeof r?.thumbnail === 'string' && /^https:\/\/api\.openverse\.org\/v1\/images\/.+\/thumb\/?$/i.test(r.thumbnail))
          .slice(0, 6)
          .map((r) => ({
            id: `ov-${r.id}`,
            title: String(r.title || q).slice(0, 80),
            thumbUrl: r.thumbnail,
            source: 'Openverse',
          }));
        if (ovItems.length > 0) {
          return res.json({ ok: true, items: ovItems });
        }
      }
    } catch {
      // fall through to Wikimedia Commons
    }

    const wikiUrl = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(
      q
    )}&gsrnamespace=6&gsrlimit=8&prop=imageinfo&iiprop=url&iiurlwidth=640&format=json&origin=*`;

    const wikiResp = await fetch(wikiUrl, {
      headers: { 'User-Agent': 'MindVideoApp/1.0 (https://mind-video.cloud.run)' },
    });
    if (!wikiResp.ok) {
      return res.json({ ok: true, items: [] });
    }
    const wikiData = await wikiResp.json();
    const pages = Object.values(wikiData?.query?.pages || {});
    const items = pages
      .map((p) => {
        const info = Array.isArray(p.imageinfo) ? p.imageinfo[0] : null;
        const thumbUrl = info?.thumburl || info?.url || '';
        if (!thumbUrl || !/^https:\/\/upload\.wikimedia\.org\//.test(thumbUrl)) return null;
        if (!/\.(jpe?g|png|webp)(\?|$)/i.test(thumbUrl)) return null;
        return {
          id: String(p.pageid),
          title: String(p.title || '').replace(/^File:/, '').replace(/\.[^.]+$/, ''),
          thumbUrl,
          source: 'Wikimedia Commons',
        };
      })
      .filter(Boolean)
      .slice(0, 6);

    return res.json({ ok: true, items });
  } catch (err) {
    console.error('Reference search error:', err?.message || err);
    return res.status(200).json({ ok: false, items: [], error: 'Falha ao buscar referências agora.' });
  }
});

app.post('/api/fetch-reference-image', referenceSearchRateLimiter, async (req, res) => {
  const url = String(req.body?.url || '').trim();
  const allowed =
    /^https:\/\/i\.ytimg\.com\/vi\/[a-zA-Z0-9_-]{11}\/[a-z0-9_]+\.jpg$/i.test(url) ||
    /^https:\/\/api\.openverse\.org\/v1\/images\/[a-zA-Z0-9-]+\/thumb\/?$/i.test(url) ||
    /^https:\/\/upload\.wikimedia\.org\/wikipedia\/commons\/.+$/i.test(url);

  if (!allowed) {
    return res.status(400).json({ ok: false, error: 'URL de referência não permitida.' });
  }

  try {
    const dataUrl = await fetchMediaAsDataUrl(url, '', 'image/jpeg');
    return res.json({ ok: true, dataUrl });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err?.message || 'Erro ao carregar imagem.' });
  }
});

app.post('/api/compose-scene', verifyIdTokenMiddleware, composeSceneRateLimiter, async (req, res) => {
  const { prompt = '', imageDataUrl = '', hfToken = '' } = req.body || {};

  if (!prompt || typeof prompt !== 'string' || prompt.trim().length < 3) {
    return res.status(400).json({ ok: false, error: 'Informe um prompt para compor a cena.' });
  }
  if (!imageDataUrl || typeof imageDataUrl !== 'string' || !imageDataUrl.startsWith('data:image/')) {
    return res.status(400).json({ ok: false, error: 'Envie uma foto válida da pessoa.' });
  }

  const userToken = typeof hfToken === 'string' ? hfToken.trim() : '';
  const storedCfg = userToken ? null : await getStoredGpuConfig();
  const cleanToken = userToken || storedCfg?.hfToken || '';
  const clientOpts = cleanToken ? { token: cleanToken } : undefined;
  const imageBlob = dataUrlToBlob(imageDataUrl);

  // Use only the opening scene (first paragraph) for Frame 1 so the image model
  // does not mix opening and ending gestures (preventing extra limbs/artifacts).
  const openingScene =
    prompt
      .trim()
      .split(/\n{2,}/)[0]
      .trim()
      .slice(0, 900) || prompt.trim().slice(0, 900);

  const scenePrompt = `Place the exact person from the input photo (preserving their exact face, features, hair, age, and clothing) naturally into this single opening scene, realistic human anatomy, natural hands, cinematic studio lighting, widescreen camera framing: ${openingScene}`;

  // Primary: Qwen-Image-Edit-Fast (lowest ZeroGPU quota reservation, fast 8-step)
  try {
    const client = await Client.connect('multimodalart/Qwen-Image-Edit-Fast', clientOpts);
    const result = await client.predict('/infer', {
      image: handle_file(imageBlob),
      prompt: scenePrompt,
      seed: Math.floor(Math.random() * 1000000),
      randomize_seed: true,
      true_guidance_scale: 1,
      num_inference_steps: 8,
      rewrite_prompt: true,
    });

    const imgUrl = extractImageUrlFromGradio(result?.data);
    if (!imgUrl) throw new Error('Qwen-Image-Edit-Fast não retornou imagem.');
    const sceneImageDataUrl = await fetchMediaAsDataUrl(imgUrl, cleanToken, 'image/png');
    return res.json({
      ok: true,
      modelId: 'Qwen-Image-Edit Fast',
      sceneImageDataUrl,
    });
  } catch (primaryErr) {
    const formatted = formatZeroGpuError(primaryErr, 'Qwen-Image-Edit-Fast');
    if (formatted.code === 'ZEROGPU_QUOTA' || formatted.code === 'INVALID_TOKEN') {
      return res.status(200).json({ ok: false, modelId: 'Qwen-Image-Edit Fast', ...formatted });
    }

    // Backup: FLUX.1-Kontext-Dev
    try {
      const fluxClient = await Client.connect('black-forest-labs/FLUX.1-Kontext-Dev', clientOpts);
      const fluxRes = await fluxClient.predict('/infer', {
        input_image: handle_file(imageBlob),
        prompt: scenePrompt,
        seed: Math.floor(Math.random() * 1000000),
        randomize_seed: true,
        guidance_scale: 2.5,
        steps: 24,
      });

      const fluxUrl = extractImageUrlFromGradio(fluxRes?.data);
      if (fluxUrl) {
        const sceneImageDataUrl = await fetchMediaAsDataUrl(fluxUrl, cleanToken, 'image/png');
        return res.json({
          ok: true,
          modelId: 'FLUX.1 Kontext',
          sceneImageDataUrl,
        });
      }
    } catch (backupErr) {
      const backupFormatted = formatZeroGpuError(backupErr, 'FLUX.1-Kontext-Dev');
      return res.status(200).json({ ok: false, modelId: 'FLUX.1 Kontext', ...backupFormatted });
    }

    return res.status(200).json({ ok: false, modelId: 'Qwen-Image-Edit Fast', ...formatted });
  }
});

const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'brunobdantas@gmail.com').trim().toLowerCase();
const GPU_CONFIG_COLLECTION = 'app_config';
const GPU_CONFIG_DOC_ID = 'gpu_backend';
const COLAB_GENERATE_TIMEOUT_MS = 285_000;

async function enhancePromptForRealism(rawPrompt) {
  const clean = String(rawPrompt || '').trim().slice(0, 1500);
  if (!clean) return clean;

  let englishPrompt = clean;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const resp = await fetch(
      `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=en&dt=t&q=${encodeURIComponent(clean)}`,
      { signal: controller.signal }
    );
    clearTimeout(timer);
    if (resp.ok) {
      const data = await resp.json();
      if (Array.isArray(data?.[0])) {
        const translated = data[0]
          .map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
          .join('')
          .trim();
        if (translated.length >= 3) {
          englishPrompt = translated;
        }
      }
    }
  } catch {
    // Fallback gracefully to original prompt if translation endpoint is unavailable
  }

  const realismSuffix =
    'Photorealistic live-action footage, natural human skin texture and realistic anatomy, smooth fluid cinematic motion, consistent natural lighting, sharp focus, 24fps cinema camera.';
  if (/photorealistic|live-action/i.test(englishPrompt)) {
    return englishPrompt.slice(0, 1800);
  }
  return `${englishPrompt}. ${realismSuffix}`.slice(0, 1800);
}

function verifyAdminMiddleware(req, res, next) {
  return verifyIdTokenMiddleware(req, res, () => {
    const email = String(req.user?.email || '').trim().toLowerCase();
    if (email !== ADMIN_EMAIL || req.user?.email_verified !== true) {
      return res.status(403).json({ ok: false, error: 'Acesso restrito ao administrador.' });
    }
    return next();
  });
}

async function getStoredGpuConfig() {
  try {
    const snap = await adminDb.collection(GPU_CONFIG_COLLECTION).doc(GPU_CONFIG_DOC_ID).get();
    if (!snap.exists) {
      return {
        colabUrl: '',
        colabSecret: '',
        gpuLabel: '',
        hfToken: '',
        hfAccount: '',
        updatedAt: '',
      };
    }
    const data = snap.data() || {};
    return {
      colabUrl: typeof data.colabUrl === 'string' ? data.colabUrl : '',
      colabSecret: typeof data.colabSecret === 'string' ? data.colabSecret : '',
      gpuLabel: typeof data.gpuLabel === 'string' ? data.gpuLabel : '',
      hfToken: typeof data.hfToken === 'string' ? data.hfToken : '',
      hfAccount: typeof data.hfAccount === 'string' ? data.hfAccount : '',
      updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : '',
    };
  } catch (err) {
    console.error('Failed reading GPU config:', err?.message || err);
    return {
      colabUrl: '',
      colabSecret: '',
      gpuLabel: '',
      hfToken: '',
      hfAccount: '',
      updatedAt: '',
    };
  }
}

function isAllowedColabUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return (
      host.endsWith('.trycloudflare.com') ||
      host.endsWith('.ngrok-free.app') ||
      host.endsWith('.ngrok.io')
    );
  } catch {
    return false;
  }
}

app.get('/api/colab-notebook', (_req, res) => {
  const nbPath = path.join(__dirname, 'mind-colab-gpu.ipynb');
  res.download(nbPath, 'mind-colab-gpu.ipynb');
});

// Public status (never leaks the Colab URL, worker secret, or HF token)
app.get('/api/gpu-status', async (_req, res) => {
  const cfg = await getStoredGpuConfig();
  return res.json({
    ok: true,
    configured: Boolean(cfg.colabUrl && isAllowedColabUrl(cfg.colabUrl)),
    gpuLabel: cfg.gpuLabel || '',
    hfConfigured: Boolean(cfg.hfToken),
    hfAccount: cfg.hfAccount || '',
    updatedAt: cfg.updatedAt || '',
  });
});

app.get('/api/admin/gpu-config', verifyAdminMiddleware, async (_req, res) => {
  const cfg = await getStoredGpuConfig();
  return res.json({
    ok: true,
    colabUrl: cfg.colabUrl,
    hasWorkerSecret: Boolean(cfg.colabSecret),
    gpuLabel: cfg.gpuLabel,
    hasHfToken: Boolean(cfg.hfToken),
    hfAccount: cfg.hfAccount,
    updatedAt: cfg.updatedAt,
  });
});

app.post('/api/admin/hf-token', verifyAdminMiddleware, async (req, res) => {
  const rawToken = typeof req.body?.hfToken === 'string' ? req.body.hfToken.trim() : '';
  const nowIso = new Date().toISOString();

  if (!rawToken) {
    await adminDb
      .collection(GPU_CONFIG_COLLECTION)
      .doc(GPU_CONFIG_DOC_ID)
      .set(
        {
          hfToken: '',
          hfAccount: '',
          updatedAt: nowIso,
          updatedBy: req.user.email,
        },
        { merge: true }
      );
    return res.json({ ok: true, hasHfToken: false, hfAccount: '', updatedAt: nowIso });
  }

  let hfAccount = '';
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const resp = await fetch('https://huggingface.co/api/whoami-v2', {
      headers: { Authorization: `Bearer ${rawToken}` },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!resp.ok) {
      return res.status(200).json({
        ok: false,
        error:
          'Token do Hugging Face inválido. Gere um token gratuito do tipo "Read" em huggingface.co/settings/tokens.',
      });
    }
    const info = await resp.json();
    hfAccount = String(info?.name || info?.fullname || 'Hugging Face').slice(0, 80);
  } catch (err) {
    return res.status(200).json({
      ok: false,
      error: 'Não foi possível validar o token no Hugging Face agora. Tente novamente.',
      detail: err?.message || String(err),
    });
  }

  await adminDb
    .collection(GPU_CONFIG_COLLECTION)
    .doc(GPU_CONFIG_DOC_ID)
    .set(
      {
        hfToken: rawToken,
        hfAccount,
        updatedAt: nowIso,
        updatedBy: req.user.email,
      },
      { merge: true }
    );

  return res.json({ ok: true, hasHfToken: true, hfAccount, updatedAt: nowIso });
});

app.post('/api/admin/gpu-config', verifyAdminMiddleware, async (req, res) => {
  const rawUrl = String(req.body?.colabUrl || '').trim().replace(/\/+$/, '');
  const rawSecret = typeof req.body?.colabSecret === 'string' ? req.body.colabSecret.trim() : '';
  const clearSecret = req.body?.clearSecret === true;
  const nowIso = new Date().toISOString();

  if (!rawUrl) {
    await adminDb
      .collection(GPU_CONFIG_COLLECTION)
      .doc(GPU_CONFIG_DOC_ID)
      .set(
        {
          colabUrl: '',
          colabSecret: '',
          gpuLabel: '',
          updatedAt: nowIso,
          updatedBy: req.user.email,
        },
        { merge: true }
      );
    return res.json({
      ok: true,
      colabUrl: '',
      hasWorkerSecret: false,
      gpuLabel: '',
      updatedAt: nowIso,
    });
  }

  if (!isAllowedColabUrl(rawUrl)) {
    return res.status(400).json({
      ok: false,
      error: 'URL inválida. Cole o link https://...trycloudflare.com (ou ngrok) gerado no Colab.',
    });
  }

  const existing = await getStoredGpuConfig();
  const effectiveSecret = clearSecret ? '' : rawSecret || existing.colabSecret || '';

  let gpuLabel = 'GPU Conectada';
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    const headers = effectiveSecret ? { 'X-Mind-Worker-Key': effectiveSecret } : {};
    const resp = await fetch(`${rawUrl}/health`, { headers, signal: controller.signal });
    clearTimeout(timer);
    if (resp.status === 401 || resp.status === 403) {
      return res.status(200).json({
        ok: false,
        error:
          'Chave do Worker Colab inválida ou ausente. Copie a Chave Secreta exibida na Célula 3 do notebook e cole no campo correspondente.',
      });
    }
    if (!resp.ok) {
      return res.status(200).json({
        ok: false,
        error: `O servidor Colab retornou status ${resp.status}. Verifique se a Célula 3 está rodando.`,
      });
    }
    const health = await resp.json();
    if (!health?.ok) {
      return res.status(200).json({
        ok: false,
        error: 'O servidor Colab respondeu, mas não confirmou prontidão.',
      });
    }
    gpuLabel = health.gpu ? `${health.gpu} (${health.model || 'LTX-Video'})` : 'Colab GPU';
  } catch (err) {
    return res.status(200).json({
      ok: false,
      error: 'Não foi possível conectar ao Colab. Verifique se a Célula 3 está em execução.',
      detail: err?.message || String(err),
    });
  }

  await adminDb
    .collection(GPU_CONFIG_COLLECTION)
    .doc(GPU_CONFIG_DOC_ID)
    .set(
      {
        colabUrl: rawUrl,
        colabSecret: effectiveSecret,
        gpuLabel,
        updatedAt: nowIso,
        updatedBy: req.user.email,
      },
      { merge: true }
    );

  return res.json({
    ok: true,
    colabUrl: rawUrl,
    hasWorkerSecret: Boolean(effectiveSecret),
    gpuLabel,
    updatedAt: nowIso,
  });
});

app.post('/api/colab-health', verifyAdminMiddleware, async (req, res) => {
  const colabUrl = String(req.body?.colabUrl || '').trim().replace(/\/+$/, '');
  const colabSecret = typeof req.body?.colabSecret === 'string' ? req.body.colabSecret.trim() : '';
  if (!isAllowedColabUrl(colabUrl)) {
    return res.status(400).json({
      ok: false,
      error: 'URL inválida. Cole o link https://...trycloudflare.com (ou ngrok) gerado no Colab.',
    });
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    const headers = colabSecret ? { 'X-Mind-Worker-Key': colabSecret } : {};
    const resp = await fetch(`${colabUrl}/health`, { headers, signal: controller.signal });
    clearTimeout(timer);
    if (!resp.ok) {
      return res.status(200).json({ ok: false, error: `Colab retornou status ${resp.status}.` });
    }
    const data = await resp.json();
    return res.json({ ok: Boolean(data?.ok), gpu: data?.gpu || 'GPU', model: data?.model || '' });
  } catch (err) {
    return res.status(200).json({
      ok: false,
      error: 'Não foi possível conectar ao Colab. Verifique se a Célula 3 está rodando.',
      detail: err?.message || String(err),
    });
  }
});

app.post('/api/generate-ai-video', verifyIdTokenMiddleware, aiVideoRateLimiter, async (req, res) => {
  const {
    prompt = '',
    imageDataUrl = '',
    lastImageDataUrl = '',
    engine = 'colab-gpu',
    aspectRatio = '16:9',
    durationSec = 5,
    hfToken = '',
    voice = 'pt-BR-AntonioNeural',
    emotion = 'Happiness',
  } = req.body || {};

  if (!prompt || typeof prompt !== 'string' || prompt.trim().length < 3) {
    return res.status(400).json({ ok: false, error: 'Informe um prompt com pelo menos 3 caracteres.' });
  }
  if (!imageDataUrl || typeof imageDataUrl !== 'string' || !imageDataUrl.startsWith('data:image/')) {
    return res.status(400).json({ ok: false, error: 'Envie ao menos uma foto válida.' });
  }

  const cleanPrompt = prompt.trim().slice(0, 5000);

  if (engine === 'colab-gpu') {
    const stored = await getStoredGpuConfig();
    const targetColabUrl = stored.colabUrl.trim().replace(/\/+$/, '');
    if (!isAllowedColabUrl(targetColabUrl)) {
      return res.status(200).json({
        ok: false,
        code: 'GPU_OFFLINE',
        message:
          'O motor de IA principal está offline no momento. O administrador precisa ativar a GPU no painel Admin (ou você pode usar o modo avançado com token próprio).',
      });
    }
    const enhancedPrompt = await enhancePromptForRealism(cleanPrompt);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (stored.colabSecret) {
        headers['X-Mind-Worker-Key'] = stored.colabSecret;
      }
      const resp = await fetch(`${targetColabUrl}/jobs`, {
        method: 'POST',
        headers,
        signal: controller.signal,
        body: JSON.stringify({
          imageDataUrl,
          prompt: enhancedPrompt,
          aspectRatio,
          durationSec: Math.max(3, Math.min(5, Math.round(Number(durationSec) || 5))),
        }),
      });
      if (resp.status === 404) {
        return res.status(200).json({
          ok: false,
          code: 'COLAB_OUTDATED',
          message:
            'A Célula 3 do Colab está na versão antiga (sem fila assíncrona). Baixe o notebook atualizado no Painel Admin e rode a Célula 3 novamente.',
        });
      }
      const data = await resp.json();
      if (!resp.ok || !data?.ok || !data?.jobId) {
        return res.status(200).json({
          ok: false,
          code: 'COLAB_ERROR',
          message: data?.error || data?.detail || `O motor de GPU retornou status ${resp.status}.`,
        });
      }
      return res.json({
        ok: true,
        asyncJob: true,
        jobId: data.jobId,
        enhancedPrompt,
      });
    } catch (err) {
      return res.status(200).json({
        ok: false,
        code: 'COLAB_UNREACHABLE',
        message:
          'O motor de GPU não respondeu agora. Verifique se a Célula 3 do Colab está em execução.',
        detail: err?.message || String(err),
      });
    } finally {
      clearTimeout(timer);
    }
  }

  const userHfToken = typeof hfToken === 'string' ? hfToken.trim() : '';
  const storedHfCfg = userHfToken ? null : await getStoredGpuConfig();
  const cleanToken = userHfToken || storedHfCfg?.hfToken || '';
  const clientOpts = cleanToken ? { token: cleanToken } : undefined;
  const firstImageBlob = dataUrlToBlob(imageDataUrl);

  if (engine === 'talking-photo') {
    let speech;
    try {
      speech = await synthesizePortugueseSpeech(cleanPrompt, voice);
    } catch (ttsErr) {
      return res.status(200).json({
        ok: false,
        code: 'TTS_ERROR',
        message: ttsErr?.message || 'Não foi possível gerar a voz em português.',
      });
    }

    const audioBlob = new Blob([speech.buffer], { type: speech.mimeType });
    const audioDataUrl = `data:${speech.mimeType};base64,${speech.buffer.toString('base64')}`;
    const allowedEmotions = new Set([
      'Happiness',
      'Neutral',
      'Surprise',
      'Sadness',
      'Anger',
      'None',
    ]);
    const safeEmotion = allowedEmotions.has(emotion) ? emotion : 'Happiness';

    const tryLeapTalk = async () => {
      const client = await Client.connect('hugging-apps/leaptalk-talking-head', clientOpts);
      const result = await client.predict('/generate', {
        portrait_image: handle_file(firstImageBlob),
        speech_audio: handle_file(audioBlob),
        max_seconds: 12,
        num_inference_steps: 1,
        guidance_scale: 1.0,
        seed: Math.floor(Math.random() * 100000),
        auto_crop_face: true,
      });
      const videoUrl = extractVideoUrlFromGradio(result?.data);
      if (!videoUrl) throw new Error('LeapTalk não retornou vídeo.');
      let videoDataUrl = videoUrl;
      try {
        videoDataUrl = await fetchVideoAsDataUrl(videoUrl, cleanToken);
      } catch {
        videoDataUrl = videoUrl;
      }
      return { modelId: 'Foto Falante · LeapTalk HD (PT-BR)', videoDataUrl };
    };

    const tryDitto = async () => {
      const client = await Client.connect('Acuna-personal/ditto-talkinghead', clientOpts);
      const result = await client.predict('/process_talking_head_optimized', {
        audio_file: handle_file(audioBlob),
        source_image: handle_file(firstImageBlob),
        avatar_token: '',
        use_resolution_optimization: true,
        use_inference_cache: true,
        use_parallel_processing: true,
      });
      const videoUrl = extractVideoUrlFromGradio(result?.data);
      if (!videoUrl) throw new Error('Ditto não retornou vídeo.');
      let videoDataUrl = videoUrl;
      try {
        videoDataUrl = await fetchVideoAsDataUrl(videoUrl, cleanToken);
      } catch {
        videoDataUrl = videoUrl;
      }
      return { modelId: 'Foto Falante · Ditto Lip-Sync (PT-BR)', videoDataUrl };
    };

    const tryMoDA = async () => {
      const client = await Client.connect('multimodalart/MoDA-fast-talking-head', clientOpts);
      const result = await client.predict('/generate_motion', {
        source_image_path: handle_file(firstImageBlob),
        driving_audio_path: handle_file(audioBlob),
        emotion_name: safeEmotion,
        cfg_scale: 1.2,
      });
      const videoUrl = extractVideoUrlFromGradio(result?.data);
      if (!videoUrl) throw new Error('MoDA não retornou vídeo.');
      let videoDataUrl = videoUrl;
      try {
        videoDataUrl = await fetchVideoAsDataUrl(videoUrl, cleanToken);
      } catch {
        videoDataUrl = videoUrl;
      }
      return { modelId: 'Foto Falante · MoDA Lip-Sync (PT-BR)', videoDataUrl };
    };

    const trySadTalkerCpu = async () => {
      const client = await Client.connect('John6666/SadTalker', clientOpts);
      const result = await client.predict('/test', {
        source_image: handle_file(firstImageBlob),
        driven_audio: handle_file(audioBlob),
        preprocess: 'crop',
        still_mode: false,
        use_enhancer: false,
        batch_size: 1,
        size: 256,
        pose_style: 0,
        facerender: 'facevid2vid',
        exp_scale: 1,
        use_ref_video: false,
        ref_video: null,
        ref_info: 'pose',
        use_idle_mode: false,
        length_of_audio: 5,
        use_blink: true,
      });
      const videoUrl = extractVideoUrlFromGradio(result?.data);
      if (!videoUrl) throw new Error('SadTalker CPU não retornou vídeo.');
      let videoDataUrl = videoUrl;
      try {
        videoDataUrl = await fetchVideoAsDataUrl(videoUrl, cleanToken);
      } catch {
        videoDataUrl = videoUrl;
      }
      return { modelId: 'Foto Falante · SadTalker CPU (0 GPU · PT-BR)', videoDataUrl };
    };

    let lastLipSyncErr = null;
    for (const attempt of [tryLeapTalk, tryDitto, tryMoDA, trySadTalkerCpu]) {
      try {
        const out = await attempt();
        return res.json({
          ok: true,
          modelId: out.modelId,
          videoDataUrl: out.videoDataUrl,
          audioDataUrl,
        });
      } catch (err) {
        lastLipSyncErr = err;
        const formatted = formatZeroGpuError(err, 'Foto Falante (Lip-Sync)');
        if (formatted.code === 'INVALID_TOKEN') {
          return res.status(200).json({
            ok: false,
            modelId: 'Foto Falante (Lip-Sync)',
            audioDataUrl,
            ...formatted,
          });
        }
        console.error('Talking-photo attempt failed, trying next Space:', err?.message || err);
      }
    }

    const finalFormatted = formatZeroGpuError(lastLipSyncErr, 'Foto Falante (Lip-Sync)');
    return res.status(200).json({
      ok: false,
      modelId: 'Foto Falante (Lip-Sync)',
      audioDataUrl,
      ...finalFormatted,
    });
  }

  const enhancedPromptEn = await enhancePromptForRealism(cleanPrompt);

  if (engine === 'hf-ltx-video') {
    try {
      const { width, height } = getLtxDimensions(aspectRatio);
      const safeDuration = Math.max(2, Math.min(5, Math.round(Number(durationSec) || 4)));

      const client = await Client.connect('Lightricks/LTX-2.5', clientOpts);
      const result = await client.predict('/run', {
        prompt: enhancedPromptEn,
        image_path: handle_file(firstImageBlob),
        height,
        width,
        duration_s: safeDuration,
        seed: Math.floor(Math.random() * 1000000),
        decoder: 'conv',
        auto_len: false,
        randomize_seed: true,
        do_enhance: true,
      });

      const videoUrl = extractVideoUrlFromGradio(result?.data);
      if (!videoUrl) {
        return res.status(200).json({
          ok: false,
          code: 'NO_VIDEO_RETURNED',
          modelId: 'Lightricks/LTX-2.5',
          message: 'O modelo LTX-2.5 não retornou um arquivo de vídeo nesta tentativa. Tente novamente.',
        });
      }

      const enhancedPrompt =
        typeof result?.data?.[1] === 'string' && result.data[1].trim()
          ? result.data[1]
          : enhancedPromptEn;
      let videoDataUrl = videoUrl;
      try {
        videoDataUrl = await fetchVideoAsDataUrl(videoUrl, cleanToken);
      } catch {
        // Fallback to direct Space file URL if proxy download fails
        videoDataUrl = videoUrl;
      }

      return res.json({
        ok: true,
        modelId: 'Lightricks/LTX-2.5',
        videoDataUrl,
        enhancedPrompt,
      });
    } catch (err) {
      console.error('LTX-2.5 error:', err?.message || err);
      const formatted = formatZeroGpuError(err, 'Lightricks/LTX-2.5');
      return res.status(200).json({
        ok: false,
        modelId: 'Lightricks/LTX-2.5',
        ...formatted,
      });
    }
  }

  // Wan 2.2 14B:
  // - Single start image: primary is official fast Space zerogpu-aoti/Wan2-2-FP8DA-AOTI-faster
  // - Two images (start -> end): uses r3gm/wan2-2-fp8da-aoti-preview first, with fallback to zerogpu-aoti & Wan2.2-Fast
  const safeWanDuration = Math.max(2, Math.min(5, Number(durationSec) || 3.5));
  const hasLastImage =
    typeof lastImageDataUrl === 'string' && lastImageDataUrl.startsWith('data:image/');

  const tryOfficialWanSpace = async () => {
    const client = await Client.connect('zerogpu-aoti/Wan2-2-FP8DA-AOTI-faster', clientOpts);
    const result = await client.predict('/generate_video', {
      input_image: handle_file(firstImageBlob),
      prompt: enhancedPromptEn,
      steps: 6,
      negative_prompt:
        'blurry, static, low quality, distorted face, extra limbs, watermark, text overlay, artifacts, overexposed, plastic skin, cartoon',
      duration_seconds: safeWanDuration,
      guidance_scale: 1,
      guidance_scale_2: 1,
      seed: Math.floor(Math.random() * 1000000),
      randomize_seed: true,
    });
    const videoUrl = extractVideoUrlFromGradio(result?.data);
    if (!videoUrl) throw new Error('Wan 2.2 oficial não retornou vídeo.');
    let videoDataUrl = videoUrl;
    try {
      videoDataUrl = await fetchVideoAsDataUrl(videoUrl, cleanToken);
    } catch {
      videoDataUrl = videoUrl;
    }
    return { modelId: 'Wan 2.2 14B (ZeroGPU)', videoDataUrl };
  };

  const tryR3gmWanSpace = async () => {
    const client = await Client.connect('r3gm/wan2-2-fp8da-aoti-preview', clientOpts);
    const result = await client.predict('/generate_video', {
      input_image: handle_file(firstImageBlob),
      last_image: hasLastImage ? handle_file(dataUrlToBlob(lastImageDataUrl)) : null,
      prompt: enhancedPromptEn,
      steps: 6,
      negative_prompt:
        'blurry, static, low quality, distorted face, extra limbs, watermark, text overlay, artifacts, overexposed, plastic skin, cartoon',
      duration_seconds: safeWanDuration,
      guidance_scale: 1,
      guidance_scale_2: 1,
      seed: Math.floor(Math.random() * 1000000),
      randomize_seed: true,
      quality: 6,
      scheduler: 'UniPCMultistep',
      flow_shift: 3,
      frame_multiplier: '16',
      video_component: true,
      safe_mode: true,
      enable_safety_checker: true,
    });
    const videoUrl = extractVideoUrlFromGradio(result?.data);
    if (!videoUrl) throw new Error('Wan 2.2 preview não retornou vídeo.');
    let videoDataUrl = videoUrl;
    try {
      videoDataUrl = await fetchVideoAsDataUrl(videoUrl, cleanToken);
    } catch {
      videoDataUrl = videoUrl;
    }
    return { modelId: 'Wan 2.2 14B Preview (ZeroGPU)', videoDataUrl };
  };

  const tryFastWanBackup = async () => {
    const backupClient = await Client.connect('prithivMLmods/Wan2.2-Fast', clientOpts);
    const backupRes = await backupClient.predict('/generate_video', {
      image_b64: imageDataUrl,
      prompt: enhancedPromptEn,
      steps: 4,
      negative_prompt: 'blurry, static, low quality, distorted, watermark, plastic skin',
      duration_seconds: safeWanDuration,
      guidance_scale: 1,
      guidance_scale_2: 1,
      seed: Math.floor(Math.random() * 1000000),
      randomize_seed: true,
    });
    const backupUrl = extractVideoUrlFromGradio(backupRes?.data);
    if (!backupUrl) throw new Error('Wan 2.2 Fast não retornou vídeo.');
    let videoDataUrl = backupUrl;
    try {
      videoDataUrl = await fetchVideoAsDataUrl(backupUrl, cleanToken);
    } catch {
      videoDataUrl = backupUrl;
    }
    return { modelId: 'Wan 2.2 14B Fast (ZeroGPU)', videoDataUrl };
  };

  const wanAttempts = hasLastImage
    ? [tryR3gmWanSpace, tryOfficialWanSpace, tryFastWanBackup]
    : [tryOfficialWanSpace, tryR3gmWanSpace, tryFastWanBackup];

  let lastWanErr = null;
  for (const attempt of wanAttempts) {
    try {
      const out = await attempt();
      return res.json({
        ok: true,
        modelId: out.modelId,
        videoDataUrl: out.videoDataUrl,
        enhancedPrompt: enhancedPromptEn,
      });
    } catch (err) {
      lastWanErr = err;
      const formatted = formatZeroGpuError(err, 'Wan 2.2 14B');
      if (formatted.code === 'ZEROGPU_QUOTA' || formatted.code === 'INVALID_TOKEN') {
        return res.status(200).json({
          ok: false,
          modelId: 'Wan 2.2 14B',
          ...formatted,
        });
      }
      console.error('Wan 2.2 attempt failed, trying next Space:', err?.message || err);
    }
  }

  const finalFormatted = formatZeroGpuError(lastWanErr, 'Wan 2.2 14B');
  return res.status(200).json({
    ok: false,
    modelId: 'Wan 2.2 14B',
    ...finalFormatted,
  });
});

app.get('/api/gpu-jobs/:jobId', verifyIdTokenMiddleware, async (req, res) => {
  const jobId = String(req.params.jobId || '').trim();
  if (!/^[a-f0-9]{16,64}$/i.test(jobId)) {
    return res.status(400).json({ ok: false, error: 'ID de job inválido.' });
  }
  const stored = await getStoredGpuConfig();
  const targetColabUrl = stored.colabUrl.trim().replace(/\/+$/, '');
  if (!isAllowedColabUrl(targetColabUrl)) {
    return res.status(200).json({
      ok: false,
      status: 'error',
      error: 'O motor de GPU foi desconectado.',
    });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const headers = stored.colabSecret ? { 'X-Mind-Worker-Key': stored.colabSecret } : {};
    const resp = await fetch(`${targetColabUrl}/jobs/${jobId}`, {
      headers,
      signal: controller.signal,
    });
    const data = await resp.json();
    if (!resp.ok || !data?.ok) {
      return res.status(200).json({
        ok: false,
        status: 'error',
        error: data?.detail || data?.error || `Falha ao consultar job (${resp.status}).`,
      });
    }
    return res.json(data);
  } catch (err) {
    return res.status(200).json({
      ok: false,
      status: 'retry',
      error: err?.message || 'Falha temporária ao consultar GPU.',
    });
  } finally {
    clearTimeout(timer);
  }
});

app.get('/api/me/summary', verifyIdTokenMiddleware, async (req, res) => {
  try {
    const snap = await adminDb
      .collection('videos')
      .where('ownerId', '==', req.user.uid)
      .limit(50)
      .get();
    res.json({ uid: req.user.uid, savedCount: snap.size });
  } catch (err) {
    console.error('Summary error:', err?.message || err);
    res.status(500).json({ error: 'Não foi possível carregar o resumo da galeria.' });
  }
});

const distDir = path.join(__dirname, 'dist');
app.use(express.static(distDir));
app.get('*', (_req, res) => {
  res.sendFile(path.join(distDir, 'index.html'));
});

const PORT = Number(process.env.PORT) || 8080;
const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';

app.listen(PORT, host, () => {
  console.log(`Mind server running at http://localhost:${PORT}`);
});
