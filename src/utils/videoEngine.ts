import type { AspectRatio, ColorGrade, MotionStyle, ParticleType, UploadedPhoto } from '../types';

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Falha ao carregar imagem para renderização.'));
    img.src = src;
  });
}

function compressImageToDataUrl(img: HTMLImageElement, maxSide: number, quality: number): string {
  const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  ctx.drawImage(img, 0, 0, w, h);
  return canvas.toDataURL('image/jpeg', quality);
}

function compressImageWithinLimit(
  img: HTMLImageElement,
  initialMaxSide: number,
  initialQuality: number,
  maxLength: number
): string {
  let maxSide = initialMaxSide;
  let quality = initialQuality;
  let dataUrl = compressImageToDataUrl(img, maxSide, quality);

  for (let attempt = 0; attempt < 6 && dataUrl.length > maxLength; attempt++) {
    quality = Math.max(0.35, quality - 0.12);
    maxSide = Math.max(240, Math.round(maxSide * 0.8));
    dataUrl = compressImageToDataUrl(img, maxSide, quality);
  }
  return dataUrl;
}

export async function compressDataUrl(
  src: string,
  maxSide: number,
  quality: number,
  maxLength: number
): Promise<string> {
  const img = await loadImage(src);
  return compressImageWithinLimit(img, maxSide, quality, maxLength);
}

export async function preparePhotoItem(file: File): Promise<UploadedPhoto> {
  const previewUrl = URL.createObjectURL(file);
  const img = await loadImage(previewUrl);
  const aiDataUrl = compressImageToDataUrl(img, 1280, 0.92);
  const frameDataUrl = compressImageWithinLimit(img, 640, 0.72, 118000);
  const thumbnailDataUrl = compressImageWithinLimit(img, 420, 0.68, 195000);
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name: file.name,
    previewUrl,
    aiDataUrl,
    frameDataUrl,
    thumbnailDataUrl,
  };
}

function getDimensions(aspectRatio: AspectRatio): { width: number; height: number } {
  switch (aspectRatio) {
    case '9:16':
      return { width: 720, height: 1280 };
    case '1:1':
      return { width: 960, height: 960 };
    case '16:9':
    default:
      return { width: 1280, height: 720 };
  }
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function getFilterString(grade: Exclude<ColorGrade, 'auto'>): string {
  switch (grade) {
    case 'golden':
      return 'contrast(1.08) saturate(1.24) sepia(0.18) brightness(1.04)';
    case 'neon':
      return 'contrast(1.18) saturate(1.45) hue-rotate(-10deg) brightness(0.98)';
    case 'vintage':
      return 'contrast(1.06) saturate(0.84) sepia(0.32) brightness(0.98)';
    case 'noir':
      return 'grayscale(1) contrast(1.32) brightness(0.96)';
    case 'vibrant':
      return 'contrast(1.12) saturate(1.35) brightness(1.05)';
    case 'clean':
    default:
      return 'contrast(1.04) saturate(1.08)';
  }
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  alpha: number;
  phase: number;
}

function createParticles(type: ParticleType, width: number, height: number): Particle[] {
  if (type === 'none') return [];
  const count = type === 'rain' ? 75 : type === 'snow' ? 60 : 32;
  const list: Particle[] = [];
  for (let i = 0; i < count; i++) {
    list.push({
      x: Math.random() * width,
      y: Math.random() * height,
      vx: type === 'rain' ? -2.2 : (Math.random() - 0.5) * 0.9,
      vy: type === 'rain' ? 16 + Math.random() * 10 : type === 'snow' ? 1.2 + Math.random() * 1.8 : -0.4 - Math.random() * 0.7,
      r: type === 'bokeh' ? 8 + Math.random() * 24 : type === 'snow' ? 2 + Math.random() * 3.5 : 1.5,
      alpha: type === 'bokeh' ? 0.08 + Math.random() * 0.16 : 0.35 + Math.random() * 0.4,
      phase: Math.random() * Math.PI * 2,
    });
  }
  return list;
}

function drawCoverTransform(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  canvasW: number,
  canvasH: number,
  zoom: number,
  panX: number,
  panY: number,
  alpha: number
) {
  const imgRatio = img.width / img.height;
  const canvasRatio = canvasW / canvasH;
  let drawW = canvasW;
  let drawH = canvasH;
  if (imgRatio > canvasRatio) {
    drawH = canvasH;
    drawW = canvasH * imgRatio;
  } else {
    drawW = canvasW;
    drawH = canvasW / imgRatio;
  }

  const scaledW = drawW * zoom;
  const scaledH = drawH * zoom;
  const maxOffsetX = Math.max(0, (scaledW - canvasW) / 2);
  const maxOffsetY = Math.max(0, (scaledH - canvasH) / 2);

  const dx = (canvasW - scaledW) / 2 + panX * maxOffsetX;
  const dy = (canvasH - scaledH) / 2 + panY * maxOffsetY;

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.drawImage(img, dx, dy, scaledW, scaledH);
  ctx.restore();
}

function pickSupportedMimeType(): { mimeType: string; extension: string } {
  const candidates = [
    { mimeType: 'video/mp4;codecs=avc1.42E01E', extension: 'mp4' },
    { mimeType: 'video/mp4', extension: 'mp4' },
    { mimeType: 'video/webm;codecs=vp9', extension: 'webm' },
    { mimeType: 'video/webm;codecs=vp8', extension: 'webm' },
    { mimeType: 'video/webm', extension: 'webm' },
  ];
  for (const c of candidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(c.mimeType)) {
      return c;
    }
  }
  return { mimeType: '', extension: 'webm' };
}

