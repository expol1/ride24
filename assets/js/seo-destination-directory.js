/* Public directory: baseline links are static HTML; new published pages are
   added from the current same-origin sitemap, without changing SEO publication. */
(() => {
  const language = document.documentElement.lang === "en" ? "en" : "pl";
  const list = document.getElementById("destination-results");
  const input = document.getElementById("destination-query");
  const empty = document.getElementById("destination-empty");
  if (!list || !input || !empty) return;
  const normalize = value => String(value).normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/ł/g,"l").replace(/Ł/g,"L").toLowerCase().trim();
  const filter = () => {
    const query = normalize(input.value);
    let shown = 0;
    for (const card of list.querySelectorAll(".country-card")) {
      let count = 0;
      const group = normalize(card.dataset.group || "");
      for (const li of card.querySelectorAll("li")) {
        li.hidden = !!query && !normalize(group+" "+li.textContent).includes(query);
        if (!li.hidden) count++;
      }
      card.hidden = count === 0;
      shown += count;
    }
    empty.hidden = shown > 0;
  };
  input.addEventListener("input",filter);
  const pattern = language === "pl" ? /^\/seo\/wynajem-samochodu-[a-z0-9-]+$/ : /^\/seo\/car-rental-[a-z0-9-]+$/;
  const label = path => path.replace(/^\/seo\/(?:wynajem-samochodu|car-rental)-/,"").split("-").filter(Boolean).map(word => word[0].toUpperCase()+word.slice(1)).join(" ");
  async function reconcile() {
    try {
      const response = await fetch("/sitemap.xml",{cache:"no-cache",credentials:"same-origin"});
      if (!response.ok) return;
      const xml = new DOMParser().parseFromString(await response.text(),"application/xml");
      if (xml.querySelector("parsererror")) return;
      const paths = new Set();
      for (const loc of xml.getElementsByTagNameNS("*","loc")) {
        try {
          const url = new URL(loc.textContent.trim());
          if (url.origin === "https://ride24.pl" && !url.search && !url.hash && pattern.test(url.pathname)) paths.add(url.pathname);
        } catch { /* malformed URL */ }
      }
      if (!paths.size) return;
      const existing = new Set();
      for (const link of list.querySelectorAll("li a")) {
        const path = link.getAttribute("href");
        if (!paths.has(path)) link.closest("li").remove();
        else existing.add(path);
      }
      const newPaths = [...paths].filter(path => !existing.has(path)).sort();
      if (newPaths.length) {
        const card = document.createElement("section"); card.className="country-card";
        card.dataset.group = language === "pl" ? "Nowe kierunki" : "New destinations";
        const heading = document.createElement("h2"); heading.textContent=card.dataset.group; card.append(heading);
        const ul = document.createElement("ul");
        for (const path of newPaths) {
          const a = document.createElement("a"); a.href=path; a.textContent=label(path);
          const li=document.createElement("li"); li.append(a); ul.append(li);
        }
        card.append(ul); list.append(card);
      }
      filter();
    } catch { /* The full static catalog remains available if sitemap cannot load. */ }
  }
  reconcile();
})();
