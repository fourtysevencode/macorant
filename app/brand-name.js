// Lobby branding and window title.
(() => {
  if (window.__aimBrandName) return;
  window.__aimBrandName = true;
  const name = "Macorant";

  function fix() {
    const title = document.title.replace(/open-aim/gi, name);
    if (document.title !== title) document.title = title;
    const brand = document.querySelector(".hall-topnav .hall-brand");
    if (!brand || brand.querySelector(".hall-brand-logo")) return;

    const logo = new Image();
    logo.className = "hall-brand-logo";
    logo.alt = "";
    logo.src = "/icon-aim-192.png";

    const label = document.createElement("span");
    label.className = "hall-brand-name";
    label.textContent = name;
    brand.append(logo, label);
  }

  fix();
  const title = document.querySelector("head > title");
  if (title) new MutationObserver(fix).observe(title, { childList: true, characterData: true, subtree: true });
  setInterval(fix, 1000);
})();
