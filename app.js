// =========================================================================
// 1. AYARLAR & FIREBASE YAPILANDIRMASI
// =========================================================================
// Sadece ikinizin bileceği giriş şifresini buradan değiştirebilirsiniz:
const ROOM_SECRET_CODE = "Yazılım.01";

// Firebase Realtime Database bilgilerinizi oluşturduktan sonra buraya yapıştırın.
// Boş bırakırsanız uygulama otomatik olarak tarayıcı hafızasında (Local Mode) çalışır.
const firebaseConfig = {
  apiKey: "AIzaSyDTmlcM4dquRIwuGlCKvVRmlAnbOnMzLvI",
  authDomain: "mentorluk-874e0.firebaseapp.com",
  databaseURL: "https://mentorluk-874e0-default-rtdb.europe-west1.firebasedatabase.app",
  projectId: "mentorluk-874e0",
  storageBucket: "mentorluk-874e0.firebasestorage.app",
  messagingSenderId: "949921027194",
  appId: "1:949921027194:web:6b8620d383c721f8e297c3",
  measurementId: "G-65GB757VCF"
};

// Üst sekmede görünecek dersler (İstediğiniz gibi ekleyip çıkarabilirsiniz)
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
  history: []
};
let dbRef = null;
let isFirebaseConnected = false;

// =========================================================================
// 3. TÜRKİYE SAATİ (UTC+3) VE GECE 24.00 SIFIRLAMA MANTIĞI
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

function checkAndPerformMidnightReset(forceManual = false) {
  const todayStr = getTurkeyDateString();

  if (forceManual || (appData.lastResetDate && appData.lastResetDate !== todayStr)) {
    const completedTasks = (appData.tasks || []).filter(t => t.done);
    const totalCompletedMins = completedTasks.reduce((sum, t) => sum + Number(t.duration || 0), 0);
    const totalPlannedMins = (appData.tasks || []).reduce((sum, t) => sum + Number(t.duration || 0), 0);

    // Eğer önceki günden görev varsa geçmişe kaydet
    if ((appData.tasks || []).length > 0) {
      const historyEntry = {
        date: appData.lastResetDate || todayStr,
        completedMinutes: totalCompletedMins,
        plannedMinutes: totalPlannedMins,
        completedCount: completedTasks.length,
        totalCount: appData.tasks.length
      };
      appData.history = [historyEntry, ...(appData.history || [])].slice(0, 60);
    }

    // Ertesi gün için tikleri sıfırla (veya dilerseniz listeyi koruyup sadece tikleri kaldırır)
    // Burada kullanıcı "her gün program olacak... bittiğinde tıklayacak, 24.00'te sıfırlanacak" dediği için
    // ertesi gün temiz bir sayfa açılması adına görev listesini sıfırlıyoruz:
    appData.tasks = [];
    appData.lastResetDate = todayStr;
    saveData();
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
      // Oda koduna özel benzersiz yol
      const safeRoomPath = "rooms/" + btoa(ROOM_SECRET_CODE).replace(/[^a-zA-Z0-9]/g, "");
      dbRef = db.ref(safeRoomPath);

      dbRef.on("value", (snapshot) => {
        const val = snapshot.val();
        if (val) {
          appData = {
            lastResetDate: val.lastResetDate || getTurkeyDateString(),
            tasks: val.tasks ? Object.values(val.tasks) : [],
            history: val.history ? Object.values(val.history) : []
          };
        }
        isFirebaseConnected = true;
        statusPill.textContent = "● Canlı Senkronize";
        statusPill.className = "status-pill online";

        checkAndPerformMidnightReset(false);
        renderAll();
      });
      return;
    } catch (err) {
      console.error("Firebase bağlantı hatası:", err);
    }
  }

  // Firebase ayarlanmadıysa LocalStorage ile çalış
  const saved = localStorage.getItem("yks_program_data_v1");
  if (saved) {
    try {
      appData = JSON.parse(saved);
    } catch (e) {}
  }
  statusPill.textContent = "● Yerel Mod (Firebase Bekleniyor)";
  statusPill.className = "status-pill local";
  checkAndPerformMidnightReset(false);
  renderAll();
}

function saveData() {
  localStorage.setItem("yks_program_data_v1", JSON.stringify(appData));
  if (isFirebaseConnected && dbRef) {
    dbRef.set(appData);
  } else {
    renderAll();
  }
}

// =========================================================================
// 5. YOUTUBE BAŞLIK VE SÜRE ÇEKME (API ANAHTARSIZ)
// =========================================================================
function extractYouTubeId(text) {
  const regex = /(?:youtube\.com\/(?:[^\/]+\/.+\/|(?:v|e(?:mbed)?|shorts)\/|.*[?&]v=)|youtu\.be\/)([^"&?\/\s]{11})/i;
  const match = text.trim().match(regex);
  return match ? match[1] : null;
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

  // 1. Adım: Netlify Function üzerinden hem başlık hem süreyi çekmeyi dene
  try {
    const fnRes = await fetch(`/.netlify/functions/youtube-info?v=${videoId}`);
    if (fnRes.ok) {
      const fnData = await fnRes.json();
      if (fnData.title) title = fnData.title;
      if (fnData.durationMinutes) durationMinutes = fnData.durationMinutes;
    }
  } catch (e) {
    // Lokal çalışıyorsa veya Netlify Function henüz deploy edilmediyse yedek oEmbed'e geç
  }

  // 2. Adım: Başlık gelmediyse doğrudan YouTube oEmbed (API anahtarsız) ile başlığı çek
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

    const btn = document.createElement("button");
    btn.className = `tab-btn ${subj.id === activeSubject ? "active" : ""}`;
    btn.innerHTML = `
      <span>${subj.name}</span>
      ${subjTasks.length > 0 ? `<span class="tab-badge">${doneCount}/${subjTasks.length}</span>` : ""}
    `;
    btn.onclick = () => {
      activeSubject = subj.id;
      renderAll();
    };
    container.appendChild(btn);
  });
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

    item.innerHTML = `
      <div class="task-left">
        <div class="custom-checkbox">${task.done ? "✓" : ""}</div>
        <div class="task-content">
          <span class="task-title">${escapeHtml(task.title)}</span>
          ${ytHtml}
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

  // Daha önce giriş yapıldıysa kilidi aç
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

  // Görev formu gönderimi
  const taskInput = document.getElementById("task-input");
  const taskDuration = document.getElementById("task-duration");

  // Link yapıştırıldığında otomatik algıla
  taskInput.addEventListener("paste", (e) => {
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
      statusEl.textContent = "⚠️ Lütfen önce kutuya geçerli bir YouTube linki yapıştırın.";
      statusEl.classList.remove("hidden");
    }
  });

  document.getElementById("add-task-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const rawText = taskInput.value.trim();
    const dur = taskDuration.value;
    if (!rawText || !dur) return;

    // Kullanıcı direkt link yapıştırıp "YouTube Çek" demeden Enter'a bastıysa:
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

  // Manuel Sıfırlama Butonu
  document.getElementById("manual-reset-btn").addEventListener("click", () => {
    if (confirm("Bugünün tamamlanan saatleri geçmişe kaydedilip liste sıfırlansın mı?")) {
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

  // Geri sayım sayacını her saniye güncelle
  updateCountdownTimer();
  setInterval(updateCountdownTimer, 1000);
});
