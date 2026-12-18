(function (root) {
  'use strict';

  const NX = 65;
  const NY = 49;
  const XMAX = 10;
  const YMAX = 7.5;
  const DT = 0.25;
  const DX = XMAX / (NX - 1);
  const DY = YMAX / (NY - 1);

  const CONTROL_DIRECTIONS = 16;

  // Running cost V₀(x) is fixed in state space and does not follow initial state x₀.
  const COST_BASE = 0.06;
  const COST_QUAD_WEIGHT = 0.016;
  const COST_ANCHOR_X = 1.7;
  const COST_ANCHOR_Y = 2.1;
  const BARRIER_CENTER_X = 5.1;
  const BARRIER_CENTER_Y = 3.65;
  const BARRIER_VAR_X = 0.65;
  const BARRIER_VAR_Y = 1.35;

  // Environmental drift b(x, t) parameters.
  const DRIFT_BASE_FACTOR = 0.7;
  const DRIFT_WAVE_FACTOR = 0.3;
  const DRIFT_SCALE = 0.32;
  const DRIFT_CENTER_X = 5;
  const DRIFT_CENTER_Y = 3.75;

  const BOUNDS_EPS = 1e-9;
  const TIE_BREAK_EPS = 1e-12;

  const directions = Array.from({ length: CONTROL_DIRECTIONS }, (_, i) => ({
    x: Math.cos((i * Math.PI) / (CONTROL_DIRECTIONS / 2)),
    y: Math.sin((i * Math.PI) / (CONTROL_DIRECTIONS / 2)),
    angle: (i * 360) / CONTROL_DIRECTIONS,
  }));
  directions.unshift({ x: 0, y: 0, angle: null });

  const defaults = {
    T: 6,
    lambda: 12,
    beta: 0.32,
    barrier: 2.6,
    radius: 0.65,
    target: 'region',
    gx: 8,
    gy: 5.6,
    sx: 1.7,
    sy: 2.1,
    speed: 1.6,
  };

  class Model {
    constructor(config = {}) {
      this.p = { ...defaults, ...config };
      this.N = Math.round(this.p.T / DT);
      this.W = Array(this.N + 1).fill(null);
      this.P = Array(this.N).fill(null);
      this.front = this.N;
      this._stageCosts = null;

      const terminalLayer = new Float64Array(NX * NY);
      for (let j = 0; j < NY; j++) {
        const y = j * DY;
        for (let i = 0; i < NX; i++) {
          terminalLayer[j * NX + i] = this.terminal(i * DX, y);
        }
      }
      this.W[this.N] = terminalLayer;
    }

    distance(x, y) {
      const targetRadius = this.p.target === 'region' ? this.p.radius : 0;
      return Math.max(0, Math.hypot(x - this.p.gx, y - this.p.gy) - targetRadius);
    }

    terminal(x, y) {
      return this.p.lambda * this.distance(x, y) ** 2;
    }

    cost(x, y) {
      const anchorDistSq = (x - COST_ANCHOR_X) ** 2 + (y - COST_ANCHOR_Y) ** 2;
      const barrierExponent =
        (x - BARRIER_CENTER_X) ** 2 / BARRIER_VAR_X +
        (y - BARRIER_CENTER_Y) ** 2 / BARRIER_VAR_Y;
      return (
        COST_BASE +
        COST_QUAD_WEIGHT * anchorDistSq +
        this.p.barrier * Math.exp(-barrierExponent)
      );
    }

    drift(x, y, t) {
      const wave =
        DRIFT_BASE_FACTOR +
        DRIFT_WAVE_FACTOR * Math.cos((2 * Math.PI * t) / this.p.T);
      const strength = this.p.beta * wave;
      return {
        x: -DRIFT_SCALE * strength * (y - DRIFT_CENTER_Y),
        y: DRIFT_SCALE * strength * (x - DRIFT_CENTER_X),
      };
    }

    control(a) {
      return {
        x: directions[a].x * this.p.speed,
        y: directions[a].y * this.p.speed,
      };
    }

    dynamics(x, y, a, t) {
      const b = this.drift(x, y, t);
      const u = this.control(a);
      return { x: b.x + u.x, y: b.y + u.y };
    }

    sample(arr, x, y) {
      if (
        !arr ||
        x < -BOUNDS_EPS ||
        x > XMAX + BOUNDS_EPS ||
        y < -BOUNDS_EPS ||
        y > YMAX + BOUNDS_EPS
      ) {
        return Infinity;
      }
      const xx = Math.max(0, Math.min(NX - 1, (x / XMAX) * (NX - 1)));
      const yy = Math.max(0, Math.min(NY - 1, (y / YMAX) * (NY - 1)));
      const i = Math.min(NX - 2, Math.floor(xx));
      const j = Math.min(NY - 2, Math.floor(yy));
      const a = xx - i;
      const b = yy - j;
      const n = j * NX + i;
      return (
        (1 - b) * ((1 - a) * arr[n] + a * arr[n + 1]) +
        b * ((1 - a) * arr[n + NX] + a * arr[n + NX + 1])
      );
    }

    candidates(x, y, k) {
      const nextLayer = this.W[k + 1];
      if (k >= this.N || !nextLayer) return [];
      const stage = DT * this.cost(x, y);
      const b = this.drift(x, y, k * DT);
      return directions
        .map((_, a) => {
          const u = this.control(a);
          const f = { x: u.x + b.x, y: u.y + b.y };
          const next = { x: x + DT * f.x, y: y + DT * f.y };
          const future = this.sample(nextLayer, next.x, next.y);
          return { a, u, b, f, next, stage, future, q: stage + future };
        })
        .sort((c1, c2) => c1.q - c2.q || c1.a - c2.a);
    }

    _ensureStageCosts() {
      if (!this._stageCosts) {
        const grid = new Float64Array(NX * NY);
        for (let j = 0; j < NY; j++) {
          const y = j * DY;
          for (let i = 0; i < NX; i++) {
            grid[j * NX + i] = DT * this.cost(i * DX, y);
          }
        }
        this._stageCosts = grid;
      }
      return this._stageCosts;
    }

    step() {
      if (this.front === 0) return false;

      const k = this.front - 1;
      const w = new Float64Array(NX * NY);
      const p = new Uint8Array(NX * NY);
      const next = this.W[k + 1];
      const t = k * DT;
      const stageCosts = this._ensureStageCosts();

      const actionCount = directions.length;
      const controlUx = new Float64Array(actionCount);
      const controlUy = new Float64Array(actionCount);
      for (let a = 0; a < actionCount; a++) {
        const u = this.control(a);
        controlUx[a] = u.x;
        controlUy[a] = u.y;
      }

      for (let j = 0; j < NY; j++) {
        const y = j * DY;
        const rowOffset = j * NX;
        for (let i = 0; i < NX; i++) {
          const idx = rowOffset + i;
          const x = i * DX;
          const b = this.drift(x, y, t);
          const stage = stageCosts[idx];
          let best = Infinity;
          let action = 0;

          for (let a = 0; a < actionCount; a++) {
            const nx = x + DT * (b.x + controlUx[a]);
            const ny = y + DT * (b.y + controlUy[a]);
            const v = stage + this.sample(next, nx, ny);
            if (v < best - TIE_BREAK_EPS) {
              best = v;
              action = a;
            }
          }

          w[idx] = best;
          p[idx] = action;
        }
      }

      this.W[k] = w;
      this.P[k] = p;
      this.front = k;
      return true;
    }

    solve() {
      while (this.step()) {}
      return this;
    }

    rollout(start = { x: this.p.sx, y: this.p.sy }) {
      if (this.front > 0) return [];
      let x = start.x;
      let y = start.y;
      let total = 0;
      const path = [];
      for (let k = 0; k < this.N; k++) {
        const best = this.candidates(x, y, k)[0];
        path.push({ x, y, k, cost: total, ...best });
        total += best.stage;
        x = best.next.x;
        y = best.next.y;
      }
      path.push({ x, y, k: this.N, cost: total, terminal: this.terminal(x, y) });
      return path;
    }

    gradient(x, y, k) {
      const layer = this.W[k];
      if (!layer) return null;
      const ax = Math.max(0, x - DX);
      const bx = Math.min(XMAX, x + DX);
      const ay = Math.max(0, y - DY);
      const by = Math.min(YMAX, y + DY);
      return {
        x: (this.sample(layer, bx, y) - this.sample(layer, ax, y)) / (bx - ax),
        y: (this.sample(layer, x, by) - this.sample(layer, x, ay)) / (by - ay),
      };
    }
  }

  const api = { Model, defaults, directions, NX, NY, XMAX, YMAX, DT };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.HJBSolver = api;
})(typeof window !== 'undefined' ? window : globalThis);
