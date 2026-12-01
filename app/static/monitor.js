(() => {
  const ENTRY_KEY = "dg-monitor-entry-reload";
  const OPEN_KEY = "dg-open-camera";

  function storageGet(key) {
    try { return sessionStorage.getItem(key); } catch (error) { return null; }
  }
  function storageSet(key, value) {
    try { sessionStorage.setItem(key, value); return true; } catch (error) { return false; }
  }
  function storageRemove(key) {
    try { sessionStorage.removeItem(key); } catch (error) { /* Không ảnh hưởng luồng giám sát. */ }
  }

  const openingCamera = storageGet(OPEN_KEY) === "1";
  const navigation = performance.getEntriesByType("navigation")[0];
  const navigationType = navigation ? navigation.type : "navigate";

  if (!openingCamera && (navigationType === "navigate" || navigationType === "back_forward")) {
    if (storageGet(ENTRY_KEY) !== "1" && storageSet(ENTRY_KEY, "1")) {
      location.reload();
      return;
    }
    storageRemove(ENTRY_KEY);
  } else if (!openingCamera) {
    storageRemove(ENTRY_KEY);
  }

  window.addEventListener("pageshow", (event) => {
    if (event.persisted && storageGet(OPEN_KEY) !== "1" && storageSet(ENTRY_KEY, "1")) {
      location.reload();
    }
  });

  const panels = {
    loading: document.getElementById("loading-panel"),
    error: document.getElementById("error-panel"),
    empty: document.getElementById("empty-panel"),
    data: document.getElementById("data-panel"),
  };
  const consent = document.getElementById("privacy-consent");
  const startButton = document.getElementById("start-button");
  const video = document.getElementById("video");
  const audio = [
    document.getElementById("audio-level-1"),
    document.getElementById("audio-level-2"),
    document.getElementById("audio-level-3"),
  ];
  const customAudio = document.getElementById("audio-custom");
  const listPreviewAudio = document.getElementById("audio-list-preview");
  const builtinAudio = audio.slice();
  const MAX_CUSTOM_ALARM_BYTES = 10 * 1024 * 1024;
  let latestStatus = null;
  let lastAlertSequence = 0;
  let requestFailed = false;
  let monitoring = false;

  function showPanel(name) {
    for (const [key, panel] of Object.entries(panels)) {
      panel.hidden = key !== name;
    }
  }

  function showError(message) {
    document.getElementById("error-message").textContent = message;
    showPanel("error");
  }

  function releaseVideo() {
    video.hidden = true;
    video.removeAttribute("src");
    const placeholder = document.getElementById("video-placeholder");
    if (placeholder) placeholder.hidden = false;
  }

  function primeAudio() {
    for (const sound of sounds()) {
      sound.muted = true;
      const playback = sound.play();
      if (playback) {
        playback.then(() => {
          sound.pause();
          sound.currentTime = 0;
          sound.muted = false;
        }).catch(() => {
          sound.muted = false;
        });
      } else {
        sound.muted = false;
      }
    }
  }

  function sounds() {
    return customAudio.src ? builtinAudio.concat(customAudio) : builtinAudio;
  }

  function hasCustomAlarm() {
    return (customAudio.getAttribute("src") || "").startsWith("blob:");
  }

  function soundFor(level) {
    if (level === 1) {
      const beep = builtinAudio[0];
      beep.loop = false;
      beep.playbackRate = 1;
      beep.volume = 0.35;
      return beep;
    }
    if (level === 2) {
      const beep = builtinAudio[1];
      beep.loop = false;
      beep.playbackRate = 1;
      beep.volume = 0.55;
      return beep;
    }
    if (level !== 3) return null;
    if (hasCustomAlarm()) {
      customAudio.loop = true;
      customAudio.playbackRate = 1;
      customAudio.volume = 1;
      return customAudio;
    }
    const alarm = builtinAudio[2];
    alarm.loop = true;
    alarm.playbackRate = 1.45;
    alarm.volume = 1;
    return alarm;
  }

  function stopSounds() {
    for (const sound of sounds()) {
      sound.playbackRate = 1;
      sound.pause();
      sound.currentTime = 0;
    }
  }

  function playAlert(status) {
    const level = status.alert_level;
    if (!level || !status.alert_sound_enabled) {
      stopSounds();
      return;
    }
    const sound = soundFor(level);
    if (!sound) return;
    if (level === 3 && !sound.paused) return;
    stopSounds();
    sound.currentTime = 0;
    sound.play().catch(() => {
      document.getElementById("status-message").textContent =
        `${status.message} (Trình duyệt chưa cho phép phát âm thanh.)`;
    });
    if (navigator.vibrate) {
      const patterns = { 1: [100], 2: [250, 100, 250], 3: [500, 150, 500] };
      navigator.vibrate(patterns[level]);
    }
  }

  function updateMetrics(status) {
    const format = (value, digits = 3, suffix = "") =>
      Number.isFinite(value) ? `${value.toFixed(digits)}${suffix}` : "—";
    document.getElementById("ear-value").textContent = format(status.ear);
    document.getElementById("mar-value").textContent = format(status.mar);
    document.getElementById("perclos-value").textContent =
      format(status.perclos, 1, "%");
    document.getElementById("pitch-value").textContent =
      format(status.pitch, 1, "°");
    document.getElementById("fps-value").textContent = format(status.fps, 1);
    const fatigueEl = document.getElementById("fatigue-value");
    const bar = document.getElementById("fatigue-bar");
    const score = status.fatigue_score;
    if (!Number.isFinite(score)) {
      fatigueEl.textContent = "—";
      bar.style.width = "0%";
      bar.dataset.level = "none";
    } else {
      const clamped = Math.max(0, Math.min(100, score));
      fatigueEl.textContent = clamped.toFixed(0);
      bar.style.width = `${clamped}%`;
      bar.dataset.level =
        clamped < 33 ? "low" : clamped <= 66 ? "mid" : "high";
    }
  }

  function render(status) {
    latestStatus = status;
    requestFailed = false;
    if (status.error) {
      stopSounds();
      monitoring = false;
      releaseVideo();
      showError(status.error);
      return;
    }
    if (!status.session_started || !status.running) {
      if (monitoring) stopSounds();
      monitoring = false;
      releaseVideo();
      showPanel("empty");
      return;
    }
    monitoring = true;

    document.body.dataset.state = status.state || "UNKNOWN";
    document.getElementById("state-label").textContent = status.state_label;
    document.getElementById("status-message").textContent = status.message || "";
    document.getElementById("level-badge").hidden = !status.alert_level;
    document.getElementById("level-badge").textContent =
      status.alert_level ? `CẢNH BÁO MỨC ${status.alert_level}` : "";
    document.getElementById("calibration-panel").hidden = !status.calibrating;
    document.getElementById("countdown").textContent =
      Math.ceil(status.calibration_remaining || 0);
    const partialNote = document.getElementById("partial-note");
    partialNote.hidden = !status.partial_data;
    partialNote.textContent = status.partial_reason
      ? `Dữ liệu một phần — ${status.partial_reason.toLowerCase()}.`
      : "Dữ liệu một phần — một số chỉ số không khả dụng.";
    document.getElementById("ack-button").hidden =
      !status.alert_level || !status.running;
    document.getElementById("stop-button").disabled = !status.running;
    updateMetrics(status);
    showPanel("data");

    video.hidden = false;
    document.getElementById("video-placeholder").hidden = true;
    updateVideoUrl();
    if (status.alert_sequence > lastAlertSequence) {
      lastAlertSequence = status.alert_sequence;
      playAlert(status);
    } else if (
      status.alert_level === 3 &&
      status.alert_sound_enabled &&
      soundFor(3).paused
    ) {
      playAlert(status);
    } else if (!status.alert_level || !status.alert_sound_enabled) {
      stopSounds();
    }
  }

  async function fetchStatus() {
    const response = await fetch("/api/status", { cache: "no-store" });
    if (!response.ok) throw new Error(`Lỗi máy chủ (${response.status}).`);
    render(await response.json());
  }

  function csrfHeaders() {
    const token = document.querySelector('meta[name="csrf-token"]')?.content || "";
    return { "Content-Type": "application/json", "X-CSRF-Token": token };
  }

  const alarmName = document.getElementById("alarm-name");
  const alarmList = document.getElementById("alarm-list");

  function replaceCustomSource(source) {
    if (customAudio.src.startsWith("blob:")) {
      URL.revokeObjectURL(customAudio.src);
    }
    customAudio.pause();
    customAudio.src = source;
    customAudio.load();
  }

  customAudio.addEventListener("canplay", () => {
    if (alarmName) alarmName.textContent = "File âm thanh đã sẵn sàng.";
  });

  customAudio.addEventListener("error", () => {
    if (alarmName) {
      alarmName.textContent =
        "Trình duyệt không thể giải mã file này. Hãy thử MP3/WAV PCM hoặc chuyển đổi codec.";
    }
  });

  async function loadCustomAlarm() {
    try {
      const response = await fetch("/api/alarm-sound", { cache: "no-store" });
      if (response.status === 404) {
        replaceCustomSource("");
        alarmName.textContent = "Đang dùng tiếng mặc định.";
        return;
      }
      if (!response.ok) throw new Error("Không tải được âm thanh đã lưu.");
      const blob = await response.blob();
      replaceCustomSource(URL.createObjectURL(blob));
      alarmName.textContent = "Đang dùng âm thanh đã tải lên.";
    } catch (_error) {
      alarmName.textContent = "Không thể tải âm thanh đã lưu; sẽ dùng tiếng mặc định.";
    }
  }

  async function loadAlarmList() {
    try {
      const response = await fetch("/api/alarm-sounds", { cache: "no-store" });
      if (!response.ok) throw new Error("Không tải được danh sách âm thanh.");
      const payload = await response.json();
      alarmList.replaceChildren();
      for (const sound of payload.sounds) {
        const item = document.createElement("li");
        const label = document.createElement("span");
        label.textContent = sound.selected ? `${sound.name} — đang dùng` : sound.name;

        const listen = document.createElement("button");
        listen.type = "button";
        listen.className = "button button-secondary";
        listen.textContent = "Nghe";
        listen.addEventListener("click", () => playStoredAlarm(sound.id));

        const choose = document.createElement("button");
        choose.type = "button";
        choose.className = "button button-secondary";
        choose.textContent = "Chọn";
        choose.hidden = sound.selected;
        choose.addEventListener("click", () => selectStoredAlarm(sound.id));

        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "button button-secondary";
        remove.textContent = "Xóa";
        remove.addEventListener("click", () => deleteStoredAlarm(sound.id));

        item.append(label, listen, choose, remove);
        alarmList.append(item);
      }
      if (!payload.sounds.length) {
        const empty = document.createElement("li");
        empty.textContent = "Chưa có âm thanh đã tải.";
        alarmList.append(empty);
      }
    } catch (error) {
      alarmList.replaceChildren();
      const item = document.createElement("li");
      item.textContent = error.message;
      alarmList.append(item);
    }
  }

  async function playStoredAlarm(soundId) {
    listPreviewAudio.pause();
    listPreviewAudio.src = `/api/alarm-sounds/${soundId}`;
    listPreviewAudio.currentTime = 0;
    try {
      await listPreviewAudio.play();
    } catch (_error) {
      alarmName.textContent = "Không phát được file này trong trình duyệt.";
    }
  }

  async function selectStoredAlarm(soundId) {
    const token = document.querySelector('meta[name="csrf-token"]')?.content || "";
    try {
      const response = await fetch(`/api/alarm-sounds/${soundId}/select`, {
        method: "POST",
        headers: { "X-CSRF-Token": token },
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Không thể chọn âm thanh.");
      await Promise.all([loadCustomAlarm(), loadAlarmList()]);
    } catch (error) {
      alarmName.textContent = error.message;
    }
  }

  async function deleteStoredAlarm(soundId) {
    const token = document.querySelector('meta[name="csrf-token"]')?.content || "";
    try {
      const response = await fetch(`/api/alarm-sounds/${soundId}`, {
        method: "DELETE",
        headers: { "X-CSRF-Token": token },
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Không thể xóa âm thanh.");
      await Promise.all([loadCustomAlarm(), loadAlarmList()]);
    } catch (error) {
      alarmName.textContent = error.message;
    }
  }

  document.getElementById("alarm-file").addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.size <= 0) {
      alarmName.textContent = "File âm thanh rỗng hoặc không thể đọc.";
      event.target.value = "";
      return;
    }
    if (file.size > MAX_CUSTOM_ALARM_BYTES) {
      alarmName.textContent =
        "File vượt quá 10 MB. Hãy nén thành MP3 nhỏ hơn hoặc chọn file khác.";
      event.target.value = "";
      return;
    }
    replaceCustomSource(URL.createObjectURL(file));
    alarmName.textContent = `Đang kiểm tra: ${file.name}`;

    const body = new FormData();
    body.append("file", file);
    const token = document.querySelector('meta[name="csrf-token"]')?.content || "";
    try {
      const response = await fetch("/api/alarm-sounds", {
        method: "POST",
        headers: { "X-CSRF-Token": token },
        body,
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        alarmName.textContent =
          `${payload.error || "Tải lên thất bại."} Nghe thử vẫn dùng file trên máy.`;
        return;
      }
      alarmName.textContent = `Đang dùng: ${file.name}`;
      await loadAlarmList();
    } catch (error) {
      alarmName.textContent = error.message;
    }
  });

  document.getElementById("alarm-preview").addEventListener("click", () => {
    if (!customAudio.src) {
      alarmName.textContent = "Chưa chọn file.";
      return;
    }
    const sound = customAudio;
    sound.loop = false;
    sound.currentTime = 0;
    sound.play().catch(() => {
      alarmName.textContent = "Không phát được file này trong trình duyệt.";
    });
  });

  document.getElementById("alarm-reset").addEventListener("click", async () => {
    const token = document.querySelector('meta[name="csrf-token"]')?.content || "";
    try {
      const response = await fetch("/api/alarm-sound", {
        method: "DELETE",
        headers: { "X-CSRF-Token": token },
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Không thể đặt lại âm thanh.");
      stopSounds();
      replaceCustomSource("");
      document.getElementById("alarm-file").value = "";
      alarmName.textContent = "Đang dùng tiếng mặc định.";
      await loadAlarmList();
    } catch (error) {
      alarmName.textContent = error.message;
    }
  });

  async function post(path, payload = null) {
    const options = { method: "POST", headers: csrfHeaders() };
    if (payload) {
      options.body = JSON.stringify(payload);
    }
    const response = await fetch(path, options);
    const status = await response.json();
    if (!response.ok && response.status !== 202) {
      throw new Error(status.error || status.message || `Lỗi máy chủ (${response.status}).`);
    }
    render(status);
  }

  function updateVideoUrl() {
    const boxToggle = document.getElementById("box-toggle");
    const landmarksToggle = document.getElementById("landmarks-toggle");
    const showBox = boxToggle && boxToggle.checked ? "1" : "0";
    const showLandmarks = landmarksToggle && landmarksToggle.checked ? "1" : "0";
    const stream = `box=${showBox}&landmarks=${showLandmarks}`;
    if (video.getAttribute("src") && video.src.includes(stream)) return;
    video.src = `/video_feed?${stream}&t=${Date.now()}`;
  }

  async function openCamera() {
    primeAudio();
    startButton.disabled = true;
    try {
      await post("/api/start", { consent: true });
    } catch (error) {
      latestStatus = { ...(latestStatus || {}), error: error.message };
      showError(error.message);
    } finally {
      startButton.disabled = !consent.checked;
    }
  }

  function reloadThenOpenCamera() {
    releaseVideo();
    if (!storageSet(OPEN_KEY, "1")) {
      openCamera();
      return;
    }
    location.reload();
  }

  consent.addEventListener("change", () => {
    startButton.disabled = !consent.checked;
  });
  startButton.addEventListener("click", () => {
    if (!consent.checked) return;
    primeAudio();
    reloadThenOpenCamera();
  });
  document.getElementById("stop-button").addEventListener("click", async (event) => {
    event.currentTarget.disabled = true;
    stopSounds();
    releaseVideo();
    try {
      await post("/api/stop");
    } catch (error) {
      showError(error.message);
    }
  });
  document.getElementById("ack-button").addEventListener("click", async () => {
    if (latestStatus?.alert_level !== 3) {
      stopSounds();
    }
    try {
      await post("/api/ack");
    } catch (error) {
      console.warn("Ack failed:", error.message);
    }
  });
  document.getElementById("retry-button").addEventListener("click", async () => {
    if (latestStatus && latestStatus.error) {
      reloadThenOpenCamera();
      return;
    }
    showPanel("loading");
    try {
      await fetchStatus();
    } catch (error) {
      showError(error.message);
    }
  });
  const boxToggle = document.getElementById("box-toggle");
  if (boxToggle) boxToggle.addEventListener("change", updateVideoUrl);
  const landmarksToggle = document.getElementById("landmarks-toggle");
  if (landmarksToggle) landmarksToggle.addEventListener("change", updateVideoUrl);

  async function poll() {
    try {
      await fetchStatus();
    } catch (error) {
      if (!requestFailed) showError(error.message);
      requestFailed = true;
    }
  }

  showPanel("loading");
  loadCustomAlarm();
  loadAlarmList();
  poll();
  window.setInterval(poll, 500);

  if (openingCamera) {
    storageRemove(OPEN_KEY);
    consent.checked = true;
    startButton.disabled = false;
    openCamera();
  }
})();
