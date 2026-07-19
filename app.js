const state = {
  books: [],
  activeLevel: "all",
  activeBook: null,
  activeTab: "read",
  mobileView: "library",
  selectedText: "",
  selectedWordIds: new Set(),
  fontSize: Number(localStorage.getItem("reader.fontSize") || 20),
  favorites: JSON.parse(localStorage.getItem("reader.favorites") || "[]"),
  translations: JSON.parse(localStorage.getItem("reader.translations") || "{}"),
  progress: JSON.parse(localStorage.getItem("reader.progress") || "{}"),
};

const els = {
  appShell: document.querySelector("#appShell"),
  libraryMeta: document.querySelector("#libraryMeta"),
  searchInput: document.querySelector("#searchInput"),
  levelFilter: document.querySelector("#levelFilter"),
  bookList: document.querySelector("#bookList"),
  bookLevel: document.querySelector("#bookLevel"),
  bookTitle: document.querySelector("#bookTitle"),
  emptyState: document.querySelector("#emptyState"),
  readerText: document.querySelector("#readerText"),
  exerciseText: document.querySelector("#exerciseText"),
  wordPanel: document.querySelector("#wordPanel"),
  selectionMenu: document.querySelector("#selectionMenu"),
  selectionPreview: document.querySelector("#selectionPreview"),
  translateBtn: document.querySelector("#translateBtn"),
  saveWordBtn: document.querySelector("#saveWordBtn"),
  progressBar: document.querySelector("#progressBar"),
  progressText: document.querySelector("#progressText"),
  statPages: document.querySelector("#statPages"),
  statStory: document.querySelector("#statStory"),
  statExercise: document.querySelector("#statExercise"),
  statWords: document.querySelector("#statWords"),
  cacheMeta: document.querySelector("#cacheMeta"),
  toast: document.querySelector("#toast"),
  decreaseFont: document.querySelector("#decreaseFont"),
  increaseFont: document.querySelector("#increaseFont"),
  themeToggle: document.querySelector("#themeToggle"),
  mobileBottomNav: document.querySelector("#mobileBottomNav"),
  mobileReaderControls: document.querySelector("#mobileReaderControls"),
  mobileProgressBar: document.querySelector("#mobileProgressBar"),
  mobileThemeLabel: document.querySelector("#mobileThemeLabel"),
  mobilePrev: document.querySelector("#mobilePrev"),
  mobileNext: document.querySelector("#mobileNext"),
};

document.documentElement.style.setProperty("--reader-size", `${state.fontSize}px`);

async function loadLibrary() {
  const manifest = await fetchJson("/data/processed/manifest.json");
  state.books = manifest.books
    .map((book) => ({
      id: book.id,
      title: book.title,
      level: book.level,
      pageCount: book.pageCount,
      storyPages: book.storyPages,
      exercisePages: book.exercisePages,
      json: `/data/processed/${book.id}.json`,
    }))
    .sort((a, b) => a.level - b.level || a.title.localeCompare(b.title, "zh-CN"));

  els.libraryMeta.textContent = `${state.books.length} 本已导入`;
  renderLevelFilter();
  renderBookList();

  const lastBookId = localStorage.getItem("reader.lastBookId");
  if (lastBookId && !isMobile() && state.books.some((book) => book.id === lastBookId)) {
    await openBook(lastBookId);
  }
  updateMobileShell();
}

