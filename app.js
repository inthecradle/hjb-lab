(() => {
  "use strict";

  const { Model, defaults, directions, NX, NY, XMAX, YMAX, DT } =
    window.HJBSolver;
  const DEFAULT_CAMERA = window.HJBSurface?.DEFAULT_CAMERA ?? {
    yaw: -0.6,
    pitch: 0.65,
  };

  const DX = XMAX / (NX - 1);
  const DY = YMAX / (NY - 1);
  const POINT_GOAL_MARGIN = 0.15;
  const START_MARGIN = 0.05;
  const CAMERA_PITCH_MIN = 0.35;
  const CAMERA_PITCH_MAX = 1.15;

  const ARROW_STEPS = {
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
    ArrowUp: [0, 1],
    ArrowDown: [0, -1],
  };

  const WEBMCP_ACTIONS = [
    "reset",
    "backward_step",
    "solve",
    "forward_start",
    "forward_step",
  ];
  const WEBMCP_MAX_STEPS = 36;

  const colors = {
    mint: "#65e6d0",
    gold: "#ffcc66",
    lavender: "#8da7ff",
    text: "#e8eef5",
  };

  // --- DOM and formatting helpers ---

  const $ = (id) => document.getElementById(id);
  const $$ = (selector) => Array.from(document.querySelectorAll(selector));
  const fmt = (v, n = 2) => (Number.isFinite(v) ? v.toFixed(n) : "不可");
  const pair = (v) => `(${fmt(v.x)}, ${fmt(v.y)})`;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  function setPressed(selector, predicate) {
    $$(selector).forEach((el) =>
      el.setAttribute("aria-pressed", String(Boolean(predicate(el)))),
    );
  }

  function sub(n) {
    return String(n)
      .split("")
      .map((digit) => "₀₁₂₃₄₅₆₇₈₉"[+digit])
      .join("");
  }

  function actionLabel(a) {
    if (a === 0) return "○ 操作なし";
    const d = directions[a];
    const arrows = ["→", "↗", "↑", "↖", "←", "↙", "↓", "↘"];
    return `${arrows[Math.round(d.angle / 45) % 8]} ${fmt(d.angle, 1).replace(".0", "")}°`;
  }

  function snapToGrid(x, y) {
    return {
      x: Math.round(clamp(x, 0, XMAX) / DX) * DX,
      y: Math.round(clamp(y, 0, YMAX) / DY) * DY,
    };
  }

  function goalMargin(p) {
    return p.target === "region" ? p.radius : POINT_GOAL_MARGIN;
  }

  // --- Application state ---

  const initialModel = new Model();
  const state = {
    model: initialModel,
    mode: "terminal",
    k: initialModel.N,
    layer: "value",
    edit: "inspect",
    running: false,
    lastTick: 0,
    selected: snapToGrid(defaults.sx, defaults.sy),
    selectedAction: null,
    showAll: false,
    path: [],
    progress: 0,
    focus: "",
    candidates: [],
    active: null,
    frame: 0,
    view: "2d",
    yaw: DEFAULT_CAMERA.yaw,
    pitch: DEFAULT_CAMERA.pitch,
    cameraDrag: null,
    cameraFrame: 0,
    suppressMapClick: false,
  };

  const canvas = $("map");
  const mapRenderer = window.HJBMapRenderer.create(canvas, { colors });

  function currentPoint() {
    return state.mode === "forward" && state.path.length
      ? state.path[state.k]
      : state.selected;
  }

  function displayTitle() {
    if (state.mode === "terminal") return "未来の評価を、地形にする";
    if (state.mode === "backward") return "次の価値から、いまの最善手へ";
    return "計算した方策で、現在から進む";
  }

  // --- Simulation and playback control ---

  function stop() {
    state.running = false;
    state.progress = 0;
    cancelAnimationFrame(state.frame);
    state.frame = 0;
  }

  function setMode(next) {
    stop();
    state.selectedAction = null;
    state.mode = next;
    if (next === "terminal") {
      state.k = state.model.N;
    } else if (next === "backward") {
      if (state.model.front === state.model.N) state.model.step();
      state.k = state.model.front;
    } else if (next === "forward") {
      state.model.solve();
      state.path = state.model.rollout();
      state.k = 0;
    }
    render();
  }

  function restart() {
    stop();
    state.model = new Model(state.model.p);
    state.mode = "terminal";
    state.k = state.model.N;
    state.path = [];
    state.selectedAction = null;
    mapRenderer.invalidate();
    render();
  }

  function backward() {
    if (state.mode !== "backward") state.mode = "backward";
    if (state.model.front > 0) {
      state.model.step();
      state.k = state.model.front;
    } else {
      state.k = 0;
    }
    if (state.model.front === 0) {
      setMode("forward");
      return;
    }
    state.selectedAction = null;
    render();
  }

  function forward() {
    if (state.k < state.model.N) {
      state.k++;
      state.selectedAction = null;
    } else {
      stop();
    }
    render();
  }

  function tick(now) {
    if (!state.running) return;
    const elapsed = now - state.lastTick;
    const delay = Number($("speed").value);
    if (elapsed >= delay) {
      state.lastTick = now;
      if (state.mode === "forward") forward();
      else backward();
    }
    if (state.running) {
      if (state.mode === "forward") {
        state.progress = clamp((now - state.lastTick) / delay, 0, 1);
        draw();
      }
      state.frame = requestAnimationFrame(tick);
    }
  }

  function play() {
    if (state.running) {
      stop();
      render();
      return;
    }
    if (state.mode === "terminal") {
      state.mode = "backward";
      backward();
    }
    if (state.mode === "backward" && state.model.front === 0) {
      state.model = new Model(state.model.p);
      state.k = state.model.N;
      state.path = [];
      state.selectedAction = null;
      mapRenderer.invalidate();
      backward();
    }
    if (state.mode === "forward" && state.k === state.model.N) {
      state.k = 0;
    }
    state.running = true;
    state.lastTick = performance.now();
    render();
    state.frame = requestAnimationFrame(tick);
  }

  function complete() {
    setMode("forward");
  }

  // --- Spatial selection and parameter mutations ---

  function moveGoal(x, y) {
    const margin = goalMargin(state.model.p);
    state.model.p.gx = clamp(x, margin, XMAX - margin);
    state.model.p.gy = clamp(y, margin, YMAX - margin);
    restart();
  }

  function moveStart(x, y) {
    state.model.p.sx = clamp(x, START_MARGIN, XMAX - START_MARGIN);
    state.model.p.sy = clamp(y, START_MARGIN, YMAX - START_MARGIN);
    if (state.model.front === 0) state.path = state.model.rollout();
    if (state.mode === "forward") state.k = 0;
    state.selected = snapToGrid(state.model.p.sx, state.model.p.sy);
    state.selectedAction = null;
    render();
  }

  function selectPoint(x, y, { highlightFocus = false } = {}) {
    if (state.mode === "forward") state.mode = "backward";
    state.selected = snapToGrid(x, y);
    state.selectedAction = null;
    if (highlightFocus) {
      state.focus = "x";
      document.body.dataset.focus = "x";
    }
    render();
  }

  function configFromUI() {
    return {
      ...state.model.p,
      T: +$("horizon").value,
      lambda: +$("weight").value,
      beta: +$("drift").value,
      barrier: +$("barrier").value,
      radius: +$("radius").value,
      target: $("target").value,
    };
  }

  function updateControls() {
    const p = state.model.p;
    $("horizonOut").value = fmt(p.T, 1);
    $("weightOut").value = fmt(p.lambda, 1);
    $("driftOut").value = fmt(p.beta);
    $("barrierOut").value = fmt(p.barrier, 1);
    $("radiusOut").value = fmt(p.radius);
    $("radius").disabled = p.target === "point";
  }

  // --- Rendering ---

  function syncCandidates(p, isEnd) {
    if (isEnd) {
      state.candidates = [];
      state.active = null;
      return;
    }
    state.candidates = state.model.candidates(p.x, p.y, state.k);
    state.active =
      state.candidates.find((c) => c.a === state.selectedAction) ||
      state.candidates[0] ||
      null;
  }

  function renderHeader(p) {
    $("mapTitle").textContent = displayTitle();
    $("timeNow").textContent = `t = ${fmt(state.k * DT)}`;
    $("pointLabel").textContent = `x = ${pair(p)}`;
    $$("[data-step]").forEach((el) => {
      if (el.dataset.step === state.mode) el.setAttribute("aria-current", "step");
      else el.removeAttribute("aria-current");
    });
  }

  function renderInspector(p, isEnd) {
    $("terminalEquation").classList.toggle("hidden", !isEnd);
    $("bellmanEquation").classList.toggle("hidden", isEnd);
    $("terminalDetail").classList.toggle("hidden", !isEnd);
    $("candidateDetail").classList.toggle("hidden", isEnd);
    $("firstStep").classList.toggle("hidden", state.mode === "forward");

    $("terminalValue").textContent = fmt(state.model.terminal(p.x, p.y));
    $("distanceValue").textContent = fmt(state.model.distance(p.x, p.y));
    $("lambdaValue").textContent = fmt(state.model.p.lambda, 1);

    $("inspectTitle").textContent = isEnd
      ? "この地点を、未来から評価"
      : state.mode === "forward"
        ? "現在地で、次の操作を選ぶ"
        : "この地点なら、どの一手？";
    $("equationHint").textContent = isEnd
      ? "終端では、目標までの距離だけを採点します。"
      : "候補 u ごとに合計を比べ、最小の操作を選びます。";

    if (!isEnd) renderCandidates();

    const showingAlternative =
      state.selectedAction !== null &&
      state.candidates.length > 0 &&
      state.active &&
      state.active.a !== state.candidates[0].a;

    $("inspectorNote").textContent = isEnd
      ? state.mode === "forward"
        ? "ここで期限 T に到達。終端コストを加えて評価します。"
        : "この評価を、ひとつ前の時刻の判断に使います。"
      : showingAlternative
        ? "別の候補を表示中。方策には、合計が最小の操作が採用されます。"
        : "今の地点の V₀Δt は全候補で共通。選択の差は、その先の価値から生まれます。";

    $("allCandidates").textContent = state.showAll ? "上位5候補" : "全17候補";
  }

  function renderCandidates() {
    const listEl = $("candidates");
    const active = state.active;
    if (!state.candidates.length || !active) {
      listEl.innerHTML = "";
      $("stageValue").textContent = "—";
      $("futureValue").textContent = "—";
      $("qValue").textContent = "—";
      $("qLabel").textContent = "合計";
      $("uValue").textContent = "—";
      $("bValue").textContent = "—";
      $("fValue").textContent = "—";
      $("nextState").textContent = "";
      $("vector").innerHTML = "";
      return;
    }

    const bestQ = state.candidates[0].q;
    let rows = state.showAll ? state.candidates : state.candidates.slice(0, 5);
    if (!state.showAll && !rows.includes(active)) {
      rows = [...rows.slice(0, 4), active];
    }

    let maxQ = 0.01;
    for (const c of rows) {
      if (Number.isFinite(c.q) && c.q > maxQ) maxQ = c.q;
    }

    listEl.innerHTML = rows
      .map((c) => {
        const isActive = c.a === active.a;
        const isBest = c.q <= bestQ + 1e-9;
        const isFiniteQ = Number.isFinite(c.q);
        const barWidth = isFiniteQ ? Math.max(2, (c.q / maxQ) * 100) : 100;
        const mark = isBest ? "最小" : isFiniteQ ? "" : "領域外";
        return `<button class="candidate ${isActive ? "active " : ""}${isBest ? "best" : ""}" data-action="${c.a}" aria-pressed="${isActive}" ${!isFiniteQ ? "disabled" : ""}><span>${actionLabel(c.a)}</span><span class="bar"><i style="width:${barWidth}%"></i></span><span class="val">${fmt(c.q, 3)}</span><span class="mark">${mark}</span></button>`;
      })
      .join("");

    $("stageValue").textContent = fmt(active.stage, 3);
    $("futureValue").textContent = fmt(active.future, 3);
    $("qValue").textContent = fmt(active.q, 3);
    $("qLabel").textContent =
      active.q <= bestQ + 1e-9 ? "最小値 Wₖ" : "この候補の Q";
    $("uValue").textContent = pair(active.u);
    $("bValue").textContent = pair(active.b);
    $("fValue").textContent = pair(active.f);
    $("nextState").textContent = `x′ = x + ${DT} f = ${pair(active.next)}`;
    drawVector(active);
  }

  function drawVector(c) {
    const origin = { x: 78, y: 78 };
    const scale = 30;
    const xy = (v) => ({
      x: origin.x + v.x * scale,
      y: origin.y - v.y * scale,
    });
    const u = xy(c.u);
    const b = xy(c.b);
    const f = xy(c.f);

    function arr(a, end, col, dash = false) {
      return `<path d="M${a.x},${a.y} L${end.x},${end.y}" fill="none" stroke="${col}" stroke-width="2" ${dash ? 'stroke-dasharray="3 3"' : ""} marker-end="url(#v${col.slice(1)})"/>`;
    }

    const defs = [colors.mint, colors.gold, colors.lavender]
      .map(
        (col) =>
          `<marker id="v${col.slice(1)}" markerWidth="5" markerHeight="5" refX="4" refY="2.5" orient="auto"><path d="M0,0L5,2.5L0,5" fill="${col}"/></marker>`,
      )
      .join("");

    $("vector").innerHTML =
      `<defs>${defs}</defs><path d="M10 78H161M78 10V135" stroke="#2f404e" stroke-width="1"/><circle cx="78" cy="78" r="48" fill="none" stroke="#263745" stroke-dasharray="2 5"/>${arr(origin, u, colors.lavender)}${arr(origin, b, colors.gold)}${arr(b, f, colors.lavender, true)}${arr(origin, f, colors.mint)}<circle cx="78" cy="78" r="3" fill="#e8eef5"/><text x="8" y="13" fill="#a0adbb" font-size="10">速度ベクトル</text><text x="${clamp(f.x + 6, 6, 163)}" y="${clamp(f.y - 5, 15, 130)}" fill="${colors.mint}" font-size="13">f</text>`;
  }

  function renderTransport(isEnd) {
    const { model, mode, k, running, edit } = state;
    const stepDisabled =
      mode === "forward"
        ? k === model.N
        : mode === "backward" && model.front === 0;

    $("play").textContent = running
      ? "Ⅱ 一時停止"
      : mode === "forward"
        ? "▶ 方策を実行"
        : "▶ 逆算を再生";
    $("single").textContent = mode === "forward" ? "1手進む →" : "← 1手戻す";
    $("single").disabled = stepDisabled;
    $("complete").textContent =
      mode === "forward" ? "終端まで進む" : "現在まで計算";
    $("complete").disabled = stepDisabled;

    $("directionLabel").textContent =
      mode === "forward" ? "実行の向き　0 → T" : "計算の向き　T → 0";
    $("endLabel").textContent = `T = ${fmt(model.p.T, 1)}`;
    $("mapBadge").textContent =
      mode === "forward"
        ? k === model.N
          ? "期限 T に到達"
          : k === 0 && !running
            ? "方策の準備完了：現在から実行"
            : `方策 π${sub(k)} を実行中`
        : isEnd
          ? "終端 T：この先はない"
          : `t = ${fmt((k + 1) * DT)} の価値から t = ${fmt(k * DT)} を計算`;
    $("mapHint").textContent =
      mode === "forward"
        ? "実線：実行済みの軌跡 ／ 破線：この方策での予定経路"
        : edit === "goal"
          ? "クリックでゴールを移動。新しい終端条件から逆算します。"
          : edit === "start"
            ? "クリックで初期状態 x₀ を移動"
            : isEnd
              ? "地点をクリックして、終端コストを確認"
              : "地点をクリックして、各操作の行き先とコストを比較";

    updateViewLabels();
  }

  function renderTimeline() {
    const { model, mode, k, running } = state;
    const timelineEl = $("timeline");
    const count = model.N + 1;

    if (timelineEl.children.length !== count) {
      timelineEl.style.gridTemplateColumns = `repeat(${count},minmax(0,1fr))`;
      const fragment = document.createDocumentFragment();
      for (let i = 0; i < count; i++) {
        const btn = document.createElement("button");
        btn.dataset.time = String(i);
        fragment.appendChild(btn);
      }
      timelineEl.replaceChildren(fragment);
    }

    for (let i = 0; i < count; i++) {
      const btn = timelineEl.children[i];
      const isKnown = Boolean(model.W[i]);
      const isFuture = i === model.N;
      const isCurrent = i === k;
      const isTrajectory = mode === "forward" && i <= k;

      btn.classList.toggle("known", isKnown);
      btn.classList.toggle("future", isFuture);
      btn.classList.toggle("current", isCurrent);
      btn.classList.toggle("trajectory-time", isTrajectory);
      btn.disabled = !isKnown;
      btn.setAttribute(
        "aria-label",
        `時刻 ${fmt(i * DT)}${isKnown ? "、計算済み" : "、未計算"}`,
      );
      if (isCurrent) btn.setAttribute("aria-current", "true");
      else btn.removeAttribute("aria-current");
      btn.title = `t = ${fmt(i * DT)}`;
      btn.textContent = isCurrent ? "●" : "";
    }

    $("progressText").textContent =
      mode === "forward"
        ? k === 0 && !running
          ? "逆算完了。「方策を実行」で開始"
          : `実行 ${k} / ${model.N} 手`
        : `${model.N - model.front} / ${model.N} 手を計算`;
    $("timelineInstruction").textContent =
      mode === "forward"
        ? "計算済みの方策を使い、時刻を右へ進める"
        : "右端の終端条件から、左へ一層ずつ計算";
  }

  function renderStory(p) {
    const { model, mode, k, path } = state;
    if (mode === "terminal") {
      $("storyEyebrow").textContent = "TERMINAL CONDITION";
      $("storyTitle").textContent = "未来の「評価基準」を先に置く";
      $("storyText").textContent =
        model.p.target === "region"
          ? "TCZ(G) の内側は終端コストが 0。外側は距離の2乗でコストが増えます。この評価を、ひとつ前の時刻の判断に使います。"
          : "点 G で終端コストが 0。離れるほど距離の2乗で増えます。G を動かすと、いま選ぶべき操作も変わり得ます。";
      $("liveStatus").textContent =
        `D = ${model.p.target === "region" ? "TCZ(G)" : "{G}"}　／　G = (${fmt(model.p.gx)}, ${fmt(model.p.gy)})`;
    } else if (mode === "backward") {
      $("storyEyebrow").textContent = "BELLMAN BACKUP";
      $("storyTitle").textContent =
        model.front === 0
          ? "現在までの方策が、そろいました"
          : "一手の選択を、全地点で計算する";
      $("storyText").textContent =
        model.front === 0
          ? "各時刻・各地点の「最善手」が得られました。「03 現在から実行」で、初期状態 x₀ から方策に沿って進んでみましょう。"
          : "次の時刻の価値 Wₖ₊₁ は、すでに計算済み。各操作の行き先を f で求め、今の負荷とその先の最小コストを足して比べます。";
      $("liveStatus").textContent =
        `表示中の価値 W(x, ${fmt(k * DT)}) = ${fmt(model.sample(model.W[k], p.x, p.y), 3)}　／　Δt = ${DT}`;
    } else {
      const d = model.distance(p.x, p.y);
      const last = path[path.length - 1];
      $("storyEyebrow").textContent = "FORWARD EXECUTION";
      $("storyTitle").textContent =
        k === model.N
          ? d < 1e-8
            ? "期限 T で目標内に到達"
            : "期限 T での残り距離を確認"
          : "未来の評価が、いまの操作になる";
      $("storyText").textContent =
        k === model.N
          ? "有限のペナルティなので、距離ゼロは強制されません。期限 T、終端の重み λ、環境の流れを変え、到達の仕方を比べられます。"
          : "現在の座標と時刻を使って操作を選び、f に従って一手進みます。各地点の方策が先に計算されているため、初期状態を移しても進めます。";
      $("liveStatus").textContent =
        `目標まで ${fmt(d, 3)}　／　累積負荷 ${fmt(p.cost, 3)}${k === model.N ? ` ＋ 終端 ${fmt(last.terminal, 3)} ＝ ${fmt(last.cost + last.terminal, 3)}` : ""}`;
    }
  }

  function updateViewLabels() {
    const quantity = state.layer === "value" ? "W" : "V₀";
    canvas.dataset.view = state.view;
    $("colorLabel").textContent =
      state.view === "3d"
        ? `${quantity} の色・高さ`
        : state.layer === "value"
          ? "W の相対色（時刻ごと）"
          : "V₀ の相対色";
    $("cameraTools").classList.toggle("hidden", state.view !== "3d");
    $("heightNote").classList.toggle("hidden", state.view !== "3d");
    $("heightNote").textContent =
      `高さ：${quantity}（対数圧縮・時刻間で共通尺度）`;
    canvas.setAttribute(
      "aria-label",
      `状態空間の${state.view === "3d" ? "3D地形" : "2D等高線"}。${state.view === "3d" ? `高さは${quantity}。ドラッグで視点を回転。` : ""}矢印キーで地点を移動。図をクリックして候補操作を比較できます。`,
    );
  }

  function draw() {
    mapRenderer.draw({
      model: state.model,
      mode: state.mode,
      k: state.k,
      layer: state.layer,
      view: state.view,
      yaw: state.yaw,
      pitch: state.pitch,
      focus: state.focus,
      path: state.path,
      running: state.running,
      progress: state.progress,
      active: state.active,
      candidates: state.candidates,
      point: currentPoint(),
      showField: $("field").checked,
    });
  }

  function render() {
    const p = currentPoint();
    const isEnd = state.k === state.model.N;
    syncCandidates(p, isEnd);
    renderHeader(p);
    renderInspector(p, isEnd);
    renderTransport(isEnd);
    renderTimeline();
    renderStory(p);
    updateControls();
    draw();
  }

  // --- Map interaction and camera controls ---

  function mapSelect(event) {
    const hit = mapRenderer.pick(event.clientX, event.clientY, state.view);
    if (!hit) return;
    stop();
    if (state.edit === "goal") {
      moveGoal(hit.x, hit.y);
    } else if (state.edit === "start") {
      moveStart(hit.x, hit.y);
    } else {
      selectPoint(hit.x, hit.y, { highlightFocus: true });
    }
  }

  function finishCameraDrag(event) {
    if (!state.cameraDrag || (event && event.pointerId !== state.cameraDrag.id)) {
      return;
    }
    const id = state.cameraDrag.id;
    state.cameraDrag = null;
    canvas.classList.remove("rotating");
    if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
    if (state.cameraFrame) {
      cancelAnimationFrame(state.cameraFrame);
      state.cameraFrame = 0;
      draw();
    }
  }

  // --- Event bindings ---

  $("play").addEventListener("click", play);
  $("firstStep").addEventListener("click", () => {
    stop();
    backward();
  });
  $("single").addEventListener("click", () => {
    stop();
    if (state.mode === "forward") forward();
    else backward();
  });
  $("complete").addEventListener("click", () => {
    if (state.mode === "forward") {
      stop();
      state.k = state.model.N;
      state.selectedAction = null;
      render();
    } else {
      complete();
    }
  });
  $("reset").addEventListener("click", restart);

  $$("[data-step]").forEach((b) =>
    b.addEventListener("click", () => setMode(b.dataset.step)),
  );

  $$("[data-layer]").forEach((b) =>
    b.addEventListener("click", () => {
      state.layer = b.dataset.layer;
      setPressed("[data-layer]", (el) => el === b);
      updateViewLabels();
      draw();
    }),
  );

  $$("[data-view]").forEach((b) =>
    b.addEventListener("click", () => {
      finishCameraDrag();
      state.view = b.dataset.view;
      mapRenderer.invalidate();
      setPressed("[data-view]", (el) => el === b);
      updateViewLabels();
      draw();
    }),
  );

  $$("[data-camera]").forEach((b) =>
    b.addEventListener("click", () => {
      const action = b.dataset.camera;
      if (action === "left") state.yaw -= Math.PI / 12;
      if (action === "right") state.yaw += Math.PI / 12;
      if (action === "up") {
        state.pitch = clamp(state.pitch + 0.12, CAMERA_PITCH_MIN, CAMERA_PITCH_MAX);
      }
      if (action === "down") {
        state.pitch = clamp(state.pitch - 0.12, CAMERA_PITCH_MIN, CAMERA_PITCH_MAX);
      }
      if (action === "reset") {
        state.yaw = DEFAULT_CAMERA.yaw;
        state.pitch = DEFAULT_CAMERA.pitch;
      }
      draw();
    }),
  );

  $$("[data-edit]").forEach((b) =>
    b.addEventListener("click", () => {
      state.edit = b.dataset.edit;
      setPressed("[data-edit]", (el) => el === b);
      render();
    }),
  );

  canvas.addEventListener("pointerdown", (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    state.suppressMapClick = false;
    if (state.view !== "3d") return;
    state.cameraDrag = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      yaw: state.yaw,
      pitch: state.pitch,
      moved: false,
    };
    canvas.setPointerCapture(event.pointerId);
  });

  canvas.addEventListener("pointermove", (event) => {
    if (!state.cameraDrag || event.pointerId !== state.cameraDrag.id) return;
    const dx = event.clientX - state.cameraDrag.x;
    const dy = event.clientY - state.cameraDrag.y;
    if (!state.cameraDrag.moved && Math.hypot(dx, dy) < 5) return;
    state.cameraDrag.moved = true;
    state.suppressMapClick = true;
    canvas.classList.add("rotating");
    state.yaw = state.cameraDrag.yaw + dx * 0.008;
    state.pitch = clamp(
      state.cameraDrag.pitch - dy * 0.006,
      CAMERA_PITCH_MIN,
      CAMERA_PITCH_MAX,
    );
    if (!state.cameraFrame) {
      state.cameraFrame = requestAnimationFrame(() => {
        state.cameraFrame = 0;
        draw();
      });
    }
  });

  canvas.addEventListener("pointerup", finishCameraDrag);
  canvas.addEventListener("pointercancel", (event) => {
    if (state.cameraDrag && event.pointerId === state.cameraDrag.id) {
      state.suppressMapClick = true;
    }
    finishCameraDrag(event);
  });
  canvas.addEventListener("lostpointercapture", finishCameraDrag);
  window.addEventListener("blur", () => {
    if (state.cameraDrag) state.suppressMapClick = true;
    finishCameraDrag();
  });

  $("field").addEventListener("change", draw);
  canvas.addEventListener("click", (event) => {
    if (state.suppressMapClick) {
      state.suppressMapClick = false;
      return;
    }
    mapSelect(event);
  });

  canvas.addEventListener("keydown", (e) => {
    const step = ARROW_STEPS[e.key];
    if (!step) return;
    e.preventDefault();
    stop();
    const [dx, dy] = step;
    if (state.edit === "goal") {
      moveGoal(state.model.p.gx + dx * DX, state.model.p.gy + dy * DY);
      return;
    }
    if (state.edit === "start") {
      moveStart(state.model.p.sx + dx * DX, state.model.p.sy + dy * DY);
      return;
    }
    selectPoint(state.selected.x + dx * DX, state.selected.y + dy * DY);
  });

  $("candidates").addEventListener("click", (e) => {
    const b = e.target.closest("[data-action]");
    if (b) {
      stop();
      state.selectedAction = +b.dataset.action;
      render();
    }
  });

  $("allCandidates").addEventListener("click", () => {
    state.showAll = !state.showAll;
    render();
  });

  $("timeline").addEventListener("click", (e) => {
    const b = e.target.closest("[data-time]");
    if (!b || b.disabled) return;
    stop();
    state.k = +b.dataset.time;
    if (state.mode !== "forward") {
      state.mode = state.k === state.model.N ? "terminal" : "backward";
    }
    state.selectedAction = null;
    render();
  });

  ["horizon", "weight", "drift", "barrier", "radius", "target"].forEach((id) =>
    $(id).addEventListener("input", () => {
      state.model.p = configFromUI();
      const margin = goalMargin(state.model.p);
      state.model.p.gx = clamp(state.model.p.gx, margin, XMAX - margin);
      state.model.p.gy = clamp(state.model.p.gy, margin, YMAX - margin);
      restart();
    }),
  );

  $$("[data-focus]").forEach((b) =>
    b.addEventListener("click", () => {
      state.focus = state.focus === b.dataset.focus ? "" : b.dataset.focus;
      document.body.dataset.focus = state.focus;
      $$("[data-focus]").forEach((t) =>
        t.classList.toggle("active", t.dataset.focus === state.focus),
      );
      if (state.focus === "cost" || state.focus === "value") {
        state.layer = state.focus;
        setPressed("[data-layer]", (el) => el.dataset.layer === state.layer);
      }
      render();
    }),
  );

  new ResizeObserver(() => draw()).observe(canvas);
  render();

  // --- Optional WebMCP structured access to the same visible experiment ---

  if (document.modelContext?.registerTool) {
    const lifecycle = new AbortController();
    const tool = {
      name: "hjb_run_experiment",
      title: "HJB 実験を操作",
      description:
        "表示中の実験で終端から逆算する、または計算済み方策を前向きに実行する。",
      inputSchema: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: WEBMCP_ACTIONS,
          },
          steps: { type: "integer", minimum: 1, maximum: WEBMCP_MAX_STEPS },
        },
        required: ["action"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, untrustedContentHint: false },
      execute(input) {
        if (
          !input ||
          !WEBMCP_ACTIONS.includes(input.action) ||
          Object.keys(input).some((key) => !["action", "steps"].includes(key))
        ) {
          throw new Error("不正な実験操作です。");
        }
        const n = input.steps ?? 1;
        if (!Number.isInteger(n) || n < 1 || n > WEBMCP_MAX_STEPS) {
          throw new Error(`steps は 1〜${WEBMCP_MAX_STEPS} の整数です。`);
        }
        if (input.action === "forward_step" && state.mode !== "forward") {
          throw new Error("先に forward_start を実行してください。");
        }
        stop();
        if (input.action === "reset") restart();
        if (input.action === "solve") complete();
        if (input.action === "forward_start") setMode("forward");
        if (input.action === "backward_step") {
          for (let i = 0; i < n; i++) {
            if (state.model.front === 0) break;
            backward();
          }
        }
        if (input.action === "forward_step") {
          for (let i = 0; i < n; i++) {
            if (state.k === state.model.N) break;
            forward();
          }
        }
        const p = currentPoint();
        return {
          mode: state.mode,
          time: state.k * DT,
          computedSteps: state.model.N - state.model.front,
          totalSteps: state.model.N,
          state: { x: p.x, y: p.y },
        };
      },
    };
    try {
      Promise.resolve(
        document.modelContext.registerTool(tool, { signal: lifecycle.signal }),
      ).catch(() => {});
    } catch {}
    window.addEventListener("pagehide", () => lifecycle.abort(), {
      once: true,
    });
  }
})();
