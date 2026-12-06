// =========================================================================
// 1. AYARLAR & FIREBASE YAPILANDIRMASI
// =========================================================================
// Sadece ikinizin bileceği giriş şifresi (İsterseniz değiştirebilirsiniz):
const ROOM_SECRET_CODE = "yks2027";

// Mevcut Firebase Realtime Database yapılandırmanız:
const firebaseConfig = {
  apiKey: "AIzaSyDTmlcM4dquRIwuGlCKvVRmlAnbOnMzLvI",
  authDomain: "mentorluk-874e0.firebaseapp.com",
  databaseURL: "https://mentorluk-874e0-default-rtdb.europe-west1.firebasedatabase.app",
  projectId: "mentorluk-874e0",
  storageBucket: "mentorluk-874e0.firebasestorage.app",
  messagingSenderId: "949921027194",
  appId: "1:949921027194:web:6b8620d383c721f8e297c3"
};

const SUBJECTS = [
  { id: "matematik", name: "Matematik" },
  { id: "geometri", name: "Geometri" },
  { id: "fizik", name: "Fizik" },
  { id: "kimya", name: "Kimya" },
  { id: "biyoloji", name: "Biyoloji" },
  { id: "turkce", name: "Türkçe" },
  { id: "tarih", name: "Tarih" },
  { id: "cografya", name: "Coğrafya" }
];

// =========================================================================
// 2. UYGULAMA DURUMU (STATE)
// =========================================================================
let activeSubject = SUBJECTS[0].id;
let appData = {
  lastResetDate: getTurkeyDateString(),
  tasks: [],
  history: [],
  playlists: {} // Her dersin otomatik oynatma listesi ayarı: { matematik: { listId, url, currentIndex, dailyCount } }
};
let dbRef = null;
let isFirebaseConnected = false;
let isResetting = false;

// =========================================================================
// 3. TÜRKİYE SAATİ (UTC+3) VE GECE 24.00 OTOMATİK İLERLEME MANTIĞI
// =========================================================================
function getTurkeyNow() {
  const now = new Date();
  const utc = now.getTime() + now.getTimezoneOffset() * 60000;
  return new Date(utc + 3 * 3600000);
}

