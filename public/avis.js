/* avis.js — petit questionnaire « Votre avis sur Terravive » (v9.4).
 * Apparaît une fois que l'utilisateur utilise Terravive depuis quelques jours (le serveur décide : /api/feedback/due),
 * puis au plus une fois par mois. « Plus tard » le repousse de 3 jours. 30 secondes, 4 questions, tout est facultatif. */
(function () {
  "use strict";
  if (window.__trvAvis) return; window.__trvAvis = true;
  var LATER_KEY = "trv-avis-later";
  try { var later = Number(localStorage.getItem(LATER_KEY) || 0); if (later && Date.now() < later) return; } catch (e) {}

  var css = ".trv-avis-bg{position:fixed;inset:0;background:rgba(10,25,15,.45);z-index:9998;display:flex;align-items:flex-end;justify-content:center;padding:12px}"
    + "@media(min-width:640px){.trv-avis-bg{align-items:center}}"
    + ".trv-avis{background:var(--surface,#fff);color:var(--ink,#16261c);border-radius:18px;max-width:440px;width:100%;padding:20px 20px 16px;box-shadow:0 18px 50px rgba(0,0,0,.25);font:15px/1.45 system-ui,'Segoe UI',Arial,sans-serif;max-height:92vh;overflow:auto}"
    + ".trv-avis h2{margin:0 0 4px;font:700 20px Georgia,'Times New Roman',serif;color:var(--deep,#174D2B)}"
    + ".trv-avis .q{margin:14px 0 6px;font-weight:700}"
    + ".trv-avis .ch{display:flex;flex-wrap:wrap;gap:6px}"
    + ".trv-avis .ch button{border:1px solid var(--line,#dce6da);background:var(--surface2,#f3f7f2);color:inherit;border-radius:999px;padding:8px 13px;font:inherit;font-size:14px;cursor:pointer}"
    + ".trv-avis .ch button[aria-pressed=true]{background:var(--leaf,#2E7D46);border-color:var(--leaf,#2E7D46);color:#fff}"
    + ".trv-avis textarea{width:100%;min-height:64px;border:1px solid var(--line,#dce6da);border-radius:10px;padding:8px 10px;font:inherit;background:var(--surface,#fff);color:inherit;box-sizing:border-box}"
    + ".trv-avis .act{display:flex;gap:8px;justify-content:flex-end;margin-top:14px}"
    + ".trv-avis .act button{border-radius:10px;padding:10px 16px;font:inherit;font-weight:700;cursor:pointer;border:1px solid var(--line,#dce6da);background:transparent;color:inherit}"
    + ".trv-avis .act .ok{background:var(--leaf,#2E7D46);border-color:var(--leaf,#2E7D46);color:#fff}"
    + ".trv-avis .msg{min-height:1.2em;font-size:13px;color:var(--soft,#5b6b61);margin-top:8px}";

  function el(tag, attrs, html) { var e = document.createElement(tag); for (var k in (attrs || {})) e.setAttribute(k, attrs[k]); if (html != null) e.innerHTML = html; return e; }
  function choices(name, opts) {
    var wrap = el("div", { "class": "ch", role: "group", "data-q": name });
    opts.forEach(function (o) {
      var b = el("button", { type: "button", "aria-pressed": "false", "data-v": String(o[0]) }); b.textContent = o[1];
      b.onclick = function () { wrap.querySelectorAll("button").forEach(function (x) { x.setAttribute("aria-pressed", x === b && x.getAttribute("aria-pressed") !== "true" ? "true" : "false"); }); };
      wrap.appendChild(b);
    });
    return wrap;
  }
  function val(box, name) { var b = box.querySelector('[data-q="' + name + '"] button[aria-pressed="true"]'); return b ? b.getAttribute("data-v") : null; }

  function show() {
    var st = el("style"); st.textContent = css; document.head.appendChild(st);
    var bg = el("div", { "class": "trv-avis-bg" });
    var box = el("div", { "class": "trv-avis", role: "dialog", "aria-modal": "true", "aria-labelledby": "trvAvisT" });
    box.appendChild(el("h2", { id: "trvAvisT" }, "Votre avis sur Terravive"));
    box.appendChild(el("div", { "class": "msg", style: "margin:0" }, "30 secondes, tout est facultatif. Vos réponses nous aident à améliorer l'application."));
    box.appendChild(el("div", { "class": "q" }, "Terravive est-il facile à utiliser ?"));
    box.appendChild(choices("ease", [["facile", "😀 Facile"], ["moyen", "😐 Moyen"], ["difficile", "😟 Difficile"]]));
    box.appendChild(el("div", { "class": "q" }, "Est-ce que Terravive vous aide dans votre travail ?"));
    box.appendChild(choices("useful", [[1, "1 — Pas du tout"], [2, "2"], [3, "3"], [4, "4"], [5, "5 — Beaucoup"]]));
    box.appendChild(el("div", { "class": "q" }, "Combien seriez-vous prêt à payer par mois ?"));
    box.appendChild(choices("price", [["gratuit", "Rien, gratuit seulement"], ["moins_1000", "Moins de 1 000 FCFA"], ["1000_3000", "1 000 à 3 000 FCFA"], ["plus_3000", "Plus de 3 000 FCFA"]]));
    box.appendChild(el("div", { "class": "q" }, "Qu'est-ce qui vous gêne, ou que voudriez-vous en plus ?"));
    var ta = el("textarea", { maxlength: "1000", placeholder: "Facultatif" }); box.appendChild(ta);
    var msg = el("div", { "class": "msg", "aria-live": "polite" }); box.appendChild(msg);
    var act = el("div", { "class": "act" });
    var later = el("button", { type: "button" }); later.textContent = "Plus tard";
    var send = el("button", { type: "button", "class": "ok" }); send.textContent = "Envoyer";
    act.appendChild(later); act.appendChild(send); box.appendChild(act);
    bg.appendChild(box); document.body.appendChild(bg);
    function close() { bg.remove(); }
    later.onclick = function () { try { localStorage.setItem(LATER_KEY, String(Date.now() + 3 * 86400000)); } catch (e) {} close(); };
    bg.addEventListener("click", function (e) { if (e.target === bg) later.onclick(); });
    document.addEventListener("keydown", function esc(e) { if (e.key === "Escape" && document.body.contains(bg)) { later.onclick(); document.removeEventListener("keydown", esc); } });
    send.onclick = function () {
      var u = val(box, "useful");
      var body = { ease: val(box, "ease"), useful: u ? Number(u) : null, price: val(box, "price"), comment: ta.value.trim(), page: location.pathname.slice(1, 40) };
      if (!body.ease && !body.useful && !body.price && !body.comment) { msg.textContent = "Choisissez au moins une réponse, ou cliquez « Plus tard »."; return; }
      send.disabled = true; msg.textContent = "Envoi…";
      fetch("/api/feedback", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
        .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.ok, j: j }; }); })
        .then(function (x) {
          if (!x.ok) { send.disabled = false; msg.textContent = x.j.error || "Envoi impossible, réessayez."; return; }
          box.innerHTML = '<h2>Merci !</h2><div class="msg" style="font-size:15px">Votre avis est bien reçu. Il nous aide à rendre Terravive plus utile.</div><div class="act"><button type="button" class="ok">Fermer</button></div>';
          box.querySelector("button").onclick = close; setTimeout(close, 4000);
        })
        .catch(function () { send.disabled = false; msg.textContent = "Pas de connexion, réessayez plus tard."; });
    };
    setTimeout(function () { var f = box.querySelector(".ch button"); if (f) f.focus(); }, 50);
  }

  function check() {
    // Ne pas interrompre la visite guidée ni une autre fenêtre ouverte.
    if (document.querySelector(".trv-tour-block, .trv-tour, [aria-modal='true']")) { setTimeout(check, 20000); return; }
    fetch("/api/feedback/due", { credentials: "same-origin" }).then(function (r) { return r.json(); }).then(function (d) { if (d && d.due) show(); }).catch(function () {});
  }
  // On laisse l'utilisateur commencer son travail : le questionnaire arrive après 45 secondes.
  setTimeout(check, 45000);
  window.trvAvisShow = show; // pour les tests
})();
