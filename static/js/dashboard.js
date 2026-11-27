(() => {
  const $ = id => document.getElementById(id);

  const TF = {
    "1D": ["5min", 80], "5D": ["15min", 130], "1M": ["1day", 22], "3M": ["1day", 66],
    "6M": ["1day", 132], "1Y": ["1day", 252], "5Y": ["1week", 260], "MAX": ["1week", 1000],
  };
  const WL_KEY = "stockpulse.watchlist";

  const state = {
    symbol: "AAPL",
    tf: "1M",
    watch: JSON.parse(localStorage.getItem(WL_KEY)) || DEFAULT_WATCHLIST.slice(),
    sort: "symbol",
    quotes: {},
  };

  const esc = s => String(s ?? "").replace(/[&<>"']/g, c =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmt = (v, d = 2) => (v == null || isNaN(v)) ? "—" :
    Number(v).toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d });
  const big = v => v == null ? "—" :
    v >= 1e9 ? (v / 1e9).toFixed(2) + "B" : v >= 1e6 ? (v / 1e6).toFixed(2) + "M" : Number(v).toLocaleString();
  const cls = v => v > 0 ? "pos" : v < 0 ? "neg" : "muted";
  const save = () => localStorage.setItem(WL_KEY, JSON.stringify(state.watch));

  async function api(url) {
    const r = await fetch(url);
    const j = await r.json();
    if (!j.ok) throw new Error(j.error || "Data currently unavailable.");
    return j.data;
  }
  function setStatus(msg, isErr = false) {
    const el = $("status");
    el.textContent = msg;
    el.className = "small " + (isErr ? "neg" : "muted");
  }

  const chartEl = $("chart");
  const chart = LightweightCharts.createChart(chartEl, {
    layout: { background: { color: "#0B1422" }, textColor: "#94A3B8" },
    grid: { vertLines: { color: "#16233A" }, horzLines: { color: "#16233A" } },
    timeScale: { timeVisible: true, borderColor: "#253447" },
    rightPriceScale: { borderColor: "#253447" },
    crosshair: { mode: 0 },
    width: chartEl.clientWidth,
    height: 420,
  });
  const candle = chart.addCandlestickSeries({
    upColor: "#00C087", downColor: "#F04452",
    wickUpColor: "#00C087", wickDownColor: "#F04452", borderVisible: false,
  });
  const line = chart.addLineSeries({ color: "#38BDF8", lineWidth: 2, visible: false });
  const area = chart.addAreaSeries({
    lineColor: "#38BDF8", topColor: "rgba(56,189,248,0.25)", bottomColor: "rgba(56,189,248,0)", visible: false,
  });
  const vol = chart.addHistogramSeries({ priceFormat: { type: "volume" }, priceScaleId: "vol", color: "#22A6F2" });
  chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });
  const sma = chart.addLineSeries({ color: "#F5B700", lineWidth: 1 });

  function computeSMA(candles, n) {
    const out = [];
    let sum = 0;
    candles.forEach((c, i) => {
      sum += c.close;
      if (i >= n) sum -= candles[i - n].close;
      if (i >= n - 1) out.push({ time: c.time, value: sum / n });
    });
    return out;
  }

  function clearChart() {
    [candle, line, area, vol, sma].forEach(s => s.setData([]));
  }

  function applyToggles() {
    vol.applyOptions({ visible: $("volToggle").checked });
    sma.applyOptions({ visible: $("smaToggle").checked });
  }

  async function loadChart() {
    const [interval, size] = TF[state.tf];
    setStatus("Loading chart…");
    try {
      const d = await api(`/api/market/history/${encodeURIComponent(state.symbol)}?interval=${interval}&outputsize=${size}`);
      const c = d.candles;
      candle.setData(c);
      const closes = c.map(x => ({ time: x.time, value: x.close }));
      line.setData(closes);
      area.setData(closes);
      vol.setData(c.map(x => ({
        time: x.time, value: x.volume,
        color: x.close >= x.open ? "rgba(0,192,135,0.5)" : "rgba(240,68,82,0.5)",
      })));
      sma.setData(computeSMA(c, 20));
      applyToggles();
      chart.timeScale().fitContent();
      setStatus(`${interval} · ${c.length} bars · updated ${new Date().toLocaleTimeString()}`);
    } catch (e) {
      clearChart();
      setStatus(e.message, true);
    }
  }

  function setChartType(type) {
    candle.applyOptions({ visible: type === "candle" });
    line.applyOptions({ visible: type === "line" });
    area.applyOptions({ visible: type === "area" });
    document.querySelectorAll("#type-group button").forEach(b =>
      b.classList.toggle("active", b.dataset.type === type));
  }

  window.addEventListener("resize", () => chart.applyOptions({ width: chartEl.clientWidth }));

  async function loadQuote() {
    try {
      const q = await api(`/api/market/quote/${encodeURIComponent(state.symbol)}`);
      if (!q.available) {
        $("hdr-name").textContent = "Data currently unavailable";
        $("hdr-price").textContent = "—";
        return;
      }
      $("hdr-name").textContent = q.name || "";
      const status = q.market_open == null ? "" : (q.market_open ? " · Market open" : " · Market closed");
      $("hdr-exchange").textContent = (q.exchange || "") + status;
      $("hdr-price").textContent = fmt(q.price);
      $("hdr-price").className = "fs-4 fw-bold " + cls(q.change);
      const sign = q.change > 0 ? "+" : "";
      $("hdr-chg").textContent = `${sign}${fmt(q.change)} (${sign}${fmt(q.percent_change)}%)`;
      $("hdr-chg").className = cls(q.change);

      const stats = {
        open: fmt(q.open), high: fmt(q.high), low: fmt(q.low), prev: fmt(q.previous_close),
        vol: big(q.volume), avgvol: big(q.average_volume),
        hi52: fmt(q.fifty_two_week_high), lo52: fmt(q.fifty_two_week_low),
      };
      for (const [k, v] of Object.entries(stats)) $("s-" + k).textContent = v;
    } catch (e) {
      $("hdr-name").textContent = e.message;
    }
  }

  async function loadWatch() {
    if (state.watch.length) {
      try {
        state.quotes = await api(`/api/market/watchlist?symbols=${encodeURIComponent(state.watch.join(","))}`);
      } catch (e) {
        state.quotes = {};
      }
    }
    renderWatch();
  }

  function renderWatch() {
    const rows = state.watch.map(s => ({ s, q: state.quotes[s] || { available: false } }));
    const sorters = {
      symbol: (a, b) => a.s.localeCompare(b.s),
      price: (a, b) => (b.q.price ?? -1e9) - (a.q.price ?? -1e9),
      pct: (a, b) => (b.q.percent_change ?? -1e9) - (a.q.percent_change ?? -1e9),
    };
    rows.sort(sorters[state.sort]);
    $("watch").innerHTML = rows.length ? rows.map(({ s, q }) => `
      <div class="wl-row d-flex align-items-center ${s === state.symbol ? "active" : ""}" data-sym="${esc(s)}">
        <div class="flex-grow-1">
          <div>${esc(s)}</div>
          <small class="muted">${esc(q.name || "")}</small>
        </div>
        <div class="text-end me-2">
          <div>${q.available ? fmt(q.price) : "—"}</div>
          <small class="${cls(q.percent_change)}">${q.available ? fmt(q.percent_change) + "%" : "unavailable"}</small>
        </div>
        <button class="btn btn-sm p-0 px-1 muted" data-rm="${esc(s)}" title="Remove">×</button>
      </div>`).join("") : `<div class="muted p-2">Watchlist is empty.</div>`;
  }

  $("watch").addEventListener("click", e => {
    const rm = e.target.closest("[data-rm]");
    if (rm) {
      state.watch = state.watch.filter(x => x !== rm.dataset.rm);
      save();
      loadWatch();
      return;
    }
    const row = e.target.closest("[data-sym]");
    if (row) selectSymbol(row.dataset.sym);
  });

  $("sort").addEventListener("change", e => { state.sort = e.target.value; renderWatch(); });

  function addSymbol() {
    const sym = $("add-input").value.trim().toUpperCase();
    if (!sym) return;
    if (!state.watch.includes(sym)) {
      state.watch.push(sym);
      save();
      loadWatch();
    }
    $("add-input").value = "";
  }
  $("add-btn").addEventListener("click", addSymbol);
  $("add-input").addEventListener("keydown", e => { if (e.key === "Enter") addSymbol(); });

  let searchTimer;
  function hideResults() { $("results").style.display = "none"; }

  async function runSearch(q) {
    try {
      const res = await api(`/api/market/search?q=${encodeURIComponent(q)}`);
      $("results").innerHTML = res.length ? res.map(r =>
        `<div data-sym="${esc(r.symbol)}">${esc(r.symbol)} <span class="muted small">${esc(r.name)} · ${esc(r.exchange || "")}</span></div>`
      ).join("") : `<div class="muted">No matches</div>`;
    } catch (e) {
      $("results").innerHTML = `<div class="neg">${esc(e.message)}</div>`;
    }
    $("results").style.display = "block";
  }

  $("search").addEventListener("input", e => {
    clearTimeout(searchTimer);
    const q = e.target.value.trim();
    if (!q) return hideResults();
    searchTimer = setTimeout(() => runSearch(q), 300);
  });
  $("search").addEventListener("keydown", e => {
    if (e.key === "Enter") {
      const first = $("results").querySelector("[data-sym]");
      selectSymbol(first ? first.dataset.sym : e.target.value.trim().toUpperCase());
      e.target.value = "";
      hideResults();
    }
    if (e.key === "Escape") hideResults();
  });
  $("results").addEventListener("click", e => {
    const row = e.target.closest("[data-sym]");
    if (row) selectSymbol(row.dataset.sym);
    hideResults();
  });
  document.addEventListener("click", e => {
    if (!e.target.closest(".search-wrap")) hideResults();
  });

  function selectSymbol(sym) {
    state.symbol = sym;
    $("hdr-symbol").textContent = sym;
    loadQuote();
    loadChart();
    renderWatch();
  }

  $("tf-group").addEventListener("click", e => {
    const b = e.target.closest("[data-tf]");
    if (!b) return;
    state.tf = b.dataset.tf;
    document.querySelectorAll("#tf-group button").forEach(x => x.classList.toggle("active", x === b));
    loadChart();
  });
  $("type-group").addEventListener("click", e => {
    const b = e.target.closest("[data-type]");
    if (b) setChartType(b.dataset.type);
  });
  $("volToggle").addEventListener("change", applyToggles);
  $("smaToggle").addEventListener("change", applyToggles);
  $("resetZoom").addEventListener("click", () => chart.timeScale().fitContent());

  setChartType("candle");
  selectSymbol(state.symbol);
  loadWatch();
  setInterval(() => { loadQuote(); loadWatch(); }, 300000);
})();