export interface RenderVideoParams {
  imageSources: string[];
  prompt: string;
  aspectRatio: AspectRatio;
  motionStyle: MotionStyle;
  colorGrade: Exclude<ColorGrade, 'auto'>;
  particles: ParticleType;
  letterbox: boolean;
  durationSec: number;
  showCaption: boolean;
  onProgress?: (percent: number) => void;
}

export interface RenderedVideoResult {
  blob: Blob;
  url: string;
  mimeType: string;
  extension: string;
}

export async function renderCinematicVideo(
  params: RenderVideoParams
): Promise<RenderedVideoResult> {
  if (typeof MediaRecorder === 'undefined') {
    throw new Error('Seu navegador não suporta gravação de vídeo local (MediaRecorder).');
  }
  if (params.imageSources.length === 0) {
    throw new Error('Envie pelo menos uma foto para criar o vídeo.');
  }

  const images = await Promise.all(params.imageSources.map(loadImage));
  const { width, height } = getDimensions(params.aspectRatio);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Não foi possível inicializar o canvas de vídeo.');
  }

  const { mimeType, extension } = pickSupportedMimeType();
  const stream = canvas.captureStream(30);
  const recorder = mimeType
    ? new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 4_500_000 })
    : new MediaRecorder(stream);

  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) chunks.push(ev.data);
  };

  const stopPromise = new Promise<Blob>((resolve, reject) => {
    recorder.onstop = () => {
      resolve(new Blob(chunks, { type: mimeType || 'video/webm' }));
    };
    recorder.onerror = () => reject(new Error('Erro durante a codificação do vídeo.'));
  });

  const fps = 30;
  const totalFrames = Math.max(60, Math.round(params.durationSec * fps));
  const framesPerImage = totalFrames / images.length;
  const transitionFrames = images.length > 1 ? Math.min(20, Math.floor(framesPerImage * 0.25)) : 0;
  const particles = createParticles(params.particles, width, height);
  const filterStr = getFilterString(params.colorGrade);

  const motionAmplitude =
    params.motionStyle === 'dynamic'
      ? 0.22
      : params.motionStyle === 'dramatic'
        ? 0.18
        : params.motionStyle === 'editorial'
          ? 0.1
          : 0.14;

  recorder.start(200);

  const frameDelayMs = 1000 / fps;
  let frameIndex = 0;

  await new Promise<void>((resolve) => {
    const startTime = performance.now();

    const step = () => {
      if (frameIndex >= totalFrames) {
        resolve();
        return;
      }

      const globalT = frameIndex / totalFrames;
      const slideFloat = frameIndex / framesPerImage;
      const slideIdx = Math.min(images.length - 1, Math.floor(slideFloat));
      const localFrame = frameIndex - slideIdx * framesPerImage;
      const localT = Math.min(1, localFrame / framesPerImage);
      const eased = easeInOutCubic(localT);

      ctx.save();
      ctx.fillStyle = '#07080d';
      ctx.fillRect(0, 0, width, height);
      ctx.filter = filterStr;

      // Alternate camera trajectories per slide
      const pattern = slideIdx % 4;
      let zoom = 1.04 + motionAmplitude * eased;
      let panX = 0;
      let panY = 0;

      if (pattern === 0) {
        zoom = 1.04 + motionAmplitude * eased;
        panX = -0.35 + 0.7 * eased;
        panY = -0.15 + 0.3 * eased;
      } else if (pattern === 1) {
        zoom = 1.04 + motionAmplitude * (1 - eased * 0.85);
        panX = 0.4 - 0.8 * eased;
        panY = 0.1 - 0.2 * eased;
      } else if (pattern === 2) {
        zoom = 1.06 + motionAmplitude * eased;
        panX = 0;
        panY = 0.45 - 0.9 * eased;
      } else {
        zoom = 1.05 + motionAmplitude * eased;
        panX = -0.25 + 0.5 * eased;
        panY = -0.3 + 0.6 * eased;
      }

      drawCoverTransform(ctx, images[slideIdx], width, height, zoom, panX, panY, 1);

      // Crossfade into next slide
      if (
        transitionFrames > 0 &&
        slideIdx < images.length - 1 &&
        localFrame >= framesPerImage - transitionFrames
      ) {
        const blend = (localFrame - (framesPerImage - transitionFrames)) / transitionFrames;
        const nextEased = easeInOutCubic(Math.max(0, Math.min(1, blend)));
        drawCoverTransform(
          ctx,
          images[slideIdx + 1],
          width,
          height,
          1.06 + motionAmplitude * 0.1 * nextEased,
          -0.2,
          0,
          nextEased
        );
      }
      ctx.restore();

      // Atmospheric lighting overlay
      if (params.colorGrade === 'golden') {
        const grad = ctx.createRadialGradient(
          width * 0.8,
          height * 0.15,
          20,
          width * 0.7,
          height * 0.25,
          width * 0.9
        );
        grad.addColorStop(0, 'rgba(255, 190, 92, 0.26)');
        grad.addColorStop(0.5, 'rgba(255, 120, 50, 0.08)');
        grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, width, height);
      } else if (params.colorGrade === 'neon') {
        const grad = ctx.createLinearGradient(0, 0, width, height);
        grad.addColorStop(0, 'rgba(139, 92, 246, 0.22)');
        grad.addColorStop(1, 'rgba(6, 182, 212, 0.18)');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, width, height);
      }

      // Vignette
      const vignette = ctx.createRadialGradient(
        width / 2,
        height / 2,
        Math.min(width, height) * 0.34,
        width / 2,
        height / 2,
        Math.max(width, height) * 0.72
      );
      vignette.addColorStop(0, 'rgba(0,0,0,0)');
      vignette.addColorStop(1, 'rgba(0,0,0,0.44)');
      ctx.fillStyle = vignette;
      ctx.fillRect(0, 0, width, height);

      // Animated particles
      if (particles.length > 0) {
        ctx.save();
        for (const p of particles) {
          p.x += p.vx;
          p.y += p.vy;
          if (p.y > height + 30) p.y = -20;
          if (p.y < -30) p.y = height + 20;
          if (p.x > width + 30) p.x = -20;
          if (p.x < -30) p.x = width + 20;

          if (params.particles === 'rain') {
            ctx.strokeStyle = `rgba(186, 230, 253, ${p.alpha})`;
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.moveTo(p.x, p.y);
            ctx.lineTo(p.x + p.vx * 1.4, p.y + p.vy * 1.1);
            ctx.stroke();
          } else if (params.particles === 'snow') {
            ctx.fillStyle = `rgba(255, 255, 255, ${p.alpha})`;
            ctx.beginPath();
            ctx.arc(p.x + Math.sin(frameIndex * 0.05 + p.phase) * 1.2, p.y, p.r, 0, Math.PI * 2);
            ctx.fill();
          } else {
            const pulse = 0.7 + 0.3 * Math.sin(frameIndex * 0.06 + p.phase);
            const col =
              params.colorGrade === 'neon'
                ? `rgba(167, 139, 250, ${p.alpha * pulse})`
                : `rgba(253, 224, 147, ${p.alpha * pulse})`;
            ctx.fillStyle = col;
            ctx.beginPath();
            ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
            ctx.fill();
          }
        }
        ctx.restore();
      }

      // Optional cinematic letterbox bars
      if (params.letterbox && params.aspectRatio === '16:9') {
        const barH = Math.round(height * 0.085);
        ctx.fillStyle = '#040507';
        ctx.fillRect(0, 0, width, barH);
        ctx.fillRect(0, height - barH, width, barH);
      }

      // Optional subtle caption overlay
      if (params.showCaption && params.prompt.trim()) {
        const fade =
          globalT < 0.08
            ? globalT / 0.08
            : globalT > 0.92
              ? (1 - globalT) / 0.08
              : 1;
        ctx.save();
        ctx.globalAlpha = Math.max(0, Math.min(1, fade));
        const text = params.prompt.trim().slice(0, 76) + (params.prompt.trim().length > 76 ? '…' : '');
        const fontSize = Math.round(Math.min(width, height) * 0.032);
        ctx.font = `600 ${fontSize}px Inter, system-ui, sans-serif`;
        const metrics = ctx.measureText(text);
        const padX = 24;
        const boxW = Math.min(width - 64, metrics.width + padX * 2);
        const boxH = fontSize + 24;
        const boxX = (width - boxW) / 2;
        const boxY = height - boxH - (params.letterbox ? Math.round(height * 0.11) : 34);

        ctx.fillStyle = 'rgba(9, 10, 15, 0.62)';
        ctx.beginPath();
        ctx.roundRect(boxX, boxY, boxW, boxH, 14);
        ctx.fill();

        ctx.fillStyle = '#f8fafc';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(text, width / 2, boxY + boxH / 2, boxW - padX * 1.5);
        ctx.restore();
      }

      frameIndex++;
      params.onProgress?.(Math.min(99, Math.round((frameIndex / totalFrames) * 100)));

      const expectedElapsed = frameIndex * frameDelayMs;
      const actualElapsed = performance.now() - startTime;
      const wait = Math.max(4, expectedElapsed - actualElapsed);
      setTimeout(step, wait);
    };

    step();
  });

  recorder.stop();
  const blob = await stopPromise;
  params.onProgress?.(100);
  const url = URL.createObjectURL(blob);

  return {
    blob,
    url,
    mimeType: mimeType || 'video/webm',
    extension,
  };
}

