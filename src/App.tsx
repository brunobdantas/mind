import React, { useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  query,
  where,
} from 'firebase/firestore';
import {
  ArrowLeft,
  ArrowRight,
  BookmarkCheck,
  Camera,
  Check,
  Clapperboard,
  Copy,
  Download,
  ExternalLink,
  Film,
  FolderHeart,
  ImagePlus,
  Loader2,
  LogIn,
  LogOut,
  Mic,
  Play,
  Search,
  Settings,
  Sparkles,
  Trash2,
  Volume2,
  Wand2,
  X,
} from 'lucide-react';
import {
  auth,
  db,
  getStandaloneUrl,
  handleFirestoreError,
  isEmbeddedIframe,
  OperationType,
  signInWithGoogle,
  signOutUser,
} from './firebase';
import type {
  AspectRatio,
  ColorGrade,
  MotionStyle,
  PromptDirection,
  UploadedPhoto,
  VideoEngine,
  VideoProjectDoc,
} from './types';
import { analyzePromptLocally } from './utils/promptDirector';
import {
  compressDataUrl,
  extractLastFrameDataUrl,
  muxVideoWithAudio,
  preparePhotoItem,
  renderCinematicVideo,
  splitPromptIntoScenes,
  stitchVideoClips,
} from './utils/videoEngine';

const PROMPT_PRESETS = [
  {
    label: 'Pôr do Sol Cinematográfico',
    prompt:
      'Zoom cinematográfico suave com iluminação dourada de pôr do sol, brilho mágico no ar e atmosfera acolhedora de filme',
  },
  {
    label: 'Drone Dinâmico (Reels)',
    prompt:
      'Movimento dinâmico de drone revelando a cena com energia vibrante, cores vivas e ritmo perfeito para Reels e TikTok',
  },
  {
    label: 'Filme 35mm Nostálgico',
    prompt:
      'Transição nostálgica estilo filme 35mm vintage com movimento editorial suave e tons quentes analógicos',
  },
  {
    label: 'Noir Dramático na Chuva',
    prompt:
      'Câmera lenta dramática em preto e branco noir com chuva fina caindo e contraste intenso de cinema',
  },
];

const COLOR_GRADES: { id: ColorGrade; label: string }[] = [
  { id: 'auto', label: 'Automático pelo Prompt' },
  { id: 'golden', label: 'Pôr do Sol Dourado' },
  { id: 'vibrant', label: 'Vibrante' },
  { id: 'vintage', label: 'Filme 35mm' },
  { id: 'neon', label: 'Neon Urbano' },
  { id: 'noir', label: 'Noir P&B' },
  { id: 'clean', label: 'Natural Limpo' },
];

const MOTION_STYLES: { id: MotionStyle; label: string }[] = [
  { id: 'cinematic', label: 'Cinematográfico' },
  { id: 'dynamic', label: 'Dinâmico' },
  { id: 'dramatic', label: 'Dramático (Slow)' },
  { id: 'editorial', label: 'Editorial' },
];

const PT_VOICES = [
  { id: 'pt-BR-AntonioNeural', label: 'Antonio (Masculina Natural)' },
  { id: 'pt-BR-FabioNeural', label: 'Fábio (Apresentador / Locutor)' },
  { id: 'pt-BR-FranciscaNeural', label: 'Francisca (Feminina Natural)' },
  { id: 'pt-BR-ThalitaMultilingualNeural', label: 'Thalita (Jovem Expressiva)' },
];

