/**
 * Bilingual support (zh / en) for the workbench. The chosen language is stored in
 * localStorage["sw_lang"] — the same key the pitch page uses — so both pages agree.
 * Switching reloads the page, which keeps every client-rendered label and chart consistent.
 */
export type Lang = "zh" | "en";

export const lang: Lang = (() => {
  try {
    return localStorage.getItem("sw_lang") === "en" ? "en" : "zh";
  } catch {
    return "zh";
  }
})();
export const isEn = lang === "en";

export const L = (zh: string, en: string) => (isEn ? en : zh);

const PLANET_BY_NAME_EN: Record<string, string> = {
  太阳: "Sun",
  水星: "Mercury",
  金星: "Venus",
  地球: "Earth",
  火星: "Mars",
  木星: "Jupiter",
  土星: "Saturn",
  天王星: "Uranus",
  海王星: "Neptune",
};
export const PLANET_KEY_EN: Record<string, string> = {
  sun: "Sun",
  mercury: "Mercury",
  venus: "Venus",
  earth: "Earth",
  mars: "Mars",
  jupiter: "Jupiter",
  saturn: "Saturn",
  uranus: "Uranus",
  neptune: "Neptune",
};
export const planetEn = (zhName: string) => PLANET_BY_NAME_EN[zhName] || zhName;

function applyStatic() {
  if (!isEn) return;
  document.querySelectorAll<HTMLElement>("[data-en]").forEach((e) => (e.textContent = e.dataset.en!));
  document.querySelectorAll<HTMLElement>("[data-en-title]").forEach((e) => (e.title = e.dataset.enTitle!));
  document.querySelectorAll<HTMLInputElement>("[data-en-ph]").forEach((e) => (e.placeholder = e.dataset.enPh!));
  document.querySelectorAll<HTMLElement>("[data-en-aria]").forEach((e) => e.setAttribute("aria-label", e.dataset.enAria!));
}

export function initI18n() {
  document.documentElement.lang = isEn ? "en" : "zh-CN";
  document.title = isEn ? "StarWarp · Workbench" : "StarWarp 星跃 · 工作台";
  applyStatic();
  const group = document.getElementById("lang");
  if (!group) return;
  group.querySelectorAll<HTMLButtonElement>("button").forEach((b) => {
    b.classList.toggle("on", b.dataset.lang === lang);
    b.addEventListener("click", () => {
      const next: Lang = b.dataset.lang === "en" ? "en" : "zh";
      try {
        localStorage.setItem("sw_lang", next);
      } catch {}
      if (next !== lang) location.reload();
    });
  });
}