export function splitPromptIntoScenes(prompt: string, clipCount: number): string[] {
  const clean = prompt.trim();
  if (clipCount <= 1) return [clean];

  // Try splitting by explicit scene/paragraph breaks first
  const paragraphs = clean
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);

  if (paragraphs.length >= clipCount) {
    const groups: string[] = [];
    const perGroup = paragraphs.length / clipCount;
    for (let i = 0; i < clipCount; i++) {
      const start = Math.floor(i * perGroup);
      const end = i === clipCount - 1 ? paragraphs.length : Math.floor((i + 1) * perGroup);
      groups.push(paragraphs.slice(start, Math.max(start + 1, end)).join('\n\n'));
    }
    return groups;
  }

  // Otherwise try splitting by sentences
  const sentences = clean
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  if (sentences.length >= clipCount) {
    const groups: string[] = [];
    const perGroup = sentences.length / clipCount;
    for (let i = 0; i < clipCount; i++) {
      const start = Math.floor(i * perGroup);
      const end = i === clipCount - 1 ? sentences.length : Math.floor((i + 1) * perGroup);
      groups.push(sentences.slice(start, Math.max(start + 1, end)).join(' '));
    }
    return groups;
  }

  // Short single-sentence prompt: keep full prompt with subtle progression cue
  return Array.from({ length: clipCount }, (_, idx) => {
    if (idx === 0) return clean;
    if (idx === clipCount - 1) {
      return `${clean} (seamless continuation, final closing motion)`;
    }
    return `${clean} (seamless continuation of the previous motion, part ${idx + 1} of ${clipCount})`;
  });
}

