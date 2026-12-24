/* Terravive — « mode retour » (v9.1)
 * Un bandeau « Annuler » commun à toutes les pages : après une action (tâche cochée, entrée
 * supprimée…), on peut revenir en arrière pendant quelques secondes.
 *
 *   trvUndo("C'est noté dans votre carnet.", function(){ ...défaire... });
 *   trvUndo(message, onUndo, { ms: 7000, onExpire: function(){ ...action définitive... } });
 *
 * Un seul bandeau à la fois : en ouvrir un nouveau valide le précédent (son onExpire est appelé).
 * Si la page se ferme pendant l'attente, onExpire est appelé aussi (l'action n'est jamais perdue).
 */
(function(){
  "use strict";
  var el, txt, btn, timer, current = null;

  function build(){
    if(el) return;
    var st = document.createElement("style");
    st.textContent =
      ".trv-undo{position:fixed;left:50%;bottom:var(--trv-undo-bottom,24px);transform:translateX(-50%) translateY(16px);" +
      "display:flex;align-items:center;gap:14px;width:max-content;max-width:min(calc(100vw - 32px),520px);box-sizing:border-box;padding:10px 10px 10px 18px;border-radius:12px;" +
      "background:#1f2a22;color:#fff;font:600 .92rem/1.35 system-ui,-apple-system,'Segoe UI',sans-serif;" +
      "box-shadow:0 8px 24px rgba(0,0,0,.22);opacity:0;pointer-events:none;transition:opacity .2s ease-out,transform .2s ease-out;z-index:9999}" +
      ".trv-undo.show{opacity:1;transform:translateX(-50%) translateY(0);pointer-events:auto}" +
      ".trv-undo span{flex:1;min-width:0}" +
      ".trv-undo button{flex:none;min-height:44px;padding:0 16px;border:0;border-radius:9px;background:#f4c542;color:#1f2a22;" +
      "font:800 .92rem system-ui,-apple-system,'Segoe UI',sans-serif;cursor:pointer}" +
      ".trv-undo button:focus-visible{outline:3px solid #fff;outline-offset:2px}" +
      "@media (prefers-reduced-motion:reduce){.trv-undo{transition:none}}";
    document.head.appendChild(st);
    el = document.createElement("div");
    el.className = "trv-undo";
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");
    txt = document.createElement("span");
    btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = "Annuler";
    el.appendChild(txt); el.appendChild(btn);
    document.body.appendChild(el);
    btn.addEventListener("click", function(){
      var c = current; current = null; clearTimeout(timer); el.classList.remove("show");
      if(c && c.onUndo){ try{ c.onUndo(); }catch(e){} }
    });
  }

  // Termine le bandeau en cours : l'action devient définitive.
  function settle(){
    var c = current; current = null; clearTimeout(timer);
    if(el) el.classList.remove("show");
    if(c && c.onExpire){ try{ c.onExpire(); }catch(e){} }
  }

  window.trvUndo = function(message, onUndo, opts){
    opts = opts || {};
    settle();
    build();
    txt.textContent = String(message || "");
    current = { onUndo: onUndo, onExpire: opts.onExpire };
    // Laisser le temps de lire et d'atteindre le bouton (plus long si le message est long).
    var ms = opts.ms || Math.max(6000, Math.min(12000, String(message || "").length * 90));
    requestAnimationFrame(function(){ el.classList.add("show"); });
    timer = setTimeout(settle, ms);
  };
  window.trvUndoSettle = settle;
  // Page fermée ou mise en arrière-plan pendant l'attente : on valide l'action.
  addEventListener("pagehide", settle);
  document.addEventListener("visibilitychange", function(){ if(document.visibilityState === "hidden") settle(); });
})();
