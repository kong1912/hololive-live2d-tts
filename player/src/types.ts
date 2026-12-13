export interface AssetRef { file: string; name: string }

export interface CharacterInfo {
  key: string;
  name: string;
  model: string;
  outfit: string | null;
  packageDir: string | null;
  modelJson: string | null;
  motions: AssetRef[];
  expressions: AssetRef[];
}

export interface ScriptLine {
  index: number;
  speaker: string;
  text: string;
  expression?: string;
  motion?: string;
  lang: string;
  pause?: number;
}

export interface TimedLine extends ScriptLine {
  start: number;
  end: number;
  audio: AudioBuffer;
  wav: ArrayBuffer;
}