export async function extractLastFrameDataUrl(videoSrc: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    video.crossOrigin = 'anonymous';
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.src = videoSrc;

    const cleanup = () => {
      video.pause();
      video.removeAttribute('src');
      video.load();
    };

    video.onerror = () => {
      cleanup();
      reject(new Error('Não foi possível extrair o último frame do clipe anterior.'));
    };

    video.onloadedmetadata = () => {
      const targetTime = Math.max(0, (video.duration || 0) - 0.08);
      video.currentTime = targetTime;
    };

    video.onseeked = () => {
      try {
        const w = video.videoWidth || 896;
        const h = video.videoHeight || 512;
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          cleanup();
          reject(new Error('Falha ao criar canvas para extrair o último frame.'));
          return;
        }
        ctx.drawImage(video, 0, 0, w, h);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
        cleanup();
        resolve(dataUrl);
      } catch (err) {
        cleanup();
        reject(err);
      }
    };
  });
}

function loadVideoElement(src: string): Promise<HTMLVideoElement> {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    video.crossOrigin = 'anonymous';
    video.playsInline = true;
    video.preload = 'auto';
    video.src = src;

    video.onloadedmetadata = () => resolve(video);
    video.onerror = () => reject(new Error('Falha ao carregar um dos clipes para junção.'));
  });
}

