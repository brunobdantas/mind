export type PhotoEditModel = 'auto' | 'qwen-edit-fast' | 'flux-kontext';

export interface UploadedPhoto {
  id: string;
  name: string;
  previewUrl: string;
  aiDataUrl: string;
  compactDataUrl: string;
}

export interface SavedPhotoEdit {
  id: string;
  ownerId: string;
  title: string;
  prompt: string;
  modelLabel: string;
  editedThumbnailDataUrl: string;
  originalDataUrl: string;
  createdAt: string;
  updatedAt: string;
}
