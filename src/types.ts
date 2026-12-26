export type VideoEngine =
  | 'studio-local'
  | 'hf-ltx-video'
  | 'hf-wan-22'
  | 'colab-gpu'
  | 'talking-photo';
export type AspectRatio = '16:9' | '9:16' | '1:1';
export type MotionStyle = 'cinematic' | 'dynamic' | 'dramatic' | 'editorial';
export type ColorGrade = 'auto' | 'golden' | 'neon' | 'vintage' | 'noir' | 'vibrant' | 'clean';
export type ParticleType = 'none' | 'bokeh' | 'rain' | 'snow';

export interface UploadedPhoto {
  id: string;
  name: string;
  previewUrl: string;
  aiDataUrl?: string;
  frameDataUrl: string;
  thumbnailDataUrl: string;
}

export interface PromptDirection {
  colorGrade: Exclude<ColorGrade, 'auto'>;
  motionStyle: MotionStyle;
  particles: ParticleType;
  letterbox: boolean;
  suggestedTitle: string;
  enhancedPromptEn: string;
}

export interface VideoProjectDoc {
  id: string;
  ownerId: string;
  title: string;
  prompt: string;
  engine: VideoEngine;
  aspectRatio: AspectRatio;
  motionStyle: MotionStyle;
  colorGrade: ColorGrade;
  durationSec: number;
  photoCount: number;
  thumbnailDataUrl: string;
  storyboardFrames: string[];
  showCaption: boolean;
  createdAt: string;
  updatedAt: string;
}
