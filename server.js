import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, handle_file } from '@gradio/client';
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

const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'brunobdantas@gmail.com').trim().toLowerCase();
const GPU_CONFIG_COLLECTION = 'app_config';
const GPU_CONFIG_DOC_ID = 'gpu_backend';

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

function verifyAdminMiddleware(req, res, next) {
  return verifyIdTokenMiddleware(req, res, () => {
    const email = String(req.user?.email || '').trim().toLowerCase();
    if (email !== ADMIN_EMAIL || req.user?.email_verified !== true) {
      return res.status(403).json({ ok: false, error: 'Acesso restrito ao administrador.' });
    }
    return next();
  });
}

function createRateLimiter({ windowMs, maxRequests, keyFn, message }) {
  const buckets = new Map();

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

const photoEditRateLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  maxRequests: 20,
  keyFn: (req) => `uid:${req.user?.uid || req.ip}`,
  message:
    'Limite temporário de edições atingido (20 fotos a cada 10 minutos). Aguarde alguns instantes e tente novamente.',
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

function extractImageUrlFromGradio(data) {
  if (!Array.isArray(data)) return null;
  for (const item of data) {
    if (!item) continue;
    if (typeof item === 'string' && /^https?:\/\//.test(item)) return item;
    if (typeof item === 'object') {
      if (typeof item.url === 'string' && /^https?:\/\//.test(item.url)) {
        return item.url;
      }
      if (item.image && typeof item.image === 'object' && typeof item.image.url === 'string') {
        return item.image.url;
      }
    }
  }
  return null;
}

async function fetchImageAsDataUrl(imageUrl, hfToken) {
  const headers = hfToken ? { Authorization: `Bearer ${hfToken}` } : {};
  const resp = await fetch(imageUrl, { headers });
  if (!resp.ok) {
    throw new Error(`Falha ao baixar a foto editada (${resp.status}).`);
  }
  const contentType = resp.headers.get('content-type') || 'image/png';
  const arrayBuf = await resp.arrayBuffer();
  const base64 = Buffer.from(arrayBuf).toString('base64');
  return `data:${contentType};base64,${base64}`;
}

async function translatePromptToEnglish(rawPrompt) {
  const clean = String(rawPrompt || '').trim().slice(0, 1500);
  if (!clean) return clean;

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
          return translated.slice(0, 1800);
        }
      }
    }
  } catch {
    // Fallback gracefully to original prompt if translation fails
  }

  return clean;
}

