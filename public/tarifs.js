/* tarifs.js — cartes des formules (page d'accueil et page de paiement). Prix et avantages : /api/tarifs. */
(function () {
  "use strict";
  var css = ".tarifs{display:grid;grid-template-columns:repeat(auto-fit,minmax(215px,1fr));gap:14px;align-items:start;text-align:left}"
    + ".tarif{background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:18px}"
    + ".tarif.on{border-color:var(--leaf);box-shadow:0 0 0 2px var(--leaf)}"
    + ".tarif h3{margin:0;font-size:1.05rem;color:var(--deep)}"
    + ".tarif .who{color:var(--soft);font-size:.88rem;margin:3px 0 12px}"
    + ".tarif .prix{font-family:var(--f-display,Georgia,serif);font-size:1.7rem;color:var(--deep);margin:0 0 12px;white-space:nowrap}"
    + ".tarif .prix small{font-family:inherit;font-size:.85rem;color:var(--soft)}"
    + ".tarif details{border-top:1px solid var(--line);margin-bottom:12px}"
    + ".tarif summary{cursor:pointer;font-weight:600;color:var(--leaf);padding:12px 0;min-height:44px;box-sizing:border-box}"
    + ".tarif ul{margin:0 0 6px;padding-left:18px;font-size:.92rem;color:var(--ink)}.tarif li{margin:6px 0}"
    + ".tarif .choix{display:block;width:100%;box-sizing:border-box;text-align:center;padding:12px;border-radius:11px;border:1px solid var(--leaf);background:var(--leaf);color:#fff;font:inherit;font-weight:700;text-decoration:none;cursor:pointer}"
    + ":root[data-theme=sombre] .tarif .choix{color:#0e1712}";
  var st = document.createElement("style"); st.textContent = css; document.head.appendChild(st);
  function esc(s) { var d = document.createElement("div"); d.textContent = s == null ? "" : s; return d.innerHTML; }
  // link(plan) donne l'adresse du bouton ; sans adresse, un bouton portant data-plan est créé.
  window.trvTarifs = function (el, plans, link, label) {
    el.classList.add("tarifs");
    el.innerHTML = plans.map(function (p) {
      var href = link ? link(p) : null, txt = esc(label ? label(p) : "Choisir");
      return '<article class="tarif" id="plan-' + esc(p.id) + '"><h3>' + esc(p.name) + '</h3><div class="who">' + esc(p.who) + '</div>'
        + '<p class="prix">' + (p.price ? esc(p.price.toLocaleString("fr-FR")) + ' <small>FCFA / mois</small>' : "Gratuit") + '</p>'
        + '<details><summary>Voir les avantages</summary><ul>' + p.benefits.map(function (b) { return "<li>" + esc(b) + "</li>"; }).join("") + '</ul></details>'
        + (href ? '<a class="choix" href="' + esc(href) + '">' + txt + '</a>' : '<button type="button" class="choix" data-plan="' + esc(p.id) + '">' + txt + '</button>') + '</article>';
    }).join("");
  };
})();