function getTurkeyDateString() {
  const tr = getTurkeyNow();
  const y = tr.getFullYear();
  const m = String(tr.getMonth() + 1).padStart(2, "0");
  const d = String(tr.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function formatReadableDate(dateStr) {
  const [y, m, d] = dateStr.split("-");
  const months = [
    "Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran",
    "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık"
  ];
  return `${parseInt(d, 10)} ${months[parseInt(m, 10) - 1]} ${y}`;
}

async function checkAndPerformMidnightReset(forceManual = false) {
  if (isResetting) return;
  const todayStr = getTurkeyDateString();

  if (forceManual || (appData.lastResetDate && appData.lastResetDate !== todayStr)) {
    isResetting = true;
    try {
      const currentTasks = appData.tasks || [];
      const completedTasks = currentTasks.filter(t => t.done);
      const totalCompletedMins = completedTasks.reduce((sum, t) => sum + Number(t.duration || 0), 0);
      const totalPlannedMins = currentTasks.reduce((sum, t) => sum + Number(t.duration || 0), 0);

      // 1. Önceki günün çalışma istatistiğini geçmişe kaydet
      if (currentTasks.length > 0) {
        const historyEntry = {
          date: appData.lastResetDate || todayStr,
          completedMinutes: totalCompletedMins,
          plannedMinutes: totalPlannedMins,
          completedCount: completedTasks.length,
          totalCount: currentTasks.length
        };
        appData.history = [historyEntry, ...(appData.history || [])].slice(0, 90);
      }

      // 2. Bağlı oynatma listelerinde, sadece o gün BİTİRİLEN (tiklenen) video sayısı kadar sırayı ilerlet
      const playlists = appData.playlists || {};
      for (const subjId of Object.keys(playlists)) {
        const pl = playlists[subjId];
        if (!pl || !pl.listId) continue;

        const completedPlaylistVideos = currentTasks.filter(
          t => t.subject === subjId && t.isAutoPlaylist && t.done
        ).length;

        // Eğer kullanıcı o gün kaç video bitirdiyse başlangıç indeksini o kadar ilerlet
        // (Eğer hiç bitirmediyse aynı videolardan devam eder, yarıda kalmaz!)
        pl.currentIndex = Number(pl.currentIndex || 1) + completedPlaylistVideos;
      }

      // 3. Günlük listeyi temizle ve yeni günün videolarını tüm bağlı kamp dersleri için otomatik çek
      appData.tasks = [];
      appData.lastResetDate = todayStr;

      for (const subjId of Object.keys(playlists)) {
        const pl = playlists[subjId];
        if (pl && pl.listId) {
          await loadPlaylistBatchForSubject(subjId, pl.listId, pl.currentIndex, pl.dailyCount, false);
        }
      }

      saveData();
    } finally {
      isResetting = false;
    }
  }
}

function updateCountdownTimer() {
  const trNow = getTurkeyNow();
  const midnight = new Date(trNow);
  midnight.setHours(24, 0, 0, 0);

  const diff = midnight - trNow;
  if (diff <= 1000) {
    checkAndPerformMidnightReset(false);
  }

  const hrs = String(Math.floor(diff / 3600000)).padStart(2, "0");
  const mins = String(Math.floor((diff % 3600000) / 60000)).padStart(2, "0");
  const secs = String(Math.floor((diff % 60000) / 1000)).padStart(2, "0");

  const timerEl = document.getElementById("countdown-timer");
  if (timerEl) timerEl.textContent = `${hrs}:${mins}:${secs}`;
}

// =========================================================================
// 4. VERİ KAYDETME VE CANLI SENKRONİZASYON (FIREBASE + LOCALSTORAGE)
// =========================================================================
function initStorage() {
  const statusPill = document.getElementById("sync-status");

  if (firebaseConfig.databaseURL && firebaseConfig.apiKey) {
    try {
      if (!firebase.apps.length) {
        firebase.initializeApp(firebaseConfig);
      }
      const db = firebase.database();
      const safeRoomPath = "rooms/" + btoa(ROOM_SECRET_CODE).replace(/[^a-zA-Z0-9]/g, "");
      dbRef = db.ref(safeRoomPath);

      dbRef.on("value", async (snapshot) => {
        const val = snapshot.val();
        if (val) {
          appData = {
            lastResetDate: val.lastResetDate || getTurkeyDateString(),
            tasks: val.tasks ? Object.values(val.tasks) : [],
            history: val.history ? Object.values(val.history) : [],
            playlists: val.playlists || {}
          };
        }
        isFirebaseConnected = true;
        statusPill.textContent = "● Canlı Senkronize";
        statusPill.className = "status-pill online";

        await checkAndPerformMidnightReset(false);
        renderAll();
      });
      return;
    } catch (err) {
      console.error("Firebase bağlantı hatası:", err);
    }
  }

  const saved = localStorage.getItem("yks_program_data_v2");
  if (saved) {
    try {
      appData = JSON.parse(saved);
      if (!appData.playlists) appData.playlists = {};
    } catch (e) {}
  }
  statusPill.textContent = "● Yerel Mod";
  statusPill.className = "status-pill local";
  checkAndPerformMidnightReset(false).then(() => renderAll());
}

function saveData() {
  localStorage.setItem("yks_program_data_v2", JSON.stringify(appData));
  if (isFirebaseConnected && dbRef) {
    dbRef.set(appData);
  } else {
    renderAll();
  }
}

// =========================================================================
// 5. YOUTUBE PLAYLIST VE TEKİL VİDEO ÇEKME MOTORU
// =========================================================================
function extractPlaylistId(text) {
  const match = text.trim().match(/[?&]list=([a-zA-Z0-9_-]+)/);
  return match ? match[1] : null;
}

function extractYouTubeId(text) {
  const regex = /(?:youtube\.com\/(?:[^\/]+\/.+\/|(?:v|e(?:mbed)?|shorts)\/|.*[?&]v=)|youtu\.be\/)([^"&?\/\s]{11})/i;
  const match = text.trim().match(regex);
  return match ? match[1] : null;
}

async function loadPlaylistBatchForSubject(subjId, listId, startIndex, count, shouldSave = true) {
  const statusEl = document.getElementById("pl-status-msg");
  if (subjId === activeSubject && statusEl) {
    statusEl.textContent = `⏳ Oynatma listesinden ${startIndex}. videodan itibaren ${count} video çekiliyor...`;
    statusEl.classList.remove("hidden");
  }

  try {
    const res = await fetch(`/.netlify/functions/youtube-info?list=${encodeURIComponent(listId)}&start=${startIndex}&count=${count}`);
    if (!res.ok) throw new Error("Sunucu yanıt vermedi");

    const data = await res.json();
    if (!data.videos || data.videos.length === 0) {
      if (subjId === activeSubject && statusEl) {
        statusEl.textContent = "🎉 Tebrikler! Bu oynatma listesindeki tüm videolar tamamlandı veya belirtilen sırada video kalmadı.";
      }
      return 0;
    }

    // Aynı derse ait eski otomatik playlist görevlerini temizle (çift eklenmesini önlemek için)
    appData.tasks = (appData.tasks || []).filter(t => !(t.subject === subjId && t.isAutoPlaylist));

    const newTasks = data.videos.map((v, idx) => ({
      id: "pl_" + subjId + "_" + v.videoId + "_" + Date.now() + "_" + idx,
      subject: subjId,
      title: `${v.index}. Video: ${v.title}`,
      duration: v.durationMinutes || 30,
      youtubeUrl: `https://www.youtube.com/watch?v=${v.videoId}&list=${listId}`,
      isAutoPlaylist: true,
      done: false,
      createdAt: Date.now() + idx
    }));

    appData.tasks = [...(appData.tasks || []), ...newTasks];

    if (subjId === activeSubject && statusEl) {
      statusEl.textContent = `✅ ${newTasks.length} video (${startIndex}. videodan başlayarak) bugünün programına eklendi!`;
    }

    if (shouldSave) saveData();
    return newTasks.length;
  } catch (err) {
    if (subjId === activeSubject && statusEl) {
      statusEl.textContent = "⚠️ Oynatma listesi çekilemedi. Linkin herkese açık/liste dışı olduğundan emin olun.";
    }
    return 0;
  }
}

async function fetchYouTubeMetadata(urlInput) {
  const videoId = extractYouTubeId(urlInput);
  if (!videoId) return null;

  const cleanUrl = `https://www.youtube.com/watch?v=${videoId}`;
  const statusEl = document.getElementById("yt-status-msg");
  statusEl.textContent = "⏳ YouTube video bilgileri çekiliyor...";
  statusEl.classList.remove("hidden");

  let title = "";
  let durationMinutes = null;

  try {
    const fnRes = await fetch(`/.netlify/functions/youtube-info?v=${videoId}`);
    if (fnRes.ok) {
      const fnData = await fnRes.json();
      if (fnData.title) title = fnData.title;
      if (fnData.durationMinutes) durationMinutes = fnData.durationMinutes;
    }
  } catch (e) {}

  if (!title) {
    try {
      const oembedRes = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(cleanUrl)}&format=json`);
      if (oembedRes.ok) {
        const oembedData = await oembedRes.json();
        title = oembedData.title;
      }
    } catch (e) {}
  }

  if (title) {
    document.getElementById("task-input").value = title;
    document.getElementById("task-input").dataset.ytUrl = cleanUrl;

    if (durationMinutes) {
      document.getElementById("task-duration").value = durationMinutes;
      statusEl.textContent = `✅ Çekildi: "${title}" (${durationMinutes} dk)`;
    } else {
      document.getElementById("task-duration").focus();
      statusEl.textContent = `✅ Başlık çekildi! Lütfen süreyi (dk) yazıp Ekle'ye basın.`;
    }
  } else {
    statusEl.textContent = "⚠️ Video bilgisi alınamadı, başlığı ve süreyi manuel girebilirsiniz.";
  }
}

// =========================================================================
// 6. ARAYÜZ RENDER İŞLEMLERİ
// =========================================================================
function formatMinutes(totalMins) {
  const mins = Math.max(0, Math.round(totalMins));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${h} sa ${m} dk`;
}

function renderTabs() {
  const container = document.getElementById("subject-tabs");
  container.innerHTML = "";

  SUBJECTS.forEach((subj) => {
    const subjTasks = (appData.tasks || []).filter(t => t.subject === subj.id);
    const doneCount = subjTasks.filter(t => t.done).length;
    const hasPlaylist = Boolean(appData.playlists && appData.playlists[subj.id]);

    const btn = document.createElement("button");
    btn.className = `tab-btn ${subj.id === activeSubject ? "active" : ""}`;
    btn.innerHTML = `
      <span>${hasPlaylist ? "▶ " : ""}${subj.name}</span>
      ${subjTasks.length > 0 ? `<span class="tab-badge">${doneCount}/${subjTasks.length}</span>` : ""}
    `;
    btn.onclick = () => {
      activeSubject = subj.id;
      document.getElementById("pl-status-msg").classList.add("hidden");
      document.getElementById("yt-status-msg").classList.add("hidden");
      renderAll();
    };
    container.appendChild(btn);
  });
}

function renderPlaylistCard() {
  const subjObj = SUBJECTS.find(s => s.id === activeSubject);
  const subjName = subjObj ? subjObj.name : "";
  document.getElementById("playlist-card-title").textContent = `${subjName} Oynatma Listesi Kampı`;

  const plData = (appData.playlists || {})[activeSubject];
  const pillEl = document.getElementById("playlist-summary-pill");
  const removeBtn = document.getElementById("pl-remove-btn");
  const urlInput = document.getElementById("pl-url-input");
  const startInput = document.getElementById("pl-start-index");
  const countInput = document.getElementById("pl-daily-count");

  if (plData && plData.listId) {
    pillEl.textContent = `Aktif • Sıra: ${plData.currentIndex}. Video | Günde ${plData.dailyCount} Video`;
    pillEl.className = "playlist-pill active";
    removeBtn.classList.remove("hidden");
    urlInput.value = plData.url || `https://www.youtube.com/playlist?list=${plData.listId}`;
    startInput.value = plData.currentIndex || 1;
    countInput.value = plData.dailyCount || 2;
  } else {
    pillEl.textContent = "Kamp Bağlı Değil";
    pillEl.className = "playlist-pill empty";
    removeBtn.classList.add("hidden");
    urlInput.value = "";
    startInput.value = 1;
    countInput.value = 2;
  }
}

function renderTasks() {
  const listEl = document.getElementById("task-list");
  const emptyEl = document.getElementById("empty-state");
  const subjObj = SUBJECTS.find(s => s.id === activeSubject);

  document.getElementById("active-subject-title").textContent = subjObj ? subjObj.name : "";

  const filteredTasks = (appData.tasks || []).filter(t => t.subject === activeSubject);
  const subjTotalMins = filteredTasks.reduce((acc, t) => acc + Number(t.duration || 0), 0);
  document.getElementById("subject-subtotal").textContent = `Bu ders: ${formatMinutes(subjTotalMins)}`;

  listEl.innerHTML = "";

  if (filteredTasks.length === 0) {
    emptyEl.classList.remove("hidden");
    return;
  }
  emptyEl.classList.add("hidden");

  filteredTasks.forEach((task) => {
    const item = document.createElement("div");
    item.className = `task-item ${task.done ? "done" : ""}`;

    const ytHtml = task.youtubeUrl
      ? `<a href="${task.youtubeUrl}" target="_blank" rel="noopener noreferrer" class="yt-link-tag" onclick="event.stopPropagation()">▶ YouTube'da Aç</a>`
      : "";

    const autoTag = task.isAutoPlaylist
      ? `<span class="auto-camp-tag">Otomatik Kamp</span>`
      : "";

    item.innerHTML = `
      <div class="task-left">
        <div class="custom-checkbox">${task.done ? "✓" : ""}</div>
        <div class="task-content">
          <span class="task-title">${escapeHtml(task.title)}</span>
          <div class="task-meta-row">
            ${ytHtml}
            ${autoTag}
          </div>
        </div>
      </div>
      <div class="task-right">
        <span class="duration-pill">${task.duration} dk</span>
        <button class="btn-delete" title="Görevi Sil">🗑</button>
      </div>
    `;

    item.querySelector(".task-left").onclick = () => toggleTaskDone(task.id);
    item.querySelector(".btn-delete").onclick = () => deleteTask(task.id);

    listEl.appendChild(item);
  });
}

function renderGlobalStats() {
  const allTasks = appData.tasks || [];
  const plannedMins = allTasks.reduce((sum, t) => sum + Number(t.duration || 0), 0);
  const completedMins = allTasks.filter(t => t.done).reduce((sum, t) => sum + Number(t.duration || 0), 0);

  document.getElementById("current-date-label").textContent = formatReadableDate(getTurkeyDateString());
  document.getElementById("total-planned-time").textContent = formatMinutes(plannedMins);
  document.getElementById("total-completed-time").textContent = formatMinutes(completedMins);

  const percent = plannedMins > 0 ? Math.round((completedMins / plannedMins) * 100) : 0;
  document.getElementById("progress-percent").textContent = `%${percent}`;
  document.getElementById("progress-bar-fill").style.width = `${percent}%`;

  const decimalHours = (completedMins / 60).toFixed(2);
  document.getElementById("footer-completed-hours").textContent = `${decimalHours} saat (${formatMinutes(completedMins)})`;
}

function renderAll() {
  renderTabs();
  renderPlaylistCard();
  renderTasks();
  renderGlobalStats();
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str;
  return div.innerHTML;
}

// =========================================================================
// 7. GÖREV EKLEME, İŞARETLEME VE SİLME
// =========================================================================
function addTask(title, duration, youtubeUrl = null) {
  const newTask = {
    id: "task_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6),
    subject: activeSubject,
    title: title.trim(),
    duration: parseInt(duration, 10),
    youtubeUrl: youtubeUrl || null,
    isAutoPlaylist: false,
    done: false,
    createdAt: Date.now()
  };

  appData.tasks = [...(appData.tasks || []), newTask];
  saveData();
}

function toggleTaskDone(taskId) {
  appData.tasks = (appData.tasks || []).map(t =>
    t.id === taskId ? { ...t, done: !t.done } : t
  );
  saveData();
}

function deleteTask(taskId) {
  appData.tasks = (appData.tasks || []).filter(t => t.id !== taskId);
  saveData();
}

// =========================================================================
// 8. OLAY DİNLEYİCİLERİ (EVENT LISTENERS)
// =========================================================================
document.addEventListener("DOMContentLoaded", () => {
  const authOverlay = document.getElementById("auth-overlay");
  const appContainer = document.getElementById("app-container");
  const authForm = document.getElementById("auth-form");
  const authError = document.getElementById("auth-error");

  if (localStorage.getItem("yks_room_unlocked") === ROOM_SECRET_CODE) {
    authOverlay.classList.add("hidden");
    appContainer.classList.remove("hidden");
    initStorage();
  }

  authForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const entered = document.getElementById("room-code-input").value.trim();
    if (entered === ROOM_SECRET_CODE) {
      localStorage.setItem("yks_room_unlocked", entered);
      authOverlay.classList.add("hidden");
      appContainer.classList.remove("hidden");
      authError.classList.add("hidden");
      initStorage();
    } else {
      authError.classList.remove("hidden");
    }
  });

  document.getElementById("logout-btn").addEventListener("click", () => {
    localStorage.removeItem("yks_room_unlocked");
    location.reload();
  });

  // Oynatma Listesi (Playlist) Kamp Formu
  document.getElementById("playlist-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const rawUrl = document.getElementById("pl-url-input").value.trim();
    const startIdx = Math.max(1, parseInt(document.getElementById("pl-start-index").value, 10) || 1);
    const dailyCnt = Math.max(1, parseInt(document.getElementById("pl-daily-count").value, 10) || 2);

    const listId = extractPlaylistId(rawUrl);
    if (!listId) {
      const statusEl = document.getElementById("pl-status-msg");
      statusEl.textContent = "⚠️ Geçerli bir YouTube oynatma listesi (list=...) linki yapıştırın.";
      statusEl.classList.remove("hidden");
      return;
    }

    if (!appData.playlists) appData.playlists = {};
    appData.playlists[activeSubject] = {
      listId,
      url: rawUrl,
      currentIndex: startIdx,
      dailyCount: dailyCnt
    };

    await loadPlaylistBatchForSubject(activeSubject, listId, startIdx, dailyCnt, true);
  });

  document.getElementById("pl-remove-btn").addEventListener("click", () => {
    if (confirm("Bu dersin otomatik oynatma listesi kampı kaldırılsın mı?")) {
      if (appData.playlists) delete appData.playlists[activeSubject];
      appData.tasks = (appData.tasks || []).filter(t => !(t.subject === activeSubject && t.isAutoPlaylist));
      document.getElementById("pl-status-msg").classList.add("hidden");
      saveData();
    }
  });

  // Tekil Görev Formu
  const taskInput = document.getElementById("task-input");
  const taskDuration = document.getElementById("task-duration");

  taskInput.addEventListener("paste", () => {
    setTimeout(() => {
      if (extractYouTubeId(taskInput.value)) {
        fetchYouTubeMetadata(taskInput.value);
      }
    }, 100);
  });

  document.getElementById("fetch-yt-btn").addEventListener("click", () => {
    if (extractYouTubeId(taskInput.value)) {
      fetchYouTubeMetadata(taskInput.value);
    } else {
      const statusEl = document.getElementById("yt-status-msg");
      statusEl.textContent = "⚠️ Lütfen önce kutuya geçerli bir YouTube video linki yapıştırın.";
      statusEl.classList.remove("hidden");
    }
  });

  document.getElementById("add-task-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const rawText = taskInput.value.trim();
    const dur = taskDuration.value;
    if (!rawText || !dur) return;

    const videoId = extractYouTubeId(rawText);
    let finalTitle = rawText;
    let ytUrl = taskInput.dataset.ytUrl || null;

    if (videoId && !ytUrl) {
      ytUrl = `https://www.youtube.com/watch?v=${videoId}`;
      try {
        const res = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(ytUrl)}&format=json`);
        if (res.ok) {
          const data = await res.json();
          finalTitle = data.title;
        }
      } catch (err) {}
    }

    addTask(finalTitle, dur, ytUrl);

    taskInput.value = "";
    delete taskInput.dataset.ytUrl;
    taskDuration.value = "";
    document.getElementById("yt-status-msg").classList.add("hidden");
  });

  // Manuel Gün Bitirme & Sıradaki Videolara Geçiş
  document.getElementById("manual-reset-btn").addEventListener("click", () => {
    if (confirm("Bugün kapatılsın, tamamlanan süreler geçmişe kaydedilsin ve bağlı oynatma listelerinden sıradaki videolar yüklensin mi?")) {
      checkAndPerformMidnightReset(true);
    }
  });

  // Geçmiş Modalı
  const historyModal = document.getElementById("history-modal");
  document.getElementById("open-history-btn").addEventListener("click", () => {
    const historyList = document.getElementById("history-list");
    historyList.innerHTML = "";

    const records = appData.history || [];
    if (records.length === 0) {
      historyList.innerHTML = `<p style="color: var(--text-muted); text-align:center; padding: 20px;">Henüz tamamlanmış geçmiş gün kaydı bulunmuyor.</p>`;
    } else {
      records.forEach(rec => {
        const row = document.createElement("div");
        row.className = "history-row";
        row.innerHTML = `
          <div>
            <div class="history-date">${formatReadableDate(rec.date)}</div>
            <div style="font-size:12px; color:var(--text-secondary);">${rec.completedCount}/${rec.totalCount} görev tamamlandı</div>
          </div>
          <div class="history-stats">${formatMinutes(rec.completedMinutes)}</div>
        `;
        historyList.appendChild(row);
      });
    }
    historyModal.classList.remove("hidden");
  });

  document.getElementById("close-history-btn").addEventListener("click", () => {
    historyModal.classList.add("hidden");
  });

  updateCountdownTimer();
  setInterval(updateCountdownTimer, 1000);
});
