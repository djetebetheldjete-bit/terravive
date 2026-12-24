/* Terravive — voix : lecture à voix haute (TTS) et dictée (reconnaissance vocale).
 * La voix fonctionne de façon fiable en FRANÇAIS (moteurs du téléphone).
 * Les langues locales (dioula, baoulé…) n'ont pas de moteur vocal sur les téléphones :
 * la lecture d'un texte en langue locale est donc approximative, et la dictée se fait en français.
 */
(function () {
  var synth = window.speechSynthesis || null;
  var current = null;

  function pickVoice(lang) {
    if (!synth) return null;
    var vs = synth.getVoices() || [];
    lang = (lang || "fr").toLowerCase();
    // Cherche une voix française (ou la langue demandée si disponible), sinon la 1re dispo.
    var pref = vs.find(function (v) { return v.lang && v.lang.toLowerCase().indexOf(lang) === 0; });
    if (!pref) pref = vs.find(function (v) { return v.lang && v.lang.toLowerCase().indexOf("fr") === 0; });
    return pref || vs[0] || null;
  }

  window.trvCanSpeak = function () { return !!synth; };
  window.trvCanListen = function () { return !!(window.SpeechRecognition || window.webkitSpeechRecognition); };

  // Lecture à voix haute. onEnd() appelé à la fin ou à l'arrêt.
  window.trvSpeak = function (text, onEnd, lang) {
    if (!synth) { if (onEnd) onEnd(); return false; }
    try { synth.cancel(); } catch (e) {}
    var clean = String(text || "").replace(/\s+/g, " ").trim();
    if (!clean) { if (onEnd) onEnd(); return false; }
    var u = new SpeechSynthesisUtterance(clean);
    var v = pickVoice(lang || "fr"); if (v) u.voice = v;
    u.lang = (v && v.lang) || "fr-FR";
    u.rate = 0.98; u.pitch = 1;
    u.onend = function () { current = null; if (onEnd) onEnd(); };
    u.onerror = function () { current = null; if (onEnd) onEnd(); };
    current = u;
    try { synth.speak(u); return true; } catch (e) { if (onEnd) onEnd(); return false; }
  };
  window.trvStop = function () { if (synth) { try { synth.cancel(); } catch (e) {} } current = null; };
  window.trvSpeaking = function () { return !!(synth && synth.speaking); };

  // Dictée. onResult(texte), onEnd(). Renvoie l'objet recognition (ou null).
  window.trvListen = function (onResult, onEnd, lang) {
    var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { if (onEnd) onEnd(); return null; }
    var rec = new SR();
    rec.lang = lang || "fr-FR";
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.onresult = function (ev) { try { var t = ev.results[0][0].transcript; if (onResult) onResult(t); } catch (e) {} };
    rec.onerror = function () {};
    rec.onend = function () { if (onEnd) onEnd(); };
    try { rec.start(); } catch (e) { if (onEnd) onEnd(); return null; }
    return rec;
  };

  // ---- Lecteur pour les longs textes (itinéraires de plusieurs milliers de caractères) ----
  // Un seul énoncé très long est coupé par certains téléphones après quelques secondes : on lit
  // donc bloc par bloc (titre, paragraphe, ligne de liste ou de tableau), en morceaux de ~200 caractères.
  // Pause = on retient le bloc en cours et on le reprend au début (pause() est peu fiable sur Android).
  function chunks(t) {
    t = String(t || "").replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, "").replace(/\s+/g, " ").trim();
    if (!t) return [];
    var parts = t.match(/[^.!?;:]+[.!?;:]*\s*/g) || [t], out = [], cur = "";
    parts.forEach(function (p) {
      while (p.length > 220) { var cut = p.lastIndexOf(",", 200); if (cut < 60) cut = p.lastIndexOf(" ", 200); if (cut < 60) cut = 200; out.push((cur + p.slice(0, cut + 1)).trim()); cur = ""; p = p.slice(cut + 1); }
      if ((cur + p).length > 220 && cur) { out.push(cur.trim()); cur = ""; }
      cur += p;
    });
    if (cur.trim()) out.push(cur.trim());
    return out;
  }
  window.trvReader = function (root, onState) {
    var blocks = [];
    Array.prototype.forEach.call(root.querySelectorAll("h1,h2,h3,p,li,tr"), function (el) {
      if (el.closest && el.closest("li") && el.tagName !== "LI" && el.closest("li") !== el) return;
      var txt = el.tagName === "TR" ? Array.prototype.map.call(el.children, function (c) { return c.textContent.trim(); }).filter(Boolean).join(", ") : el.textContent;
      var cs = chunks(txt); if (!cs.length) return;
      blocks.push({ el: el, head: /^H[1-3]$/.test(el.tagName), title: el.tagName.charAt(0) === "H" ? el.textContent.trim() : null, chunks: cs });
    });
    var heads = []; blocks.forEach(function (b, i) { if (b.head) heads.push(i); });
    var st = { i: 0, c: 0, playing: false, rate: 1, gen: 0 };
    function sectionOf(i) { var s = -1; for (var k = 0; k < heads.length; k++) { if (heads[k] <= i) s = k; } return s; }
    function mark() {
      blocks.forEach(function (b, k) { b.el.classList.toggle("trv-reading", st.playing && k === st.i); });
      var b = blocks[st.i], s = sectionOf(st.i);
      if (onState) onState({ playing: st.playing, done: st.i >= blocks.length, section: s + 1, sections: heads.length, title: s >= 0 ? blocks[heads[s]].title : "", block: st.i + 1, blocks: blocks.length, el: b && b.el });
    }
    function step(gen) {
      if (gen !== st.gen || !st.playing) return;
      if (st.i >= blocks.length) { st.playing = false; st.i = 0; st.c = 0; mark(); if (onState) onState({ playing: false, done: true, section: 0, sections: heads.length, title: "", block: 0, blocks: blocks.length }); return; }
      var b = blocks[st.i];
      if (st.c >= b.chunks.length) { st.i++; st.c = 0; mark(); return step(gen); }
      var u = new SpeechSynthesisUtterance(b.chunks[st.c]);
      var v = pickVoice("fr"); if (v) u.voice = v;
      u.lang = (v && v.lang) || "fr-FR"; u.rate = 0.98 * st.rate; u.pitch = 1;
      if (b.head) u.pitch = 0.95;
      u.onend = function () { if (gen !== st.gen) return; st.c++; setTimeout(function () { step(gen); }, b.head && st.c >= b.chunks.length ? 350 : 60); };
      u.onerror = function (e) { if (gen !== st.gen) return; if (e && (e.error === "interrupted" || e.error === "canceled")) return; st.c++; step(gen); };
      try { synth.speak(u); } catch (e) { st.playing = false; mark(); }
    }
    function restart() { st.gen++; try { synth.cancel(); } catch (e) {} if (st.playing) { var g = st.gen; setTimeout(function () { step(g); }, 80); } mark(); }
    // Chrome sur ordinateur coupe la synthèse après ~15 s sans activité : petite relance régulière.
    var keep = setInterval(function () { if (st.playing && synth.speaking && !/Android|iPhone|iPad/i.test(navigator.userAgent)) { try { synth.pause(); synth.resume(); } catch (e) {} } }, 10000);
    return {
      blocks: blocks.length, sections: heads.length,
      play: function () { if (!synth || !blocks.length) return false; st.playing = true; st.c = 0; restart(); return true; },
      pause: function () { st.playing = false; st.c = 0; restart(); },
      toggle: function () { if (st.playing) this.pause(); else this.play(); return st.playing; },
      next: function () { var s = sectionOf(st.i); st.i = s + 1 < heads.length ? heads[s + 1] : Math.min(st.i + 1, blocks.length - 1); st.c = 0; restart(); },
      prev: function () { var s = sectionOf(st.i); var startOf = s >= 0 ? heads[s] : 0; st.i = (st.i > startOf + 1 || s <= 0) ? startOf : heads[s - 1]; st.c = 0; restart(); },
      jumpTo: function (el) { for (var k = 0; k < blocks.length; k++) { if (blocks[k].el === el || blocks[k].el.contains(el)) { st.i = k; st.c = 0; st.playing = true; restart(); return true; } } return false; },
      setRate: function (r) { st.rate = r; if (st.playing) { st.c = 0; restart(); } },
      playing: function () { return st.playing; },
      destroy: function () { st.playing = false; st.gen++; clearInterval(keep); try { synth.cancel(); } catch (e) {} blocks.forEach(function (b) { b.el.classList.remove("trv-reading"); }); }
    };
  };

  // Certaines plateformes chargent les voix de façon asynchrone.
  if (synth && typeof synth.onvoiceschanged !== "undefined") { synth.onvoiceschanged = function () {}; }
})();
