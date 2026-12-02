/** Browser simulator: mirrors a device panel (or the virtual one) and lets you press keys. Hold Shift for a long press. */
export const SIMULATOR_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><title>Deckard simulator</title>
<style>
  body { background:#2b2f36; color:#e5e7eb; font:14px "Segoe UI",sans-serif; margin:24px; }
  .deck { display:inline-grid; gap:14px; padding:22px; background:#0b0d10; border-radius:22px; box-shadow:0 10px 30px #0008; }
  .key { width:96px; height:96px; border-radius:12px; overflow:hidden; background:#000; cursor:pointer; border:0; padding:0; }
  .key img { width:100%; height:100%; display:block; }
  .key:active { transform:scale(.95); }
  .bar { margin:14px 0; display:flex; gap:12px; align-items:center; }
  select, button.b { background:#111827; color:#e5e7eb; border:1px solid #374151; border-radius:6px; padding:5px 10px; }
  .hint { color:#9ca3af; }
</style></head>
<body>
  <div class="bar">
    <label>Device <select id="dev"></select></label>
    <span class="hint">Click = press · Shift+click = long press · view: <b id="nav"></b></span>
  </div>
  <div id="deck" class="deck"></div>
<script>
  const H = { "content-type": "application/json", "x-deckard": "1" };
  let device = new URLSearchParams(location.search).get("device") || "virtual";
  const deckEl = document.getElementById("deck"), devEl = document.getElementById("dev"), navEl = document.getElementById("nav");
  let keys = [];
  async function poll() {
    try {
      const r = await (await fetch("/deck?device=" + encodeURIComponent(device))).json();
      const { columns, rows } = r.layout;
      if (keys.length !== columns * rows) {
        deckEl.style.gridTemplateColumns = "repeat(" + columns + ", 96px)";
        deckEl.innerHTML = "";
        keys = [];
        for (let i = 0; i < columns * rows; i++) {
          const b = document.createElement("button"); b.className = "key"; b.dataset.index = i;
          const img = document.createElement("img"); b.appendChild(img); deckEl.appendChild(b); keys.push(img);
          b.addEventListener("click", (e) => press(i, e.shiftKey));
        }
      }
      r.images.forEach((src, i) => { if (src && keys[i].getAttribute("src") !== src) keys[i].setAttribute("src", src); });
      navEl.textContent = r.nav;
      const opts = ["virtual", ...r.devices.filter((d) => d !== "virtual")];
      if (devEl.options.length !== opts.length) devEl.innerHTML = opts.map((d) => "<option" + (d === device ? " selected" : "") + ">" + d + "</option>").join("");
    } catch {}
  }
  async function press(index, long) {
    await fetch("/deck/press", { method: "POST", headers: H, body: JSON.stringify({ device, index, long }) });
    poll();
  }
  devEl.addEventListener("change", () => { device = devEl.value; keys = []; poll(); });
  poll(); setInterval(poll, 250);
</script>
</body></html>`;