async function fetchJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Cannot load ${url}`);
  return response.json();
}

function renderLevelFilter() {
  const levels = [...new Set(state.books.map((book) => book.level))].sort((a, b) => a - b);
  const chips = [{ label: "全部", value: "all" }, ...levels.map((level) => ({ label: `${level} 级`, value: String(level) }))];
  els.levelFilter.innerHTML = chips
    .map(
      (chip) =>
        `<button class="chip ${state.activeLevel === chip.value ? "is-active" : ""}" data-level="${chip.value}">${chip.label}</button>`,
    )
    .join("");
}

function renderBookList() {
  const query = els.searchInput.value.trim().toLowerCase();
  const books = state.books.filter((book) => {
    const levelMatch = state.activeLevel === "all" || String(book.level) === state.activeLevel;
    const textMatch = !query || `${book.title} ${book.level}级`.toLowerCase().includes(query);
    return levelMatch && textMatch;
  });

  els.bookList.innerHTML = books
    .map((book) => {
      const favoriteCount = getBookFavorites(book.id).length;
      const progress = state.progress[book.id]?.percent || 0;
      return `
        <button class="book-item ${state.activeBook?.id === book.id ? "is-active" : ""}" data-book-id="${book.id}" data-level-label="${book.level}级">
          <strong>${escapeHtml(book.title)}</strong>
          <span>${book.level} 级 · ${book.pageCount || "-"} 页 · 收藏 ${favoriteCount} · ${Math.round(progress)}%</span>
        </button>
      `;
    })
    .join("");
}

async function openBook(bookId) {
  const meta = state.books.find((book) => book.id === bookId);
  if (!meta) return;
  const data = await fetchJson(meta.json);
  state.activeBook = {
    ...meta,
    data,
  };
  state.selectedText = "";
  state.selectedWordIds.clear();
  state.mobileView = "reader";
  if (isMobile() && !["read", "study"].includes(state.activeTab)) {
    state.activeTab = "read";
  }
  localStorage.setItem("reader.lastBookId", bookId);
  els.bookLevel.textContent = `${meta.level} 级`;
  els.bookTitle.textContent = meta.title;
  renderBookList();
  renderActiveTab();
  updateStats();
  updateMobileShell();
}

function renderActiveTab() {
  document.querySelectorAll(".tab").forEach((tab) => {
    tab.classList.toggle("is-active", tab.dataset.tab === state.activeTab);
  });

  const hasBook = Boolean(state.activeBook);
  els.emptyState.hidden = hasBook;
  els.readerText.hidden = !hasBook || !["read", "study"].includes(state.activeTab);
  els.exerciseText.hidden = !hasBook || state.activeTab !== "exercise";
  els.wordPanel.hidden = !hasBook || state.activeTab !== "words";

  if (!hasBook) return;
  if (state.activeTab === "read" || state.activeTab === "study") renderReader();
  if (state.activeTab === "exercise") renderExercises();
  if (state.activeTab === "words") renderWords();
  updateMobileShell();
}

function renderReader() {
  const text = getStoryText(state.activeBook);
  const paragraphs = splitParagraphs(text);
  const content =
    state.activeTab === "study"
      ? paragraphs.map((para, index) => `<p class="para">${wrapWords(para, index)}</p>`).join("")
      : paragraphs.map((para) => `<p class="para">${escapeHtml(para)}</p>`).join("");

  els.readerText.classList.toggle("study-mode", state.activeTab === "study");
  els.readerText.innerHTML = renderTranslationBox() + content;
  restoreScroll();
}

function renderTranslationBox() {
  if (!state.selectedText || !state.activeBook) return "";
  const key = getTranslationKey(state.selectedText);
  const cached = state.translations[key];
  if (!cached) return "";
  return `
    <div class="translation-box">
      <strong>${escapeHtml(state.selectedText)}</strong>
      <p>${escapeHtml(cached.meaning)}</p>
    </div>
  `;
}

function renderExercises() {
  const text = getExerciseText(state.activeBook);
  if (!text.trim()) {
    els.exerciseText.innerHTML = `<div class="empty-state"><h3>这本暂时没有练习题</h3><p>后续可以用 AI 根据正文生成自测题。</p></div>`;
    return;
  }
  const blocks = text
    .replace(/\s+(ACTIVITIES|Chapter\s+\d+|Before Reading|After Reading|While Reading)/g, "\n\n$1")
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean);
  els.exerciseText.innerHTML = blocks
    .map((block, index) => {
      const lines = block.split(/(?=\s\d+[\).]\s)/).map((line) => line.trim()).filter(Boolean);
      const title = lines.length > 1 ? lines.shift() : `练习 ${index + 1}`;
      return `
        <section class="exercise-block">
          <h3>${escapeHtml(title)}</h3>
          ${lines.map((line) => `<p>${escapeHtml(line)}</p>`).join("")}
          <button data-explain="${index}">生成解析</button>
        </section>
      `;
    })
    .join("");
}

function renderWords() {
  const words = getBookFavorites(state.activeBook.id);
  if (!words.length) {
    els.wordPanel.innerHTML = `<div class="empty-state"><h3>还没有收藏</h3><p>在精读模式里选中单词或短语后收藏。</p></div>`;
    return;
  }

  els.wordPanel.innerHTML = words
    .map(
      (word) => `
        <div class="word-row">
          <div>
            <h3>${escapeHtml(word.text)}</h3>
            <p>${escapeHtml(word.meaning || "还没有翻译")}</p>
            <p>${escapeHtml(word.context || "")}</p>
          </div>
          <div class="word-actions">
            <button data-toggle-mastered="${word.id}">${word.mastered ? "已掌握" : "未掌握"}</button>
            <button data-remove-word="${word.id}">删除</button>
          </div>
        </div>
      `,
    )
    .join("");
}

function splitParagraphs(text) {
  return text
    .replace(/\s+(?=(?:Chapter\s+\d+|\d+\s+[A-Z]))/g, "\n\n")
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter(Boolean)
    .flatMap(splitLongParagraph);
}

function splitLongParagraph(text) {
  if (text.length <= 520) return [text];

  const sentences = text.match(/[^.!?]+[.!?]+["']?|[^.!?]+$/g) || [text];
  const paragraphs = [];
  let current = "";

  for (const sentence of sentences) {
    const next = `${current}${current ? " " : ""}${sentence.trim()}`.trim();
    if (current && next.length > 380) {
      paragraphs.push(current);
      current = sentence.trim();
    } else {
      current = next;
    }
  }

  if (current) paragraphs.push(current);
  return paragraphs;
}

function wrapWords(text, paragraphIndex) {
  const pattern = /[A-Za-z][A-Za-z'-]*/g;
  let html = "";
  let lastIndex = 0;
  let wordIndex = 0;

  for (const match of text.matchAll(pattern)) {
    const word = match[0];
    const wordId = `${paragraphIndex}:${wordIndex}`;
    html += escapeHtml(text.slice(lastIndex, match.index));
    html += `<span class="word ${state.selectedWordIds.has(wordId) ? "is-selected" : ""}" data-word="${escapeHtml(word)}" data-word-id="${wordId}" role="button" tabindex="0">${escapeHtml(word)}</span>`;
    lastIndex = match.index + word.length;
    wordIndex += 1;
  }

  return html + escapeHtml(text.slice(lastIndex));
}

function updateStats() {
  if (!state.activeBook) return;
  const book = state.activeBook;
  const storyChars = getStoryText(book).length;
  const exerciseChars = getExerciseText(book).length;
  const favorites = getBookFavorites(book.id);
  const cachedCount = Object.keys(state.translations).filter((key) => key.startsWith(`${book.id}:`)).length;

  els.statPages.textContent = book.pageCount || "-";
  els.statStory.textContent = `${Math.round(storyChars / 1000)}k 字符`;
  els.statExercise.textContent = exerciseChars ? `${Math.round(exerciseChars / 1000)}k 字符` : "无";
  els.statWords.textContent = String(favorites.length);
  els.cacheMeta.textContent = `${cachedCount} 条已缓存`;

  const percent = state.progress[book.id]?.percent || 0;
  els.progressBar.style.width = `${percent}%`;
  if (els.mobileProgressBar) els.mobileProgressBar.style.width = `${percent}%`;
  els.progressText.textContent = percent ? `读到 ${Math.round(percent)}%` : "还没有开始";
}

function isMobile() {
  return window.matchMedia("(max-width: 760px)").matches;
}

function updateMobileShell() {
  const readingTool = isMobile() && state.activeBook && ["read", "study"].includes(state.activeTab) && state.mobileView === "reader";
  document.body.classList.toggle("mobile-library", isMobile() && state.mobileView === "library");
  document.body.classList.toggle("mobile-reader", isMobile() && state.mobileView !== "library");
  document.body.classList.toggle("mobile-reading-tool", readingTool);

  if (els.mobileReaderControls) els.mobileReaderControls.hidden = !readingTool;
  if (els.mobileBottomNav) {
    els.mobileBottomNav.hidden = readingTool;
    els.mobileBottomNav.querySelectorAll("[data-mobile-dest]").forEach((button) => {
      const dest = button.dataset.mobileDest;
      const active =
        (dest === "library" && state.mobileView === "library") ||
        (dest === "read" && state.mobileView === "reader" && ["read", "study"].includes(state.activeTab)) ||
        (dest === "exercise" && state.activeTab === "exercise") ||
        (dest === "words" && state.activeTab === "words");
      button.classList.toggle("is-active", active);
    });
  }
  if (els.mobileThemeLabel) {
    els.mobileThemeLabel.textContent = document.documentElement.classList.contains("dark") ? "日间" : "夜间";
  }
}

function setMobileDestination(destination) {
  if (destination === "library") {
    state.mobileView = "library";
  } else {
    if (!state.activeBook) {
      showToast("先选一本书");
      state.mobileView = "library";
    } else {
      state.mobileView = "reader";
      if (destination === "read") state.activeTab = "read";
      if (destination === "exercise") state.activeTab = "exercise";
      if (destination === "words") state.activeTab = "words";
    }
  }
  els.selectionMenu.hidden = true;
  clearWordSelection();
  renderActiveTab();
  updateMobileShell();
  window.scrollTo({ top: 0 });
}

function getBookFavorites(bookId) {
  return state.favorites.filter((word) => word.bookId === bookId);
}

function getTranslationKey(text) {
  return `${state.activeBook.id}:${normalizeSelection(text)}`;
}

function normalizeSelection(text) {
  return text.trim().replace(/\s+/g, " ").toLowerCase();
}

function saveLocal(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

async function translateSelectedText() {
  if (!state.activeBook || !state.selectedText) return;
  const key = getTranslationKey(state.selectedText);
  if (state.translations[key]) {
    showToast("已从缓存读取翻译");
    renderActiveTab();
    updateStats();
    return;
  }

  showToast("正在翻译...");
  const response = await fetch("/api/translate", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      selection: state.selectedText,
      context: getStoryText(state.activeBook),
      bookTitle: state.activeBook.title,
    }),
  });
  const data = await response.json();
  if (!response.ok) {
    showToast(data.error || "翻译失败");
    return;
  }
  state.translations[key] = {
    meaning: data.meaning,
    source: data.source,
    createdAt: new Date().toISOString(),
  };
  saveLocal("reader.translations", state.translations);
  showToast(data.source === "mock" ? "已生成占位翻译" : "翻译完成");
  renderActiveTab();
  updateStats();
}

function saveSelectedWord() {
  if (!state.activeBook || !state.selectedText) return;
  const normalized = normalizeSelection(state.selectedText);
  const exists = state.favorites.some((word) => word.bookId === state.activeBook.id && normalizeSelection(word.text) === normalized);
  if (exists) {
    showToast("已经收藏过了");
    return;
  }

  const cached = state.translations[getTranslationKey(state.selectedText)];
  state.favorites.unshift({
    id: crypto.randomUUID(),
    bookId: state.activeBook.id,
    bookTitle: state.activeBook.title,
    text: state.selectedText,
    meaning: cached?.meaning || "",
    context: getSelectionContext(),
    mastered: false,
    createdAt: new Date().toISOString(),
  });
  saveLocal("reader.favorites", state.favorites);
  showToast("已收藏");
  updateStats();
  renderBookList();
}

function getSelectionContext() {
  if (!state.activeBook || !state.selectedText) return "";
  const text = getStoryText(state.activeBook);
  const index = text.toLowerCase().indexOf(state.selectedText.toLowerCase());
  if (index < 0) return "";
  return text.slice(Math.max(0, index - 80), index + state.selectedText.length + 80).replace(/\s+/g, " ").trim();
}

function updateSelectionMenu() {
  const selection = window.getSelection();
  const text = selection?.toString().trim().replace(/\s+/g, " ") || "";
  if (!text || !state.activeBook || !["read", "study"].includes(state.activeTab)) {
    els.selectionMenu.hidden = true;
    return;
  }

  const range = selection.getRangeAt(0);
  const rect = range.getBoundingClientRect();
  state.selectedText = text.slice(0, 240);
  clearWordSelection();
  els.selectionPreview.textContent = state.selectedText;
  els.selectionMenu.hidden = false;
  els.selectionMenu.style.left = `${Math.min(window.innerWidth - 372, Math.max(12, rect.left))}px`;
  els.selectionMenu.style.top = `${Math.min(window.innerHeight - 140, Math.max(12, rect.bottom + 10))}px`;
}

function toggleWordSelection(element) {
  if (!element || !state.activeBook || state.activeTab !== "study") return;
  const wordId = element.dataset.wordId;
  if (!wordId) return;

  if (state.selectedWordIds.has(wordId)) {
    state.selectedWordIds.delete(wordId);
  } else {
    state.selectedWordIds.add(wordId);
  }

  updateWordSelectionMenu(element);
}

function updateWordSelectionMenu(anchorElement) {
  const selectedWords = [];
  els.readerText.querySelectorAll(".word").forEach((word) => {
    const selected = state.selectedWordIds.has(word.dataset.wordId);
    word.classList.toggle("is-selected", selected);
    if (selected) selectedWords.push(word.dataset.word || word.textContent);
  });

  state.selectedText = selectedWords.join(" ").slice(0, 240);
  if (!state.selectedText) {
    els.selectionMenu.hidden = true;
    return;
  }

  els.selectionPreview.textContent = state.selectedText;
  els.selectionMenu.hidden = false;

  const rect = anchorElement.getBoundingClientRect();
  const menuWidth = Math.min(360, window.innerWidth - 24);
  els.selectionMenu.style.left = `${Math.min(window.innerWidth - menuWidth - 12, Math.max(12, rect.left))}px`;
  els.selectionMenu.style.top = `${Math.min(window.innerHeight - 140, Math.max(12, rect.bottom + 8))}px`;
}

function clearWordSelection() {
  state.selectedWordIds.clear();
  els.readerText.querySelectorAll(".word.is-selected").forEach((word) => word.classList.remove("is-selected"));
}

function updateProgress() {
  if (!state.activeBook || !["read", "study"].includes(state.activeTab)) return;
  const doc = document.documentElement;
  const scrollTop = doc.scrollTop || document.body.scrollTop;
  const scrollMax = Math.max(1, doc.scrollHeight - doc.clientHeight);
  const percent = Math.min(100, Math.max(0, (scrollTop / scrollMax) * 100));
  state.progress[state.activeBook.id] = { percent, updatedAt: new Date().toISOString() };
  saveLocal("reader.progress", state.progress);
  updateStats();
}

function restoreScroll() {
  requestAnimationFrame(() => {
    const progress = state.progress[state.activeBook.id]?.percent || 0;
    if (!progress) return;
    const doc = document.documentElement;
    const scrollMax = Math.max(0, doc.scrollHeight - doc.clientHeight);
    window.scrollTo({ top: (scrollMax * progress) / 100 });
  });
}

function showToast(message) {
  els.toast.textContent = message;
  els.toast.hidden = false;
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => {
    els.toast.hidden = true;
  }, 2600);
}

function escapeHtml(value) {
  return String(value || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function getStoryText(book) {
  return book?.data?.sections?.aiRepaired?.storyText || book?.data?.sections?.storyText || "";
}

function getExerciseText(book) {
  return book?.data?.sections?.aiRepaired?.exerciseText || book?.data?.sections?.exerciseText || "";
}

els.levelFilter.addEventListener("click", (event) => {
  const button = event.target.closest("[data-level]");
  if (!button) return;
  state.activeLevel = button.dataset.level;
  renderLevelFilter();
  renderBookList();
});

els.bookList.addEventListener("click", (event) => {
  const button = event.target.closest("[data-book-id]");
  if (button) openBook(button.dataset.bookId);
});

els.searchInput.addEventListener("input", renderBookList);

document.querySelector(".tabs").addEventListener("click", (event) => {
  const button = event.target.closest("[data-tab]");
  if (!button) return;
  state.activeTab = button.dataset.tab;
  els.selectionMenu.hidden = true;
  clearWordSelection();
  renderActiveTab();
});

document.addEventListener("selectionchange", () => {
  clearTimeout(updateSelectionMenu.timer);
  updateSelectionMenu.timer = setTimeout(updateSelectionMenu, 120);
});

document.addEventListener("click", (event) => {
  if (!event.target.closest("#selectionMenu") && !event.target.closest(".reader-text .word")) {
    const selected = window.getSelection()?.toString().trim();
    if (!selected) els.selectionMenu.hidden = true;
  }
});

els.readerText.addEventListener("click", (event) => {
  const word = event.target.closest(".word");
  if (!word || state.activeTab !== "study") return;
  if (window.getSelection()?.toString().trim()) return;
  event.preventDefault();
  event.stopPropagation();
  toggleWordSelection(word);
});

els.readerText.addEventListener("keydown", (event) => {
  if (!["Enter", " "].includes(event.key)) return;
  const word = event.target.closest(".word");
  if (!word || state.activeTab !== "study") return;
  event.preventDefault();
  toggleWordSelection(word);
});

els.translateBtn.addEventListener("click", translateSelectedText);
els.saveWordBtn.addEventListener("click", saveSelectedWord);

els.decreaseFont.addEventListener("click", () => {
  state.fontSize = Math.max(16, state.fontSize - 1);
  localStorage.setItem("reader.fontSize", String(state.fontSize));
  document.documentElement.style.setProperty("--reader-size", `${state.fontSize}px`);
});

els.increaseFont.addEventListener("click", () => {
  state.fontSize = Math.min(28, state.fontSize + 1);
  localStorage.setItem("reader.fontSize", String(state.fontSize));
  document.documentElement.style.setProperty("--reader-size", `${state.fontSize}px`);
});

els.themeToggle.addEventListener("click", () => {
  document.documentElement.classList.toggle("dark");
  localStorage.setItem("reader.theme", document.documentElement.classList.contains("dark") ? "dark" : "light");
  updateMobileShell();
});

els.mobileBottomNav?.addEventListener("click", (event) => {
  const button = event.target.closest("[data-mobile-dest]");
  if (!button) return;
  setMobileDestination(button.dataset.mobileDest);
});

els.mobileReaderControls?.addEventListener("click", (event) => {
  const tool = event.target.closest("[data-mobile-tool]")?.dataset.mobileTool;
  if (!tool) return;
  if (tool === "catalog") {
    setMobileDestination("library");
  }
  if (tool === "theme") {
    document.documentElement.classList.toggle("dark");
    localStorage.setItem("reader.theme", document.documentElement.classList.contains("dark") ? "dark" : "light");
    updateMobileShell();
  }
  if (tool === "settings") {
    state.fontSize = state.fontSize >= 24 ? 19 : state.fontSize + 1;
    localStorage.setItem("reader.fontSize", String(state.fontSize));
    document.documentElement.style.setProperty("--reader-size", `${state.fontSize}px`);
    showToast(`字号 ${state.fontSize}`);
  }
  if (tool === "more") {
    state.activeTab = state.activeTab === "study" ? "read" : "study";
    renderActiveTab();
    showToast(state.activeTab === "study" ? "精读模式" : "阅读模式");
  }
});

els.mobilePrev?.addEventListener("click", () => {
  window.scrollBy({ top: -Math.round(window.innerHeight * 0.82), behavior: "smooth" });
});

els.mobileNext?.addEventListener("click", () => {
  window.scrollBy({ top: Math.round(window.innerHeight * 0.82), behavior: "smooth" });
});

document.querySelector(".topbar")?.addEventListener("click", (event) => {
  if (!isMobile() || event.clientX > 70) return;
  setMobileDestination("library");
});

els.wordPanel.addEventListener("click", (event) => {
  const toggle = event.target.closest("[data-toggle-mastered]");
  const remove = event.target.closest("[data-remove-word]");
  if (toggle) {
    const item = state.favorites.find((word) => word.id === toggle.dataset.toggleMastered);
    if (item) item.mastered = !item.mastered;
    saveLocal("reader.favorites", state.favorites);
    renderWords();
  }
  if (remove) {
    state.favorites = state.favorites.filter((word) => word.id !== remove.dataset.removeWord);
    saveLocal("reader.favorites", state.favorites);
    renderWords();
    updateStats();
    renderBookList();
  }
});

els.exerciseText.addEventListener("click", (event) => {
  const button = event.target.closest("[data-explain]");
  if (!button) return;
  showToast("解析接口后面接 AI；题目展示已经可用");
});

window.addEventListener("scroll", () => {
  clearTimeout(updateProgress.timer);
  updateProgress.timer = setTimeout(updateProgress, 250);
});

if (localStorage.getItem("reader.theme") === "dark") {
  document.documentElement.classList.add("dark");
}

window.addEventListener("resize", updateMobileShell);

loadLibrary().catch((error) => {
  els.libraryMeta.textContent = "读取失败";
  showToast(error.message);
});
