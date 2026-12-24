import type { ColorGrade, MotionStyle, ParticleType, PromptDirection } from '../types';

export function analyzePromptLocally(promptText: string): PromptDirection {
  const lower = promptText.toLowerCase();

  let colorGrade: Exclude<ColorGrade, 'auto'> = 'clean';
  if (/p[oô]r do sol|dourad|sol|quente|golden|sunset|outono|calor/.test(lower)) {
    colorGrade = 'golden';
  } else if (/neon|cyberpunk|futur|noite|balada|roxo|el[eé]tric/.test(lower)) {
    colorGrade = 'neon';
  } else if (/vintage|retr[oô]|35mm|antig|nost[aá]lg|anal[oó]gic|sepia/.test(lower)) {
    colorGrade = 'vintage';
  } else if (/preto e branco|noir|dram[aá]tic|sombra|monocrom|suspense/.test(lower)) {
    colorGrade = 'noir';
  } else if (/vibrant|colorid|ver[aã]o|alegre|reels|tiktok|energia|pop/.test(lower)) {
    colorGrade = 'vibrant';
  }

  let motionStyle: MotionStyle = 'cinematic';
  if (/din[aâ]mic|r[aá]pid|a[cç][aã]o|energia|reels|tiktok|drone/.test(lower)) {
    motionStyle = 'dynamic';
  } else if (/dram[aá]tic|lento|slow|suspense|intenso|zoom/.test(lower)) {
    motionStyle = 'dramatic';
  } else if (/editorial|moda|elegante|galeria|minimal|retrato/.test(lower)) {
    motionStyle = 'editorial';
  }

  let particles: ParticleType = 'none';
  if (/chuva|tempestade|rain|gotas/.test(lower)) {
    particles = 'rain';
  } else if (/neve|inverno|snow|floco/.test(lower)) {
    particles = 'snow';
  } else if (/brilho|estrela|m[aá]gic|bokeh|luz|festa|sonho|p[oô]r do sol|dourad|neon/.test(lower)) {
    particles = 'bokeh';
  }

  const words = promptText
    .trim()
    .replace(/\s+/g, ' ')
    .split(' ')
    .filter(Boolean);
  const suggestedTitle =
    words.length > 0
      ? words.slice(0, 6).join(' ').slice(0, 60) + (words.length > 6 ? '...' : '')
      : 'Meu Vídeo Cinematográfico';

  return {
    colorGrade,
    motionStyle,
    particles,
    letterbox: /cinema|filme|cinematogr[aá]fic|widescreen|trailer|noir/.test(lower),
    suggestedTitle,
    enhancedPromptEn: `Cinematic smooth motion video: ${promptText.slice(0, 2000)}`,
  };
}
