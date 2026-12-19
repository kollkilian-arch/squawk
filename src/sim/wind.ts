import { DEG, norm360, type Vec } from './geo';

/** Simple wind model: surface wind that veers and strengthens with altitude. */
export class Wind {
  constructor(
    public surfaceDir: number,
    public surfaceSpeed: number,
  ) {}

  at(alt: number): { dir: number; speed: number } {
    const k = Math.max(0, alt) / 1000;
    return { dir: norm360(this.surfaceDir + k * 1.5), speed: this.surfaceSpeed + k * 2 };
  }

  /** Wind velocity vector in kt (direction the air is moving TO). */
  vector(alt: number): Vec {
    const w = this.at(alt);
    const to = (w.dir + 180) * DEG;
    return { x: Math.sin(to) * w.speed, y: Math.cos(to) * w.speed };
  }
}
