import React, { useEffect, useRef, useState } from 'react';
import {
  Camera,
  Check,
  Download,
  ExternalLink,
  FolderHeart,
  ImagePlus,
  Layers,
  Loader2,
  LogIn,
  LogOut,
  RefreshCw,
  Save,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import {
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type User,
} from 'firebase/auth';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  orderBy,
  query,
  where,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from './firebase';
import type { PhotoEditModel, SavedPhotoEdit, UploadedPhoto } from './types';

const googleProvider = new GoogleAuthProvider();

const EDIT_PRESETS = [
  {
    label: 'Estúdio Profissional',
    prompt:
      'Transforme em um retrato de estúdio profissional com iluminação suave, fundo neutro elegante desfocado, pele natural e nitidez de câmera DSLR, mantendo o rosto da pessoa idêntico.',
  },
  {
    label: 'Pôr do Sol na Praia',
    prompt:
      'Coloque a pessoa em uma praia tropical ao pôr do sol com luz dourada quente, céu alaranjado e mar ao fundo, mantendo o rosto, expressão e características idênticas.',
  },
  {
    label: 'Traje Social',
    prompt:
      'Troque a roupa da pessoa por um blazer escuro elegante com camisa clara bem ajustada, mantendo o rosto, cabelo, pose e iluminação natural idênticos.',
  },
  {
    label: 'Limpar Fundo',
    prompt:
      'Remova pessoas e objetos distrativos do fundo, deixando o cenário limpo, harmonioso e levemente desfocado com iluminação natural, preservando a pessoa perfeitamente.',
  },
  {
    label: 'Melhorar HD',
    prompt:
      'Melhore drasticamente a nitidez, iluminação, contraste e cores desta foto como se tivesse sido tirada com câmera profissional full-frame, mantendo todas as feições e detalhes naturais.',
  },
  {
    label: 'Luz de Cinema',
    prompt:
      'Aplique iluminação cinematográfica dramática, paleta de cores rica estilo filme 35mm e profundidade de campo natural, mantendo o rosto e identidade da pessoa fiéis.',
  },
];

const ADMIN_EMAIL = 'brunobdantas@gmail.com';

async function compressDataUrl(
  srcUrl: string,
  maxDim: number,
  quality: number,
  maxBytes?: number
): Promise<string> {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('Falha ao ler a imagem.'));
    img.src = srcUrl;
  });

  let curDim = maxDim;
  let curQuality = quality;

  for (let attempt = 0; attempt < 6; attempt++) {
    const scale = Math.min(1, curDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const width = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
    const height = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas indisponível no navegador.');
    ctx.drawImage(img, 0, 0, width, height);
    const dataUrl = canvas.toDataURL('image/jpeg', curQuality);
    if (!maxBytes || dataUrl.length <= maxBytes) {
      return dataUrl;
    }
    curQuality = Math.max(0.45, curQuality - 0.1);
    curDim = Math.round(curDim * 0.8);
  }

  const canvas = document.createElement('canvas');
  canvas.width = 320;
  canvas.height = 320;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas indisponível.');
  ctx.drawImage(img, 0, 0, 320, 320);
  return canvas.toDataURL('image/jpeg', 0.5);
}