export async function stitchVideoClips(
  clipUrls: string[],
  onProgress?: (percent: number) => void
): Promise<RenderedVideoResult> {
  if (clipUrls.length === 0) {
    throw new Error('Nenhum clipe disponível para juntar.');
  }

  if (typeof MediaRecorder === 'undefined') {
    throw new Error('Seu navegador não suporta junção de vídeo (MediaRecorder).');
  }

  const firstVideo = await loadVideoElement(clipUrls[0]);
  const width = firstVideo.videoWidth || 896;
  const height = firstVideo.videoHeight || 512;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Não foi possível inicializar o canvas de junção.');
  }

  const canvasStream = canvas.captureStream(30);
  let audioCtx: AudioContext | null = null;
  let audioDest: MediaStreamAudioDestinationNode | null = null;
  const tracks: MediaStreamTrack[] = [...canvasStream.getVideoTracks()];

  try {
    const AudioCtxCtor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (AudioCtxCtor) {
      audioCtx = new AudioCtxCtor();
      audioDest = audioCtx.createMediaStreamDestination();
      tracks.push(...audioDest.stream.getAudioTracks());
    }
  } catch {
    audioCtx = null;
    audioDest = null;
  }

  const combinedStream = new MediaStream(tracks);
  const { mimeType, extension } = pickSupportedMimeType();
  const recorder = mimeType
    ? new MediaRecorder(combinedStream, { mimeType, videoBitsPerSecond: 5_000_000 })
    : new MediaRecorder(combinedStream);

  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) chunks.push(ev.data);
  };

  const stopPromise = new Promise<Blob>((resolve, reject) => {
    recorder.onstop = () => {
      resolve(new Blob(chunks, { type: mimeType || 'video/webm' }));
    };
    recorder.onerror = () => reject(new Error('Erro ao codificar o vídeo contínuo.'));
  });

  recorder.start(200);

  for (let i = 0; i < clipUrls.length; i++) {
    const video = i === 0 ? firstVideo : await loadVideoElement(clipUrls[i]);
    video.currentTime = 0;

    let sourceNode: MediaElementAudioSourceNode | null = null;
    if (audioCtx && audioDest) {
      try {
        if (audioCtx.state === 'suspended') {
          await audioCtx.resume();
        }
        sourceNode = audioCtx.createMediaElementSource(video);
        sourceNode.connect(audioDest);
      } catch {
        video.muted = true;
      }
    } else {
      video.muted = true;
    }

    await new Promise<void>((resolve, reject) => {
      let rafId = 0;
      let finished = false;

      const finish = () => {
        if (finished) return;
        finished = true;
        cancelAnimationFrame(rafId);
        video.pause();
        if (sourceNode) {
          try {
            sourceNode.disconnect();
          } catch {
            // ignore
          }
        }
        resolve();
      };

      const drawLoop = () => {
        if (finished) return;
        ctx.drawImage(video, 0, 0, width, height);
        const clipPct = video.duration ? Math.min(1, video.currentTime / video.duration) : 0;
        const overallPct = Math.round(((i + clipPct) / clipUrls.length) * 100);
        onProgress?.(Math.min(99, overallPct));
        if (video.ended) {
          finish();
          return;
        }
        rafId = requestAnimationFrame(drawLoop);
      };

      video.onended = finish;
      video.onerror = () => {
        if (!finished) {
          finished = true;
          cancelAnimationFrame(rafId);
          reject(new Error(`Erro ao reproduzir o clipe ${i + 1} durante a junção.`));
        }
      };

      video
        .play()
        .then(() => {
          rafId = requestAnimationFrame(drawLoop);
        })
        .catch(() => {
          // Retry muted if browser autoplay blocked audio
          video.muted = true;
          video
            .play()
            .then(() => {
              rafId = requestAnimationFrame(drawLoop);
            })
            .catch(() => reject(new Error('O navegador bloqueou a reprodução durante a junção.')));
        });
    });

    video.removeAttribute('src');
    video.load();
  }

  recorder.stop();
  const blob = await stopPromise;
  if (audioCtx) {
    audioCtx.close().catch(() => {});
  }
  onProgress?.(100);

  return {
    blob,
    url: URL.createObjectURL(blob),
    mimeType: mimeType || 'video/webm',
    extension,
  };
}