const TALKING_EMOTIONS = [
  { id: 'Happiness', label: 'Alegre / Sorridente' },
  { id: 'Neutral', label: 'Natural / Neutro' },
  { id: 'Surprise', label: 'Surpreso' },
  { id: 'Sadness', label: 'Sério / Emocionado' },
  { id: 'Anger', label: 'Intenso / Bravo' },
];

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [showOpenInBrowser, setShowOpenInBrowser] = useState(false);
  const [activeTab, setActiveTab] = useState<'studio' | 'gallery'>('studio');

  // Studio state
  const [photos, setPhotos] = useState<UploadedPhoto[]>([]);
  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState('');
  const [engine, setEngine] = useState<VideoEngine>('hf-wan-22');
  const [hfToken, setHfToken] = useState(() => {
    try {
      return sessionStorage.getItem('mind_hf_token') || '';
    } catch {
      return '';
    }
  });
  const [adminHfToken, setAdminHfToken] = useState('');
  const [isSavingAdminHf, setIsSavingAdminHf] = useState(false);
  const [adminHfStatus, setAdminHfStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [showOwnHfToken, setShowOwnHfToken] = useState(false);
  const [colabUrl, setColabUrl] = useState('');
  const [colabSecret, setColabSecret] = useState('');
  const [hasWorkerSecret, setHasWorkerSecret] = useState(false);
  const [colabStatus, setColabStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [isSavingAdminGpu, setIsSavingAdminGpu] = useState(false);
  const [showAdminModal, setShowAdminModal] = useState(false);
  const [showAdvancedEngines, setShowAdvancedEngines] = useState(false);
  const [serverGpuStatus, setServerGpuStatus] = useState<{
    configured: boolean;
    gpuLabel: string;
    hfConfigured: boolean;
    hfAccount: string;
  }>({ configured: false, gpuLabel: '', hfConfigured: false, hfAccount: '' });
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>('16:9');
  const [motionStyle, setMotionStyle] = useState<MotionStyle>('cinematic');
  const [colorGrade, setColorGrade] = useState<ColorGrade>('auto');
  const [durationSec, setDurationSec] = useState<number>(5);
  const [showCaption, setShowCaption] = useState<boolean>(false);

  // Generation state
  const [isGenerating, setIsGenerating] = useState(false);
  const [progress, setProgress] = useState(0);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [etaSeconds, setEtaSeconds] = useState<number | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [videoExtension, setVideoExtension] = useState<string>('mp4');
  const [lastDirection, setLastDirection] = useState<PromptDirection | null>(null);
  const [enhancedPromptUsed, setEnhancedPromptUsed] = useState<string | null>(null);
  const [generatedClips, setGeneratedClips] = useState<string[]>([]);
  const [directorMode, setDirectorMode] = useState<boolean>(false);
  const [composedSceneUrl, setComposedSceneUrl] = useState<string | null>(null);
  const [isComposingScene, setIsComposingScene] = useState<boolean>(false);
  const [voiceId, setVoiceId] = useState<string>('pt-BR-AntonioNeural');
  const [talkingEmotion, setTalkingEmotion] = useState<string>('Happiness');
  const [narrationText, setNarrationText] = useState<string>('');
  const [voicePreviewUrl, setVoicePreviewUrl] = useState<string | null>(null);
  const [isGeneratingVoice, setIsGeneratingVoice] = useState<boolean>(false);

  const formatClock = (sec: number): string => {
    const s = Math.max(0, Math.floor(sec));
    const mins = Math.floor(s / 60);
    const rem = s % 60;
    return `${mins}:${rem.toString().padStart(2, '0')}`;
  };

  const formatEta = (sec: number | null): string => {
    if (sec === null || !Number.isFinite(sec)) return 'calculando...';
    if (sec <= 8) return 'alguns segundos';
    const rounded = Math.ceil(sec / 5) * 5;
    if (rounded < 60) return `~${rounded}s`;
    const mins = Math.floor(rounded / 60);
    const rem = rounded % 60;
    return rem > 0 ? `~${mins} min ${rem}s` : `~${mins} min`;
  };

  useEffect(() => {
    if (!isGenerating && !isComposingScene) {
      setElapsedSec(0);
      setEtaSeconds(null);
      return;
    }
    const timer = window.setInterval(() => {
      setElapsedSec((prev) => prev + 1);
      setEtaSeconds((prev) => (prev !== null && prev > 1 ? prev - 1 : prev));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isGenerating, isComposingScene]);

  // Scene reference search state
  const [refQuery, setRefQuery] = useState('');
  const [refResults, setRefResults] = useState<
    { id: string; title: string; thumbUrl: string; source: string }[]
  >([]);
  const [isSearchingRefs, setIsSearchingRefs] = useState(false);
  const [addingRefId, setAddingRefId] = useState<string | null>(null);

  // Gallery & Save state
  const [savedVideos, setSavedVideos] = useState<VideoProjectDoc[]>([]);
  const [isSaving, setIsSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const standaloneUrl = useMemo(() => getStandaloneUrl().toString(), []);
  const isAdmin = user?.email === 'brunobdantas@gmail.com';

  useEffect(() => {
    if (isEmbeddedIframe()) {
      setShowOpenInBrowser(true);
    }
    fetch('/api/gpu-status')
      .then((r) => r.json())
      .then((d) => {
        if (d?.ok) {
          setServerGpuStatus({
            configured: Boolean(d.configured),
            gpuLabel: d.gpuLabel || '',
            hfConfigured: Boolean(d.hfConfigured),
            hfAccount: d.hfAccount || '',
          });
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    let unsubVideos: (() => void) | null = null;
    const unsubAuth = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setAuthLoading(false);

      if (unsubVideos) {
        unsubVideos();
        unsubVideos = null;
      }

      if (!currentUser) {
        setSavedVideos([]);
        return;
      }

      const videosQuery = query(
        collection(db, 'videos'),
        where('ownerId', '==', currentUser.uid)
      );

      unsubVideos = onSnapshot(
        videosQuery,
        (snapshot) => {
          const items: VideoProjectDoc[] = snapshot.docs.map((docSnap) => ({
            id: docSnap.id,
            ...(docSnap.data() as Omit<VideoProjectDoc, 'id'>),
          }));
          items.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
          setSavedVideos(items);
        },
        (err) => {
          handleFirestoreError(err, OperationType.LIST, 'videos');
        }
      );
    });

    return () => {
      unsubAuth();
      if (unsubVideos) unsubVideos();
    };
  }, []);

  const handleSignIn = async (): Promise<User | null> => {
    setErrorBanner(null);
    try {
      const signedInUser = await signInWithGoogle();
      return signedInUser;
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code || '';
      if (
        code === 'auth/popup-blocked' ||
        code === 'auth/popup-closed-by-user' ||
        code === 'auth/cancelled-popup-request' ||
        code === 'auth/unauthorized-domain'
      ) {
        setShowOpenInBrowser(true);
        setErrorBanner(
          'O login em janela pop-up foi bloqueado ou cancelado. Abra o app em uma nova aba do navegador para entrar com sua conta Google.'
        );
      } else {
        setErrorBanner('Não foi possível entrar com o Google agora. Tente novamente.');
      }
      return null;
    }
  };

  const handleFileSelection = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setErrorBanner(null);
    const remainingSlots = Math.max(0, 6 - photos.length);
    const selected = Array.from(files)
      .filter((f) => f.type.startsWith('image/'))
      .slice(0, remainingSlots);

    if (selected.length === 0) {
      setErrorBanner('Você pode enviar no máximo 6 fotos (JPG, PNG ou WebP).');
      return;
    }

    try {
      const prepared = await Promise.all(selected.map(preparePhotoItem));
      setPhotos((prev) => [...prev, ...prepared]);
    } catch {
      setErrorBanner('Não foi possível ler uma das imagens selecionadas.');
    }
  };

  const movePhoto = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= photos.length) return;
    setPhotos((prev) => {
      const next = [...prev];
      const [item] = next.splice(index, 1);
      next.splice(target, 0, item);
      return next;
    });
  };

  const removePhoto = (id: string) => {
    setPhotos((prev) => {
      const target = prev.find((p) => p.id === id);
      if (target?.previewUrl?.startsWith('blob:')) {
        URL.revokeObjectURL(target.previewUrl);
      }
      return prev.filter((p) => p.id !== id);
    });
  };

  const runLocalRender = async (
    imageSources: string[],
    promptText: string,
    opts?: {
      aspectRatio?: AspectRatio;
      motionStyle?: MotionStyle;
      colorGrade?: ColorGrade;
      durationSec?: number;
      showCaption?: boolean;
      narrationAudioUrl?: string;
    }
  ) => {
    const activeAspect = opts?.aspectRatio ?? aspectRatio;
    const activeMotion = opts?.motionStyle ?? motionStyle;
    const activeGrade = opts?.colorGrade ?? colorGrade;
    const activeDuration = opts?.durationSec ?? durationSec;
    const activeCaption = opts?.showCaption ?? showCaption;

    const direction = analyzePromptLocally(promptText);
    const resolvedGrade = activeGrade === 'auto' ? direction.colorGrade : activeGrade;
    setLastDirection({ ...direction, colorGrade: resolvedGrade });

    const localStartMs = Date.now();
    setEtaSeconds(Math.max(4, activeDuration));
    setStatusMessage('Renderizando quadros cinematográficos em 30 FPS...');
    const result = await renderCinematicVideo({
      imageSources,
      prompt: promptText,
      aspectRatio: activeAspect,
      motionStyle: activeMotion,
      colorGrade: resolvedGrade,
      particles: direction.particles,
      letterbox: direction.letterbox,
      durationSec: activeDuration,
      showCaption: activeCaption,
      onProgress: (p) => {
        setProgress(opts?.narrationAudioUrl ? Math.round(p * 0.85) : p);
        if (p >= 5 && p < 100) {
          const elapsed = (Date.now() - localStartMs) / 1000;
          setEtaSeconds(Math.max(1, Math.round((elapsed / p) * (100 - p))));
        }
      },
    });

    let finalUrl = result.url;
    let finalExt = result.extension;
    let narrated = false;

    if (opts?.narrationAudioUrl) {
      try {
        setStatusMessage('Mixando narração em português no vídeo...');
        setProgress(88);
        const muxed = await muxVideoWithAudio(finalUrl, opts.narrationAudioUrl, (p) => {
          setProgress(88 + Math.round(p * 0.12));
        });
        if (finalUrl.startsWith('blob:')) {
          URL.revokeObjectURL(finalUrl);
        }
        finalUrl = muxed.url;
        finalExt = muxed.extension;
        narrated = true;
      } catch (muxErr) {
        console.warn('Local render audio mux fallback:', muxErr);
        setErrorBanner(
          'O vídeo foi gerado, mas seu navegador bloqueou a mixagem automática da narração. Você pode ouvir a voz no player.'
        );
      }
    }

    if (videoUrl && videoUrl.startsWith('blob:')) {
      URL.revokeObjectURL(videoUrl);
    }
    setVideoUrl(finalUrl);
    setVideoExtension(finalExt);
    setProgress(100);
    setSavedNotice(false);
    setStatusMessage(
      narrated
        ? 'Vídeo com narração PT-BR pronto! Você já pode assistir, baixar ou salvar na sua galeria.'
        : 'Vídeo pronto! Você já pode assistir, baixar ou salvar na sua galeria.'
    );
  };

  const handleSearchReferences = async () => {
    const q = refQuery.trim();
    if (q.length < 2) return;
    setErrorBanner(null);
    setIsSearchingRefs(true);
    try {
      const resp = await fetch(`/api/search-scene-references?q=${encodeURIComponent(q)}`);
      const data = await resp.json();
      if (data.ok && Array.isArray(data.items)) {
        setRefResults(data.items);
        if (data.items.length === 0) {
          setErrorBanner('Nenhuma imagem de referência encontrada para esse termo. Tente outro termo ou cole o link de um vídeo do YouTube.');
        }
      } else {
        setErrorBanner(data.error || 'Não foi possível buscar referências agora.');
      }
    } catch {
      setErrorBanner('Erro de conexão ao buscar referências.');
    } finally {
      setIsSearchingRefs(false);
    }
  };

  const handleAddReference = async (item: {
    id: string;
    title: string;
    thumbUrl: string;
    source: string;
  }) => {
    if (photos.length >= 6) {
      setErrorBanner('Você já atingiu o limite de 6 fotos. Remova uma para adicionar a referência.');
      return;
    }
    setAddingRefId(item.id);
    setErrorBanner(null);
    try {
      const resp = await fetch('/api/fetch-reference-image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: item.thumbUrl }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok || !data.dataUrl) {
        setErrorBanner(data.error || 'Não foi possível carregar essa imagem de referência.');
        return;
      }
      const [frameDataUrl, thumbnailDataUrl] = await Promise.all([
        compressDataUrl(data.dataUrl, 640, 0.72, 118000),
        compressDataUrl(data.dataUrl, 420, 0.68, 195000),
      ]);
      setPhotos((prev) => [
        ...prev,
        {
          id: `ref-${item.id}-${Date.now()}`,
          name: item.title || 'Referência de Cenário',
          previewUrl: data.dataUrl,
          aiDataUrl: data.dataUrl,
          frameDataUrl,
          thumbnailDataUrl,
        },
      ]);
    } catch {
      setErrorBanner('Falha ao baixar a imagem de referência.');
    } finally {
      setAddingRefId(null);
    }
  };

  const ensureAuthTokenForAi = async (): Promise<string | null> => {
    let currentUser = auth.currentUser;
    if (!currentUser) {
      currentUser = await handleSignIn();
      if (!currentUser) {
        setErrorBanner('Entre com sua conta Google para gerar vídeos com IA.');
        return null;
      }
    }
    return currentUser.getIdToken();
  };

  const requestComposedScene = async (
    sourceImageDataUrl: string,
    promptText: string,
    idToken: string
  ): Promise<string | null> => {
    const resp = await fetch('/api/compose-scene', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        prompt: promptText,
        imageDataUrl: sourceImageDataUrl,
        hfToken: hfToken.trim(),
      }),
    });
    const data = await resp.json();
    if (!resp.ok || !data.ok || !data.sceneImageDataUrl) {
      throw new Error(
        data.message ||
          data.error ||
          'Não foi possível compor a cena (Etapa 1). Verifique seu token gratuito do Hugging Face.'
      );
    }
    return data.sceneImageDataUrl as string;
  };

  const handlePreviewScene = async () => {
    if (photos.length === 0) {
      setErrorBanner('Envie a foto da pessoa antes de compor a cena.');
      return;
    }
    if (prompt.trim().length < 3) {
      setErrorBanner('Escreva no prompt o cenário onde você quer colocar a pessoa.');
      return;
    }

    setErrorBanner(null);
    const idToken = await ensureAuthTokenForAi();
    if (!idToken) return;

    setIsComposingScene(true);
    setStatusMessage('Etapa 1: Colocando a pessoa da foto dentro do cenário do prompt (Qwen-Image-Edit / FLUX)...');
    try {
      const sceneUrl = await requestComposedScene(
        photos[0].aiDataUrl || photos[0].frameDataUrl,
        prompt.trim(),
        idToken
      );
      if (sceneUrl) {
        setComposedSceneUrl(sceneUrl);
        setStatusMessage('Cena (Quadro 1) pronta! Agora clique em "Criar Vídeo Agora" para animar com áudio.');
      }
    } catch (err: unknown) {
      setErrorBanner(err instanceof Error ? err.message : 'Erro ao compor a cena.');
      setStatusMessage(null);
    } finally {
      setIsComposingScene(false);
    }
  };

  const handleOpenAdminModal = async () => {
    setShowAdminModal(true);
    setColabStatus(null);
    setColabSecret('');
    setAdminHfStatus(null);
    setAdminHfToken('');
    if (!auth.currentUser) return;
    try {
      const idToken = await auth.currentUser.getIdToken();
      const resp = await fetch('/api/admin/gpu-config', {
        headers: { Authorization: `Bearer ${idToken}` },
      });
      const data = await resp.json();
      if (data.ok) {
        setColabUrl(data.colabUrl || '');
        setHasWorkerSecret(Boolean(data.hasWorkerSecret));
        setServerGpuStatus((prev) => ({
          ...prev,
          configured: Boolean(data.colabUrl),
          gpuLabel: data.gpuLabel || '',
          hfConfigured: Boolean(data.hasHfToken),
          hfAccount: data.hfAccount || '',
        }));
        if (data.hasHfToken) {
          setAdminHfStatus({
            ok: true,
            text: `Token Hugging Face ativo no servidor (${data.hfAccount || 'conta conectada'})`,
          });
        }
        if (data.colabUrl) {
          setColabStatus({
            ok: true,
            text: `GPU Colab ativa: ${data.gpuLabel || 'Conectada'}${data.hasWorkerSecret ? ' · Chave protegida' : ''}`,
          });
        }
      }
    } catch {
      // ignore initial load error
    }
  };

  const handleSaveAdminHfToken = async (nextToken: string) => {
    if (!auth.currentUser) return;
    setIsSavingAdminHf(true);
    setAdminHfStatus(null);
    try {
      const idToken = await auth.currentUser.getIdToken();
      const resp = await fetch('/api/admin/hf-token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ hfToken: nextToken.trim() }),
      });
      const data = await resp.json();
      if (data.ok) {
        setAdminHfToken('');
        const active = Boolean(data.hasHfToken);
        setServerGpuStatus((prev) => ({
          ...prev,
          hfConfigured: active,
          hfAccount: data.hfAccount || '',
        }));
        setAdminHfStatus({
          ok: true,
          text: active
            ? `Token validado e ativado para todos! Conta HF: ${data.hfAccount || 'conectada'}`
            : 'Token Hugging Face removido do servidor.',
        });
      } else {
        setAdminHfStatus({
          ok: false,
          text: data.error || 'Não foi possível validar o token do Hugging Face.',
        });
      }
    } catch {
      setAdminHfStatus({ ok: false, text: 'Erro de rede ao salvar o token do Hugging Face.' });
    } finally {
      setIsSavingAdminHf(false);
    }
  };

  const handleSaveAdminGpu = async (nextUrl: string, clearSecret = false) => {
    if (!auth.currentUser) return;
    setIsSavingAdminGpu(true);
    setColabStatus(null);
    try {
      const idToken = await auth.currentUser.getIdToken();
      const resp = await fetch('/api/admin/gpu-config', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          colabUrl: nextUrl.trim(),
          colabSecret: colabSecret.trim(),
          clearSecret,
        }),
      });
      const data = await resp.json();
      if (data.ok) {
        setColabUrl(data.colabUrl || '');
        setColabSecret('');
        setHasWorkerSecret(Boolean(data.hasWorkerSecret));
        const active = Boolean(data.colabUrl);
        setServerGpuStatus((prev) => ({
          ...prev,
          configured: active,
          gpuLabel: data.gpuLabel || '',
        }));
        setColabStatus({
          ok: true,
          text: active
            ? `Ativado para todos os usuários! GPU: ${data.gpuLabel || 'Conectada'}${data.hasWorkerSecret ? ' · Chave protegida' : ''}`
            : 'GPU desativada no servidor.',
        });
      } else {
        setColabStatus({
          ok: false,
          text: data.error || 'Não foi possível salvar a configuração da GPU.',
        });
      }
    } catch {
      setColabStatus({ ok: false, text: 'Erro de rede ao salvar a configuração da GPU.' });
    } finally {
      setIsSavingAdminGpu(false);
    }
  };

  const requestVoiceAudio = async (text: string, idToken: string): Promise<string> => {
    const resp = await fetch('/api/tts-preview', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ text: text.trim(), voice: voiceId }),
    });
    const data = await resp.json();
    if (!resp.ok || !data.ok || !data.audioDataUrl) {
      throw new Error(data.error || 'Não foi possível gerar a voz em português.');
    }
    return data.audioDataUrl as string;
  };

  const handlePreviewVoice = async (textOverride?: string) => {
    const targetText = (textOverride ?? (engine === 'talking-photo' ? prompt : narrationText)).trim();
    if (targetText.length < 2) {
      setErrorBanner('Escreva primeiro a fala em português para ouvir a prévia da voz.');
      return;
    }
    setErrorBanner(null);
    const idToken = await ensureAuthTokenForAi();
    if (!idToken) return;

    setIsGeneratingVoice(true);
    try {
      const audioUrl = await requestVoiceAudio(targetText, idToken);
      setVoicePreviewUrl(audioUrl);
    } catch (err: unknown) {
      setErrorBanner(err instanceof Error ? err.message : 'Erro ao gerar prévia da voz.');
    } finally {
      setIsGeneratingVoice(false);
    }
  };

  const handleGenerateVideo = async () => {
    if (photos.length === 0) {
      setErrorBanner('Envie pelo menos 1 foto antes de gerar o vídeo.');
      return;
    }
    if (prompt.trim().length < 3) {
      setErrorBanner(
        engine === 'talking-photo'
          ? 'Escreva a fala em português que a pessoa da foto vai dizer.'
          : 'Escreva um prompt descrevendo o movimento, clima ou estilo do vídeo.'
      );
      return;
    }

    setErrorBanner(null);
    setStatusMessage(null);
    setEnhancedPromptUsed(null);
    setGeneratedClips([]);

    let aiIdToken: string | null = null;
    const needsAuth =
      engine !== 'studio-local' || narrationText.trim().length >= 2;
    if (needsAuth) {
      aiIdToken = await ensureAuthTokenForAi();
      if (!aiIdToken) return;
    }

    setIsGenerating(true);
    setProgress(5);

    try {
      if (engine !== 'studio-local' && aiIdToken) {
        const isTalkingPhoto = engine === 'talking-photo';
        const modelLabel = isTalkingPhoto
          ? 'Foto Falante · Lip-Sync (PT-BR)'
          : engine === 'colab-gpu'
            ? 'Mind IA HD (Wan 2.2 · Colab GPU)'
            : engine === 'hf-wan-22'
              ? 'Wan 2.2 14B (ZeroGPU)'
              : 'Lightricks LTX-2.5 (ZeroGPU)';
        const clipCount = isTalkingPhoto
          ? 1
          : Math.max(1, Math.min(4, Math.round(durationSec / 5)));
        const scenePrompts = isTalkingPhoto
          ? [prompt.trim()]
          : splitPromptIntoScenes(prompt.trim(), clipCount);

        const firstPhotoHd = photos[0].aiDataUrl || photos[0].frameDataUrl;
        let initialSceneFrame = firstPhotoHd;
        if (directorMode && engine !== 'colab-gpu' && !isTalkingPhoto) {
          if (composedSceneUrl) {
            initialSceneFrame = composedSceneUrl;
          } else {
            setStatusMessage(
              'Etapa 1/2: Colocando a pessoa da foto no cenário do prompt (Qwen-Image-Edit / FLUX)...'
            );
            setProgress(10);
            const composed = await requestComposedScene(
              firstPhotoHd,
              prompt.trim(),
              aiIdToken
            );
            if (composed) {
              initialSceneFrame = composed;
              setComposedSceneUrl(composed);
            }
            setProgress(20);
          }
        }

        const clips: string[] = [];
        let lastEnhanced: string | null = null;
        let lastModelId: string = modelLabel;
        let nextStartFrame = initialSceneFrame;
        let partialStopWarning: string | null = null;

        for (let i = 0; i < clipCount; i++) {
          const baseOffset = directorMode && engine !== 'colab-gpu' && !isTalkingPhoto ? 20 : 5;
          const span = 85 - baseOffset;
          const clipStartPct = baseOffset + Math.round((i / clipCount) * span);
          const clipEndPct = baseOffset + Math.round(((i + 0.9) / clipCount) * span);
          setProgress(Math.max(baseOffset, clipStartPct));

          const startImageForClip =
            i === 0
              ? initialSceneFrame
              : !(directorMode && engine !== 'colab-gpu') && i < photos.length
                ? photos[i].aiDataUrl || photos[i].frameDataUrl
                : nextStartFrame;

          const lastImageForClip =
            !directorMode && engine === 'hf-wan-22' && i + 1 < photos.length && clipCount === 1
              ? photos[photos.length - 1].aiDataUrl || photos[photos.length - 1].frameDataUrl
              : '';

          setStatusMessage(
            isTalkingPhoto
              ? 'Gerando voz neural em português e sincronizando lábios na foto...'
              : clipCount > 1
                ? `Gerando clipe ${i + 1} de ${clipCount} (${(i + 1) * 5}s) no ${modelLabel}...`
                : `Gerando vídeo de 5s no ${modelLabel}... (30 a 60 segundos)`
          );
          if (engine !== 'colab-gpu') {
            setEtaSeconds(isTalkingPhoto ? 35 : (clipCount - i) * 38);
          }

          const ticker = window.setInterval(() => {
            setProgress((prev) => (prev < clipEndPct ? prev + 2 : prev));
          }, 1800);

          try {
            const resp = await fetch('/api/generate-ai-video', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${aiIdToken}`,
              },
              body: JSON.stringify({
                prompt: scenePrompts[i],
                imageDataUrl: startImageForClip,
                lastImageDataUrl: lastImageForClip,
                engine,
                aspectRatio,
                durationSec: 5,
                hfToken: hfToken.trim(),
                voice: voiceId,
                emotion: talkingEmotion,
              }),
            });

            const data = await resp.json();
            let resolvedVideoUrl: string | null = data.videoDataUrl || null;
            let resolvedModelId: string | null = data.modelId || null;
            if (data.enhancedPrompt) lastEnhanced = data.enhancedPrompt;
            if (data.audioDataUrl) setVoicePreviewUrl(data.audioDataUrl);

            if (resp.ok && data.ok && data.asyncJob && data.jobId) {
              window.clearInterval(ticker);
              let retryCount = 0;
              const maxPolls = 180; // ~10 min max
              let jobError: string | null = null;
              let clipRunStartMs: number | null = null;
              const remainingClipsAfter = clipCount - 1 - i;
              setEtaSeconds((remainingClipsAfter + 1) * 140);

              for (let poll = 0; poll < maxPolls; poll++) {
                await new Promise((r) => setTimeout(r, 3500));
                const freshToken = (await auth.currentUser?.getIdToken()) || aiIdToken;
                const pollResp = await fetch(`/api/gpu-jobs/${data.jobId}`, {
                  headers: { Authorization: `Bearer ${freshToken}` },
                });
                const jobData = await pollResp.json();

                if (jobData.status === 'retry') {
                  retryCount++;
                  if (retryCount >= 6) {
                    jobError = 'A conexão com a GPU foi interrompida durante a geração.';
                    break;
                  }
                  continue;
                }
                retryCount = 0;

                if (!jobData.ok || jobData.status === 'error') {
                  jobError = jobData.error || 'Erro durante a geração na GPU.';
                  break;
                }

                const pct = typeof jobData.progress === 'number' ? jobData.progress : 5;
                const mappedPct = Math.round(
                  clipStartPct + (pct / 100) * Math.max(1, clipEndPct - clipStartPct)
                );
                setProgress(Math.min(clipEndPct, Math.max(clipStartPct, mappedPct)));

                const clipPrefix = clipCount > 1 ? `Clipe ${i + 1}/${clipCount} · ` : '';
                if (jobData.status === 'queued') {
                  setStatusMessage(`${clipPrefix}Na fila da GPU (${modelLabel})...`);
                } else if (jobData.status === 'encoding') {
                  setStatusMessage(`${clipPrefix}Codificando vídeo MP4 em alta qualidade...`);
                  setEtaSeconds(remainingClipsAfter * 140 + 6);
                } else if (jobData.status === 'running') {
                  if (clipRunStartMs === null) {
                    clipRunStartMs = Date.now();
                  }
                  if (jobData.step >= 1 && jobData.totalSteps > 0) {
                    const elapsedClipSec = Math.max(1, (Date.now() - clipRunStartMs) / 1000);
                    const secPerStep = elapsedClipSec / jobData.step;
                    const remSteps = Math.max(0, jobData.totalSteps - jobData.step);
                    const remCurrentSec = remSteps * secPerStep + 6;
                    const futureClipsSec =
                      remainingClipsAfter * (jobData.totalSteps * secPerStep + 8);
                    setEtaSeconds(Math.max(5, Math.round(remCurrentSec + futureClipsSec)));
                  }
                  const stepInfo =
                    jobData.step && jobData.totalSteps
                      ? ` · passo ${jobData.step}/${jobData.totalSteps}`
                      : '';
                  setStatusMessage(
                    `${clipPrefix}Renderizando em HD na GPU (${pct}%${stepInfo})...`
                  );
                } else if (jobData.status === 'done' && jobData.videoDataUrl) {
                  resolvedVideoUrl = jobData.videoDataUrl;
                  if (jobData.modelId) resolvedModelId = jobData.modelId;
                  break;
                }
              }

              if (!resolvedVideoUrl) {
                const errMsg =
                  jobError || 'A geração na GPU demorou demais ou foi interrompida.';
                if (clips.length === 0) {
                  setErrorBanner(errMsg);
                  setStatusMessage(null);
                  return;
                }
                partialStopWarning = `Clipe ${i + 1} interrompido (${errMsg}) — os ${clips.length} clipe(s) já gerados foram preservados e unidos abaixo.`;
                break;
              }
            } else if (!resp.ok || !data.ok || !resolvedVideoUrl) {
              const errMsg =
                data.message ||
                data.error ||
                'Não foi possível gerar o vídeo na GPU gratuita agora.';
              if (clips.length === 0) {
                setErrorBanner(errMsg);
                setStatusMessage(null);
                return;
              }
              partialStopWarning = `Clipe ${i + 1} interrompido (${errMsg}) — os ${clips.length} clipe(s) já gerados foram preservados e unidos abaixo.`;
              break;
            }

            clips.push(resolvedVideoUrl);
            setGeneratedClips([...clips]);
            if (resolvedModelId) lastModelId = resolvedModelId;

            // Extract last frame if another clip is coming and no next uploaded photo
            if (i + 1 < clipCount && i + 1 >= photos.length) {
              setStatusMessage(
                `Clipe ${i + 1}/${clipCount} pronto! Extraindo último frame para continuidade...`
              );
              try {
                nextStartFrame = await extractLastFrameDataUrl(resolvedVideoUrl);
              } catch {
                nextStartFrame = startImageForClip;
              }
            }
          } finally {
            window.clearInterval(ticker);
          }
        }

        if (clips.length === 0) return;

        if (videoUrl && videoUrl.startsWith('blob:')) {
          URL.revokeObjectURL(videoUrl);
        }

        let finalVideoUrl = clips[0];
        let finalExt = 'mp4';

        if (clips.length === 1) {
          setProgress(90);
        } else {
          setStatusMessage(`Unindo ${clips.length} clipes em um único vídeo contínuo...`);
          setProgress(86);
          const stitched = await stitchVideoClips(clips, (p) => {
            setProgress(86 + Math.round(p * 0.08));
          });
          finalVideoUrl = stitched.url;
          finalExt = stitched.extension;
        }

        let narrated = false;
        if (!isTalkingPhoto && engine !== 'hf-ltx-video' && narrationText.trim().length >= 2) {
          try {
            setStatusMessage('Gerando voz neural em português e mixando no vídeo...');
            setProgress(94);
            const audioUrl = await requestVoiceAudio(narrationText.trim(), aiIdToken);
            setVoicePreviewUrl(audioUrl);
            const muxed = await muxVideoWithAudio(finalVideoUrl, audioUrl, (p) => {
              setProgress(94 + Math.round(p * 0.06));
            });
            if (finalVideoUrl.startsWith('blob:')) {
              URL.revokeObjectURL(finalVideoUrl);
            }
            finalVideoUrl = muxed.url;
            finalExt = muxed.extension;
            narrated = true;
          } catch (muxErr) {
            console.warn('Audio mux fallback:', muxErr);
            partialStopWarning =
              'O vídeo foi gerado com sucesso, mas seu navegador bloqueou a mixagem automática da narração. Você ainda pode ouvir a voz gerada no player abaixo.';
          }
        }

        setVideoUrl(finalVideoUrl);
        setVideoExtension(finalExt);
        setProgress(100);
        setLastDirection(analyzePromptLocally(prompt));
        if (lastEnhanced) setEnhancedPromptUsed(lastEnhanced);
        setSavedNotice(false);
        if (partialStopWarning) {
          setErrorBanner(partialStopWarning);
        }
        setStatusMessage(
          isTalkingPhoto
            ? `Foto Falante pronta (${lastModelId})! Assista com som ligado, baixe ou salve na galeria.`
            : clips.length > 1
              ? `Vídeo contínuo de ~${clips.length * 5}s pronto (${clips.length} clipes no ${lastModelId}${narrated ? ' + Voz PT-BR' : ''})!`
              : `Vídeo gerado por IA real (${lastModelId}${narrated ? ' + Voz PT-BR' : ''})! Você já pode assistir, baixar ou salvar na galeria.`
        );
        return;
      }

      let localNarrationUrl: string | undefined;
      if (narrationText.trim().length >= 2 && aiIdToken) {
        setStatusMessage('Gerando voz neural em português (0 GPU)...');
        setProgress(8);
        localNarrationUrl = await requestVoiceAudio(narrationText.trim(), aiIdToken);
        setVoicePreviewUrl(localNarrationUrl);
      }

      await runLocalRender(
        photos.map((p) => p.previewUrl),
        prompt.trim(),
        localNarrationUrl ? { narrationAudioUrl: localNarrationUrl } : undefined
      );
    } catch (err: unknown) {
      setErrorBanner(
        err instanceof Error ? err.message : 'Ocorreu um erro ao gerar o vídeo. Tente novamente.'
      );
    } finally {
      setIsGenerating(false);
    }
  };

  const handleSaveToGallery = async () => {
    if (photos.length === 0 || !prompt.trim()) {
      setErrorBanner('Gere um vídeo com foto e prompt antes de salvar na galeria.');
      return;
    }

    setErrorBanner(null);
    setIsSaving(true);
    try {
      let currentUser = auth.currentUser;
      if (!currentUser) {
        currentUser = await handleSignIn();
        if (!currentUser) {
          setIsSaving(false);
          return;
        }
      }

      const direction = lastDirection || analyzePromptLocally(prompt);
      const nowIso = new Date().toISOString();
      const safeTitle = (title.trim() || direction.suggestedTitle).slice(0, 120);

      const safeThumbnail =
        photos[0].thumbnailDataUrl.length <= 198000
          ? photos[0].thumbnailDataUrl
          : await compressDataUrl(photos[0].thumbnailDataUrl, 420, 0.65, 195000);

      const safeFrames = await Promise.all(
        photos.slice(0, 6).map((p) =>
          p.frameDataUrl.length <= 118000
            ? Promise.resolve(p.frameDataUrl)
            : compressDataUrl(p.frameDataUrl, 640, 0.65, 118000)
        )
      );

      const payload = {
        ownerId: currentUser.uid,
        title: safeTitle,
        prompt: prompt.trim().slice(0, 5000),
        engine: engine === 'talking-photo' ? 'hf-wan-22' : engine,
        aspectRatio,
        motionStyle,
        colorGrade,
        durationSec,
        photoCount: photos.length,
        thumbnailDataUrl: safeThumbnail,
        storyboardFrames: safeFrames,
        showCaption,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      await addDoc(collection(db, 'videos'), payload);
      setSavedNotice(true);
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.CREATE, 'videos');
      } catch {
        setErrorBanner('Não foi possível salvar o projeto na sua galeria.');
      }
    } finally {
      setIsSaving(false);
    }
  };

  const handleReplayFromGallery = async (project: VideoProjectDoc) => {
    setActiveTab('studio');
    setTitle(project.title);
    setPrompt(project.prompt);
    setEngine(project.engine);
    setAspectRatio(project.aspectRatio);
    setMotionStyle(project.motionStyle);
    setColorGrade(project.colorGrade);
    setDurationSec(project.durationSec);
    setShowCaption(project.showCaption);
    setPhotos(
      project.storyboardFrames.map((frame, i) => ({
        id: `${project.id}-${i}`,
        name: `Foto ${i + 1}`,
        previewUrl: frame,
        frameDataUrl: frame,
        thumbnailDataUrl: i === 0 ? project.thumbnailDataUrl : frame,
      }))
    );

    setErrorBanner(null);
    setIsGenerating(true);
    setProgress(5);
    try {
      await runLocalRender(project.storyboardFrames, project.prompt, {
        aspectRatio: project.aspectRatio,
        motionStyle: project.motionStyle,
        colorGrade: project.colorGrade,
        durationSec: project.durationSec,
        showCaption: project.showCaption,
      });
      if (project.engine !== 'studio-local') {
        setStatusMessage(
          'Prévia de storyboard carregada! Como o vídeo original de IA não fica armazenado em nuvem, clique em "Criar Vídeo Agora" se quiser gerar novamente com IA.'
        );
      }
    } catch (err: unknown) {
      setErrorBanner(
        err instanceof Error ? err.message : 'Erro ao re-renderizar o vídeo salvo.'
      );
    } finally {
      setIsGenerating(false);
    }
  };

  const handleDeleteProject = async (projectId: string) => {
    setDeletingId(projectId);
    try {
      await deleteDoc(doc(db, 'videos', projectId));
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.DELETE, `videos/${projectId}`);
      } catch {
        setErrorBanner('Não foi possível excluir este vídeo da galeria.');
      }
    } finally {
      setDeletingId(null);
    }
  };

  const handleCopyPrompt = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleDownloadVideo = () => {
    if (!videoUrl) return;
    const a = document.createElement('a');
    a.href = videoUrl;
    const slug = (title.trim() || 'mind-video')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    a.download = `${slug || 'mind-video'}.${videoExtension}`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  return (
    <div className="min-h-screen bg-[#090a0f] text-slate-100 flex flex-col">
      {/* Top Navigation */}
      <header className="sticky top-0 z-30 border-b border-white/10 bg-[#090a0f]/85 backdrop-blur-xl">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-amber-400 via-orange-500 to-rose-500 flex items-center justify-center shadow-lg shadow-amber-500/20">
              <Clapperboard className="w-5 h-5 text-slate-950" />
            </div>
            <div>
              <span className="font-display text-lg font-bold tracking-tight text-white">
                Mind
              </span>
              <span className="hidden sm:inline-block ml-2 text-xs px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-400/25">
                Foto → Vídeo
              </span>
            </div>
          </div>

          <nav className="flex items-center gap-1 bg-white/5 p-1 rounded-xl border border-white/10">
            <button
              type="button"
              onClick={() => setActiveTab('studio')}
              className={`px-3.5 py-1.5 rounded-lg text-sm font-medium transition flex items-center gap-1.5 ${
                activeTab === 'studio'
                  ? 'bg-amber-500 text-slate-950 shadow-sm'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              <Wand2 className="w-4 h-4" />
              Estúdio
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('gallery')}
              className={`px-3.5 py-1.5 rounded-lg text-sm font-medium transition flex items-center gap-1.5 ${
                activeTab === 'gallery'
                  ? 'bg-amber-500 text-slate-950 shadow-sm'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              <FolderHeart className="w-4 h-4" />
              Galeria
              {user && savedVideos.length > 0 && (
                <span className="ml-0.5 px-1.5 py-0.2 rounded-full text-xs bg-black/20">
                  {savedVideos.length}
                </span>
              )}
            </button>
          </nav>

          <div className="flex items-center gap-2">
            {authLoading ? (
              <div className="w-8 h-8 rounded-full bg-white/10 animate-pulse" />
            ) : user ? (
              <div className="flex items-center gap-2.5">
                {isAdmin && (
                  <button
                    type="button"
                    onClick={handleOpenAdminModal}
                    className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-xs font-semibold text-white transition flex items-center gap-1.5 cursor-pointer"
                    title="Configurar GPU do servidor (somente Admin)"
                  >
                    <span
                      className={`w-2 h-2 rounded-full ${
                        serverGpuStatus.hfConfigured || serverGpuStatus.configured
                          ? 'bg-emerald-400'
                          : 'bg-amber-400'
                      }`}
                    />
                    <Settings className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Admin GPU</span>
                  </button>
                )}
                {user.photoURL ? (
                  <img
                    src={user.photoURL}
                    alt={user.displayName || 'Usuário'}
                    className="w-8 h-8 rounded-full border border-white/20"
                  />
                ) : (
                  <div className="w-8 h-8 rounded-full bg-amber-500/20 text-amber-300 flex items-center justify-center text-xs font-bold">
                    {(user.displayName || user.email || 'U')[0].toUpperCase()}
                  </div>
                )}
                <span className="hidden md:block text-sm text-slate-300 max-w-[140px] truncate">
                  {user.displayName || user.email}
                </span>
                <button
                  type="button"
                  onClick={signOutUser}
                  className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition"
                  title="Sair"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={handleSignIn}
                className="px-3.5 py-2 rounded-xl bg-white text-slate-950 hover:bg-slate-200 text-sm font-semibold transition flex items-center gap-2 cursor-pointer"
              >
                <LogIn className="w-4 h-4" />
                <span className="hidden sm:inline">Entrar com Google</span>
                <span className="sm:hidden">Entrar</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Admin-only GPU Backend Modal */}
      {showAdminModal && isAdmin && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl bg-[#11131c] border border-white/15 p-5 sm:p-6 space-y-5 shadow-2xl">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Settings className="w-5 h-5 text-emerald-400" />
                <h2 className="text-base font-bold text-white">
                  Painel Admin — GPU do Servidor
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setShowAdminModal(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Section 1: Hugging Face ZeroGPU (100% Mobile, No Colab) */}
            <div className="rounded-xl bg-amber-500/5 border border-amber-400/25 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-amber-200">
                    1. Hugging Face ZeroGPU (Recomendado · 100% Celular)
                  </h3>
                  <p className="text-[11px] text-slate-300 mt-0.5 leading-relaxed">
                    Salve seu token gratuito (tipo <strong>Read</strong>) no servidor para liberar{' '}
                    <strong>Wan 2.2 14B</strong> e <strong>LTX-2.5</strong> direto do celular, sem
                    precisar abrir o Colab.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <a
                  href="https://huggingface.co/settings/tokens/new?tokenType=read"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-3 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/35 text-xs font-semibold text-amber-200 inline-flex items-center gap-1.5 transition"
                >
                  Gerar token grátis (Read)
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
                {serverGpuStatus.hfConfigured && (
                  <span className="text-[11px] font-semibold text-emerald-300">
                    ● Ativo ({serverGpuStatus.hfAccount || 'HF'})
                  </span>
                )}
              </div>

              <input
                type="password"
                value={adminHfToken}
                onChange={(e) => {
                  setAdminHfToken(e.target.value);
                  setAdminHfStatus(null);
                }}
                placeholder={
                  serverGpuStatus.hfConfigured
                    ? 'Cole um novo token (hf_...) para substituir o atual'
                    : 'Cole seu token gratuito do Hugging Face (hf_...)'
                }
                className="w-full rounded-xl bg-[#090a0f] border border-white/15 px-3.5 py-2.5 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-amber-400/60"
              />

              {adminHfStatus && (
                <p
                  className={`text-xs font-medium rounded-xl px-3 py-2 border ${
                    adminHfStatus.ok
                      ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                      : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
                  }`}
                >
                  {adminHfStatus.text}
                </p>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  disabled={isSavingAdminHf || !serverGpuStatus.hfConfigured}
                  onClick={() => handleSaveAdminHfToken('')}
                  className="px-3 py-2 rounded-xl bg-white/5 hover:bg-rose-500/20 disabled:opacity-40 text-xs font-semibold text-slate-300 hover:text-rose-200 transition cursor-pointer"
                >
                  Remover Token
                </button>
                <button
                  type="button"
                  disabled={isSavingAdminHf || !adminHfToken.trim()}
                  onClick={() => handleSaveAdminHfToken(adminHfToken)}
                  className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-bold text-xs transition flex items-center gap-1.5 cursor-pointer"
                >
                  {isSavingAdminHf && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Validar e Salvar Token HF
                </button>
              </div>
            </div>

            {/* Section 2: Google Colab GPU (Optional / Desktop) */}
            <div className="rounded-xl bg-white/[0.03] border border-white/10 p-4 space-y-3">
              <div>
                <h3 className="text-sm font-bold text-white">
                  2. GPU Google Colab (Opcional · Computador)
                </h3>
                <p className="text-[11px] text-slate-400 mt-0.5 leading-relaxed">
                  Opcional para quando estiver no computador e quiser usar sua GPU L4/A100 do Colab
                  sem limite diário do ZeroGPU.
                </p>
              </div>

              <div className="flex flex-wrap gap-2">
                <a
                  href="/api/colab-notebook"
                  download="mind-colab-gpu.ipynb"
                  className="px-3 py-1.5 rounded-lg bg-emerald-500/20 text-emerald-200 border border-emerald-400/30 font-semibold text-xs hover:bg-emerald-500/30 inline-flex items-center gap-1.5 transition"
                >
                  <Download className="w-3.5 h-3.5" />
                  Baixar Notebook (.ipynb)
                </a>
                <a
                  href="https://colab.research.google.com/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-semibold text-white inline-flex items-center gap-1.5 transition"
                >
                  Abrir Google Colab
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-slate-300">
                  URL gerada na Célula 3 do Colab:
                </label>
                <input
                  type="url"
                  value={colabUrl}
                  onChange={(e) => {
                    setColabUrl(e.target.value);
                    setColabStatus(null);
                  }}
                  placeholder="https://xxxx-xxxx.trycloudflare.com"
                  className="w-full rounded-xl bg-[#090a0f] border border-white/15 px-3.5 py-2 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-400/60"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-medium text-slate-300">
                    Chave Secreta do Worker (Célula 3):
                  </label>
                  {hasWorkerSecret && !colabSecret && (
                    <span className="text-[11px] text-emerald-300 font-medium">
                      Já salva no servidor
                    </span>
                  )}
                </div>
                <input
                  type="password"
                  value={colabSecret}
                  onChange={(e) => {
                    setColabSecret(e.target.value);
                    setColabStatus(null);
                  }}
                  placeholder={
                    hasWorkerSecret
                      ? 'Deixe em branco para manter a chave atual ou cole uma nova'
                      : 'Cole a chave secreta gerada na Célula 3'
                  }
                  className="w-full rounded-xl bg-[#090a0f] border border-white/15 px-3.5 py-2 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-400/60"
                />
              </div>

              {colabStatus && (
                <p
                  className={`text-xs font-medium rounded-xl px-3 py-2 border ${
                    colabStatus.ok
                      ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                      : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
                  }`}
                >
                  {colabStatus.text}
                </p>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  disabled={isSavingAdminGpu}
                  onClick={() => handleSaveAdminGpu('')}
                  className="px-3 py-2 rounded-xl bg-white/5 hover:bg-rose-500/20 text-xs font-semibold text-slate-300 hover:text-rose-200 transition cursor-pointer"
                >
                  Desativar Colab
                </button>
                <button
                  type="button"
                  disabled={isSavingAdminGpu || !colabUrl.trim()}
                  onClick={() => handleSaveAdminGpu(colabUrl)}
                  className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-bold text-xs transition flex items-center gap-1.5 cursor-pointer"
                >
                  {isSavingAdminGpu && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Testar e Ativar Colab
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {showOpenInBrowser && !user && (
        <div className="bg-amber-500/10 border-b border-amber-500/25 px-4 py-2.5">
          <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-2 text-xs sm:text-sm text-amber-200">
            <span>
              Para entrar com Google sem bloqueio de pop-up, abra o app em uma aba própria do
              navegador.
            </span>
            <a
              href={standaloneUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-amber-500 text-slate-950 font-semibold hover:bg-amber-400 transition"
            >
              Open in Browser to Sign In
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>
        </div>
      )}

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-8">
        {errorBanner && (
          <div
            role="alert"
            className="mb-6 p-4 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-200 flex items-start justify-between gap-3 text-sm"
          >
            <span>{errorBanner}</span>
            <button
              type="button"
              onClick={() => setErrorBanner(null)}
              className="text-rose-300 hover:text-white shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {activeTab === 'studio' ? (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Left Column: Controls */}
            <section className="lg:col-span-5 space-y-5">
              <div className="rounded-2xl bg-[#11131c] border border-white/10 p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h1 className="text-base font-bold text-white flex items-center gap-2">
                      <ImagePlus className="w-4 h-4 text-amber-400" />
                      1. Suas Fotos ({photos.length}/6)
                    </h1>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Envie de 1 a 6 fotos na ordem em que devem aparecer no vídeo.
                    </p>
                  </div>
                  {photos.length > 0 && photos.length < 6 && (
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="text-xs px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-slate-200 transition"
                    >
                      + Adicionar
                    </button>
                  )}
                </div>

                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    handleFileSelection(e.target.files);
                    e.target.value = '';
                  }}
                />

                {photos.length === 0 ? (
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      handleFileSelection(e.dataTransfer.files);
                    }}
                    className="w-full border-2 border-dashed border-white/15 hover:border-amber-400/60 hover:bg-amber-500/5 rounded-2xl p-8 flex flex-col items-center justify-center gap-2.5 transition cursor-pointer"
                  >
                    <div className="w-12 h-12 rounded-2xl bg-amber-500/15 text-amber-400 flex items-center justify-center">
                      <ImagePlus className="w-6 h-6" />
                    </div>
                    <div className="text-sm font-semibold text-white">
                      Clique ou arraste suas fotos aqui
                    </div>
                    <div className="text-xs text-slate-400">
                      JPG, PNG ou WebP · Até 6 imagens por vídeo
                    </div>
                  </button>
                ) : (
                  <div className="grid grid-cols-3 gap-2.5">
                    {photos.map((photo, idx) => (
                      <div
                        key={photo.id}
                        className="group relative aspect-square rounded-xl overflow-hidden bg-black/40 border border-white/10"
                      >
                        <img
                          src={photo.previewUrl}
                          alt={photo.name}
                          className="w-full h-full object-cover"
                        />
                        <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded-md bg-black/70 text-[10px] font-bold text-white">
                          {idx + 1}
                        </span>
                        <button
                          type="button"
                          onClick={() => removePhoto(photo.id)}
                          className="absolute top-1.5 right-1.5 p-1 rounded-md bg-black/70 text-slate-200 hover:bg-rose-500 hover:text-white transition"
                          title="Remover foto"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                        <div className="absolute bottom-1.5 inset-x-1.5 flex items-center justify-between opacity-90 sm:opacity-0 sm:group-hover:opacity-100 transition">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => movePhoto(idx, -1)}
                            className="p-1 rounded-md bg-black/75 text-white disabled:opacity-30"
                            title="Mover para esquerda"
                          >
                            <ArrowLeft className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === photos.length - 1}
                            onClick={() => movePhoto(idx, 1)}
                            className="p-1 rounded-md bg-black/75 text-white disabled:opacity-30"
                            title="Mover para direita"
                          >
                            <ArrowRight className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* Scene Reference / YouTube Link Search */}
                <div className="pt-3 border-t border-white/10 space-y-2.5">
                  <div className="text-xs font-medium text-slate-300 flex items-center gap-1.5">
                    <Search className="w-3.5 h-3.5 text-amber-400" />
                    Buscar referência de cenário ou colar link do YouTube
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={refQuery}
                      onChange={(e) => setRefQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleSearchReferences();
                        }
                      }}
                      placeholder="Ex.: Silvio Santos palco, estúdio de TV ou link do YouTube..."
                      className="flex-1 rounded-xl bg-[#090a0f] border border-white/10 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-amber-400/60"
                    />
                    <button
                      type="button"
                      disabled={isSearchingRefs || refQuery.trim().length < 2}
                      onClick={handleSearchReferences}
                      className="px-3 py-2 rounded-xl bg-white/10 hover:bg-white/15 disabled:opacity-50 text-xs font-semibold text-white transition flex items-center gap-1.5 cursor-pointer"
                    >
                      {isSearchingRefs ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Search className="w-3.5 h-3.5" />
                      )}
                      Buscar
                    </button>
                  </div>

                  {refResults.length > 0 && (
                    <div className="grid grid-cols-3 gap-2 pt-1">
                      {refResults.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          disabled={addingRefId === item.id}
                          onClick={() => handleAddReference(item)}
                          className="group relative aspect-video rounded-lg overflow-hidden bg-black/50 border border-white/10 hover:border-amber-400/70 transition text-left cursor-pointer"
                          title={`Adicionar referência: ${item.title}`}
                        >
                          <img
                            src={item.thumbUrl}
                            alt={item.title}
                            className="w-full h-full object-cover group-hover:scale-105 transition"
                          />
                          <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/50 to-transparent p-1.5">
                            <div className="text-[10px] text-white font-medium line-clamp-1">
                              {addingRefId === item.id ? 'Adicionando...' : `+ ${item.title}`}
                            </div>
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Prompt & Direction */}
              <div className="rounded-2xl bg-[#11131c] border border-white/10 p-5 space-y-4">
                <div>
                  <h2 className="text-base font-bold text-white flex items-center gap-2">
                    {engine === 'talking-photo' ? (
                      <Mic className="w-4 h-4 text-amber-400" />
                    ) : (
                      <Sparkles className="w-4 h-4 text-amber-400" />
                    )}
                    {engine === 'talking-photo'
                      ? '2. Fala em Português (Foto Falante)'
                      : '2. Descreva o Vídeo (Prompt)'}
                  </h2>
                  <p className="text-xs text-slate-400 mt-0.5">
                    {engine === 'talking-photo'
                      ? 'Escreva exatamente o que a pessoa da foto vai falar com sincronia labial (estilo Deep Synth).'
                      : 'Diga o movimento de câmera, clima, iluminação ou efeitos desejados.'}
                  </p>
                </div>

                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  maxLength={120}
                  placeholder="Título do projeto (opcional)"
                  className="w-full rounded-xl bg-[#090a0f] border border-white/10 px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-amber-400/60"
                />

                <div className="space-y-1.5">
                  <textarea
                    value={prompt}
                    onChange={(e) => setPrompt(e.target.value)}
                    maxLength={engine === 'talking-photo' ? 600 : 5000}
                    rows={4}
                    placeholder={
                      engine === 'talking-photo'
                        ? 'Ex.: Olá pessoal! Bem-vindos ao meu programa, hoje temos uma novidade incrível para vocês!'
                        : 'Ex.: Zoom cinematográfico suave com luz dourada de pôr do sol e brilho mágico flutuando...'
                    }
                    className="w-full rounded-xl bg-[#090a0f] border border-white/10 px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-amber-400/60 resize-y"
                  />
                  <div className="flex justify-end text-[11px] text-slate-400">
                    <span
                      className={
                        prompt.length >= (engine === 'talking-photo' ? 540 : 4800)
                          ? 'text-amber-300 font-medium'
                          : ''
                      }
                    >
                      {prompt.length.toLocaleString('pt-BR')} /{' '}
                      {engine === 'talking-photo' ? '600' : '5.000'} caracteres
                    </span>
                  </div>
                </div>

                {engine === 'talking-photo' ? (
                  <div className="space-y-3">
                    <div className="flex flex-wrap gap-1.5">
                      {[
                        {
                          label: 'Apresentador de TV',
                          text: 'Boa noite Brasil! Sejam todos muito bem-vindos ao nosso programa de hoje, porque vem aí uma surpresa inesquecível!',
                        },
                        {
                          label: 'Recado Carinhoso',
                          text: 'Oi, passando aqui só para te desejar um dia maravilhoso, cheio de paz, saúde e boas notícias!',
                        },
                        {
                          label: 'Humor / Meme',
                          text: 'Gente, para tudo! Vocês não vão acreditar no que acabou de acontecer aqui hoje!',
                        },
                      ].map((preset) => (
                        <button
                          key={preset.label}
                          type="button"
                          onClick={() => {
                            setPrompt(preset.text);
                            if (!title.trim()) setTitle(preset.label);
                          }}
                          className="text-xs px-2.5 py-1 rounded-lg bg-white/5 hover:bg-amber-500/15 hover:text-amber-200 border border-white/10 text-slate-300 transition cursor-pointer"
                        >
                          + {preset.label}
                        </button>
                      ))}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                      <div>
                        <label className="block text-[11px] font-medium text-slate-400 mb-1">
                          Voz Neural (Português BR)
                        </label>
                        <select
                          value={voiceId}
                          onChange={(e) => setVoiceId(e.target.value)}
                          className="w-full rounded-xl bg-[#090a0f] border border-white/10 px-3 py-2 text-xs text-white focus:outline-none focus:border-amber-400/60"
                        >
                          {PT_VOICES.map((v) => (
                            <option key={v.id} value={v.id}>
                              {v.label}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-slate-400 mb-1">
                          Expressão Facial
                        </label>
                        <select
                          value={talkingEmotion}
                          onChange={(e) => setTalkingEmotion(e.target.value)}
                          className="w-full rounded-xl bg-[#090a0f] border border-white/10 px-3 py-2 text-xs text-white focus:outline-none focus:border-amber-400/60"
                        >
                          {TALKING_EMOTIONS.map((em) => (
                            <option key={em.id} value={em.id}>
                              {em.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={isGeneratingVoice || prompt.trim().length < 2}
                        onClick={() => handlePreviewVoice(prompt)}
                        className="px-3.5 py-2 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 disabled:opacity-50 border border-amber-400/35 text-xs font-semibold text-amber-200 transition inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        {isGeneratingVoice ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Volume2 className="w-3.5 h-3.5" />
                        )}
                        Ouvir Voz Antes (Grátis · 0 GPU)
                      </button>
                      <span className="text-[11px] text-slate-400">
                        Teste a fala sem gastar cota de GPU
                      </span>
                    </div>

                    {voicePreviewUrl && (
                      <audio
                        controls
                        src={voicePreviewUrl}
                        className="w-full h-9 rounded-lg"
                      />
                    )}
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {PROMPT_PRESETS.map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => {
                          setPrompt(preset.prompt);
                          if (!title.trim()) setTitle(preset.label);
                        }}
                        className="text-xs px-2.5 py-1 rounded-lg bg-white/5 hover:bg-amber-500/15 hover:text-amber-200 border border-white/10 text-slate-300 transition cursor-pointer"
                      >
                        + {preset.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Engine & Video Options */}
              <div className="rounded-2xl bg-[#11131c] border border-white/10 p-5 space-y-4">
                <h2 className="text-base font-bold text-white flex items-center gap-2">
                  <Film className="w-4 h-4 text-amber-400" />
                  3. Motor & Formato
                </h2>

                <div className="space-y-2">
                  <div className="grid grid-cols-1 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setEngine('talking-photo');
                      }}
                      className={`text-left p-3 rounded-xl border transition cursor-pointer ${
                        engine === 'talking-photo'
                          ? 'bg-amber-500/10 border-amber-400/60 text-white'
                          : 'bg-[#090a0f] border-white/10 text-slate-300 hover:border-white/25'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold flex items-center gap-1.5">
                          <Mic className="w-3.5 h-3.5 text-amber-400" />
                          Foto Falante · Estilo Deep Synth (Voz PT-BR + Lip-Sync)
                        </span>
                        <span
                          className={`text-[10px] px-2 py-0.5 rounded-full font-semibold ${
                            serverGpuStatus.hfConfigured || hfToken.trim()
                              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/30'
                              : 'bg-amber-500/15 text-amber-300 border border-amber-400/30'
                          }`}
                        >
                          {serverGpuStatus.hfConfigured || hfToken.trim()
                            ? 'Online'
                            : 'ZeroGPU'}
                        </span>
                      </div>
                      <div className="text-xs text-slate-400 mt-0.5">
                        A pessoa da foto fala seu texto em português com sincronia labial e voz neural (prévia 0 GPU)
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setEngine('hf-wan-22');
                        const snapped = [5, 10, 15, 20].includes(durationSec) ? durationSec : 5;
                        setDurationSec(snapped);
                      }}
                      className={`text-left p-3 rounded-xl border transition cursor-pointer ${
                        engine === 'hf-wan-22'
                          ? 'bg-amber-500/10 border-amber-400/60 text-white'
                          : 'bg-[#090a0f] border-white/10 text-slate-300 hover:border-white/25'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold">
                          Wan 2.2 14B · Realismo (Recomendado)
                        </span>
                        <span
                          className={`text-[10px] px-2 py-0.5 rounded-full font-semibold ${
                            serverGpuStatus.hfConfigured || hfToken.trim()
                              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/30'
                              : 'bg-amber-500/15 text-amber-300 border border-amber-400/30'
                          }`}
                        >
                          {serverGpuStatus.hfConfigured || hfToken.trim()
                            ? 'Online'
                            : 'ZeroGPU'}
                        </span>
                      </div>
                      <div className="text-xs text-slate-400 mt-0.5">
                        100% nuvem (funciona no celular sem Colab) · Máximo realismo + Narração PT-BR opcional
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setEngine('hf-ltx-video');
                        const snapped = [5, 10, 15, 20].includes(durationSec) ? durationSec : 5;
                        setDurationSec(snapped);
                      }}
                      className={`text-left p-3 rounded-xl border transition cursor-pointer ${
                        engine === 'hf-ltx-video'
                          ? 'bg-amber-500/10 border-amber-400/60 text-white'
                          : 'bg-[#090a0f] border-white/10 text-slate-300 hover:border-white/25'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold">
                          Lightricks LTX-2.5 · IA + Áudio
                        </span>
                        <span
                          className={`text-[10px] px-2 py-0.5 rounded-full font-semibold ${
                            serverGpuStatus.hfConfigured || hfToken.trim()
                              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/30'
                              : 'bg-amber-500/15 text-amber-300 border border-amber-400/30'
                          }`}
                        >
                          {serverGpuStatus.hfConfigured || hfToken.trim()
                            ? 'Online'
                            : 'ZeroGPU'}
                        </span>
                      </div>
                      <div className="text-xs text-slate-400 mt-0.5">
                        100% nuvem (sem Colab) · Gera vídeo realista com áudio sincronizado
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => setEngine('studio-local')}
                      className={`text-left p-3 rounded-xl border transition cursor-pointer ${
                        engine === 'studio-local'
                          ? 'bg-amber-500/10 border-amber-400/60 text-white'
                          : 'bg-[#090a0f] border-white/10 text-slate-300 hover:border-white/25'
                      }`}
                    >
                      <div className="text-sm font-semibold">Slideshow Cinematográfico</div>
                      <div className="text-xs text-slate-400 mt-0.5">
                        Animação instantânea no navegador com movimentos de câmera e narração PT-BR opcional
                      </div>
                    </button>
                  </div>

                  {(engine === 'hf-ltx-video' ||
                    engine === 'hf-wan-22' ||
                    engine === 'talking-photo') && (
                    <div className="pt-1">
                      {serverGpuStatus.hfConfigured && !showOwnHfToken && !hfToken.trim() ? (
                        <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-[11px] text-emerald-200">
                          <span>GPU gratuita do servidor conectada — pronto para gerar!</span>
                          <button
                            type="button"
                            onClick={() => setShowOwnHfToken(true)}
                            className="text-amber-300 hover:text-amber-200 underline shrink-0 cursor-pointer"
                          >
                            Usar token próprio
                          </button>
                        </div>
                      ) : (
                        <div className="mt-1 p-3 rounded-xl bg-amber-500/5 border border-amber-400/25 space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <label className="text-xs font-semibold text-amber-200">
                              Token Gratuito do Hugging Face (R$ 0, sem cartão)
                            </label>
                            <a
                              href="https://huggingface.co/settings/tokens/new?tokenType=read"
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-[11px] text-amber-300 hover:text-amber-200 underline inline-flex items-center gap-1"
                            >
                              Gerar token grátis
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          </div>
                          <input
                            type="password"
                            value={hfToken}
                            onChange={(e) => {
                              const val = e.target.value;
                              setHfToken(val);
                              try {
                                if (val.trim()) {
                                  sessionStorage.setItem('mind_hf_token', val.trim());
                                } else {
                                  sessionStorage.removeItem('mind_hf_token');
                                }
                              } catch {
                                // ignore storage errors
                              }
                            }}
                            placeholder="Cole seu token gratuito (hf_...) para usar sua cota pessoal (~3,5 min/dia)"
                            className="w-full rounded-xl bg-[#090a0f] border border-white/15 px-3.5 py-2 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-amber-400/60"
                          />
                          <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
                            <span>Usado só nesta sessão (não salvo no banco).</span>
                            {serverGpuStatus.hfConfigured && (
                              <button
                                type="button"
                                onClick={() => {
                                  setHfToken('');
                                  setShowOwnHfToken(false);
                                  try {
                                    sessionStorage.removeItem('mind_hf_token');
                                  } catch {
                                    // ignore
                                  }
                                }}
                                className="text-emerald-300 hover:text-emerald-200 underline cursor-pointer"
                              >
                                Voltar para GPU do servidor
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => setShowAdvancedEngines((prev) => !prev)}
                    className="text-[11px] text-slate-400 hover:text-amber-300 transition cursor-pointer pt-1"
                  >
                    {showAdvancedEngines
                      ? '▾ Ocultar opção avançada (Colab GPU)'
                      : '▸ Opção avançada: GPU Google Colab (computador)'}
                  </button>

                  {showAdvancedEngines && (
                    <div className="pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          setEngine('colab-gpu');
                          const snapped = [5, 10, 15, 20].includes(durationSec) ? durationSec : 5;
                          setDurationSec(snapped);
                        }}
                        className={`w-full text-left p-3 rounded-xl border transition cursor-pointer ${
                          engine === 'colab-gpu'
                            ? 'bg-amber-500/10 border-amber-400/60 text-white'
                            : 'bg-[#090a0f] border-white/10 text-slate-300 hover:border-white/25'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold">
                            Google Colab GPU (Wan 2.2 720p dedicado)
                          </span>
                          <span
                            className={`text-[10px] px-2 py-0.5 rounded-full font-semibold ${
                              serverGpuStatus.configured
                                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/30'
                                : 'bg-white/10 text-slate-400'
                            }`}
                          >
                            {serverGpuStatus.configured ? 'Online' : 'Offline'}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-400 mt-0.5">
                          Requer notebook Colab rodando no computador (sem limite diário ZeroGPU)
                        </div>
                      </button>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-3 gap-2">
                  {(['16:9', '9:16', '1:1'] as AspectRatio[]).map((ratio) => (
                    <button
                      key={ratio}
                      type="button"
                      onClick={() => setAspectRatio(ratio)}
                      className={`py-2 rounded-xl text-xs font-semibold border transition cursor-pointer ${
                        aspectRatio === ratio
                          ? 'bg-amber-500 text-slate-950 border-amber-400'
                          : 'bg-[#090a0f] text-slate-300 border-white/10 hover:border-white/25'
                      }`}
                    >
                      {ratio === '16:9'
                        ? '16:9 Paisagem'
                        : ratio === '9:16'
                          ? '9:16 Reels'
                          : '1:1 Quadrado'}
                    </button>
                  ))}
                </div>

                {engine === 'studio-local' && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs text-slate-400 mb-1">Movimento</label>
                      <select
                        value={motionStyle}
                        onChange={(e) => setMotionStyle(e.target.value as MotionStyle)}
                        className="w-full rounded-xl bg-[#090a0f] border border-white/10 px-3 py-2 text-sm text-white focus:outline-none focus:border-amber-400/60"
                      >
                        {MOTION_STYLES.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs text-slate-400 mb-1">Colorização</label>
                      <select
                        value={colorGrade}
                        onChange={(e) => setColorGrade(e.target.value as ColorGrade)}
                        className="w-full rounded-xl bg-[#090a0f] border border-white/10 px-3 py-2 text-sm text-white focus:outline-none focus:border-amber-400/60"
                      >
                        {COLOR_GRADES.map((g) => (
                          <option key={g.id} value={g.id}>
                            {g.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                )}

                {engine === 'talking-photo' ? (
                  <div className="p-3 rounded-xl bg-amber-500/5 border border-amber-400/20 text-[11px] text-slate-300 leading-relaxed">
                    <span className="font-semibold text-amber-200">Duração automática:</span> o
                    vídeo acompanha o tempo exato da fala em português (ideal entre 5 e 15 segundos
                    para melhor sincronia labial).
                  </div>
                ) : engine !== 'studio-local' ? (
                  <div className="space-y-2">
                    <div className="flex justify-between text-xs text-slate-400">
                      <span>Duração (Geração Encadeada)</span>
                      <span className="text-amber-300 font-semibold">
                        {durationSec}s ({Math.max(1, Math.round(durationSec / 5))}{' '}
                        {Math.round(durationSec / 5) === 1 ? 'clipe' : 'clipes'})
                      </span>
                    </div>
                    <div className="grid grid-cols-4 gap-2">
                      {[5, 10, 15, 20].map((sec) => (
                        <button
                          key={sec}
                          type="button"
                          onClick={() => setDurationSec(sec)}
                          className={`py-2 rounded-xl text-xs font-semibold border transition cursor-pointer ${
                            durationSec === sec
                              ? 'bg-amber-500 text-slate-950 border-amber-400'
                              : 'bg-[#090a0f] text-slate-300 border-white/10 hover:border-white/25'
                          }`}
                        >
                          {sec}s
                        </button>
                      ))}
                    </div>
                    <p className="text-[11px] text-slate-400 leading-relaxed">
                      Acima de 5s, o Mind divide o prompt em cenas, gera clipes de 5s continuando
                      do último frame (ou da próxima foto) e une tudo em um único vídeo contínuo.
                    </p>
                  </div>
                ) : (
                  <div className="flex items-center justify-between gap-4">
                    <div className="flex-1">
                      <div className="flex justify-between text-xs text-slate-400 mb-1">
                        <span>Duração</span>
                        <span className="text-amber-300 font-semibold">{durationSec}s</span>
                      </div>
                      <input
                        type="range"
                        min={4}
                        max={18}
                        step={1}
                        value={durationSec}
                        onChange={(e) => setDurationSec(Number(e.target.value))}
                        className="w-full accent-amber-500"
                      />
                    </div>
                    <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none pt-3">
                      <input
                        type="checkbox"
                        checked={showCaption}
                        onChange={(e) => setShowCaption(e.target.checked)}
                        className="rounded accent-amber-500"
                      />
                      Legenda sutil
                    </label>
                  </div>
                )}

                {(engine === 'hf-wan-22' ||
                  engine === 'colab-gpu' ||
                  engine === 'studio-local') && (
                  <div className="p-3.5 rounded-xl bg-emerald-500/5 border border-emerald-400/25 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-xs font-bold text-white flex items-center gap-1.5">
                        <Volume2 className="w-3.5 h-3.5 text-emerald-400" />
                        Narração / Voz em Português (Opcional)
                      </div>
                      <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-400/30 font-semibold">
                        Grátis · 0 GPU
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-400 leading-relaxed">
                      Adicione uma locução neural em PT-BR ao vídeo sem gastar cota extra de GPU.
                      Deixe em branco para gerar sem áudio.
                    </p>
                    <textarea
                      value={narrationText}
                      onChange={(e) => setNarrationText(e.target.value)}
                      maxLength={600}
                      rows={2}
                      placeholder="Ex.: Olha só esse momento incrível que acabou de ganhar vida..."
                      className="w-full rounded-xl bg-[#090a0f] border border-white/10 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-400/60 resize-y"
                    />
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        value={voiceId}
                        onChange={(e) => setVoiceId(e.target.value)}
                        className="flex-1 min-w-[160px] rounded-xl bg-[#090a0f] border border-white/10 px-3 py-1.5 text-xs text-white focus:outline-none focus:border-emerald-400/60"
                      >
                        {PT_VOICES.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.label}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        disabled={isGeneratingVoice || narrationText.trim().length < 2}
                        onClick={() => handlePreviewVoice(narrationText)}
                        className="px-3 py-1.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 disabled:opacity-50 border border-emerald-400/35 text-xs font-semibold text-emerald-200 transition inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        {isGeneratingVoice ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Volume2 className="w-3.5 h-3.5" />
                        )}
                        Ouvir Voz
                      </button>
                    </div>
                    {voicePreviewUrl && (
                      <audio
                        controls
                        src={voicePreviewUrl}
                        className="w-full h-9 rounded-lg"
                      />
                    )}
                  </div>
                )}

                {(engine === 'hf-ltx-video' || engine === 'hf-wan-22') && (
                  <div className="p-3.5 rounded-xl bg-indigo-500/10 border border-indigo-400/30 space-y-2.5">
                    <label className="flex items-start gap-2.5 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={directorMode}
                        onChange={(e) => {
                          setDirectorMode(e.target.checked);
                          if (!e.target.checked) setComposedSceneUrl(null);
                        }}
                        className="mt-0.5 rounded accent-amber-500"
                      />
                      <div>
                        <div className="text-xs font-bold text-white">
                          Modo Diretor (Etapa 1: Colocar a pessoa no cenário do prompt)
                        </div>
                        <p className="text-[11px] text-slate-300 mt-0.5 leading-relaxed">
                          Primeiro gera o Quadro 1 colocando a pessoa da foto dentro do cenário
                          pedido (ex.: estúdio de TV, palco) usando Qwen-Image-Edit / FLUX Kontext,
                          e depois anima o vídeo com áudio.
                        </p>
                      </div>
                    </label>

                    {directorMode && (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={isComposingScene || isGenerating}
                          onClick={handlePreviewScene}
                          className="flex-1 py-2 px-3 rounded-xl bg-white/10 hover:bg-white/15 disabled:opacity-50 text-xs font-semibold text-amber-200 border border-white/10 transition flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                          {isComposingScene ? (
                            <>
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              Compondo Cena (Quadro 1)...
                            </>
                          ) : (
                            <>
                              <Camera className="w-3.5 h-3.5" />
                              {composedSceneUrl
                                ? 'Regerar Cena (Quadro 1)'
                                : '1. Pré-visualizar Cena (Quadro 1)'}
                            </>
                          )}
                        </button>
                        {composedSceneUrl && (
                          <button
                            type="button"
                            onClick={() => setComposedSceneUrl(null)}
                            className="p-2 rounded-xl bg-white/5 hover:bg-rose-500/20 text-slate-300 hover:text-rose-300 transition"
                            title="Limpar cena composta"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}

                <button
                  type="button"
                  disabled={isGenerating || isComposingScene}
                  onClick={handleGenerateVideo}
                  className="w-full py-3.5 rounded-xl bg-gradient-to-r from-amber-400 via-orange-500 to-rose-500 hover:brightness-110 disabled:opacity-60 text-slate-950 font-bold text-sm shadow-lg shadow-amber-500/20 transition flex items-center justify-center gap-2 cursor-pointer"
                >
                  {isGenerating ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Gerando Vídeo ({progress}%{etaSeconds !== null ? ` · ${formatEta(etaSeconds)}` : ''})
                    </>
                  ) : (
                    <>
                      <Sparkles className="w-4 h-4" />
                      Criar Vídeo Agora
                    </>
                  )}
                </button>
              </div>
            </section>

            {/* Right Column: Video Stage */}
            <section className="lg:col-span-7 lg:sticky lg:top-24">
              <div className="rounded-2xl bg-[#11131c] border border-white/10 p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <h2 className="text-base font-bold text-white">Prévia do Vídeo</h2>
                  {lastDirection && (
                    <span className="text-xs px-2.5 py-1 rounded-full bg-white/5 border border-white/10 text-slate-300">
                      Estilo: {lastDirection.colorGrade}
                      {lastDirection.particles !== 'none'
                        ? ` · ${lastDirection.particles}`
                        : ''}
                    </span>
                  )}
                </div>

                <div className="relative rounded-2xl overflow-hidden bg-[#06070b] border border-white/10 min-h-[320px] sm:min-h-[420px] flex items-center justify-center">
                  {isGenerating || isComposingScene ? (
                    <div className="p-8 text-center space-y-4 max-w-sm">
                      <div className="w-14 h-14 mx-auto rounded-2xl bg-amber-500/15 text-amber-400 flex items-center justify-center">
                        <Loader2 className="w-7 h-7 animate-spin" />
                      </div>
                      <div className="space-y-1">
                        <p className="text-sm font-semibold text-white">
                          {statusMessage || 'Criando seu vídeo...'}
                        </p>
                        <p className="text-xs text-slate-400">
                          {isComposingScene
                            ? 'Colocando a pessoa da foto dentro do cenário pedido'
                            : 'Processando geração de vídeo por IA'}
                        </p>
                      </div>
                      {!isComposingScene && (
                        <div className="space-y-2.5">
                          <div className="w-full h-2 rounded-full bg-white/10 overflow-hidden">
                            <div
                              className="h-full bg-gradient-to-r from-amber-400 to-rose-500 transition-all duration-200"
                              style={{ width: `${progress}%` }}
                            />
                          </div>
                          <div className="flex items-center justify-between gap-3 text-[11px] text-slate-300 bg-white/5 border border-white/10 rounded-xl px-3 py-1.5">
                            <span>
                              Decorrido:{' '}
                              <strong className="text-white tabular-nums">
                                {formatClock(elapsedSec)}
                              </strong>
                            </span>
                            <span>
                              Falta:{' '}
                              <strong className="text-amber-300 tabular-nums">
                                {formatEta(etaSeconds)}
                              </strong>
                            </span>
                          </div>
                        </div>
                      )}
                    </div>
                  ) : videoUrl ? (
                    <video
                      key={videoUrl}
                      src={videoUrl}
                      controls
                      autoPlay
                      loop
                      playsInline
                      className="w-full max-h-[540px] object-contain bg-black"
                    />
                  ) : composedSceneUrl ? (
                    <div className="relative w-full">
                      <img
                        src={composedSceneUrl}
                        alt="Cena composta (Quadro 1)"
                        className="w-full max-h-[520px] object-contain bg-black"
                      />
                      <span className="absolute top-3 left-3 px-2.5 py-1 rounded-lg bg-black/75 border border-amber-400/40 text-xs font-semibold text-amber-200">
                        Cena Composta (Quadro 1) — Pronta para animar!
                      </span>
                    </div>
                  ) : photos.length > 0 ? (
                    <div className="relative w-full h-[360px] sm:h-[420px]">
                      <img
                        src={photos[0].previewUrl}
                        alt="Prévia da foto"
                        className="w-full h-full object-cover opacity-50"
                      />
                      <div className="absolute inset-0 bg-gradient-to-t from-[#06070b] via-black/30 to-transparent flex flex-col items-center justify-center text-center p-6">
                        <div className="w-14 h-14 rounded-full bg-amber-500/20 border border-amber-400/40 flex items-center justify-center mb-3">
                          <Play className="w-6 h-6 text-amber-300 ml-0.5" />
                        </div>
                        <p className="text-base font-semibold text-white">
                          {photos.length}{' '}
                          {photos.length === 1 ? 'foto carregada' : 'fotos carregadas'}
                        </p>
                        <p className="text-xs text-slate-300 mt-1 max-w-sm">
                          Escreva seu prompt ao lado e clique em <strong>Criar Vídeo Agora</strong>{' '}
                          para animar suas fotos.
                        </p>
                      </div>
                    </div>
                  ) : (
                    <div className="p-8 text-center space-y-3 max-w-md">
                      <div className="w-14 h-14 mx-auto rounded-2xl bg-white/5 border border-white/10 flex items-center justify-center text-slate-400">
                        <Film className="w-7 h-7" />
                      </div>
                      <h3 className="text-base font-semibold text-white">
                        Seu vídeo vai aparecer aqui
                      </h3>
                      <p className="text-xs text-slate-400 leading-relaxed">
                        Envie uma ou mais fotos, descreva o movimento e o clima no prompt e gere um
                        vídeo pronto para baixar e compartilhar.
                      </p>
                    </div>
                  )}
                </div>

                {statusMessage && !isGenerating && (
                  <p className="text-xs text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 rounded-xl px-3.5 py-2">
                    {statusMessage}
                  </p>
                )}

                {enhancedPromptUsed && !isGenerating && (
                  <div className="text-xs text-slate-300 bg-white/5 border border-white/10 rounded-xl px-3.5 py-2.5 space-y-1">
                    <div className="font-semibold text-amber-300">
                      Prompt cinematográfico aprimorado pela IA:
                    </div>
                    <p className="text-slate-400 leading-relaxed">{enhancedPromptUsed}</p>
                  </div>
                )}

                {videoUrl && !isGenerating && (
                  <div className="flex flex-wrap items-center gap-3 pt-1">
                    <button
                      type="button"
                      onClick={handleDownloadVideo}
                      className="flex-1 min-w-[160px] py-2.5 px-4 rounded-xl bg-white text-slate-950 hover:bg-slate-200 font-semibold text-sm transition flex items-center justify-center gap-2 cursor-pointer"
                    >
                      <Download className="w-4 h-4" />
                      Baixar Vídeo (.{videoExtension})
                    </button>
                    <button
                      type="button"
                      disabled={isSaving}
                      onClick={handleSaveToGallery}
                      className="flex-1 min-w-[160px] py-2.5 px-4 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/40 text-amber-200 font-semibold text-sm transition flex items-center justify-center gap-2 cursor-pointer"
                    >
                      {isSaving ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : savedNotice ? (
                        <BookmarkCheck className="w-4 h-4 text-emerald-300" />
                      ) : (
                        <FolderHeart className="w-4 h-4" />
                      )}
                      {savedNotice
                        ? 'Salvo na Galeria!'
                        : user
                          ? 'Salvar na Galeria'
                          : 'Entrar e Salvar'}
                    </button>
                  </div>
                )}

                {generatedClips.length > 1 && !isGenerating && (
                  <div className="pt-2 border-t border-white/10 space-y-2">
                    <div className="text-xs font-medium text-slate-400">
                      Clipes individuais originais (.mp4):
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {generatedClips.map((clipSrc, idx) => (
                        <a
                          key={idx}
                          href={clipSrc}
                          download={`mind-clipe-${idx + 1}.mp4`}
                          className="text-xs px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/15 border border-white/10 text-slate-200 inline-flex items-center gap-1.5 transition"
                        >
                          <Download className="w-3.5 h-3.5 text-amber-400" />
                          Clipe {idx + 1} (5s)
                        </a>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </section>
          </div>
        ) : (
          /* Gallery Tab */
          <section className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h1 className="text-2xl font-bold text-white">Minha Galeria de Vídeos</h1>
                <p className="text-sm text-slate-400">
                  Projetos salvos na sua conta para re-renderizar, baixar ou reutilizar prompts.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActiveTab('studio')}
                className="px-4 py-2 rounded-xl bg-amber-500 text-slate-950 font-semibold text-sm hover:bg-amber-400 transition cursor-pointer"
              >
                + Novo Vídeo
              </button>
            </div>

            {!user ? (
              <div className="rounded-2xl bg-[#11131c] border border-white/10 p-10 text-center space-y-4 max-w-lg mx-auto">
                <div className="w-14 h-14 mx-auto rounded-2xl bg-amber-500/15 text-amber-400 flex items-center justify-center">
                  <FolderHeart className="w-7 h-7" />
                </div>
                <h2 className="text-lg font-bold text-white">
                  Entre para acessar sua galeria salva
                </h2>
                <p className="text-sm text-slate-400">
                  Seus vídeos, fotos de storyboard e prompts ficam guardados com segurança na sua
                  conta Google.
                </p>
                <button
                  type="button"
                  onClick={handleSignIn}
                  className="px-5 py-2.5 rounded-xl bg-white text-slate-950 font-semibold text-sm hover:bg-slate-200 transition inline-flex items-center gap-2 cursor-pointer"
                >
                  <LogIn className="w-4 h-4" />
                  Entrar com Google
                </button>
              </div>
            ) : savedVideos.length === 0 ? (
              <div className="rounded-2xl bg-[#11131c] border border-white/10 p-10 text-center space-y-3">
                <p className="text-base font-semibold text-white">Nenhum vídeo salvo ainda</p>
                <p className="text-sm text-slate-400">
                  Crie seu primeiro vídeo no Estúdio e clique em <strong>Salvar na Galeria</strong>.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
                {savedVideos.map((project) => (
                  <article
                    key={project.id}
                    className="rounded-2xl bg-[#11131c] border border-white/10 overflow-hidden flex flex-col hover:border-white/20 transition"
                  >
                    <div className="relative aspect-video bg-black/60">
                      <img
                        src={project.thumbnailDataUrl}
                        alt={project.title}
                        className="w-full h-full object-cover"
                      />
                      <div className="absolute top-2 left-2 flex gap-1.5">
                        <span className="px-2 py-0.5 rounded-md bg-black/75 text-[11px] font-semibold text-white">
                          {project.aspectRatio}
                        </span>
                        <span className="px-2 py-0.5 rounded-md bg-black/75 text-[11px] text-amber-300">
                          {project.durationSec}s · {project.photoCount}{' '}
                          {project.photoCount === 1 ? 'foto' : 'fotos'}
                        </span>
                      </div>
                    </div>

                    <div className="p-4 flex-1 flex flex-col justify-between gap-3">
                      <div className="space-y-1.5">
                        <h3 className="font-semibold text-white text-sm line-clamp-1">
                          {project.title}
                        </h3>
                        <p className="text-xs text-slate-400 line-clamp-2">{project.prompt}</p>
                      </div>

                      <div className="flex items-center gap-2 pt-2 border-t border-white/10">
                        <button
                          type="button"
                          onClick={() => handleReplayFromGallery(project)}
                          className="flex-1 py-2 px-3 rounded-xl bg-amber-500 text-slate-950 hover:bg-amber-400 text-xs font-bold transition flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                          <Play className="w-3.5 h-3.5" />
                          Reproduzir
                        </button>
                        <button
                          type="button"
                          onClick={() => handleCopyPrompt(project.id, project.prompt)}
                          className="p-2 rounded-xl bg-white/5 hover:bg-white/15 text-slate-300 transition"
                          title="Copiar prompt"
                        >
                          {copiedId === project.id ? (
                            <Check className="w-4 h-4 text-emerald-400" />
                          ) : (
                            <Copy className="w-4 h-4" />
                          )}
                        </button>
                        <button
                          type="button"
                          disabled={deletingId === project.id}
                          onClick={() => handleDeleteProject(project.id)}
                          className="p-2 rounded-xl bg-white/5 hover:bg-rose-500/20 text-slate-300 hover:text-rose-300 transition"
                          title="Excluir vídeo"
                        >
                          {deletingId === project.id ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : (
                            <Trash2 className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
        )}
      </main>
    </div>
  );
}
