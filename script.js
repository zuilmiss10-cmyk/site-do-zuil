(function () {
  const DEVICE_KEY = "zuil_mods_device_id";
  const NONCE_KEY = "zuil_mods_shortener_nonce";
  let timer = null;
  let serverOffset = 0;

  const btnStart = document.getElementById("btnStart");
  const btnClaim = document.getElementById("btnClaim");
  const btnCopy = document.getElementById("btnCopy");
  const shortenerBox = document.getElementById("shortenerBox");
  const shortenerLink = document.getElementById("shortenerLink");
  const keyBox = document.getElementById("keyBox");
  const keyDisplay = document.getElementById("keyDisplay");
  const expiresAtEl = document.getElementById("expiresAt");
  const countdownEl = document.getElementById("countdown");
  const alertEl = document.getElementById("alert");
  const pill = document.getElementById("serverPill");
  const pillText = document.getElementById("serverPillText");

  function getDeviceId() {
    let id = localStorage.getItem(DEVICE_KEY);
    if (!id) {
      id = "dev_" + (crypto.randomUUID ? crypto.randomUUID() : Date.now() + "_" + Math.random().toString(36).slice(2, 10));
      localStorage.setItem(DEVICE_KEY, id);
    }
    return id;
  }

  function showAlert(msg, type = "info") {
    alertEl.textContent = msg;
    alertEl.className = "alert show alert-" + type;
  }

  function formatRemaining(ms) {
    if (ms <= 0) return "EXPIRADA";
    const s = Math.floor(ms / 1000);
    const hh = String(Math.floor(s / 3600)).padStart(2, "0");
    const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
    const ss = String(s % 60).padStart(2, "0");
    return `${hh}:${mm}:${ss}`;
  }

  function renderKey(keyData, serverTime) {
    if (serverTime) serverOffset = serverTime - Date.now();
    keyDisplay.textContent = keyData.key_code;
    expiresAtEl.textContent = new Date(keyData.expires_at).toLocaleString("pt-BR");
    keyBox.classList.add("show");
    shortenerBox.classList.remove("show");
    localStorage.removeItem(NONCE_KEY);

    if (timer) clearInterval(timer);
    const tick = () => {
      const diff = keyData.expires_at - (Date.now() + serverOffset);
      countdownEl.textContent = formatRemaining(diff);
      if (diff <= 0) clearInterval(timer);
    };
    tick();
    timer = setInterval(tick, 1000);
  }

  async function checkHealth() {
    try {
      const res = await fetch("/api/health", { cache: "no-store" });
      const data = await res.json();
      if (res.ok && data.ok) {
        pill.classList.remove("pill-offline");
        pillText.textContent = "Servidor Online";
        if (data.server_time) serverOffset = data.server_time - Date.now();
      } else throw new Error();
    } catch {
      pill.classList.add("pill-offline");
      pillText.textContent = "Servidor Offline";
    }
  }

  async function startShortener() {
    btnStart.disabled = true;
    try {
      const res = await fetch("/api/key/start-shortener", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ device_id: getDeviceId() }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "Erro ao iniciar.");

      if (data.already_has_key && data.key) {
        renderKey(data.key, data.server_time);
        showAlert("Você já possui uma KEY ativa para este dispositivo!", "success");
        return;
      }

      localStorage.setItem(NONCE_KEY, data.nonce);
      if (data.shortener_url) {
        shortenerLink.href = data.shortener_url;
        shortenerBox.classList.add("show");
        showAlert("Abrindo o encurtador slpharede... Conclua para liberar sua KEY.", "info");
        window.open(data.shortener_url, "_blank", "noopener,noreferrer");
      } else {
        shortenerBox.classList.add("show");
        shortenerLink.href = data.callback_url;
        showAlert("SHORTENER_URL ainda não configurada. Clique em Liberar KEY ou configure na Cloudflare.", "info");
      }
    } catch (err) {
      showAlert(err.message || "Falha ao iniciar.", "error");
    } finally {
      btnStart.disabled = false;
    }
  }

  async function claimKey(nonceOverride) {
    const nonce = nonceOverride || localStorage.getItem(NONCE_KEY);
    if (!nonce) {
      showAlert("Clique em GERAR MINHA KEY primeiro.", "info");
      return;
    }
    btnClaim.disabled = true;
    try {
      const res = await fetch("/api/key/claim-after-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ device_id: getDeviceId(), nonce }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "Não foi possível liberar a KEY.");
      renderKey(data.key, data.server_time);
      showAlert("Encurtador concluído! Sua KEY de 24h foi gerada.", "success");
    } catch (err) {
      showAlert(err.message, "error");
    } finally {
      btnClaim.disabled = false;
    }
  }

  btnStart.addEventListener("click", startShortener);
  btnClaim.addEventListener("click", () => claimKey());
  btnCopy.addEventListener("click", async () => {
    const txt = keyDisplay.textContent.trim();
    if (!txt) return;
    await navigator.clipboard.writeText(txt);
    showAlert("KEY copiada!", "success");
  });

  // Se voltou do /callback?nonce=...&unlocked=1, libera automaticamente a KEY
  const params = new URLSearchParams(location.search);
  const urlNonce = params.get("nonce");
  if (urlNonce) {
    localStorage.setItem(NONCE_KEY, urlNonce);
    history.replaceState({}, "", "/");
    claimKey(urlNonce);
  }

  checkHealth();
})();
