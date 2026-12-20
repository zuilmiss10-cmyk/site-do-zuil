/**
 * ZUIL MODS - Frontend Script (Página Principal)
 */
(function () {
  const DEVICE_KEY = "zuil_mods_device_id";
  let countdownInterval = null;
  let serverOffsetMs = 0;

  const btnGenerate = document.getElementById("btnGenerate");
  const btnCopy = document.getElementById("btnCopy");
  const keyBox = document.getElementById("keyBox");
  const keyDisplay = document.getElementById("keyDisplay");
  const countdownEl = document.getElementById("countdown");
  const expiresAtEl = document.getElementById("expiresAt");
  const alertEl = document.getElementById("alert");
  const serverPill = document.getElementById("serverPill");
  const serverPillText = document.getElementById("serverPillText");

  function getDeviceId() {
    let id = localStorage.getItem(DEVICE_KEY);
    if (!id) {
      const rand = crypto.randomUUID
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
      id = `dev_${rand}`;
      localStorage.setItem(DEVICE_KEY, id);
    }
    return id;
  }

  function showAlert(message, type = "info") {
    alertEl.textContent = message;
    alertEl.className = `alert show alert-${type}`;
  }

  function hideAlert() {
    alertEl.className = "alert";
  }

  function formatRemaining(ms) {
    if (ms <= 0) return "EXPIRADA";
    const totalSec = Math.floor(ms / 1000);
    const h = String(Math.floor(totalSec / 3600)).padStart(2, "0");
    const m = String(Math.floor((totalSec % 3600) / 60)).padStart(2, "0");
    const s = String(totalSec % 60).padStart(2, "0");
    return `${h}:${m}:${s}`;
  }

  function startCountdown(expiresAt, serverTime) {
    if (countdownInterval) clearInterval(countdownInterval);
    if (serverTime) serverOffsetMs = serverTime - Date.now();

    expiresAtEl.textContent = new Date(expiresAt).toLocaleString("pt-BR");

    const tick = () => {
      const nowServer = Date.now() + serverOffsetMs;
      const diff = expiresAt - nowServer;
      countdownEl.textContent = formatRemaining(diff);
      if (diff <= 0) {
        clearInterval(countdownInterval);
        countdownEl.style.color = "#f87171";
        showAlert("Sua KEY expirou. Clique em GERAR MINHA KEY para obter uma nova.", "info");
      } else {
        countdownEl.style.color = "";
      }
    };

    tick();
    countdownInterval = setInterval(tick, 1000);
  }

  function renderKey(keyData, serverTime) {
    keyDisplay.textContent = keyData.key_code;
    keyBox.classList.add("show");
    startCountdown(keyData.expires_at, serverTime);
  }

  async function checkHealth() {
    try {
      const res = await fetch("/api/health", { cache: "no-store" });
      const data = await res.json();
      if (res.ok && data.ok) {
        serverPill.classList.remove("pill-offline");
        serverPillText.textContent = "Servidor Online";
        if (data.server_time) serverOffsetMs = data.server_time - Date.now();
      } else {
        throw new Error("offline");
      }
    } catch {
      serverPill.classList.add("pill-offline");
      serverPillText.textContent = "Servidor Offline";
    }
  }

  async function generateKey() {
    hideAlert();
    btnGenerate.disabled = true;
    const originalHTML = btnGenerate.innerHTML;
    btnGenerate.innerHTML = `<span class="spinner"></span> GERANDO KEY...`;

    try {
      const deviceId = getDeviceId();
      const res = await fetch("/api/key/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ device_id: deviceId }),
      });

      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || "Erro ao gerar KEY.");
      }

      renderKey(data.key, data.server_time);
      showAlert(
        data.reused
          ? "Você já tem uma KEY ativa! Ela foi carregada abaixo."
          : "KEY gerada com sucesso! Validade de 24 horas.",
        "success"
      );
    } catch (err) {
      showAlert(err.message || "Falha de comunicação com o servidor.", "error");
    } finally {
      btnGenerate.disabled = false;
      btnGenerate.innerHTML = originalHTML;
    }
  }

  async function copyKey() {
    const text = keyDisplay.textContent.trim();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      const old = btnCopy.textContent;
      btnCopy.textContent = "✓ COPIADO!";
      showAlert("KEY copiada para a área de transferência!", "success");
      setTimeout(() => { btnCopy.textContent = old; }, 1800);
    } catch {
      // Fallback para navegadores antigos
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      showAlert("KEY copiada!", "success");
    }
  }

  if (btnGenerate) btnGenerate.addEventListener("click", generateKey);
  if (btnCopy) btnCopy.addEventListener("click", copyKey);

  checkHealth();
})();
