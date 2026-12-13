import { CubismMotion } from './framework/motion/cubismmotion';
import { CubismMotionQueueEntry } from './framework/motion/cubismmotionqueueentry';
import { CubismFramework } from './framework/live2dcubismframework';
import type { CubismModel } from './framework/model/cubismmodel';

export class PoseLayers {
  private defaults: number[] = [];
  private base: number[] = [];
  private idle: CubismMotion | null = null;
  private reference: number[] = [];
  private idleTime = 0;
  private elapsed = 0;
  private actionPending = false;

  initialize(model: CubismModel) {
    this.defaults = Array.from({ length: model.getParameterCount() }, (_, i) => model.getParameterDefaultValue(i));
    this.base = [...this.defaults];
    this.write(model, this.base);
    model.saveParameters();
  }

  private write(model: CubismModel, values: number[]) {
    values.forEach((value, i) => model.setParameterValueByIndex(i, value));
  }

  private sample(model: CubismModel, motion: CubismMotion, time: number) {
    const entry = new CubismMotionQueueEntry();
    entry.setStartTime(0);
    entry.setFadeInStartTime(0);
    entry.setEndTime(-1);
    motion.doUpdateParameters(model, time, 1, entry);
  }

  setIdle(model: CubismModel, bytes: ArrayBuffer | null) {
    if (!bytes) { this.idle = null; return; }
    const motion = CubismMotion.create(bytes, bytes.byteLength, undefined, undefined);
    if (!motion) throw new Error('待机动作解析失败');
    const json = JSON.parse(new TextDecoder().decode(bytes));
    motion.setEffectIds([], []);
    motion.setFadeInTime(0);
    motion.setFadeOutTime(0);
    for (const curve of json.Curves ?? []) {
      const id = CubismFramework.getIdManager().getId(curve.Id);
      motion.setParameterFadeInTime(id, 0);
      motion.setParameterFadeOutTime(id, 0);
    }
    this.write(model, this.defaults);
    this.sample(model, motion, 0);
    this.reference = this.defaults.map((_, i) => model.getParameterValueByIndex(i));
    this.idle = motion;
    this.idleTime = 0;
    this.elapsed = 0;
    this.write(model, this.base);
  }

  beginAction(model: CubismModel) {
    // Fade the new action from the last visible pose, excluding physical/face overlays.
    model.loadParameters();
    this.actionPending = true;
  }

  captureEnd(model: CubismModel) {
    if (!this.actionPending) return;
    // Preserve the entire authored endpoint, including half-closed eyes.
    this.base = this.defaults.map((_, i) => model.getParameterValueByIndex(i));
    this.actionPending = false;
  }

  reset(model: CubismModel) {
    this.base = [...this.defaults];
    // Restore default pose without interrupting the independent idle clock.
    this.actionPending = false;
    this.write(model, this.base);
    model.saveParameters();
  }

  updateIdle(model: CubismModel, delta: number, actionActive = false): boolean {
    if (!actionActive) this.write(model, this.base);
    // Save only the primary pose. Idle offsets must never feed back into motion blending.
    model.saveParameters();
    if (!this.idle) return false;
    const primary = this.defaults.map((_, i) => model.getParameterValueByIndex(i));
    this.elapsed += delta;
    this.idleTime = (this.idleTime + delta) % Math.max(this.idle.getDuration(), 0.001);
    this.write(model, this.defaults);
    this.sample(model, this.idle, this.idleTime);
    const weight = Math.min(1, this.elapsed / 0.25);
    for (let i = 0; i < this.base.length; i++) {
      const sampled = model.getParameterValueByIndex(i);
      // Use exactly the same composition before, during and after manual actions.
      // Constant idle eye curves contribute zero instead of reopening authored eyes.
      model.setParameterValueByIndex(i, primary[i] + (sampled - this.reference[i]) * weight);
    }
    // Neither idle nor physics, blink or voice is saved into the primary pose.
    return true;
  }
}