async function prepareUploadedPhoto(file: File): Promise<UploadedPhoto> {
  const rawUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Falha ao carregar o arquivo da foto.'));
    reader.readAsDataURL(file);
  });

  const [aiDataUrl, compactDataUrl] = await Promise.all([
    compressDataUrl(rawUrl, 1280, 0.9, 1_800_000),
    compressDataUrl(rawUrl, 520, 0.72, 115_000),
  ]);

  return {
    id: `photo-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: file.name || 'Foto',
    previewUrl: aiDataUrl,
    aiDataUrl,
    compactDataUrl,
  };
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [activeTab, setActiveTab] = useState<'editor' | 'gallery'>('editor');

  const [photo, setPhoto] = useState<UploadedPhoto | null>(null);
  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState('');
  const [model, setModel] = useState<PhotoEditModel>('colab-gpu');

  const [geminiApiKey, setGeminiApiKey] = useState<string>(() => {
    try {
      return sessionStorage.getItem('mind_gemini_key') || '';
    } catch {
      return '';
    }
  });
  const [showOwnGeminiKey, setShowOwnGeminiKey] = useState(false);

  const [hfToken, setHfToken] = useState<string>(() => {
    try {
      return sessionStorage.getItem('mind_hf_token') || '';
    } catch {
      return '';
    }
  });
  const [showOwnHfToken, setShowOwnHfToken] = useState(false);

  const [serverApiStatus, setServerApiStatus] = useState<{
    colabConfigured: boolean;
    gpuLabel: string;
    geminiConfigured: boolean;
    hfConfigured: boolean;
    hfAccount: string;
  }>({
    colabConfigured: false,
    gpuLabel: '',
    geminiConfigured: false,
    hfConfigured: false,
    hfAccount: '',
  });

  const [showAdminModal, setShowAdminModal] = useState(false);
  const [adminColabUrl, setAdminColabUrl] = useState('');
  const [adminColabSecret, setAdminColabSecret] = useState('');
  const [hasWorkerSecret, setHasWorkerSecret] = useState(false);
  const [isSavingAdminColab, setIsSavingAdminColab] = useState(false);
  const [adminColabStatus, setAdminColabStatus] = useState<{ ok: boolean; text: string } | null>(
    null
  );
  const [adminGeminiKey, setAdminGeminiKey] = useState('');
  const [isSavingAdminGemini, setIsSavingAdminGemini] = useState(false);
  const [adminGeminiStatus, setAdminGeminiStatus] = useState<{ ok: boolean; text: string } | null>(
    null
  );
  const [adminHfToken, setAdminHfToken] = useState('');
  const [isSavingAdminHf, setIsSavingAdminHf] = useState(false);
  const [adminHfStatus, setAdminHfStatus] = useState<{ ok: boolean; text: string } | null>(null);

  const [isEditing, setIsEditing] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [editedImageUrl, setEditedImageUrl] = useState<string | null>(null);
  const [lastModelUsed, setLastModelUsed] = useState<string | null>(null);
  const [lastTranslatedPrompt, setLastTranslatedPrompt] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'compare' | 'after' | 'before'>('compare');
  const [comparePos, setComparePos] = useState(50);

  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [isSavingGallery, setIsSavingGallery] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  const [gallery, setGallery] = useState<SavedPhotoEdit[]>([]);
  const [galleryLoading, setGalleryLoading] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const isAdmin = Boolean(user?.email && user.email.toLowerCase() === ADMIN_EMAIL);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (u) => {
      setUser(u);
      setAuthReady(true);
    });
    return () => unsub();
  }, []);

  useEffect(() => {
    fetch('/api/gpu-status')
      .then((r) => r.json())
      .then((d) => {
        if (d?.ok) {
          setServerApiStatus({
            colabConfigured: Boolean(d.colabConfigured),
            gpuLabel: d.gpuLabel || '',
            geminiConfigured: Boolean(d.geminiConfigured),
            hfConfigured: Boolean(d.hfConfigured),
            hfAccount: d.hfAccount || '',
          });
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!isEditing) {
      setElapsedSec(0);
      return;
    }
    const start = Date.now();
    const timer = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - start) / 1000));
    }, 500);
    return () => window.clearInterval(timer);
  }, [isEditing]);

  useEffect(() => {
    if (!user) {
      setGallery([]);
      setGalleryLoading(false);
      return;
    }
    setGalleryLoading(true);
    const q = query(
      collection(db, 'videos'),
      where('ownerId', '==', user.uid),
      orderBy('createdAt', 'desc')
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        const items: SavedPhotoEdit[] = snap.docs.map((d) => {
          const data = d.data();
          const frames: string[] = Array.isArray(data.storyboardFrames)
            ? data.storyboardFrames
            : [];
          return {
            id: d.id,
            ownerId: String(data.ownerId || ''),
            title: String(data.title || 'Foto Editada'),
            prompt: String(data.prompt || ''),
            modelLabel:
              data.engine === 'hf-ltx-video'
                ? 'FLUX.1 Kontext Dev'
                : 'Qwen-Image-Edit Fast',
            editedThumbnailDataUrl: String(data.thumbnailDataUrl || frames[1] || frames[0] || ''),
            originalDataUrl: String(frames[0] || data.thumbnailDataUrl || ''),
            createdAt: String(data.createdAt || ''),
            updatedAt: String(data.updatedAt || ''),
          };
        });
        setGallery(items);
        setGalleryLoading(false);
      },
      (err) => {
        setGalleryLoading(false);
        handleFirestoreError(err, OperationType.LIST, 'videos');
      }
    );
    return () => unsub();
  }, [user]);

  const handleSignIn = async (): Promise<User | null> => {
    setErrorBanner(null);
    try {
      const res = await signInWithPopup(auth, googleProvider);
      return res.user;
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code || '';
      if (
        code === 'auth/popup-blocked' ||
        code === 'auth/operation-not-supported-in-this-environment'
      ) {
        await signInWithRedirect(auth, googleProvider);
        return null;
      }
      if (code !== 'auth/popup-closed-by-user') {
        setErrorBanner('Não foi possível entrar com sua conta Google agora.');
      }
      return null;
    }
  };

  const handleSignOut = async () => {
    await signOut(auth);
  };

  const ensureAuthToken = async (): Promise<string | null> => {
    let currentUser = auth.currentUser;
    if (!currentUser) {
      currentUser = await handleSignIn();
      if (!currentUser) {
        setErrorBanner('Entre com sua conta Google para editar fotos com IA.');
        return null;
      }
    }
    return currentUser.getIdToken();
  };

  const handleFileChange = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const file = files[0];
    if (!file.type.startsWith('image/')) {
      setErrorBanner('Envie um arquivo de imagem válido (JPG, PNG ou WebP).');
      return;
    }
    setErrorBanner(null);
    try {
      const prepared = await prepareUploadedPhoto(file);
      setPhoto(prepared);
      setEditedImageUrl(null);
      setLastModelUsed(null);
      setLastTranslatedPrompt(null);
      setSavedNotice(false);
      setStatusMessage(null);
    } catch (err: unknown) {
      setErrorBanner(err instanceof Error ? err.message : 'Erro ao carregar a foto.');
    }
  };

  const handleEditPhoto = async () => {
    if (!photo) {
      setErrorBanner('Envie uma foto antes de aplicar o ajuste.');
      return;
    }
    if (prompt.trim().length < 3) {
      setErrorBanner('Escreva o que você deseja ajustar ou transformar na foto.');
      return;
    }

    setErrorBanner(null);
    setStatusMessage(null);
    setSavedNotice(false);

    const idToken = await ensureAuthToken();
    if (!idToken) return;

    setIsEditing(true);
    setStatusMessage(
      model === 'colab-gpu'
        ? 'Enviando foto para sua GPU Colab Pro (Qwen-Image-Edit 2509)...'
        : model === 'gemini-pro'
          ? 'Editando sua foto com Gemini Nano Banana Pro (4 a 10 segundos)...'
          : model === 'gemini-flash'
            ? 'Editando sua foto com Gemini Nano Banana (3 a 8 segundos)...'
            : model === 'flux-kontext'
              ? 'Editando sua foto com FLUX.1 Kontext Dev (10 a 25 segundos)...'
              : 'Editando sua foto com Qwen-Image-Edit Fast (6 a 18 segundos)...'
    );

    try {
      const resp = await fetch('/api/edit-photo', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          imageDataUrl: photo.aiDataUrl,
          prompt: prompt.trim(),
          model,
          geminiApiKey: geminiApiKey.trim(),
          hfToken: hfToken.trim(),
        }),
      });

      const data = await resp.json();
      let finalImageUrl: string | null = data.editedImageDataUrl || null;
      let finalModelId: string = data.modelId || 'IA de Fotos';
      const translated: string | null = data.translatedPrompt || null;

      if (resp.ok && data.ok && data.asyncJob && data.jobId) {
        let retries = 0;
        let jobError: string | null = null;
        for (let poll = 0; poll < 120; poll++) {
          await new Promise((r) => setTimeout(r, 2000));
          const freshToken = (await auth.currentUser?.getIdToken()) || idToken;
          const pollResp = await fetch(`/api/photo-jobs/${data.jobId}`, {
            headers: { Authorization: `Bearer ${freshToken}` },
          });
          const jobData = await pollResp.json();
          if (jobData.status === 'retry') {
            retries++;
            if (retries >= 6) {
              jobError = 'Conexão com o Colab Pro interrompida durante o ajuste da foto.';
              break;
            }
            continue;
          }
          retries = 0;
          if (!jobData.ok || jobData.status === 'error') {
            jobError = jobData.error || 'Erro ao editar foto na GPU Colab Pro.';
            break;
          }
          if (jobData.status === 'queued') {
            setStatusMessage('Na fila da GPU Colab Pro...');
          } else if (jobData.status === 'running') {
            const stepText =
              jobData.step && jobData.totalSteps
                ? `passo ${jobData.step}/${jobData.totalSteps} (${jobData.progress || 0}%)`
                : `${jobData.progress || 10}%`;
            setStatusMessage(`Editando foto em alta qualidade na GPU Colab Pro · ${stepText}...`);
          } else if (jobData.status === 'done' && jobData.editedImageDataUrl) {
            finalImageUrl = jobData.editedImageDataUrl;
            if (jobData.modelId) finalModelId = jobData.modelId;
            break;
          }
        }
        if (!finalImageUrl) {
          setErrorBanner(
            jobError || 'A edição na GPU Colab Pro demorou demais ou foi interrompida.'
          );
          setStatusMessage(null);
          return;
        }
      } else if (!resp.ok || !data.ok || !finalImageUrl) {
        setErrorBanner(
          data.message ||
            data.error ||
            'Não foi possível editar a foto agora. Tente novamente em alguns segundos.'
        );
        setStatusMessage(null);
        return;
      }

      setEditedImageUrl(finalImageUrl);
      setLastModelUsed(finalModelId);
      setLastTranslatedPrompt(translated);
      setViewMode('compare');
      setComparePos(50);
      setStatusMessage(
        `Foto ajustada com ${finalModelId}! Arraste a barra para comparar Antes e Depois.`
      );
    } catch (err: unknown) {
      setErrorBanner(
        err instanceof Error ? err.message : 'Erro de conexão ao editar a foto.'
      );
      setStatusMessage(null);
    } finally {
      setIsEditing(false);
    }
  };

  const handleUseEditedAsInput = async () => {
    if (!editedImageUrl) return;
    setErrorBanner(null);
    try {
      const [aiDataUrl, compactDataUrl] = await Promise.all([
        compressDataUrl(editedImageUrl, 1280, 0.92, 1_800_000),
        compressDataUrl(editedImageUrl, 520, 0.72, 115_000),
      ]);
      setPhoto({
        id: `edited-${Date.now()}`,
        name: 'Foto Editada',
        previewUrl: aiDataUrl,
        aiDataUrl,
        compactDataUrl,
      });
      setEditedImageUrl(null);
      setPrompt('');
      setSavedNotice(false);
      setStatusMessage('Foto editada carregada como nova base! Escreva o próximo ajuste.');
    } catch {
      setErrorBanner('Não foi possível preparar a foto editada para novo ajuste.');
    }
  };

  const handleDownload = (imgUrl: string, fileName = 'mind-foto-editada.png') => {
    const a = document.createElement('a');
    a.href = imgUrl;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const handleSaveToGallery = async () => {
    if (!photo || !editedImageUrl) return;
    let currentUser = auth.currentUser;
    if (!currentUser) {
      currentUser = await handleSignIn();
      if (!currentUser) return;
    }

    setIsSavingGallery(true);
    setErrorBanner(null);
    try {
      const [editedThumb, editedFrame, originalFrame] = await Promise.all([
        compressDataUrl(editedImageUrl, 640, 0.78, 195_000),
        compressDataUrl(editedImageUrl, 520, 0.72, 115_000),
        compressDataUrl(photo.compactDataUrl || photo.aiDataUrl, 520, 0.72, 115_000),
      ]);

      const now = new Date().toISOString();
      const safeTitle = (title.trim() || prompt.trim().slice(0, 60) || 'Foto Editada').slice(
        0,
        120
      );
      const safePrompt = prompt.trim().length >= 3 ? prompt.trim().slice(0, 5000) : 'Ajuste de foto com IA';

      await addDoc(collection(db, 'videos'), {
        ownerId: currentUser.uid,
        title: safeTitle,
        prompt: safePrompt,
        engine: lastModelUsed?.includes('FLUX') ? 'hf-ltx-video' : 'hf-wan-22',
        aspectRatio: '1:1',
        motionStyle: 'cinematic',
        colorGrade: 'clean',
        durationSec: 5,
        photoCount: 2,
        thumbnailDataUrl: editedThumb,
        storyboardFrames: [originalFrame, editedFrame],
        showCaption: false,
        createdAt: now,
        updatedAt: now,
      });

      setSavedNotice(true);
      setStatusMessage('Foto salva na sua Galeria!');
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, 'videos');
      setErrorBanner('Não foi possível salvar a foto na galeria agora.');
    } finally {
      setIsSavingGallery(false);
    }
  };

  const handleDeleteGalleryItem = async (itemId: string) => {
    try {
      await deleteDoc(doc(db, 'videos', itemId));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `videos/${itemId}`);
      setErrorBanner('Não foi possível excluir esta foto.');
    }
  };

  const handleOpenFromGallery = (item: SavedPhotoEdit) => {
    setPhoto({
      id: `gal-${item.id}`,
      name: item.title,
      previewUrl: item.originalDataUrl,
      aiDataUrl: item.originalDataUrl,
      compactDataUrl: item.originalDataUrl,
    });
    setEditedImageUrl(item.editedThumbnailDataUrl);
    setTitle(item.title);
    setPrompt(item.prompt);
    setLastModelUsed(item.modelLabel);
    setViewMode('compare');
    setComparePos(50);
    setActiveTab('editor');
  };

  const handleOpenAdminModal = async () => {
    setShowAdminModal(true);
    setAdminColabStatus(null);
    setAdminColabSecret('');
    setAdminGeminiStatus(null);
    setAdminGeminiKey('');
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
        setAdminColabUrl(data.colabUrl || '');
        setHasWorkerSecret(Boolean(data.hasWorkerSecret));
        setServerApiStatus({
          colabConfigured: Boolean(data.colabUrl),
          gpuLabel: data.gpuLabel || '',
          geminiConfigured: Boolean(data.hasGeminiKey),
          hfConfigured: Boolean(data.hasHfToken),
          hfAccount: data.hfAccount || '',
        });
        if (data.colabUrl) {
          setAdminColabStatus({
            ok: true,
            text: `GPU Colab Pro conectada: ${data.gpuLabel || 'Online'}${data.hasWorkerSecret ? ' · Chave protegida' : ''}`,
          });
        }
        if (data.hasGeminiKey) {
          setAdminGeminiStatus({
            ok: true,
            text: 'Chave Google AI Studio (Gemini) ativa no servidor!',
          });
        }
        if (data.hasHfToken) {
          setAdminHfStatus({
            ok: true,
            text: `Token Hugging Face ativo no servidor (${data.hfAccount || 'conta conectada'})`,
          });
        }
      }
    } catch {
      // ignore
    }
  };

  const handleSaveAdminColab = async (nextUrl: string) => {
    if (!auth.currentUser) return;
    setIsSavingAdminColab(true);
    setAdminColabStatus(null);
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
          colabSecret: adminColabSecret.trim(),
        }),
      });
      const data = await resp.json();
      if (data.ok) {
        setAdminColabUrl(data.colabUrl || '');
        setAdminColabSecret('');
        setHasWorkerSecret(Boolean(data.hasWorkerSecret));
        const active = Boolean(data.colabUrl);
        setServerApiStatus((prev) => ({
          ...prev,
          colabConfigured: active,
          gpuLabel: data.gpuLabel || '',
        }));
        setAdminColabStatus({
          ok: true,
          text: active
            ? `Colab Pro ativado! GPU: ${data.gpuLabel || 'Conectada'}`
            : 'GPU Colab Pro desconectada.',
        });
      } else {
        setAdminColabStatus({
          ok: false,
          text: data.error || 'Não foi possível conectar ao Colab Pro.',
        });
      }
    } catch {
      setAdminColabStatus({ ok: false, text: 'Erro de rede ao conectar ao Colab Pro.' });
    } finally {
      setIsSavingAdminColab(false);
    }
  };

  const handleSaveAdminGeminiKey = async (nextKey: string) => {
    if (!auth.currentUser) return;
    setIsSavingAdminGemini(true);
    setAdminGeminiStatus(null);
    try {
      const idToken = await auth.currentUser.getIdToken();
      const resp = await fetch('/api/admin/gemini-key', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ geminiApiKey: nextKey.trim() }),
      });
      const data = await resp.json();
      if (data.ok) {
        setAdminGeminiKey('');
        const active = Boolean(data.hasGeminiKey);
        setServerApiStatus((prev) => ({ ...prev, geminiConfigured: active }));
        setAdminGeminiStatus({
          ok: true,
          text: active
            ? 'Chave Gemini validada e ativada no servidor!'
            : 'Chave Gemini removida do servidor.',
        });
      } else {
        setAdminGeminiStatus({
          ok: false,
          text: data.error || 'Não foi possível validar a chave Gemini.',
        });
      }
    } catch {
      setAdminGeminiStatus({ ok: false, text: 'Erro de rede ao salvar a chave Gemini.' });
    } finally {
      setIsSavingAdminGemini(false);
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
        setServerApiStatus((prev) => ({
          ...prev,
          hfConfigured: active,
          hfAccount: data.hfAccount || '',
        }));
        setAdminHfStatus({
          ok: true,
          text: active
            ? `Token validado e ativado no servidor (${data.hfAccount || 'conectado'})!`
            : 'Token Hugging Face removido do servidor.',
        });
      } else {
        setAdminHfStatus({
          ok: false,
          text: data.error || 'Não foi possível validar o token.',
        });
      }
    } catch {
      setAdminHfStatus({ ok: false, text: 'Erro de rede ao salvar o token.' });
    } finally {
      setIsSavingAdminHf(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#090a0f] text-slate-100 flex flex-col">
      {/* Header */}
      <header className="sticky top-0 z-30 backdrop-blur-xl bg-[#090a0f]/85 border-b border-white/10">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-amber-400 to-orange-500 text-slate-950 flex items-center justify-center shadow-lg shadow-amber-500/20">
              <Wand2 className="w-5 h-5" />
            </div>
            <div>
              <div className="text-base font-extrabold tracking-tight text-white leading-none">
                Mind
              </div>
              <div className="text-[10px] text-amber-300/90 font-semibold tracking-wide uppercase mt-0.5">
                Editor de Fotos IA
              </div>
            </div>
          </div>

          <nav className="flex items-center gap-1 bg-white/5 p-1 rounded-xl border border-white/10">
            <button
              type="button"
              onClick={() => setActiveTab('editor')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer ${
                activeTab === 'editor'
                  ? 'bg-amber-500 text-slate-950'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              Editor
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('gallery')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer ${
                activeTab === 'gallery'
                  ? 'bg-amber-500 text-slate-950'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              <FolderHeart className="w-3.5 h-3.5" />
              Galeria
              {gallery.length > 0 && (
                <span className="ml-0.5 px-1.5 py-0.2 rounded-full bg-black/25 text-[10px]">
                  {gallery.length}
                </span>
              )}
            </button>
          </nav>

          <div className="flex items-center gap-2">
            {isAdmin && (
              <button
                type="button"
                onClick={handleOpenAdminModal}
                title="Configurar Chaves de IA do Servidor (Gemini & Hugging Face)"
                className="px-2.5 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-slate-200 flex items-center gap-1.5 transition cursor-pointer"
              >
                <span
                  className={`w-2 h-2 rounded-full ${
                    serverApiStatus.colabConfigured ||
                    serverApiStatus.geminiConfigured ||
                    serverApiStatus.hfConfigured
                      ? 'bg-emerald-400'
                      : 'bg-amber-400'
                  }`}
                />
                <Settings className="w-3.5 h-3.5" />
              </button>
            )}

            {authReady &&
              (user ? (
                <button
                  type="button"
                  onClick={handleSignOut}
                  className="px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-slate-200 flex items-center gap-1.5 transition cursor-pointer"
                  title={`Sair (${user.email || 'Google'})`}
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Sair</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleSignIn}
                  className="px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold flex items-center gap-1.5 transition cursor-pointer"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  Entrar
                </button>
              ))}
          </div>
        </div>
      </header>

      {/* Admin API & GPU Modal */}
      {showAdminModal && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
          <div className="w-full max-w-md rounded-2xl bg-[#11131c] border border-white/15 p-5 space-y-4 shadow-2xl my-auto">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <Settings className="w-4 h-4 text-amber-400" />
                GPU & Chaves de IA do Servidor
              </h3>
              <button
                type="button"
                onClick={() => setShowAdminModal(false)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* 1. Colab Pro GPU (Photo Editor) */}
            <div className="rounded-xl bg-white/[0.03] border border-emerald-400/35 p-4 space-y-3">
              <div>
                <h4 className="text-xs font-bold text-emerald-300">
                  1. GPU Google Colab Pro · Fotos (Recomendado · Sem Cota)
                </h4>
                <p className="text-[11px] text-slate-400 mt-0.5 leading-relaxed">
                  Roda <strong className="text-slate-200">Qwen-Image-Edit 2509</strong> na sua GPU
                  L4/A100. Ative <em>Execução em segundo plano</em> no Colab Pro para usar pelo
                  celular sem desconectar.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <a
                  href="/api/colab-notebook"
                  download="mind-colab-fotos.ipynb"
                  className="px-3 py-1.5 rounded-lg bg-emerald-500/20 text-emerald-200 border border-emerald-400/30 font-semibold text-xs hover:bg-emerald-500/30 inline-flex items-center gap-1.5 transition"
                >
                  <Download className="w-3.5 h-3.5" />
                  Baixar Notebook de Fotos
                </a>
                <a
                  href="https://colab.research.google.com/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-semibold text-white inline-flex items-center gap-1.5 transition"
                >
                  Abrir Colab
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              </div>
              <input
                type="url"
                value={adminColabUrl}
                onChange={(e) => setAdminColabUrl(e.target.value)}
                placeholder="URL da Célula 3 (https://xxxx.trycloudflare.com)"
                className="w-full rounded-xl bg-[#090a0f] border border-white/15 px-3.5 py-2 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-400/60"
              />
              <input
                type="password"
                value={adminColabSecret}
                onChange={(e) => setAdminColabSecret(e.target.value)}
                placeholder={
                  hasWorkerSecret
                    ? 'Chave Secreta já salva (deixe vazio para manter ou cole nova)'
                    : 'Cole a Chave Secreta da Célula 3'
                }
                className="w-full rounded-xl bg-[#090a0f] border border-white/15 px-3.5 py-2 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-400/60"
              />
              {adminColabStatus && (
                <p
                  className={`text-xs font-medium rounded-xl px-3 py-2 border ${
                    adminColabStatus.ok
                      ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                      : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
                  }`}
                >
                  {adminColabStatus.text}
                </p>
              )}
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  disabled={isSavingAdminColab}
                  onClick={() => handleSaveAdminColab('')}
                  className="px-3 py-1.5 rounded-xl bg-white/5 hover:bg-rose-500/20 text-xs font-semibold text-slate-300 hover:text-rose-200 transition cursor-pointer"
                >
                  Desativar
                </button>
                <button
                  type="button"
                  disabled={isSavingAdminColab || !adminColabUrl.trim()}
                  onClick={() => handleSaveAdminColab(adminColabUrl)}
                  className="px-4 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-bold text-xs transition flex items-center gap-1.5 cursor-pointer"
                >
                  {isSavingAdminColab && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Testar e Ativar Colab
                </button>
              </div>
            </div>

            {/* 2. Gemini API Key */}
            <div className="rounded-xl bg-white/[0.03] border border-white/10 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-xs font-bold text-amber-200">
                  2. Google AI Studio · Gemini (Opcional · Pago por uso)
                </h4>
                <a
                  href="https://aistudio.google.com/apikey"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[11px] text-amber-300 hover:text-amber-200 underline inline-flex items-center gap-1 shrink-0"
                >
                  Gerar chave
                  <ExternalLink className="w-3 h-3" />
                </a>
              </div>
              <p className="text-[11px] text-slate-400 leading-relaxed">
                Roda em 3–8 segundos, entende português nativamente e não depende da fila ZeroGPU.
              </p>
              <input
                type="password"
                value={adminGeminiKey}
                onChange={(e) => setAdminGeminiKey(e.target.value)}
                placeholder="Cole a chave do Google AI Studio (AIza...)"
                className="w-full rounded-xl bg-[#090a0f] border border-white/15 px-3.5 py-2 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-amber-400/60"
              />
              {adminGeminiStatus && (
                <p
                  className={`text-xs font-medium rounded-xl px-3 py-2 border ${
                    adminGeminiStatus.ok
                      ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                      : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
                  }`}
                >
                  {adminGeminiStatus.text}
                </p>
              )}
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  disabled={isSavingAdminGemini}
                  onClick={() => handleSaveAdminGeminiKey('')}
                  className="px-3 py-1.5 rounded-xl bg-white/5 hover:bg-rose-500/20 text-xs font-semibold text-slate-300 hover:text-rose-200 transition cursor-pointer"
                >
                  Remover
                </button>
                <button
                  type="button"
                  disabled={isSavingAdminGemini || !adminGeminiKey.trim()}
                  onClick={() => handleSaveAdminGeminiKey(adminGeminiKey)}
                  className="px-4 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-bold text-xs transition flex items-center gap-1.5 cursor-pointer"
                >
                  {isSavingAdminGemini && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Validar e Salvar Gemini
                </button>
              </div>
            </div>

            {/* 2. Hugging Face Token (Optional) */}
            <div className="rounded-xl bg-white/[0.03] border border-white/10 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-xs font-bold text-slate-200">
                  2. Hugging Face (Opcional · Qwen / FLUX)
                </h4>
                <a
                  href="https://huggingface.co/settings/tokens/new?tokenType=read"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[11px] text-slate-300 hover:text-white underline inline-flex items-center gap-1 shrink-0"
                >
                  Gerar token
                  <ExternalLink className="w-3 h-3" />
                </a>
              </div>
              <input
                type="password"
                value={adminHfToken}
                onChange={(e) => setAdminHfToken(e.target.value)}
                placeholder="Cole o token do Hugging Face (hf_...)"
                className="w-full rounded-xl bg-[#090a0f] border border-white/15 px-3.5 py-2 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-amber-400/60"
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
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  disabled={isSavingAdminHf}
                  onClick={() => handleSaveAdminHfToken('')}
                  className="px-3 py-1.5 rounded-xl bg-white/5 hover:bg-rose-500/20 text-xs font-semibold text-slate-300 hover:text-rose-200 transition cursor-pointer"
                >
                  Remover
                </button>
                <button
                  type="button"
                  disabled={isSavingAdminHf || !adminHfToken.trim()}
                  onClick={() => handleSaveAdminHfToken(adminHfToken)}
                  className="px-4 py-1.5 rounded-xl bg-white/15 hover:bg-white/20 disabled:opacity-50 text-white font-bold text-xs transition flex items-center gap-1.5 cursor-pointer"
                >
                  {isSavingAdminHf && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Salvar HF
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Main */}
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
              className="text-rose-300 hover:text-white shrink-0 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {activeTab === 'editor' ? (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Left Column: Controls */}
            <section className="lg:col-span-5 space-y-5">
              {/* Step 1: Upload Photo */}
              <div className="rounded-2xl bg-[#11131c] border border-white/10 p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h1 className="text-base font-bold text-white flex items-center gap-2">
                      <ImagePlus className="w-4 h-4 text-amber-400" />
                      1. Sua Foto
                    </h1>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Envie a foto que você quer ajustar, retocar ou transformar.
                    </p>
                  </div>
                  {photo && (
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="text-xs px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-slate-200 transition cursor-pointer"
                    >
                      Trocar foto
                    </button>
                  )}
                </div>

                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => {
                    handleFileChange(e.target.files);
                    e.target.value = '';
                  }}
                />

                {!photo ? (
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      handleFileChange(e.dataTransfer.files);
                    }}
                    className="w-full border-2 border-dashed border-white/15 hover:border-amber-400/60 hover:bg-amber-500/5 rounded-2xl p-8 flex flex-col items-center justify-center gap-2.5 transition cursor-pointer"
                  >
                    <div className="w-12 h-12 rounded-2xl bg-amber-500/15 text-amber-400 flex items-center justify-center">
                      <Camera className="w-6 h-6" />
                    </div>
                    <div className="text-sm font-semibold text-white">
                      Clique ou arraste sua foto aqui
                    </div>
                    <div className="text-xs text-slate-400">
                      JPG, PNG ou WebP · Retratos, paisagens ou produtos
                    </div>
                  </button>
                ) : (
                  <div className="relative rounded-xl overflow-hidden bg-black/50 border border-white/10">
                    <img
                      src={photo.previewUrl}
                      alt={photo.name}
                      className="w-full max-h-72 object-contain mx-auto"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setPhoto(null);
                        setEditedImageUrl(null);
                        setStatusMessage(null);
                      }}
                      className="absolute top-2 right-2 p-1.5 rounded-lg bg-black/75 text-slate-200 hover:bg-rose-500 hover:text-white transition cursor-pointer"
                      title="Remover foto"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                )}
              </div>

              {/* Step 2: Prompt */}
              <div className="rounded-2xl bg-[#11131c] border border-white/10 p-5 space-y-4">
                <div>
                  <h2 className="text-base font-bold text-white flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-amber-400" />
                    2. O que deseja ajustar na foto?
                  </h2>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Descreva em português o ajuste: trocar cenário, roupa, iluminação, remover
                    objetos ou melhorar a qualidade.
                  </p>
                </div>

                <textarea
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  maxLength={1500}
                  rows={4}
                  placeholder="Ex.: Troque o fundo por um café parisiense ao entardecer com luz quente, mantendo o rosto e a roupa idênticos..."
                  className="w-full rounded-xl bg-[#090a0f] border border-white/10 px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-amber-400/60 resize-y"
                />

                <div className="flex flex-wrap gap-1.5">
                  {EDIT_PRESETS.map((preset) => (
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
              </div>

              {/* Step 3: Model Selection */}
              <div className="rounded-2xl bg-[#11131c] border border-white/10 p-5 space-y-3">
                <h2 className="text-base font-bold text-white flex items-center gap-2">
                  <SlidersHorizontal className="w-4 h-4 text-amber-400" />
                  3. Modelo de IA (Fotos)
                </h2>

                <div className="grid grid-cols-1 gap-2">
                  <button
                    type="button"
                    onClick={() => setModel('colab-gpu')}
                    className={`text-left p-3 rounded-xl border transition cursor-pointer ${
                      model === 'colab-gpu'
                        ? 'bg-emerald-500/10 border-emerald-400/60 text-white'
                        : 'bg-[#090a0f] border-white/10 text-slate-300 hover:border-white/25'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold">
                        Colab Pro GPU · Qwen-Image-Edit 2509 (Recomendado)
                      </span>
                      <span
                        className={`text-[10px] px-2 py-0.5 rounded-full font-semibold ${
                          serverApiStatus.colabConfigured
                            ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/30'
                            : 'bg-amber-500/15 text-amber-300 border border-amber-400/30'
                        }`}
                      >
                        {serverApiStatus.colabConfigured
                          ? serverApiStatus.gpuLabel || 'Online'
                          : 'Conectar'}
                      </span>
                    </div>
                    <div className="text-xs text-slate-400 mt-0.5">
                      Usa sua GPU L4/A100 do Colab Pro (com Execução em segundo plano) · Sem limite de cota
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setModel('gemini-flash')}
                    className={`text-left p-3 rounded-xl border transition cursor-pointer ${
                      model === 'gemini-flash'
                        ? 'bg-amber-500/10 border-amber-400/60 text-white'
                        : 'bg-[#090a0f] border-white/10 text-slate-300 hover:border-white/25'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold">
                        Gemini Nano Banana · Google AI
                      </span>
                      <span className="text-[10px] px-2 py-0.5 rounded-full font-semibold bg-white/10 text-slate-300 border border-white/15">
                        ~4s · API
                      </span>
                    </div>
                    <div className="text-xs text-slate-400 mt-0.5">
                      Entende português nativo, mantém o rosto idêntico (requer billing no AI Studio)
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setModel('gemini-pro')}
                    className={`text-left p-3 rounded-xl border transition cursor-pointer ${
                      model === 'gemini-pro'
                        ? 'bg-amber-500/10 border-amber-400/60 text-white'
                        : 'bg-[#090a0f] border-white/10 text-slate-300 hover:border-white/25'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold">
                        Gemini Nano Banana Pro · Studio
                      </span>
                      <span className="text-[10px] px-2 py-0.5 rounded-full font-semibold bg-white/10 text-slate-300 border border-white/15">
                        API Pro
                      </span>
                    </div>
                    <div className="text-xs text-slate-400 mt-0.5">
                      Edições complexas, fotorrealismo de estúdio (requer billing no AI Studio)
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setModel('qwen-edit-fast')}
                    className={`text-left p-3 rounded-xl border transition cursor-pointer ${
                      model === 'qwen-edit-fast'
                        ? 'bg-amber-500/10 border-amber-400/60 text-white'
                        : 'bg-[#090a0f] border-white/10 text-slate-300 hover:border-white/25'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold">Qwen-Image-Edit Fast</span>
                      <span className="text-[10px] px-2 py-0.5 rounded-full font-semibold bg-white/10 text-slate-300 border border-white/15">
                        Hugging Face
                      </span>
                    </div>
                    <div className="text-xs text-slate-400 mt-0.5">
                      Alternativa aberta via ZeroGPU (requer cota diária do Hugging Face)
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setModel('flux-kontext')}
                    className={`text-left p-3 rounded-xl border transition cursor-pointer ${
                      model === 'flux-kontext'
                        ? 'bg-amber-500/10 border-amber-400/60 text-white'
                        : 'bg-[#090a0f] border-white/10 text-slate-300 hover:border-white/25'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold">FLUX.1 Kontext Dev</span>
                      <span className="text-[10px] px-2 py-0.5 rounded-full font-semibold bg-white/10 text-slate-300 border border-white/15">
                        Hugging Face
                      </span>
                    </div>
                    <div className="text-xs text-slate-400 mt-0.5">
                      Alternativa Black Forest Labs via ZeroGPU (requer cota diária do Hugging Face)
                    </div>
                  </button>
                </div>

                {/* API / GPU bar */}
                {model === 'colab-gpu' ? (
                  <div className="pt-1">
                    {serverApiStatus.colabConfigured ? (
                      <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-[11px] text-emerald-200">
                        <span>
                          GPU Colab Pro conectada ({serverApiStatus.gpuLabel || 'Online'}) — pronto
                          para editar!
                        </span>
                        {isAdmin && (
                          <button
                            type="button"
                            onClick={handleOpenAdminModal}
                            className="text-amber-300 hover:text-amber-200 underline shrink-0 cursor-pointer"
                          >
                            Alterar
                          </button>
                        )}
                      </div>
                    ) : (
                      <div className="p-3 rounded-xl bg-emerald-500/5 border border-emerald-400/25 space-y-2">
                        <div className="text-xs font-semibold text-emerald-200">
                          Conecte sua GPU do Colab Pro em 3 cliques
                        </div>
                        <p className="text-[11px] text-slate-400 leading-relaxed">
                          Baixe o notebook de fotos, abra no Colab Pro (GPU L4/A100 + Execução em
                          segundo plano) e cole a URL + Chave na engrenagem (⚙️).
                        </p>
                        <div className="flex flex-wrap gap-2">
                          <a
                            href="/api/colab-notebook"
                            download="mind-colab-fotos.ipynb"
                            className="px-3 py-1.5 rounded-lg bg-emerald-500/20 text-emerald-200 border border-emerald-400/30 font-semibold text-xs hover:bg-emerald-500/30 inline-flex items-center gap-1.5 transition"
                          >
                            <Download className="w-3.5 h-3.5" />
                            Baixar Notebook (.ipynb)
                          </a>
                          {isAdmin && (
                            <button
                              type="button"
                              onClick={handleOpenAdminModal}
                              className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-semibold text-white inline-flex items-center gap-1.5 transition cursor-pointer"
                            >
                              <Settings className="w-3.5 h-3.5" />
                              Colar URL & Chave
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                ) : model === 'gemini-flash' || model === 'gemini-pro' ? (
                  <div className="pt-1">
                    {serverApiStatus.geminiConfigured && !showOwnGeminiKey && !geminiApiKey.trim() ? (
                      <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-[11px] text-emerald-200">
                        <span>Chave Gemini do servidor conectada — pronto para editar!</span>
                        <button
                          type="button"
                          onClick={() => setShowOwnGeminiKey(true)}
                          className="text-amber-300 hover:text-amber-200 underline shrink-0 cursor-pointer"
                        >
                          Usar chave própria
                        </button>
                      </div>
                    ) : (
                      <div className="p-3 rounded-xl bg-amber-500/5 border border-amber-400/25 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <label className="text-xs font-semibold text-amber-200">
                            Chave Google AI Studio (Gemini)
                          </label>
                          <a
                            href="https://aistudio.google.com/apikey"
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-[11px] text-amber-300 hover:text-amber-200 underline inline-flex items-center gap-1"
                          >
                            Criar chave grátis
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        </div>
                        <input
                          type="password"
                          value={geminiApiKey}
                          onChange={(e) => {
                            const val = e.target.value;
                            setGeminiApiKey(val);
                            try {
                              if (val.trim()) sessionStorage.setItem('mind_gemini_key', val.trim());
                              else sessionStorage.removeItem('mind_gemini_key');
                            } catch {
                              // ignore
                            }
                          }}
                          placeholder="Cole sua chave do Google AI Studio (AIza...)"
                          className="w-full rounded-xl bg-[#090a0f] border border-white/15 px-3.5 py-2 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-amber-400/60"
                        />
                        <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
                          <span>Dica: salve na engrenagem (⚙️) no topo para não precisar colar de novo.</span>
                          {serverApiStatus.geminiConfigured && (
                            <button
                              type="button"
                              onClick={() => {
                                setGeminiApiKey('');
                                setShowOwnGeminiKey(false);
                                try {
                                  sessionStorage.removeItem('mind_gemini_key');
                                } catch {
                                  // ignore
                                }
                              }}
                              className="text-emerald-300 hover:text-emerald-200 underline shrink-0 cursor-pointer"
                            >
                              Usar do servidor
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="pt-1">
                    {serverApiStatus.hfConfigured && !showOwnHfToken && !hfToken.trim() ? (
                      <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-[11px] text-emerald-200">
                        <span>Token Hugging Face do servidor conectado!</span>
                        <button
                          type="button"
                          onClick={() => setShowOwnHfToken(true)}
                          className="text-amber-300 hover:text-amber-200 underline shrink-0 cursor-pointer"
                        >
                          Usar token próprio
                        </button>
                      </div>
                    ) : (
                      <div className="p-3 rounded-xl bg-amber-500/5 border border-amber-400/25 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <label className="text-xs font-semibold text-amber-200">
                            Token Gratuito do Hugging Face (tipo Read)
                          </label>
                          <a
                            href="https://huggingface.co/settings/tokens/new?tokenType=read"
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-[11px] text-amber-300 hover:text-amber-200 underline inline-flex items-center gap-1"
                          >
                            Gerar token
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
                              if (val.trim()) sessionStorage.setItem('mind_hf_token', val.trim());
                              else sessionStorage.removeItem('mind_hf_token');
                            } catch {
                              // ignore
                            }
                          }}
                          placeholder="Cole seu token gratuito (hf_...)"
                          className="w-full rounded-xl bg-[#090a0f] border border-white/15 px-3.5 py-2 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-amber-400/60"
                        />
                        {serverApiStatus.hfConfigured && (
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
                            className="text-[11px] text-emerald-300 hover:text-emerald-200 underline cursor-pointer"
                          >
                            Voltar para GPU do servidor
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}

                <button
                  type="button"
                  disabled={isEditing || !photo || prompt.trim().length < 3}
                  onClick={handleEditPhoto}
                  className="w-full py-3.5 rounded-xl bg-gradient-to-r from-amber-400 to-orange-500 hover:from-amber-300 hover:to-orange-400 disabled:opacity-50 text-slate-950 font-extrabold text-sm shadow-lg shadow-amber-500/20 transition flex items-center justify-center gap-2 cursor-pointer"
                >
                  {isEditing ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Editando foto... ({elapsedSec}s)
                    </>
                  ) : (
                    <>
                      <Wand2 className="w-4 h-4" />
                      Ajustar Foto com IA
                    </>
                  )}
                </button>
              </div>
            </section>

            {/* Right Column: Interactive Before / After Result */}
            <section className="lg:col-span-7 space-y-4">
              <div className="rounded-2xl bg-[#11131c] border border-white/10 p-5 space-y-4 min-h-[460px] flex flex-col">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-base font-bold text-white flex items-center gap-2">
                    <Layers className="w-4 h-4 text-amber-400" />
                    Resultado
                    {lastModelUsed && (
                      <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-400/30">
                        {lastModelUsed}
                      </span>
                    )}
                  </h2>

                  {photo && editedImageUrl && (
                    <div className="flex items-center gap-1 bg-white/5 p-1 rounded-xl border border-white/10">
                      {(
                        [
                          { id: 'compare', label: 'Comparar' },
                          { id: 'after', label: 'Depois' },
                          { id: 'before', label: 'Antes' },
                        ] as const
                      ).map((tab) => (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => setViewMode(tab.id)}
                          className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition cursor-pointer ${
                            viewMode === tab.id
                              ? 'bg-amber-500 text-slate-950'
                              : 'text-slate-300 hover:text-white'
                          }`}
                        >
                          {tab.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* Canvas / Preview area */}
                <div className="flex-1 rounded-xl bg-[#090a0f] border border-white/10 flex items-center justify-center overflow-hidden relative min-h-[340px]">
                  {isEditing ? (
                    <div className="p-8 text-center space-y-3 max-w-sm">
                      <div className="w-14 h-14 rounded-2xl bg-amber-500/15 text-amber-400 flex items-center justify-center mx-auto">
                        <Loader2 className="w-7 h-7 animate-spin" />
                      </div>
                      <div className="text-sm font-bold text-white">
                        {statusMessage || 'Aplicando ajuste na sua foto...'}
                      </div>
                      <div className="text-xs text-slate-400">
                        Tempo decorrido: <span className="text-amber-300 font-semibold">{elapsedSec}s</span>
                      </div>
                    </div>
                  ) : photo && editedImageUrl ? (
                    viewMode === 'compare' ? (
                      <div className="relative w-full h-full flex items-center justify-center select-none">
                        <img
                          src={editedImageUrl}
                          alt="Foto editada"
                          className="w-full max-h-[540px] object-contain"
                        />
                        <div
                          className="absolute inset-0 overflow-hidden flex items-center justify-center pointer-events-none"
                          style={{ clipPath: `inset(0 ${100 - comparePos}% 0 0)` }}
                        >
                          <img
                            src={photo.previewUrl}
                            alt="Foto original"
                            className="w-full max-h-[540px] object-contain"
                          />
                        </div>
                        <div
                          className="absolute top-0 bottom-0 w-0.5 bg-amber-400 shadow-[0_0_12px_rgba(251,191,36,0.9)] pointer-events-none"
                          style={{ left: `${comparePos}%` }}
                        />
                        <span className="absolute top-3 left-3 px-2 py-0.5 rounded-md bg-black/70 text-[10px] font-bold text-white uppercase">
                          Antes
                        </span>
                        <span className="absolute top-3 right-3 px-2 py-0.5 rounded-md bg-amber-500 text-[10px] font-bold text-slate-950 uppercase">
                          Depois
                        </span>
                        <input
                          type="range"
                          min={0}
                          max={100}
                          value={comparePos}
                          onChange={(e) => setComparePos(Number(e.target.value))}
                          aria-label="Comparar antes e depois"
                          className="absolute inset-0 w-full h-full opacity-0 cursor-ew-resize"
                        />
                      </div>
                    ) : (
                      <img
                        src={viewMode === 'before' ? photo.previewUrl : editedImageUrl}
                        alt={viewMode === 'before' ? 'Foto original' : 'Foto editada'}
                        className="w-full max-h-[540px] object-contain"
                      />
                    )
                  ) : photo ? (
                    <div className="relative w-full flex items-center justify-center p-2">
                      <img
                        src={photo.previewUrl}
                        alt={photo.name}
                        className="w-full max-h-[480px] object-contain rounded-lg opacity-85"
                      />
                      <div className="absolute bottom-4 inset-x-4 text-center">
                        <span className="inline-block px-3 py-1.5 rounded-xl bg-black/80 border border-white/15 text-xs text-slate-200">
                          Escreva o ajuste desejado ao lado e clique em{' '}
                          <strong className="text-amber-300">Ajustar Foto com IA</strong>
                        </span>
                      </div>
                    </div>
                  ) : (
                    <div className="p-10 text-center space-y-2.5 max-w-sm">
                      <div className="w-14 h-14 rounded-2xl bg-white/5 text-slate-400 flex items-center justify-center mx-auto">
                        <Wand2 className="w-7 h-7" />
                      </div>
                      <div className="text-sm font-semibold text-white">
                        Sua foto editada aparecerá aqui
                      </div>
                      <p className="text-xs text-slate-400 leading-relaxed">
                        Envie uma foto, diga o que quer mudar em português e compare o{' '}
                        <strong className="text-slate-200">Antes e Depois</strong> em segundos.
                      </p>
                    </div>
                  )}
                </div>

                {statusMessage && !isEditing && (
                  <div className="text-xs text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 rounded-xl px-3.5 py-2.5">
                    {statusMessage}
                  </div>
                )}

                {editedImageUrl && !isEditing && (
                  <div className="flex flex-wrap gap-2.5">
                    <button
                      type="button"
                      onClick={() => handleDownload(editedImageUrl)}
                      className="flex-1 min-w-[140px] py-2.5 px-4 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs transition flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Download className="w-4 h-4" />
                      Baixar Foto HD
                    </button>

                    <button
                      type="button"
                      onClick={handleUseEditedAsInput}
                      className="flex-1 min-w-[160px] py-2.5 px-4 rounded-xl bg-white/10 hover:bg-white/15 text-white font-semibold text-xs border border-white/10 transition flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      Continuar Editando Esta
                    </button>

                    <button
                      type="button"
                      disabled={isSavingGallery || savedNotice}
                      onClick={handleSaveToGallery}
                      className="py-2.5 px-4 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 disabled:opacity-60 text-emerald-200 font-semibold text-xs border border-emerald-400/30 transition flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      {isSavingGallery ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : savedNotice ? (
                        <Check className="w-3.5 h-3.5" />
                      ) : (
                        <Save className="w-3.5 h-3.5" />
                      )}
                      {savedNotice ? 'Salva' : 'Salvar'}
                    </button>
                  </div>
                )}

                {lastTranslatedPrompt && !isEditing && (
                  <p className="text-[11px] text-slate-500 leading-relaxed">
                    Prompt enviado ao modelo: <span className="text-slate-400">{lastTranslatedPrompt}</span>
                  </p>
                )}
              </div>
            </section>
          </div>
        ) : (
          /* Gallery Tab */
          <section className="space-y-5">
            <div className="flex items-center justify-between">
              <div>
                <h1 className="text-lg font-bold text-white">Sua Galeria de Fotos Editadas</h1>
                <p className="text-xs text-slate-400">
                  Suas edições salvas ficam privadas na sua conta Google.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActiveTab('editor')}
                className="px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs transition cursor-pointer"
              >
                + Nova Foto
              </button>
            </div>

            {!user ? (
              <div className="rounded-2xl bg-[#11131c] border border-white/10 p-10 text-center space-y-3">
                <p className="text-sm text-slate-300">
                  Entre com sua conta Google para ver e salvar suas fotos editadas.
                </p>
                <button
                  type="button"
                  onClick={handleSignIn}
                  className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <LogIn className="w-4 h-4" />
                  Entrar com Google
                </button>
              </div>
            ) : galleryLoading ? (
              <div className="p-10 text-center text-slate-400 text-sm flex items-center justify-center gap-2">
                <Loader2 className="w-4 h-4 animate-spin" />
                Carregando sua galeria...
              </div>
            ) : gallery.length === 0 ? (
              <div className="rounded-2xl bg-[#11131c] border border-white/10 p-10 text-center space-y-2">
                <p className="text-sm text-slate-300">Nenhuma foto salva ainda.</p>
                <p className="text-xs text-slate-500">
                  Edite uma foto no Editor e clique em Salvar para guardá-la aqui.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {gallery.map((item) => (
                  <div
                    key={item.id}
                    className="rounded-2xl bg-[#11131c] border border-white/10 overflow-hidden flex flex-col"
                  >
                    <div className="aspect-square bg-black/50 relative overflow-hidden">
                      <img
                        src={item.editedThumbnailDataUrl}
                        alt={item.title}
                        className="w-full h-full object-cover"
                      />
                    </div>
                    <div className="p-4 flex-1 flex flex-col justify-between gap-3">
                      <div>
                        <div className="text-sm font-bold text-white line-clamp-1">
                          {item.title}
                        </div>
                        <p className="text-xs text-slate-400 line-clamp-2 mt-1">{item.prompt}</p>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleOpenFromGallery(item)}
                          className="flex-1 py-1.5 px-2.5 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-semibold text-white transition cursor-pointer"
                        >
                          Abrir
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            handleDownload(
                              item.editedThumbnailDataUrl,
                              `${item.title.replace(/\s+/g, '-').toLowerCase()}.jpg`
                            )
                          }
                          className="p-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 transition cursor-pointer"
                          title="Baixar"
                        >
                          <Download className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteGalleryItem(item.id)}
                          className="p-1.5 rounded-lg bg-white/5 hover:bg-rose-500/20 text-slate-400 hover:text-rose-300 transition cursor-pointer"
                          title="Excluir"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}
      </main>
    </div>
  );
}