export async function muxVideoWithAudio(
  videoSrc: string,
  audioSrc: string,
  onProgress?: (percent: number) => void
): Promise<RenderedVideoResult> {
  if (typeof MediaRecorder === 'undefined') {
    throw new Error('Seu navegador não suporta mixagem de áudio e vídeo (MediaRecorder).');
  }

  const video = await loadVideoElement(videoSrc);
  const audio = await new Promise<HTMLAudioElement>((resolve, reject) => {
    const el = new Audio();
    el.crossOrigin = 'anonymous';
    el.preload = 'auto';
    el.src = audioSrc;
    el.onloadedmetadata = () => resolve(el);
    el.onerror = () => reject(new Error('Falha ao carregar áudio de narração.'));
  });

  const width = video.videoWidth || 896;
  const height = video.videoHeight || 512;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Não foi possível inicializar o canvas para mixar o áudio.');
  }

  const AudioCtxCtor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtxCtor) {
    throw new Error('Seu navegador não suporta Web Audio API para mixar narração.');
  }

  const audioCtx = new AudioCtxCtor();
  if (audioCtx.state === 'suspended') {
    await audioCtx.resume();
  }
  const audioDest = audioCtx.createMediaStreamDestination();
  const audioSource = audioCtx.createMediaElementSource(audio);
  audioSource.connect(audioDest);

  const canvasStream = canvas.captureStream(30);
  const combinedStream = new MediaStream([
    ...canvasStream.getVideoTracks(),
    ...audioDest.stream.getAudioTracks(),
  ]);

  const { mimeType, extension } = pickSupportedMimeType();
  const recorder = mimeType
    ? new MediaRecorder(combinedStream, { mimeType, videoBitsPerSecond: 5_000_000 })
    : new MediaRecorder(combinedStream);

  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) chunks.push(ev.data);
  };

  const stopPromise = new Promise<Blob>((resolve, reject) => {
    recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType || 'video/webm' }));
    recorder.onerror = () => reject(new Error('Erro ao codificar o vídeo com narração.'));
  });

  const videoDur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 5;
  const audioDur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 4;
  const targetDuration = Math.min(25, Math.max(videoDur, audioDur));

  video.muted = true;
  video.loop = audioDur > videoDur + 0.2;
  video.currentTime = 0;
  audio.currentTime = 0;

  recorder.start(200);

  await new Promise<void>((resolve, reject) => {
    let rafId = 0;
    let finished = false;
    const startMs = performance.now();

    const finish = () => {
      if (finished) return;
      finished = true;
      cancelAnimationFrame(rafId);
      video.pause();
      audio.pause();
      try {
        audioSource.disconnect();
      } catch {
        // ignore
      }
      resolve();
    };

    const drawLoop = () => {
      if (finished) return;
      ctx.drawImage(video, 0, 0, width, height);
      const elapsedSec = (performance.now() - startMs) / 1000;
      onProgress?.(Math.min(99, Math.round((elapsedSec / targetDuration) * 100)));
      if (elapsedSec >= targetDuration || (!video.loop && video.ended && audio.ended)) {
        finish();
        return;
      }
      rafId = requestAnimationFrame(drawLoop);
    };

    Promise.all([video.play(), audio.play()])
      .then(() => {
        rafId = requestAnimationFrame(drawLoop);
      })
      .catch(() => {
        finish();
        reject(new Error('O navegador bloqueou a reprodução durante a mixagem do áudio.'));
      });
  });

  recorder.stop();
  const blob = await stopPromise;
  audioCtx.close().catch(() => {});
  video.removeAttribute('src');
  video.load();
  audio.removeAttribute('src');
  onProgress?.(100);

  return {
    blob,
    url: URL.createObjectURL(blob),
    mimeType: mimeType || 'video/webm',
    extension,
  };
}


