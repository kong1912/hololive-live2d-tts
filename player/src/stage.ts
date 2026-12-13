// One WebGL canvas that draws several Live2D actors side by side.
import { CubismMatrix44 } from './live2d/framework/math/cubismmatrix44';
import { Live2DModelWrapper } from './live2d/model';
import { loadModelPackageFromDisk } from './live2d/resources';
import { acquireCubismFramework } from './live2d/runtime';
import type { CharacterInfo } from './types';

export class Actor {
  /** Returns the current voice level 0..1 while this actor is speaking. */
  lip: (() => number) | null = null;
  private smoothed = 0;
  private bytesCache = new Map<string, ArrayBuffer>();

  constructor(public info: CharacterInfo, public model: Live2DModelWrapper,
    public bounds: { halfWidth: number; halfHeight: number }) {}

  async bytes(file: string): Promise<ArrayBuffer> {
    let b = this.bytesCache.get(file);
    if (!b) {
      const res = await fetch(`${this.info.packageDir}/${file}`);
      if (!res.ok) throw new Error(`Missing ${file} for ${this.info.key}`);
      b = await res.arrayBuffer();
      this.bytesCache.set(file, b);
    }
    return b.slice(0);
  }

  async setExpression(file: string) {
    this.model.getExpressionManager().applyExpression(await this.bytes(file), file, file);
  }

  async playMotion(file: string) {
    this.model.beginAction();
    this.model.getMotionManager().playMotion(await this.bytes(file), file, file, false);
  }

  async resetPose() {
    this.model.resetBodyPose();
    const idle = this.info.motions.find(m => m.name.startsWith('idle-01_lv01'));
    this.model.setIdleMotion(idle ? await this.bytes(idle.file) : null);
    const exp = this.info.expressions.find(e => e.name.startsWith('idle-01'));
    if (exp) await this.setExpression(exp.file);
  }

  /**
   * Same envelope as holopet: RMS -> mouth open, fast attack, slower release.
   * The mouth is always driven (0 when silent): many motions end with the mouth
   * open and the model holds a motion's last frame, which would leave it agape.
   */
  updateLip(dt: number) {
    const level = this.lip?.() ?? 0;
    // Time constants match holopet's per-frame 0.48 / 0.18 at 60 fps, but hold at any frame rate.
    const rate = 1 - Math.exp(-dt / (level > this.smoothed ? 0.0255 : 0.084));
    this.smoothed += (level - this.smoothed) * rate;
    this.model.setLipSyncValue(this.smoothed);
  }
}

export class Stage {
  readonly gl: WebGLRenderingContext;
  actors = new Map<string, Actor>();
  visible: string[] = [];
  zoom = 1;
  offsetY = 0;
  background: [number, number, number, number] = [0, 0, 0, 0];
  private last = performance.now();
  private frameHooks: Array<() => void> = [];
  private loading = new Map<string, Promise<Actor>>();
  /** In manual mode the rAF loop is idle and frames are produced by step() (offline rendering). */
  manual = false;

  constructor(public canvas: HTMLCanvasElement) {
    if (!acquireCubismFramework()) throw new Error('Live2D Cubism Core failed to load');
    const gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, preserveDrawingBuffer: true });
    if (!gl) throw new Error('WebGL not available');
    this.gl = gl;
    requestAnimationFrame(this.loop);
  }

  onFrame(fn: () => void) { this.frameHooks.push(fn); }

  offFrame(fn: () => void) {
    const i = this.frameHooks.indexOf(fn);
    if (i >= 0) this.frameHooks.splice(i, 1);
  }

  /** Load a character once; concurrent calls share the same promise. */
  load(info: CharacterInfo): Promise<Actor> {
    let p = this.loading.get(info.key);
    if (!p) {
      p = this.create(info);
      this.loading.set(info.key, p);
      p.catch(() => this.loading.delete(info.key));
    }
    return p;
  }

  private async create(info: CharacterInfo): Promise<Actor> {
    if (!info.packageDir || !info.modelJson) throw new Error(`No Live2D model imported for ${info.name}`);
    const pkg = await loadModelPackageFromDisk(info.packageDir, info.modelJson);
    const model = new Live2DModelWrapper();
    await model.init(this.gl, pkg, this.canvas.width, this.canvas.height);
    model.applyGraphics(this.gl, { renderScale: 1, maskSize: 2048, highPrecisionMask: true, textureFilter: 'trilinear', anisotropy: 4, fps: 60 });
    const actor = new Actor(info, model, model.getViewportBounds());
    await actor.resetPose();
    this.actors.set(info.key, actor);
    return actor;
  }

  /** Advance exactly `dt` seconds and draw one frame (manual mode). */
  step(dt: number) {
    for (const hook of [...this.frameHooks]) hook();
    this.draw(dt);
  }

  private loop = (now: number) => {
    requestAnimationFrame(this.loop);
    if (this.manual) { this.last = now; return; }
    const dt = Math.min(Math.max((now - this.last) / 1000, 0.001), 0.1);
    this.last = now;
    for (const hook of [...this.frameHooks]) hook(); // copy: hooks may remove themselves
    this.draw(dt);
  };

  private draw(dt: number) {
    const { gl, canvas } = this;
    const w = canvas.width, h = canvas.height;
    gl.viewport(0, 0, w, h);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    const [r, g, b, a] = this.background;
    gl.clearColor(r * a, g * a, b * a, a);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    const shown = this.visible.map(k => this.actors.get(k)).filter((x): x is Actor => !!x);
    const aspect = w / h;
    const n = Math.max(1, shown.length);
    const slot = (2 * aspect) / n; // world units per actor (x range is -aspect..aspect)
    shown.forEach((actor, i) => {
      actor.updateLip(dt);
      actor.model.updateModel(dt, { enableBreath: true, enableEyeBlink: true, enablePhysics: true });
      const fit = Math.min(0.95 / actor.bounds.halfHeight, (0.9 * slot / 2) / actor.bounds.halfWidth);
      const scale = fit * this.zoom;
      const cx = -aspect + slot * (i + 0.5);
      const proj = new CubismMatrix44();
      proj.scale(1 / aspect, 1);
      proj.translateRelative(cx, this.offsetY);
      proj.scaleRelative(scale, scale);
      actor.model.drawModel(proj, [0, 0, w, h], null);
    });
  }
}
