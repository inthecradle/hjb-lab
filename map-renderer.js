(function (root) {
  "use strict";

  const HEAT_STOPS = [
    [15, 47, 59],
    [29, 88, 98],
    [78, 125, 122],
    [151, 151, 104],
    [205, 159, 95],
  ];
  const CONTOUR_LEVELS = [0.035, 0.075, 0.14, 0.25, 0.42, 0.65, 0.85];
  const DEFAULT_COLORS = {
    mint: "#65e6d0",
    gold: "#ffcc66",
    text: "#e8eef5",
  };
  const PAD_X_TOTAL = 64;
  const PAD_Y_TOTAL = 46;
  const PAD_LEFT = 43;
  const PAD_TOP = 13;

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const fmt = (v, n = 2) => (Number.isFinite(v) ? v.toFixed(n) : "不可");

  function maxOf(arr) {
    let max = -Infinity;
    for (let i = 0; i < arr.length; i++) {
      if (arr[i] > max) max = arr[i];
    }
    return max;
  }

  function heat(v, max) {
    const z = clamp(Math.log1p(v) / Math.log1p(Math.max(0.001, max)), 0, 1);
    const at = z * (HEAT_STOPS.length - 1);
    const i = Math.min(HEAT_STOPS.length - 2, Math.floor(at));
    const t = at - i;
    const c0 = HEAT_STOPS[i];
    const c1 = HEAT_STOPS[i + 1];
    return [
      Math.round(c0[0] + (c1[0] - c0[0]) * t),
      Math.round(c0[1] + (c1[1] - c0[1]) * t),
      Math.round(c0[2] + (c1[2] - c0[2]) * t),
    ];
  }

  function arrow(c, a, b, color, width = 1, head = 4) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < 1.2) return;
    const angle = Math.atan2(dy, dx);
    const h = Math.min(head, len * 0.45);
    c.strokeStyle = color;
    c.fillStyle = color;
    c.lineWidth = width;
    c.beginPath();
    c.moveTo(a.x, a.y);
    c.lineTo(b.x, b.y);
    c.stroke();
    c.beginPath();
    c.moveTo(b.x, b.y);
    c.lineTo(
      b.x - h * Math.cos(angle - 0.5),
      b.y - h * Math.sin(angle - 0.5),
    );
    c.lineTo(
      b.x - h * Math.cos(angle + 0.5),
      b.y - h * Math.sin(angle + 0.5),
    );
    c.closePath();
    c.fill();
  }

  // Keep map drawing independent of playback and DOM controls. The caller passes
  // the current experiment as a snapshot; only drawing caches live here.
  function create(
    canvas,
    { solver = root.HJBSolver, surfaceAPI = root.HJBSurface, colors } = {},
  ) {
    const { NX, NY, XMAX, YMAX, DT } = solver;
    const palette = { ...DEFAULT_COLORS, ...colors };
    const document = canvas.ownerDocument;
    const ctx = canvas.getContext("2d");

    // Create the cached background canvas first so test fixtures count its paints.
    const base = document.createElement("canvas");
    const bctx = base.getContext("2d");

    let imgCanvas = null;
    let imgCtx = null;
    let imgData = null;

    let backgroundKey = "";
    let backgroundModel = null;
    let geom = null;
    let surface = null;
    let surfaceKey = "";
    let surfaceModel = null;
    let fieldModel = null;
    let fieldCache = null;

    function ensureHeatmapBuffer() {
      if (!imgCanvas) {
        imgCanvas = document.createElement("canvas");
        imgCanvas.width = NX;
        imgCanvas.height = NY;
        imgCtx = imgCanvas.getContext("2d");
        imgData = imgCtx.createImageData(NX, NY);
      }
    }

    function fields(model) {
      if (fieldModel !== model) {
        const costValues = new Float64Array(NX * NY);
        for (let j = 0; j < NY; j++) {
          const y = (j * YMAX) / (NY - 1);
          const row = j * NX;
          for (let i = 0; i < NX; i++) {
            costValues[row + i] = model.cost((i * XMAX) / (NX - 1), y);
          }
        }
        fieldCache = {
          costValues,
          maxCost: maxOf(costValues),
          terminalMax: maxOf(model.W[model.N]),
        };
        fieldModel = model;
      }
      return fieldCache;
    }

    function invalidate() {
      backgroundKey = "";
      surfaceKey = "";
    }

    function geometry(state) {
      const { model, k, layer, view, yaw, pitch } = state;
      const rect = canvas.getBoundingClientRect();
      const w = rect.width;
      const h = rect.height;
      const dpr = document.defaultView.devicePixelRatio || 1;
      const pixelW = Math.round(w * dpr);
      const pixelH = Math.round(h * dpr);

      if (canvas.width !== pixelW || canvas.height !== pixelH) {
        canvas.width = pixelW;
        canvas.height = pixelH;
        backgroundKey = "";
      }

      if (view === "3d") {
        const key = [k, layer, w, h, yaw, pitch].join("|");
        if (surfaceModel !== model || surfaceKey !== key) {
          const { costValues, maxCost, terminalMax } = fields(model);
          const maxValue =
            layer === "value" ? terminalMax + model.p.T * maxCost : maxCost;
          surface = surfaceAPI.create({
            width: w,
            height: h,
            values: layer === "value" ? model.W[k] : costValues,
            nx: NX,
            ny: NY,
            xmax: XMAX,
            ymax: YMAX,
            maxValue,
            yaw,
            pitch,
          });
          surfaceKey = key;
          surfaceModel = model;
          backgroundKey = "";
        }
        return { ...surface, w, h, dpr };
      }

      const scale = Math.min(
        (w - PAD_X_TOTAL) / XMAX,
        (h - PAD_Y_TOTAL) / YMAX,
      );
      const pw = scale * XMAX;
      const ph = scale * YMAX;
      const g = {
        w,
        h,
        dpr,
        scale,
        x: PAD_LEFT + (w - PAD_X_TOTAL - pw) / 2,
        y: PAD_TOP,
        pw,
        ph,
      };
      g.to = (x, y) => ({ x: g.x + x * scale, y: g.y + (YMAX - y) * scale });
      return g;
    }

    function drawHeatmap(g, values, max) {
      ensureHeatmapBuffer();
      const data = imgData.data;
      for (let j = 0; j < NY; j++) {
        const row = j * NX;
        const flipRow = (NY - 1 - j) * NX;
        for (let i = 0; i < NX; i++) {
          const col = heat(values[row + i], max);
          const at = (flipRow + i) * 4;
          data[at] = col[0];
          data[at + 1] = col[1];
          data[at + 2] = col[2];
          data[at + 3] = 220;
        }
      }
      imgCtx.putImageData(imgData, 0, 0);
      bctx.imageSmoothingEnabled = true;
      bctx.drawImage(imgCanvas, g.x, g.y, g.pw, g.ph);
    }

    function drawContours(g, values, max) {
      const levels = CONTOUR_LEVELS.map((z) =>
        Math.expm1(z * Math.log1p(max)),
      );
      bctx.strokeStyle = "#d5ede929";
      bctx.lineWidth = 0.7;

      for (const threshold of levels) {
        bctx.beginPath();
        for (let j = 0; j < NY - 1; j++) {
          for (let i = 0; i < NX - 1; i++) {
            const pts = [
              [i, j],
              [i + 1, j],
              [i + 1, j + 1],
              [i, j + 1],
            ];
            const vs = [
              values[j * NX + i],
              values[j * NX + i + 1],
              values[(j + 1) * NX + i + 1],
              values[(j + 1) * NX + i],
            ];
            const cuts = [];
            for (let e = 0; e < 4; e++) {
              const n = (e + 1) % 4;
              if (vs[e] < threshold !== vs[n] < threshold) {
                const a = (threshold - vs[e]) / (vs[n] - vs[e]);
                cuts.push(
                  g.to(
                    ((pts[e][0] + a * (pts[n][0] - pts[e][0])) * XMAX) /
                      (NX - 1),
                    ((pts[e][1] + a * (pts[n][1] - pts[e][1])) * YMAX) /
                      (NY - 1),
                  ),
                );
              }
            }
            for (let e = 0; e + 1 < cuts.length; e += 2) {
              bctx.moveTo(cuts[e].x, cuts[e].y);
              bctx.lineTo(cuts[e + 1].x, cuts[e + 1].y);
            }
          }
        }
        bctx.stroke();
      }
    }

    function drawGridLines(g) {
      bctx.strokeStyle = "#c7dfec13";
      bctx.lineWidth = 1;
      for (let x = 0; x <= XMAX; x++) {
        const a = g.to(x, 0);
        const b = g.to(x, YMAX);
        bctx.beginPath();
        bctx.moveTo(a.x, a.y);
        bctx.lineTo(b.x, b.y);
        bctx.stroke();
      }
      for (let y = 0; y <= YMAX; y++) {
        const a = g.to(0, y);
        const b = g.to(XMAX, y);
        bctx.beginPath();
        bctx.moveTo(a.x, a.y);
        bctx.lineTo(b.x, b.y);
        bctx.stroke();
      }
    }

    function drawAxes(g) {
      bctx.strokeStyle = "#526876";
      bctx.strokeRect(g.x, g.y, g.pw, g.ph);
      bctx.font = "11px -apple-system,sans-serif";
      bctx.fillStyle = "#a0adbb";
      bctx.textAlign = "center";
      for (let x = 0; x <= XMAX; x += 2) {
        const p = g.to(x, 0);
        bctx.fillText(String(x), p.x, p.y + 17);
      }
      bctx.textAlign = "right";
      for (let y = 0; y <= YMAX; y += 2) {
        const p = g.to(0, y);
        bctx.fillText(String(y), p.x - 10, p.y + 4);
      }
      bctx.fillText("x₁", g.x + g.pw + 20, g.y + g.ph + 16);
      bctx.fillText("x₂", g.x - 15, g.y + 9);
    }

    function buildBackground(g, state) {
      const { model, k, layer, view, yaw, pitch } = state;
      const key = [
        view,
        yaw,
        pitch,
        k,
        layer,
        g.w,
        g.h,
        model.p.T,
        model.p.lambda,
        model.p.gx,
        model.p.gy,
        model.p.radius,
        model.p.target,
        model.p.beta,
        model.p.barrier,
      ].join("|");
      if (backgroundModel === model && backgroundKey === key) return;

      backgroundModel = model;
      backgroundKey = key;
      base.width = canvas.width;
      base.height = canvas.height;
      bctx.setTransform(g.dpr, 0, 0, g.dpr, 0, 0);
      bctx.fillStyle = "#0c141e";
      bctx.fillRect(0, 0, g.w, g.h);

      if (view === "3d") {
        g.draw(bctx, heat, layer === "value" ? "W" : "V₀");
        return;
      }

      const values = layer === "value" ? model.W[k] : fields(model).costValues;
      const max = maxOf(values);
      drawHeatmap(g, values, max);

      bctx.save();
      bctx.beginPath();
      bctx.rect(g.x, g.y, g.pw, g.ph);
      bctx.clip();
      drawContours(g, values, max);
      drawGridLines(g);
      bctx.restore();

      drawAxes(g);
    }

    function label(g, text, x, y, color = palette.text) {
      ctx.font = "12px -apple-system,sans-serif";
      ctx.textAlign = "left";
      const width = ctx.measureText(text).width + 13;
      const clampedX = clamp(x, g.x + 3, g.x + g.pw - width - 2);
      const clampedY = clamp(y, g.y + 17, g.y + g.ph - 5);
      ctx.fillStyle = "#0b121ce8";
      ctx.fillRect(clampedX - 4, clampedY - 13, width, 19);
      ctx.fillStyle = color;
      ctx.fillText(text, clampedX + 2, clampedY);
    }

    function drawPolicyField(g, model, k) {
      for (let j = 2; j < NY - 2; j += 4) {
        const y = (j * YMAX) / (NY - 1);
        for (let i = 2; i < NX - 2; i += 4) {
          const x = (i * XMAX) / (NX - 1);
          const a = model.P[k][j * NX + i];
          const f = model.dynamics(x, y, a, k * DT);
          const pos = g.to(x, y);
          const end = g.to(x + f.x * 0.16, y + f.y * 0.16);
          arrow(ctx, pos, end, "#9beddd7c", 0.9, 3);
        }
      }
    }

    function drawGoal(g, model, view, focus) {
      const goal = g.to(model.p.gx, model.p.gy);
      const radius =
        model.p.target === "region" && view === "2d"
          ? model.p.radius * g.scale
          : 5;
      ctx.fillStyle = "#65e6d021";
      ctx.strokeStyle = palette.mint;
      ctx.lineWidth = focus === "goal" ? 3 : 1.6;
      ctx.beginPath();
      if (view === "3d" && model.p.target === "region") {
        for (let i = 0; i <= 64; i++) {
          const a = (i * Math.PI) / 32;
          const q = g.to(
            model.p.gx + model.p.radius * Math.cos(a),
            model.p.gy + model.p.radius * Math.sin(a),
          );
          if (i === 0) ctx.moveTo(q.x, q.y);
          else ctx.lineTo(q.x, q.y);
        }
        ctx.closePath();
      } else {
        ctx.arc(goal.x, goal.y, radius, 0, 2 * Math.PI);
      }
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = palette.mint;
      ctx.beginPath();
      ctx.arc(goal.x, goal.y, 3, 0, 2 * Math.PI);
      ctx.fill();
      label(
        g,
        model.p.target === "region" ? "TCZ(G)" : "G",
        goal.x + 8,
        goal.y - radius - 10,
        palette.mint,
      );
    }

    function drawStart(g, model) {
      const start = g.to(model.p.sx, model.p.sy);
      ctx.strokeStyle = "#e8eef5";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(start.x, start.y, 5, 0, 2 * Math.PI);
      ctx.stroke();
      label(g, "x₀", start.x - 19, start.y + 23);
    }

    function drawTrajectory(g, model, k, path, running, progress) {
      ctx.beginPath();
      for (let i = 0; i < path.length; i++) {
        const q = g.to(path[i].x, path[i].y);
        if (i === 0) ctx.moveTo(q.x, q.y);
        else ctx.lineTo(q.x, q.y);
      }
      ctx.setLineDash([4, 5]);
      ctx.strokeStyle = "#ccefe277";
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.beginPath();
      const maxIndex = Math.min(k, path.length - 1);
      for (let i = 0; i <= maxIndex; i++) {
        const q = g.to(path[i].x, path[i].y);
        if (i === 0) ctx.moveTo(q.x, q.y);
        else ctx.lineTo(q.x, q.y);
      }
      if (running && k < model.N && path[k] && path[k + 1]) {
        const now = path[k];
        const next = path[k + 1];
        const q = g.to(
          now.x + (next.x - now.x) * progress,
          now.y + (next.y - now.y) * progress,
        );
        ctx.lineTo(q.x, q.y);
      }
      ctx.strokeStyle = palette.mint;
      ctx.lineWidth = 2.6;
      ctx.stroke();
    }

    function drawCandidates(g, p, active, candidates) {
      if (!candidates.length) return;
      const origin = g.to(p.x, p.y);
      const bestAction = candidates[0].a;
      for (const c of candidates) {
        if (!Number.isFinite(c.q)) continue;
        const end = g.to(c.next.x, c.next.y);
        const isBest = c.a === bestAction;
        arrow(
          ctx,
          origin,
          end,
          isBest ? "#65e6d0" : "#d9e7f346",
          isBest ? 2 : 1,
          4,
        );
      }

      const end = g.to(active.next.x, active.next.y);
      const activeColor =
        active.a === bestAction ? palette.mint : palette.gold;
      arrow(ctx, origin, end, activeColor, 2.4, 5);
      ctx.strokeStyle = activeColor;
      ctx.beginPath();
      ctx.arc(end.x, end.y, 4, 0, Math.PI * 2);
      ctx.stroke();
      label(g, "x + Δt f", end.x + 7, end.y - 11, palette.mint);
    }

    function drawCurrentPoint(g, k, mode, location, focus) {
      const cp = g.to(location.x, location.y);
      ctx.strokeStyle = focus === "x" ? palette.gold : "#f3f8ff";
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(cp.x, cp.y, 8, 0, 2 * Math.PI);
      ctx.stroke();
      ctx.fillStyle = "#f5faff";
      ctx.beginPath();
      ctx.arc(cp.x, cp.y, 3, 0, 2 * Math.PI);
      ctx.fill();
      if (mode === "forward") {
        label(g, `x(${fmt(k * DT)})`, cp.x - 32, cp.y + 31);
      }
    }

    function draw(state) {
      const {
        model,
        k,
        mode,
        view,
        focus,
        path,
        running,
        progress,
        active,
        candidates,
        showField,
        point: p,
      } = state;

      geom = geometry(state);
      const g = geom;
      if (g.w < 1) return;

      buildBackground(g, state);
      ctx.setTransform(g.dpr, 0, 0, g.dpr, 0, 0);
      ctx.clearRect(0, 0, g.w, g.h);
      ctx.drawImage(base, 0, 0, g.w, g.h);

      ctx.save();
      ctx.beginPath();
      ctx.rect(g.x, g.y, g.pw, g.ph);
      ctx.clip();

      if (showField && k < model.N && model.P[k]) {
        drawPolicyField(g, model, k);
      }
      drawGoal(g, model, view, focus);
      drawStart(g, model);

      if (mode === "forward" && path.length) {
        drawTrajectory(g, model, k, path, running, progress);
      }
      if (active && k < model.N) {
        drawCandidates(g, p, active, candidates);
      }

      const location =
        mode === "forward" && running && k < model.N && path[k + 1]
          ? {
              x: p.x + (path[k + 1].x - p.x) * progress,
              y: p.y + (path[k + 1].y - p.y) * progress,
            }
          : p;
      drawCurrentPoint(g, k, mode, location, focus);

      ctx.restore();
    }

    function pick(clientX, clientY, view) {
      if (!geom) return null;
      const r = canvas.getBoundingClientRect();
      const hit =
        view === "3d"
          ? geom.pick(clientX - r.left, clientY - r.top)
          : {
              x: (clientX - r.left - geom.x) / geom.scale,
              y: YMAX - (clientY - r.top - geom.y) / geom.scale,
            };
      return hit && hit.x >= 0 && hit.x <= XMAX && hit.y >= 0 && hit.y <= YMAX
        ? hit
        : null;
    }

    return { draw, pick, invalidate };
  }

  const api = { create };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.HJBMapRenderer = api;
})(typeof window !== "undefined" ? window : globalThis);