function formatZeroGpuError(err, modelLabel) {
  const raw = err?.message || String(err);
  if (
    raw.includes('ZeroGPU quota') ||
    raw.includes('unlogged user') ||
    raw.includes('quota exceeded')
  ) {
    const waitMatch = raw.match(/Try again in\s+([0-9:]+)/i);
    const leftMatch = raw.match(/(\d+s\s+requested\s+vs\.?\s+\d+s\s+left)/i);
    const detail = [leftMatch?.[1], waitMatch ? `tente novamente em ${waitMatch[1]}` : '']
      .filter(Boolean)
      .join(' · ');
    return {
      code: 'ZEROGPU_QUOTA',
      message: `Cota gratuita de GPU (ZeroGPU) insuficiente para esta edição${detail ? ` (${detail})` : ''}. Cole outro token gratuito do Hugging Face (tipo Read) ou aguarde a renovação diária.`,
      detail: raw,
    };
  }
  if (raw.includes('401') || raw.includes('Invalid user token') || raw.includes('Unauthorized')) {
    return {
      code: 'INVALID_TOKEN',
      message:
        'O token do Hugging Face informado parece inválido ou expirado. Gere um novo token gratuito (tipo Read) em huggingface.co/settings/tokens.',
      detail: raw,
    };
  }
  return {
    code: 'SPACE_ERROR',
    message: `O servidor de IA (${modelLabel}) está temporariamente ocupado. Tente novamente em alguns segundos.`,
    detail: raw,
  };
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

async function getStoredApiConfig() {
  try {
    const snap = await adminDb.collection(GPU_CONFIG_COLLECTION).doc(GPU_CONFIG_DOC_ID).get();
    if (!snap.exists) {
      return {
        colabUrl: '',
        colabSecret: '',
        gpuLabel: '',
        hfToken: '',
        hfAccount: '',
        geminiApiKey: '',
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
      geminiApiKey: typeof data.geminiApiKey === 'string' ? data.geminiApiKey : '',
      updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : '',
    };
  } catch (err) {
    console.error('Failed reading API config:', err?.message || err);
    return {
      colabUrl: '',
      colabSecret: '',
      gpuLabel: '',
      hfToken: '',
      hfAccount: '',
      geminiApiKey: '',
      updatedAt: '',
    };
  }
}

function parseDataUrl(dataUrl) {
  const match = String(dataUrl).match(/^data:([^;]+);base64,(.+)$/);
  if (!match) {
    throw new Error('Formato de imagem inválido.');
  }
  return { mimeType: match[1], base64: match[2] };
}

async function editPhotoWithGemini({ imageDataUrl, prompt, apiKey, preferPro = false }) {
  const { mimeType, base64 } = parseDataUrl(imageDataUrl);
  const modelsToTry = preferPro
    ? [
        { id: 'gemini-3-pro-image', label: 'Gemini Nano Banana Pro' },
        { id: 'gemini-nano-banana-3', label: 'Gemini Nano Banana 3' },
        { id: 'gemini-3.1-flash-lite-image', label: 'Gemini 3.1 Flash Lite Image' },
        { id: 'gemini-2.5-flash-image', label: 'Gemini 2.5 Flash Image' },
      ]
    : [
        { id: 'gemini-nano-banana-3', label: 'Gemini Nano Banana 3' },
        { id: 'gemini-3.1-flash-lite-image', label: 'Gemini 3.1 Flash Lite Image' },
        { id: 'gemini-2.5-flash-image', label: 'Gemini 2.5 Flash Image' },
      ];

  const instruction = `Edite a foto enviada aplicando exatamente o ajuste pedido pelo usuário, mantendo a identidade facial, proporções naturais e realismo fotográfico de alta qualidade.\n\nInstrução do usuário: ${prompt}`;

  let lastError = null;
  for (const m of modelsToTry) {
    try {
      const resp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m.id)}:generateContent`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          body: JSON.stringify({
            contents: [
              {
                parts: [
                  { text: instruction },
                  { inlineData: { mimeType, data: base64 } },
                ],
              },
            ],
            generationConfig: {
              responseModalities: ['IMAGE', 'TEXT'],
            },
          }),
        }
      );

      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        const msg = data?.error?.message || `HTTP ${resp.status}`;
        if (resp.status === 401 || resp.status === 403 || /API_KEY_INVALID|invalid api key/i.test(msg)) {
          const authErr = new Error(
            'Chave da API do Google AI Studio (Gemini) inválida ou sem permissão. Gere uma nova chave em aistudio.google.com/apikey.'
          );
          authErr.code = 'GEMINI_INVALID_KEY';
          throw authErr;
        }
        const err = new Error(`${m.label}: ${msg}`);
        err.status = resp.status;
        lastError = err;
        console.warn(`Gemini model ${m.id} failed (${resp.status}):`, msg);
        continue;
      }

      const candidates = Array.isArray(data?.candidates) ? data.candidates : [];
      for (const cand of candidates) {
        const parts = cand?.content?.parts || [];
        for (const part of parts) {
          const inline = part?.inlineData || part?.inline_data;
          if (inline?.data) {
            const outMime = inline.mimeType || inline.mime_type || 'image/png';
            return {
              modelId: m.label,
              editedImageDataUrl: `data:${outMime};base64,${inline.data}`,
            };
          }
        }
      }

      const textFallback = candidates?.[0]?.content?.parts
        ?.map((p) => p?.text)
        .filter(Boolean)
        .join(' ')
        .trim();
      lastError = new Error(
        textFallback
          ? `${m.label} respondeu sem imagem: ${textFallback.slice(0, 180)}`
          : `${m.label} não retornou imagem (verifique se o prompt não foi bloqueado por política de segurança).`
      );
    } catch (err) {
      if (err?.code === 'GEMINI_INVALID_KEY') throw err;
      lastError = err;
      console.warn(`Gemini model ${m.id} exception:`, err?.message || err);
    }
  }

  const rawMsg = lastError?.message || 'Erro ao chamar a API do Gemini.';
  if (/quota|RESOURCE_EXHAUSTED|429|billing/i.test(rawMsg)) {
    const qErr = new Error(
      `Limite da API Gemini atingido nesta chave (${rawMsg.slice(0, 180)}). Verifique a cota ou ative faturamento no Google AI Studio (aistudio.google.com).`
    );
    qErr.code = 'GEMINI_QUOTA';
    throw qErr;
  }
  throw lastError || new Error('Não foi possível editar a foto com o Gemini agora.');
}

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, mode: 'photo-editor', database: firebaseConfig.firestoreDatabaseId });
});

app.get('/api/colab-notebook', (_req, res) => {
  const nbPath = path.join(__dirname, 'mind-colab-fotos.ipynb');
  res.download(nbPath, 'mind-colab-fotos.ipynb');
});

// Public status (never leaks API keys, worker secret, or Colab URL)
app.get('/api/gpu-status', async (_req, res) => {
  const cfg = await getStoredApiConfig();
  return res.json({
    ok: true,
    colabConfigured: Boolean(cfg.colabUrl && isAllowedColabUrl(cfg.colabUrl)),
    gpuLabel: cfg.gpuLabel || '',
    geminiConfigured: Boolean(cfg.geminiApiKey),
    hfConfigured: Boolean(cfg.hfToken),
    hfAccount: cfg.hfAccount || '',
    updatedAt: cfg.updatedAt || '',
  });
});

app.get('/api/admin/gpu-config', verifyAdminMiddleware, async (_req, res) => {
  const cfg = await getStoredApiConfig();
  return res.json({
    ok: true,
    colabUrl: cfg.colabUrl,
    hasWorkerSecret: Boolean(cfg.colabSecret),
    gpuLabel: cfg.gpuLabel,
    hasGeminiKey: Boolean(cfg.geminiApiKey),
    hasHfToken: Boolean(cfg.hfToken),
    hfAccount: cfg.hfAccount,
    updatedAt: cfg.updatedAt,
  });
});

app.post('/api/admin/gpu-config', verifyAdminMiddleware, async (req, res) => {
  const rawUrl = typeof req.body?.colabUrl === 'string' ? req.body.colabUrl.trim().replace(/\/+$/, '') : '';
  const rawSecret = typeof req.body?.colabSecret === 'string' ? req.body.colabSecret.trim() : '';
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
    return res.json({ ok: true, colabUrl: '', hasWorkerSecret: false, gpuLabel: '' });
  }

  if (!isAllowedColabUrl(rawUrl)) {
    return res.status(400).json({
      ok: false,
      error: 'URL inválida. Cole a URL https://...trycloudflare.com gerada na Célula 3 do Colab.',
    });
  }

  const existing = await getStoredApiConfig();
  const effectiveSecret = rawSecret || existing.colabSecret || '';

  let gpuLabel = 'Colab Pro GPU';
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    const resp = await fetch(`${rawUrl}/health`, {
      headers: effectiveSecret ? { 'X-Mind-Worker-Key': effectiveSecret } : {},
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (resp.status === 401) {
      return res.status(400).json({
        ok: false,
        error: 'Chave Secreta incorreta. Copie a Chave Secreta exata exibida na Célula 3 do Colab.',
      });
    }
    if (!resp.ok) {
      return res.status(400).json({
        ok: false,
        error: `O servidor do Colab respondeu com status ${resp.status}. Verifique se a Célula 3 ainda está rodando.`,
      });
    }
    const health = await resp.json().catch(() => ({}));
    if (health?.gpu) gpuLabel = String(health.gpu);
  } catch (err) {
    return res.status(502).json({
      ok: false,
      error: `Não foi possível conectar ao Colab (${err?.message || err}). Verifique se a Célula 3 está rodando.`,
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

app.get('/api/photo-jobs/:jobId', verifyIdTokenMiddleware, async (req, res) => {
  const jobId = String(req.params.jobId || '').replace(/[^a-zA-Z0-9_-]/g, '');
  if (!jobId) {
    return res.status(400).json({ ok: false, error: 'ID de tarefa inválido.' });
  }
  const cfg = await getStoredApiConfig();
  if (!cfg.colabUrl || !isAllowedColabUrl(cfg.colabUrl)) {
    return res.status(200).json({ ok: false, status: 'error', error: 'GPU Colab desconectada.' });
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    const resp = await fetch(`${cfg.colabUrl}/jobs/${jobId}`, {
      headers: cfg.colabSecret ? { 'X-Mind-Worker-Key': cfg.colabSecret } : {},
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!resp.ok) {
      return res.status(200).json({
        ok: false,
        status: resp.status === 404 ? 'error' : 'retry',
        error: `O Colab retornou status ${resp.status}.`,
      });
    }
    const data = await resp.json();
    return res.json(data);
  } catch {
    return res.status(200).json({ ok: true, status: 'retry' });
  }
});

app.post('/api/admin/gemini-key', verifyAdminMiddleware, async (req, res) => {
  const rawKey = typeof req.body?.geminiApiKey === 'string' ? req.body.geminiApiKey.trim() : '';
  const nowIso = new Date().toISOString();

  if (!rawKey) {
    await adminDb
      .collection(GPU_CONFIG_COLLECTION)
      .doc(GPU_CONFIG_DOC_ID)
      .set(
        {
          geminiApiKey: '',
          updatedAt: nowIso,
          updatedBy: req.user.email,
        },
        { merge: true }
      );
    return res.json({ ok: true, hasGeminiKey: false });
  }

  if (rawKey.length < 20) {
    return res.status(400).json({
      ok: false,
      error: 'Chave inválida. Cole a chave completa gerada em aistudio.google.com/apikey.',
    });
  }

  try {
    const checkResp = await fetch(
      'https://generativelanguage.googleapis.com/v1beta/models?pageSize=3',
      { headers: { 'x-goog-api-key': rawKey } }
    );
    if (!checkResp.ok) {
      return res.status(400).json({
        ok: false,
        error:
          'O Google AI Studio rejeitou esta chave. Crie uma nova chave em aistudio.google.com/apikey e tente novamente.',
      });
    }
  } catch (err) {
    return res.status(502).json({
      ok: false,
      error: `Não foi possível validar a chave no Google AI Studio: ${err?.message || err}`,
    });
  }

  await adminDb
    .collection(GPU_CONFIG_COLLECTION)
    .doc(GPU_CONFIG_DOC_ID)
    .set(
      {
        geminiApiKey: rawKey,
        updatedAt: nowIso,
        updatedBy: req.user.email,
      },
      { merge: true }
    );

  return res.json({
    ok: true,
    hasGeminiKey: true,
    updatedAt: nowIso,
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
    return res.json({ ok: true, hasHfToken: false, hfAccount: '' });
  }

  if (!rawToken.startsWith('hf_') || rawToken.length < 12) {
    return res.status(400).json({
      ok: false,
      error: 'Token inválido. Cole um token do Hugging Face que comece com "hf_".',
    });
  }

  let hfAccount = '';
  try {
    const whoamiResp = await fetch('https://huggingface.co/api/whoami-v2', {
      headers: { Authorization: `Bearer ${rawToken}` },
    });
    if (!whoamiResp.ok) {
      return res.status(400).json({
        ok: false,
        error:
          'O Hugging Face rejeitou este token. Crie um token gratuito do tipo Read em huggingface.co/settings/tokens.',
      });
    }
    const whoami = await whoamiResp.json();
    hfAccount = whoami?.name || whoami?.fullname || 'Conta HF conectada';
  } catch (err) {
    return res.status(502).json({
      ok: false,
      error: `Não foi possível validar o token no Hugging Face: ${err?.message || err}`,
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

  return res.json({
    ok: true,
    hasHfToken: true,
    hfAccount,
    updatedAt: nowIso,
  });
});

app.post('/api/edit-photo', verifyIdTokenMiddleware, photoEditRateLimiter, async (req, res) => {
  const {
    imageDataUrl,
    prompt,
    model = 'gemini-flash',
    geminiApiKey = '',
    hfToken = '',
  } = req.body || {};

  if (!imageDataUrl || typeof imageDataUrl !== 'string') {
    return res.status(400).json({ ok: false, error: 'Envie uma foto antes de editar.' });
  }
  const cleanPrompt = String(prompt || '').trim();
  if (cleanPrompt.length < 3) {
    return res.status(400).json({
      ok: false,
      error: 'Escreva no prompt o que você deseja ajustar ou criar na foto.',
    });
  }

  const storedCfg = await getStoredApiConfig();

  if (model === 'colab-gpu') {
    if (!storedCfg.colabUrl || !isAllowedColabUrl(storedCfg.colabUrl)) {
      return res.status(200).json({
        ok: false,
        code: 'COLAB_NOT_CONFIGURED',
        message:
          'GPU Colab Pro ainda não conectada. Baixe o notebook de fotos na engrenagem (⚙️), rode as 3 células no Colab Pro com Execução em segundo plano e salve a URL + Chave.',
      });
    }
    const translatedPrompt = await translatePromptToEnglish(cleanPrompt);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25_000);
    try {
      const resp = await fetch(`${storedCfg.colabUrl}/jobs`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(storedCfg.colabSecret ? { 'X-Mind-Worker-Key': storedCfg.colabSecret } : {}),
        },
        signal: controller.signal,
        body: JSON.stringify({
          imageDataUrl,
          prompt: translatedPrompt,
          steps: 16,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data?.ok || !data?.jobId) {
        return res.status(200).json({
          ok: false,
          code: 'COLAB_ERROR',
          message:
            data?.detail ||
            data?.error ||
            `O Colab Pro retornou status ${resp.status}. Verifique se a Célula 3 está rodando.`,
        });
      }
      return res.json({
        ok: true,
        asyncJob: true,
        jobId: data.jobId,
        translatedPrompt,
      });
    } catch (err) {
      return res.status(200).json({
        ok: false,
        code: 'COLAB_UNREACHABLE',
        message:
          'O servidor do Colab Pro não respondeu. Verifique se a Célula 3 está em execução e atualize a URL na engrenagem (⚙️).',
        detail: err?.message || String(err),
      });
    } finally {
      clearTimeout(timer);
    }
  }

  const cleanGeminiKey =
    (typeof geminiApiKey === 'string' ? geminiApiKey.trim() : '') || storedCfg.geminiApiKey || '';

  if (model === 'gemini-flash' || model === 'gemini-pro') {
    if (!cleanGeminiKey) {
      return res.status(200).json({
        ok: false,
        code: 'GEMINI_KEY_MISSING',
        message:
          'Configure sua chave do Google AI Studio (Gemini) na engrenagem (⚙️) ou no campo abaixo para editar fotos sem limite do Hugging Face.',
      });
    }
    try {
      const out = await editPhotoWithGemini({
        imageDataUrl,
        prompt: cleanPrompt,
        apiKey: cleanGeminiKey,
        preferPro: model === 'gemini-pro',
      });
      return res.json({
        ok: true,
        modelId: out.modelId,
        editedImageDataUrl: out.editedImageDataUrl,
      });
    } catch (err) {
      return res.status(200).json({
        ok: false,
        code: err?.code || 'GEMINI_ERROR',
        message: err?.message || 'Não foi possível editar a foto com o Gemini agora.',
      });
    }
  }

  const userHfToken = typeof hfToken === 'string' ? hfToken.trim() : '';
  const cleanToken = userHfToken || storedCfg.hfToken || '';
  const clientOpts = cleanToken ? { token: cleanToken } : undefined;

  let imageBlob;
  try {
    imageBlob = dataUrlToBlob(imageDataUrl);
  } catch (err) {
    return res.status(400).json({ ok: false, error: err?.message || 'Imagem inválida.' });
  }

  const translatedPrompt = await translatePromptToEnglish(cleanPrompt);

  const tryQwenEditFast = async () => {
    const client = await Client.connect('multimodalart/Qwen-Image-Edit-Fast', clientOpts);
    const result = await client.predict('/infer', {
      image: handle_file(imageBlob),
      prompt: translatedPrompt,
      seed: Math.floor(Math.random() * 100000),
      randomize_seed: true,
      true_guidance_scale: 1,
      num_inference_steps: 8,
      rewrite_prompt: true,
    });
    const outUrl = extractImageUrlFromGradio(result?.data);
    if (!outUrl) throw new Error('Qwen-Image-Edit Fast não retornou imagem.');
    const editedImageDataUrl = await fetchImageAsDataUrl(outUrl, cleanToken);
    return { modelId: 'Qwen-Image-Edit Fast', editedImageDataUrl };
  };

  const tryFluxKontext = async () => {
    const client = await Client.connect('black-forest-labs/FLUX.1-Kontext-Dev', clientOpts);
    const result = await client.predict('/infer', {
      input_image: handle_file(imageBlob),
      prompt: translatedPrompt,
      seed: Math.floor(Math.random() * 100000),
      randomize_seed: true,
      guidance_scale: 2.5,
      steps: 28,
    });
    const outUrl = extractImageUrlFromGradio(result?.data);
    if (!outUrl) throw new Error('FLUX.1 Kontext não retornou imagem.');
    const editedImageDataUrl = await fetchImageAsDataUrl(outUrl, cleanToken);
    return { modelId: 'FLUX.1 Kontext Dev', editedImageDataUrl };
  };

  const tryQwenEditOfficial = async () => {
    const client = await Client.connect('Qwen/Qwen-Image-Edit', clientOpts);
    const result = await client.predict('/infer', {
      image: handle_file(imageBlob),
      prompt: translatedPrompt,
      seed: Math.floor(Math.random() * 100000),
      randomize_seed: true,
      true_guidance_scale: 4,
      num_inference_steps: 40,
      rewrite_prompt: true,
    });
    const outUrl = extractImageUrlFromGradio(result?.data);
    if (!outUrl) throw new Error('Qwen-Image-Edit não retornou imagem.');
    const editedImageDataUrl = await fetchImageAsDataUrl(outUrl, cleanToken);
    return { modelId: 'Qwen-Image-Edit HQ', editedImageDataUrl };
  };

  const attemptOrder =
    model === 'flux-kontext'
      ? [tryFluxKontext, tryQwenEditFast, tryQwenEditOfficial]
      : [tryQwenEditFast, tryFluxKontext, tryQwenEditOfficial];

  let lastErr = null;
  for (const attempt of attemptOrder) {
    try {
      const out = await attempt();
      return res.json({
        ok: true,
        modelId: out.modelId,
        editedImageDataUrl: out.editedImageDataUrl,
        translatedPrompt,
      });
    } catch (err) {
      lastErr = err;
      const formatted = formatZeroGpuError(err, 'Editor de Fotos IA');
      if (formatted.code === 'INVALID_TOKEN') {
        return res.status(200).json({ ok: false, ...formatted });
      }
      console.error('Photo edit attempt failed, trying next model:', err?.message || err);
    }
  }

  const finalFormatted = formatZeroGpuError(lastErr, 'Qwen-Image-Edit / FLUX.1 Kontext');
  return res.status(200).json({ ok: false, ...finalFormatted });
});

const distDir = path.join(__dirname, 'dist');
app.use(express.static(distDir));
app.get('/{*splat}', (_req, res) => {
  res.sendFile(path.join(distDir, 'index.html'));
});

const port = Number(process.env.PORT) || 8080;
app.listen(port, '0.0.0.0', () => {
  console.log(`Mind Photo Editor listening on http://0.0.0.0:${port}`);
});
