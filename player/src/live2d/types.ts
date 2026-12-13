// Types used by the vendored Live2D wrapper (trimmed from holopet's viewer/types.ts + graphics.ts).

export type ParameterCategory = 'Angle' | 'Eye' | 'Eyebrow' | 'Mouth' | 'Body' | 'Hair' | 'Other';

export interface ModelParameterInfo {
  id: string;
  name: string;
  min: number;
  max: number;
  defaultValue: number;
  currentValue: number;
  category: ParameterCategory;
}

export interface ViewerOptions {
  enableBreath: boolean;
  enableEyeBlink: boolean;
  enablePhysics: boolean;
}

export type MotionPlaybackState = 'idle' | 'loading' | 'playing' | 'stopping' | 'error';

export interface MotionPlayInfo {
  assetName: string;
  name: string;
  duration: number;
}

export interface ExpressionPlayInfo {
  assetName: string;
  name: string;
}

export interface GraphicsSettings {
  renderScale: number;
  maskSize: number;
  highPrecisionMask: boolean;
  textureFilter: 'linear' | 'trilinear';
  anisotropy: number;
  fps: number;
}
