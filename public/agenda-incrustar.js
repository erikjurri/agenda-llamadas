/*
 * La agenda dentro de cualquier web (WordPress, Webflow, Wix, Framer, Systeme, HTML a mano). Pega en un bloque HTML:
 *
 *   <div data-agenda="llamada"></div>
 *   <script src="https://tuweb.com/agenda-incrustar.js" data-web="https://tuweb.com" async></script>
 *
 * data-agenda: el enlace del evento. data-web: la web donde vive la página de reservar (la de tu proyecto de React).
 * Opcional en el div: data-ruta="/reservar" si tu página de reservar está en otra ruta.
 * La altura se ajusta sola. Al reservar, la página que la incrusta recibe el evento «agenda:reservada» en window, para
 * el píxel o la analítica:  window.addEventListener("agenda:reservada", (e) => console.log(e.detail));
 */
(function () {
  var script = document.currentScript;
  var web = ((script && script.getAttribute("data-web")) || "").replace(/\/$/, "");
  function montar(div) {
    if (div.getAttribute("data-agenda-lista")) return;
    div.setAttribute("data-agenda-lista", "1");
    var evento = div.getAttribute("data-agenda");
    var ruta = (div.getAttribute("data-ruta") || "/reservar").replace(/\/$/, "");
    var base = (div.getAttribute("data-web") || web || "").replace(/\/$/, "");
    var params = new URLSearchParams(window.location.search);
    var pasar = new URLSearchParams({ incrustada: "1" });
    ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "fbclid", "gclid", "ref"].forEach(function (k) {
      if (params.get(k)) pasar.set(k, params.get(k));
    });
    var marco = document.createElement("iframe");
    marco.src = base + ruta + "/" + encodeURIComponent(evento) + "?" + pasar.toString();
    marco.title = "Reservar una llamada";
    marco.loading = "lazy";
    marco.style.cssText = "width:100%;border:0;min-height:640px;display:block;background:transparent";
    marco.setAttribute("allow", "clipboard-write");
    div.appendChild(marco);
    window.addEventListener("message", function (m) {
      if (m.source !== marco.contentWindow || !m.data || typeof m.data !== "object") return;
      if (m.data.tipo === "agenda-altura" && m.data.altura > 200) marco.style.height = Math.ceil(m.data.altura) + 4 + "px";
      if (m.data.tipo === "agenda-ver") ver(marco, m.data);
      if (m.data.tipo === "agenda-reservada") window.dispatchEvent(new CustomEvent("agenda:reservada", { detail: m.data }));
    });
  }
  // Al elegir un día o una hora, la página baja lo justo para que se vea lo siguiente. Si ya se ve, no se mueve.
  function ver(marco, parte) {
    var margen = 16;
    var arriba = marco.getBoundingClientRect().top + Number(parte.arriba);
    var abajo = marco.getBoundingClientRect().top + Number(parte.abajo);
    if (!isFinite(arriba) || !isFinite(abajo)) return;
    var mover = 0;
    if (arriba < margen) mover = arriba - margen;
    else if (abajo > window.innerHeight - margen) mover = Math.min(abajo - window.innerHeight + margen, arriba - margen);
    if (!mover) return;
    var quieto = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.scrollBy({ top: mover, behavior: quieto ? "auto" : "smooth" });
  }
  function todos() {
    Array.prototype.forEach.call(document.querySelectorAll("[data-agenda]"), montar);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", todos);
  else todos();
})();
